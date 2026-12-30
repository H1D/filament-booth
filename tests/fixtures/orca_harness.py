"""Runs the Filament booth plugin under a stand-in for OrcaSlicer 2.5.3's `orca` module and prints
what happened as JSON, for tests/orca-plugin.test.ts.

    python3 -I orca_harness.py <plugin.py> <work-dir>

The stand-in follows src/slic3r/plugin of OrcaSlicer 2.5.3: a Pages capability's post_message may be
called from any thread, lifecycle events arrive with a LifecycleEventContext, GCodeExportFinished
comes from the slicing thread with the G-code's path in `msg`, SlicingJobComplete from the UI thread.
"""
import importlib.util
import json
import os
import sys
import threading
import types

PLUGIN, WORK = sys.argv[1], sys.argv[2]
HOME = os.path.join(WORK, "home")
STORAGE = os.path.join(WORK, "storage")
TEMP = os.path.join(WORK, "tmp", "orcaslicer_model", "Tue_Dec_08", "10_42_19#4242#7", "Metadata")
PICTURES = os.path.join(HOME, "Pictures")
for d in (HOME, STORAGE, TEMP, PICTURES):
    os.makedirs(d, exist_ok=True)
os.environ["HOME"] = HOME
os.environ.pop("FILAMENT_BOOTH_URL", None)

posted: list = []
posted_lock = threading.Lock()
permissions: dict = {}
capabilities: list = []
project = {"path": "", "objects": ["3DBenchy.stl"]}


class PagesPluginCapabilityBase:
    def post_message(self, data):
        with posted_lock:
            posted.append(json.loads(json.dumps(data)))  # OrcaSlicer sends JSON


class Obj:
    def __init__(self, name):
        self.name = name


class Model:
    def objects(self):
        return [Obj(n) for n in project["objects"]]


class Plater:
    def project_path(self):
        return project["path"]


orca = types.ModuleType("orca")
orca.pages = types.SimpleNamespace(PagesPluginCapabilityBase=PagesPluginCapabilityBase)
orca.base = object
orca.plugin = lambda cls: cls
orca.request_permissions = lambda **kw: permissions.update(kw)
orca.register_capability = capabilities.append
orca.host = types.SimpleNamespace(
    plugin=types.SimpleNamespace(storage=lambda: STORAGE),
    plater=lambda: Plater(),
    model=lambda: Model(),
)
sys.modules["orca"] = orca

spec = importlib.util.spec_from_file_location("filament_booth", PLUGIN)
plugin = importlib.util.module_from_spec(spec)
spec.loader.exec_module(plugin)
plugin.FilamentBooth().register_capabilities()
tab = capabilities[0]()
tab.on_load()


def event(name, msg="", code="Ok", index=-1, ctx_name=""):
    ctx = types.SimpleNamespace(msg=msg, code=types.SimpleNamespace(name=code), index=index, name=ctx_name)
    tab.on_lifecycle_event(types.SimpleNamespace(name=name), ctx)


def settle():
    for t in threading.enumerate():
        if t is not threading.current_thread():
            t.join(5)


def take():
    settle()
    with posted_lock:
        out = list(posted)
        posted.clear()
    return out


def write_gcode(name, settings, body="G1 X1 Y1\n"):
    path = os.path.join(TEMP, name)
    with open(path, "w", encoding="utf-8") as f:
        f.write(f"; HEADER_BLOCK_START\n; HEADER_BLOCK_END\n{body}; CONFIG_BLOCK_START\n{settings}; CONFIG_BLOCK_END\n")
    return path


def slice_(path, ok=True):
    """One slice as OrcaSlicer 2.5.3 reports it: SliceStarted and GCodeExportFinished on the slicing
    thread, SlicingJobComplete on the UI thread."""
    def slicing():
        event("SliceStarted")
        event("GCodeExportStarted", msg=path)
        event("GCodeExportFinished", msg=path)
    t = threading.Thread(target=slicing)
    t.start()
    t.join()
    event("SlicingJobComplete", code="Ok" if ok else "Warn", msg="" if ok else "cancelled")


def fetch(gcode_id):
    tab.on_message({"type": "fetch", "id": gcode_id})
    messages = take()
    chunks = [m for m in messages if m["type"] == "chunk"]
    return {
        "seqs": [c["seq"] for c in chunks],
        "lasts": [c["last"] for c in chunks],
        "text": "".join(c.get("text", "") for c in chunks),
        "base64": "".join(c.get("base64", "") for c in chunks),
        "other": [m for m in messages if m["type"] != "chunk"],
    }


out: dict = {}
out["permissions"] = permissions
out["name"] = tab.get_name()
icon = tab.get_icon()
out["icon"] = {"in_storage": os.path.dirname(icon) == STORAGE, "svg": open(icon, encoding="utf-8").read().startswith("<svg")}
out["ui"] = tab.get_ui()
os.environ["FILAMENT_BOOTH_URL"] = "http://127.0.0.1:5173/"
out["ui_dev"] = tab.get_ui()
os.environ["FILAMENT_BOOTH_URL"] = "javascript:alert(1)"
out["ui_bad"] = tab.get_ui()
os.environ.pop("FILAMENT_BOOTH_URL")

# Before any slice the booth hears there is none.
tab.on_message({"type": "hello", "protocol": 1})
out["hello_before"] = take()

# A slice: Bambu start G-code (T1000, T255) then slot 2.
big = "G1 X10.123 Y20.456 E0.01234\n" * 90000  # about 2.4 MB: three messages
first = write_gcode(
    ".4242.0.gcode",
    '; filament_colour = #FF0000;#D4AF37\n; filament_type = PLA;PLA\n; filament_settings_id = "Generic PLA";"Bambu PLA Silk+"\n',
    "M620 S1A\nT1000\nT255\n  T1 S1 L0 D0\n" + big,
)
slice_(first)
out["after_slice"] = take()
gid = out["after_slice"][-1]["gcode"]["id"]
got = fetch(gid)
with open(first, encoding="utf-8") as f:
    out["fetch"] = {"seqs": got["seqs"], "lasts": got["lasts"], "whole": got["text"] == f.read(), "other": got["other"]}
out["fetch_unknown"] = fetch("nope")["other"]

# A saved project names the slice; an edit makes it stale; selecting another plate too, and back.
project["path"] = os.path.join(WORK, "Boats.gcode.3mf")
second = write_gcode(".4242.1.gcode", "; filament_colour = #00AE42\n; filament_type = PETG\n; filament_settings_id = Bambu PETG HF\n")
slice_(second)
out["second"] = take()[-1]
event("ObjectTransformed", ctx_name="3DBenchy.stl")
out["edited"] = take()
event("ObjectTransformed")
out["edited_again"] = take()
slice_(second)
take()
event("PlateSelected", index=1)
out["other_plate"] = take()
event("PlateSelected", index=0)
out["back_to_plate"] = take()

# A cancelled slice leaves the last one, as stale; a new project clears it.
slice_(second, ok=False)
out["cancelled"] = take()
os.remove(second)
tab.on_message({"type": "hello", "protocol": 1})
gone_id = take()[-1]["gcode"]["id"]
out["fetch_gone"] = fetch(gone_id)["other"]
event("NewProject")
out["new_project"] = take()

# Binary G-code goes as base64.
binary = os.path.join(TEMP, ".4242.2.gcode")
with open(binary, "wb") as f:
    f.write(b"GCDE" + bytes(range(256)) * 10)
slice_(binary)
offer = take()[-1]
out["binary_offer"] = offer["gcode"]
got = fetch(offer["gcode"]["id"])
import base64  # noqa: E402
with open(binary, "rb") as f:
    out["binary_whole"] = base64.b64decode(got["base64"]) == f.read()

# Photos save into ~/Pictures in pieces, numbered when the name is taken.
png = b"\x89PNG\r\n\x1a\n" + bytes(range(256)) * 4000
pieces = [png[i:i + 300000] for i in range(0, len(png), 300000)]


def save(sid, name, parts, order=None):
    order = order or list(range(len(parts)))
    for seq in order:
        tab.on_message({"type": "save", "id": sid, "name": name, "seq": seq,
                        "data": base64.b64encode(parts[seq]).decode(), "last": seq == len(parts) - 1})
    return take()


out["saved"] = save("s1", "3DBenchy_20261208.png", pieces)
out["saved_again"] = save("s2", "3DBenchy_20261208.png", pieces)
out["saved_bytes"] = open(out["saved"][-1]["path"], "rb").read() == png if out["saved"][-1]["type"] == "saved" else False
out["save_out_of_order"] = save("s3", "x.png", pieces, [1, 0, 2])
out["save_odd_name"] = save("s4", "../../etc/passwd", [b"x"])
out["pictures"] = sorted(os.listdir(PICTURES))

# Only a photo it saved can be shown in the file manager.
started = []
plugin.subprocess.Popen = lambda cmd, **kw: started.append(cmd)
tab.on_message({"type": "reveal", "id": "r1", "path": out["saved"][-1]["path"]})
out["reveal"] = take()
tab.on_message({"type": "reveal", "id": "r2", "path": os.path.join(HOME, ".ssh", "id_rsa")})
out["reveal_other"] = take()
out["reveal_started"] = started
out["reveal_commands"] = [plugin.reveal_command("/p/a.png", p) for p in ("darwin", "win32", "linux")]
os.rename(PICTURES, PICTURES + ".away")  # no Pictures folder: the plugin's own storage
out["save_no_pictures"] = save("s5", "y.png", [b"y"])
os.rename(PICTURES + ".away", PICTURES)
out["home"] = HOME

# The pure helpers.
out["split"] = [plugin.split_values(v) for v in ('#FF0000;#00FF00', 'Hook;"My hook"', '"PLA, Silk";Other', "", None)]
out["presets"] = [plugin.preset_for(t, n) for t, n in (("PLA", "Bambu PLA Silk+"), ("PLA", "Generic PLA Matte"), ("PETG", "Generic"), ("PLA", "Generic PLA"))]
out["names"] = [plugin.slice_name(*args) for args in (
    ("/p/Boats.gcode.3mf", "", "x.stl"), ("", "Model", "x.stl"), ("", "", "3DBenchy.stl"), ("", "", ""), ("", "a/b:c", None))]
print(json.dumps(out))
