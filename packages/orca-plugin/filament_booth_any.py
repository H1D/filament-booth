# /// script
# requires-python = ">=3.12"
#
# [tool.orcaslicer.plugin]
# name = "Filament booth"
# description = "Pro photos of your print before you print it. Adds a Photo tab to OrcaSlicer: slice the plate and the Filament booth (booth.artems.net) opens the G-code there, every layer line in your filament's colour. Photos save to your Pictures folder. Nothing is uploaded."
# author = "Filament booth"
# version = "1.1.1"
# ///
"""Filament booth for OrcaSlicer 2.5.

One capability, "Photo" (pages): a tab in OrcaSlicer's main window, after Prepare, Preview, Device
and Project. The tab opens the Filament booth (booth.artems.net), and every time OrcaSlicer slices
a plate the booth there gets that G-code, in the filament it prints with. The plugin never slices
and never touches a preset: before a slice, the tab asks for one.

  OrcaSlicer   GCodeExportFinished(path) ... SlicingJobComplete  ->  on_lifecycle_event
  plugin       {type: "state", phase: "ready", gcode: {...}}    ->  the booth (window.orca.onMessage)
  booth        {type: "fetch", id}                              ->  on_message
  plugin       {type: "chunk", id, seq, text, last} ...         ->  the booth opens the G-code
  booth        {type: "save", ...}                              ->  the photo, into ~/Pictures
  booth        {type: "reveal", id, path}                       ->  that photo in Finder / Explorer

The G-code goes over OrcaSlicer's own page bridge, so there is no server and no network permission.
The booth runs in the tab's web view; nothing is uploaded.
"""
from __future__ import annotations

import base64
import binascii
import itertools
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time

APP_URL = "https://booth.artems.net/"
PROTOCOL = 1
CHUNK = 1_000_000  # characters of G-code a message; 24 MB crosses the bridge in about 0.2 s
SAVE_LIMIT = 64 * 1024 * 1024
FILAMENT_KEYS = ("filament_colour", "filament_type", "filament_settings_id")
MAX_SLOTS = 64
_HEX = re.compile(r"^#?([0-9a-fA-F]{6})(?:[0-9a-fA-F]{2})?$")
_TOOL = re.compile(rb"^[ \t]*T(\d+)(?=\s|;|$)", re.M)

# Events after which the G-code on show is not the plate any more.
CHANGES = frozenset({
    "ObjectAdded", "ObjectDeleted", "ObjectTransformed", "ObjectChanged",
    "PresetSelected", "PlateDeleted",
})
PROJECT_EVENTS = frozenset({"NewProject", "ProjectOpened", "ProjectClosed"})

TAB_ICON = (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#e8e8e8" '
    'stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round">'
    '<path d="M3.5 8.5h3.2l1.8-2.6h7l1.8 2.6h3.2v10.6h-17z"/><circle cx="12" cy="13.6" r="3.7"/>'
    '<path d="M10.2 13.6h3.6M10.6 12.2h2.8M10.6 15h2.8" stroke-width="1.1"/></svg>'
)


# ---- reading a slice ----------------------------------------------------------------------------

def split_values(value: str | None) -> list[str]:
    """One entry per slot from a serialized Orca string vector, as OrcaSlicer's
    unescape_strings_cstyle reads it: entries split on `;`, each quoted only when it has to be
    ('#FF0000;#00FF00', 'Hook;"My hook"', '"PLA, Silk";Other')."""
    if not value:
        return []
    text, out, i = value.strip(), [], 0
    if not text:
        return []
    while True:
        while i < len(text) and text[i] in " \t":
            i += 1
        if i < len(text) and text[i] == '"':
            i += 1
            buf = []
            while i < len(text) and text[i] != '"':
                if text[i] == "\\" and i + 1 < len(text):
                    buf.append({"n": "\n", "r": "\r"}.get(text[i + 1], text[i + 1]))
                    i += 2
                else:
                    buf.append(text[i])
                    i += 1
            out.append("".join(buf))
            end = text.find(";", i + 1)
        else:
            end = text.find(";", i)
            out.append(text[i:].strip() if end < 0 else text[i:end].strip())
        if end < 0:
            return out
        i = end + 1


def _pick(values: list[str], slot: int) -> str:
    if not values:
        return ""
    return values[slot] if 0 <= slot < len(values) else values[0]


def preset_for(filament_type: str, filament_name: str) -> str:
    """The booth filament preset nearest to an Orca filament: silk and matte by name, PETG by type."""
    name = filament_name.lower()
    kind = filament_type.lower()
    if "silk" in name or "silk" in kind:
        return "pla-silk"
    if "matte" in name or "matte" in kind:
        return "pla-matte"
    if kind.startswith("pet") or "petg" in name:
        return "petg-basic"
    return "pla-basic"


def colour_hex(raw: str) -> str | None:
    match = _HEX.match(raw.strip())
    return f"#{match.group(1).lower()}" if match else None


def filament_of(settings: dict[str, str], slot: int) -> dict | None:
    """The booth's filament for one 0-based slot of a G-code's settings, or None when it names none."""
    if not any(settings.get(key) for key in FILAMENT_KEYS):
        return None
    colour = colour_hex(_pick(split_values(settings.get("filament_colour")), slot))
    kind = _pick(split_values(settings.get("filament_type")), slot)
    name = _pick(split_values(settings.get("filament_settings_id")), slot)
    out: dict = {"preset": preset_for(kind, name)}
    if colour is not None:
        out["colour"] = colour
    if name:
        out["name"] = name
    return out


def read_gcode_settings(path: str) -> dict[str, str]:
    """The `; key = value` filament settings OrcaSlicer writes into text G-code. Reads the first
    2 MB and the last 512 kB, as the booth does (src/print/header.ts)."""
    found: dict[str, str] = {}
    size = os.path.getsize(path)
    head_size, tail_size = 2 * 1024 * 1024, 512 * 1024
    with open(path, "rb") as f:
        head = f.read(head_size)
        if head[:4] == b"GCDE":  # binary G-code keeps its settings in compressed blocks
            return found
        chunks = [head]
        if size > len(head):
            f.seek(max(len(head), size - tail_size))
            chunks.append(f.read())
    for chunk in chunks:
        for line in chunk.decode("utf-8", "replace").splitlines():
            if not line.startswith(";") or "=" not in line:
                continue
            key, _, value = line[1:].partition("=")
            key = key.strip()
            if key in FILAMENT_KEYS and key not in found:
                found[key] = value.strip()
    return found


def first_tool(path: str, slots: int = MAX_SLOTS) -> int:
    """The filament slot the print starts with: the first `Tn` naming a real slot. Bambu start
    G-code also issues `T1000` (AMS check) and `T255` (unload), which name none."""
    with open(path, "rb") as f:
        head = f.read(4 * 1024 * 1024)
    if head.startswith(b"GCDE"):
        return 0
    for match in _TOOL.finditer(head):
        tool = int(match.group(1))
        if tool < min(slots, MAX_SLOTS):
            return tool
    return 0


def is_binary(path: str) -> bool:
    with open(path, "rb") as f:
        return f.read(4) == b"GCDE"


def object_label(name: str | None) -> str:
    """An object's name as people say it: OrcaSlicer names an imported object after its file,
    extension and all ("3DBenchy.stl")."""
    return re.sub(r"\.(stl|3mf|obj|amf|step|stp|svg|drc)$", "", (name or "").strip(), flags=re.I)


def project_stem(path: str | None) -> str:
    """A project's name from its file: `Boats.3mf` and `Boats.gcode.3mf` are both Boats."""
    return re.sub(r"(\.gcode)?\.3mf$", "", os.path.basename(path or ""), flags=re.I)


def slice_name(project_path: str | None, model_name: str | None, first_object: str | None) -> str:
    """What to call a slice: the project, else the model's name, else its first object."""
    for name in (project_stem(project_path), (model_name or "").strip(), object_label(first_object)):
        safe = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", name).strip(" .")
        if safe:
            return safe[:120]
    return "Plate"


def chunks_of(path: str, size: int = CHUNK):
    """The messages that carry a G-code file: text in `size`-character pieces, or base64 for binary
    G-code. A file never decodes partway through a character."""
    with open(path, "rb") as f:
        data = f.read()
    if data[:4] == b"GCDE":
        pieces = [base64.b64encode(data[i:i + size]).decode("ascii") for i in range(0, len(data), size)] or [""]
        key = "base64"
    else:
        text = data.decode("utf-8", "replace")
        pieces = [text[i:i + size] for i in range(0, len(text), size)] or [""]
        key = "text"
    for seq, piece in enumerate(pieces):
        yield {"seq": seq, key: piece, "last": seq == len(pieces) - 1}


# ---- saving photos ------------------------------------------------------------------------------

def pictures_dir(home: str | None = None) -> str:
    """The Pictures folder every desktop OrcaSlicer runs on has, in the home folder."""
    return os.path.join(home or os.path.expanduser("~"), "Pictures")


def free_name(folder: str, name: str) -> str:
    """`name` in `folder`, numbered when a file has it already: "Benchy.png", "Benchy 2.png"."""
    base = os.path.basename(name.replace("\\", "/"))
    base = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", base).strip(" .") or "photo.png"
    stem, ext = os.path.splitext(base)
    if ext.lower() not in (".png", ".jpg", ".jpeg", ".zip", ".webp"):
        stem, ext = base, ".png"
    for n in itertools.count(1):
        candidate = os.path.join(folder, f"{stem}{'' if n == 1 else f' {n}'}{ext}")
        if not os.path.exists(candidate):
            return candidate
    raise AssertionError("unreachable")


class Saves:
    """Photos arriving from the booth in base64 pieces, by save id."""

    def __init__(self) -> None:
        self._parts: dict[str, list[bytes]] = {}
        self._lock = threading.Lock()

    def add(self, message: dict) -> tuple[str, bytes] | None:
        """Takes a piece; returns (name, bytes) once the last one is in. Raises ValueError for a
        piece out of order, undecodable, or a photo over the limit."""
        sid, seq = message.get("id"), message.get("seq")
        if not isinstance(sid, str) or not isinstance(seq, int) or not isinstance(message.get("data"), str):
            raise ValueError("a malformed piece of the photo")
        with self._lock:
            parts = self._parts.setdefault(sid, [])
            try:
                if seq != len(parts):
                    raise ValueError("pieces of the photo arrived out of order")
                try:
                    parts.append(base64.b64decode(message["data"], validate=True))
                except (binascii.Error, ValueError) as e:
                    raise ValueError("the photo arrived damaged") from e
                if sum(map(len, parts)) > SAVE_LIMIT:
                    raise ValueError("the photo is larger than 64 MB")
            except ValueError:
                self._parts.pop(sid, None)
                raise
            if message.get("last") is not True:
                return None
            self._parts.pop(sid, None)
        return str(message.get("name") or "photo.png"), b"".join(parts)


def reveal_command(path: str, platform: str = sys.platform) -> list[str]:
    """Shows a file in the platform's file manager, selected where it can be: Finder, Explorer, or
    the folder on Linux."""
    if platform == "darwin":
        return ["open", "-R", path]
    if platform.startswith("win"):
        return ["explorer", f"/select,{path}"]
    return ["xdg-open", os.path.dirname(path)]


def save_photo(folder: str, name: str, data: bytes) -> str:
    """Writes the photo to `folder` (which must exist) under a free name, and returns its path."""
    path = free_name(folder, name)
    with open(path, "xb") as f:
        f.write(data)
    return path


# ---- following OrcaSlicer's slices --------------------------------------------------------------

class Slices:
    """What the tab offers, from OrcaSlicer's lifecycle events. OrcaSlicer writes each slice's
    G-code to a file of its own (PartPlate::get_tmp_gcode_path) and fires GCodeExportFinished with
    its path on the slicing thread, then SlicingJobComplete on the UI thread. Thread-safe."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ids = itertools.count(1)
        self.phase = "none"  # none | slicing | ready | stale
        self.current: dict | None = None  # {id, path, name, bytes, binary, filament, plate}
        self._written: str | None = None
        self.plate = 0
        self._sliced_plate = 0

    def state(self) -> dict:
        with self._lock:
            out: dict = {"type": "state", "phase": self.phase}
            if self.current is not None:
                out["gcode"] = {k: v for k, v in self.current.items() if k not in ("path", "plate", "changed")}
            return out

    def event(self, name: str, ok: bool = True, path: str = "", index: int = -1) -> bool:
        """Takes one lifecycle event; True when the tab should hear the new state. SlicingJobComplete
        is `complete()`, which needs the slice's name and filament."""
        with self._lock:
            if name == "SliceStarted":
                self._written = None
                self._sliced_plate = self.plate
                return self._to("slicing")
            if name == "GCodeExportFinished":
                if ok and path:
                    self._written = path
                return False
            if name == "PlateSelected":
                if index >= 0:
                    self.plate = index
                if self.current is not None and self.phase == "ready" and self.plate != self.current["plate"]:
                    return self._to("stale")
                if self.current is not None and self.phase == "stale" and self.plate == self.current["plate"] and not self.current.get("changed"):
                    return self._to("ready")
                return False
            if name in CHANGES:
                if self.current is not None:
                    self.current["changed"] = True
                return self._to("stale") if self.phase == "ready" else False
            if name in PROJECT_EVENTS:
                self.current, self._written = None, None
                return self._to("none")
            return False

    def written(self) -> str | None:
        """The G-code the slice in progress wrote, if it got that far."""
        with self._lock:
            return self._written

    def complete(self, ok: bool, describe) -> bool:
        """SlicingJobComplete: a slice that finished with G-code becomes the one on offer.
        `describe(path)` returns its {name, bytes, binary, filament}; it may raise."""
        with self._lock:
            path, self._written = self._written, None
            if not ok or path is None:
                return self._to("stale" if self.current is not None else "none")
        info = describe(path)  # reads the file: outside the lock
        with self._lock:
            self.current = {"id": f"{next(self._ids)}-{int(time.time())}", "path": path, **info,
                            "plate": self._sliced_plate}
            self.phase = "ready"
            return True

    def path_of(self, gcode_id: str) -> str | None:
        with self._lock:
            return self.current["path"] if self.current is not None and self.current["id"] == gcode_id else None

    def _to(self, phase: str) -> bool:
        if self.phase == phase:
            return False
        self.phase = phase
        return True


def describe_gcode(path: str, name: str) -> dict:
    """What the booth needs to know about a slice before it asks for it."""
    info: dict = {"name": name, "bytes": os.path.getsize(path)}
    if is_binary(path):
        info["binary"] = True
        return info
    settings = read_gcode_settings(path)
    count = max([len(split_values(settings.get(k))) for k in FILAMENT_KEYS] + [1])
    filament = filament_of(settings, first_tool(path, count))
    if filament is not None:
        info["filament"] = filament
    return info


def app_url() -> str:
    """The booth's address: booth.artems.net, or FILAMENT_BOOTH_URL for a local `bun run dev`."""
    url = os.environ.get("FILAMENT_BOOTH_URL", "").strip()
    if re.match(r"^https://[^\s\"'<>]+$", url) or re.match(r"^http://(127\.0\.0\.1|localhost)(:\d+)?(/[^\s\"'<>]*)?$", url):
        return url
    return APP_URL


def loader_page(url: str) -> str:
    """Paint the local loader before navigating. A hidden tab may get no animation frames."""
    target = json.dumps(url + ("&" if "?" in url else "?") + "orca=1")
    return f"""<!doctype html><meta charset="utf-8">
<style>html,body{{height:100%}}body{{display:grid;place-items:center;margin:0;background:#0e1114;color:#e5e9ec;font:15px system-ui}}
p{{padding:14px 0;border-bottom:3px solid #ffb452}}</style>
<p role="status">Opening Filament booth&hellip;</p>
<script>
new Promise(resolve => {{
  requestAnimationFrame(() => requestAnimationFrame(resolve));
  setTimeout(resolve, 120);
}}).then(() => location.replace({target}));
</script>"""


# ---- OrcaSlicer ---------------------------------------------------------------------------------

try:
    import orca
except ImportError:  # the tests, or a run without OrcaSlicer
    orca = None

if orca is not None:
    slices = Slices()
    saves = Saves()
    _saved: set[str] = set()  # the photos this plugin wrote: the only files it will show
    _tab: dict = {"cap": None, "storage": None}

    def _post(message: dict) -> None:
        """To the tab's page, from any thread (OrcaSlicer hands it to the UI thread). A tab not yet
        shown has no page; the booth says hello when it loads and hears the state then."""
        cap = _tab["cap"]
        if cap is not None:
            try:
                cap.post_message(message)
            except Exception:
                pass

    def _event_name(event) -> str:
        return getattr(event, "name", str(event)).split(".")[-1]

    def _slice_name(ctx) -> str:
        project, first = None, None
        try:
            project = orca.host.plater().project_path()
        except Exception:
            pass
        try:
            objects = orca.host.model().objects()
            first = objects[0].name if len(objects) else None
        except Exception:
            pass
        return slice_name(project, getattr(ctx, "name", ""), first)

    def _send_gcode(gcode_id: str, path: str) -> None:
        try:
            for piece in chunks_of(path):
                _post({"type": "chunk", "id": gcode_id, **piece})
        except OSError:
            _post({"type": "fetch-failed", "id": gcode_id,
                   "message": "OrcaSlicer no longer has that slice. Slice the plate again."})

    def _save(name: str, data: bytes, save_id: str) -> None:
        folder = pictures_dir()
        if not os.path.isdir(folder):
            folder = os.path.join(_tab["storage"] or tempfile.gettempdir(), "photos")
            os.makedirs(folder, exist_ok=True)
        try:
            path = save_photo(folder, name, data)
            _saved.add(path)
            _post({"type": "saved", "id": save_id, "path": path})
        except (OSError, PermissionError) as e:
            _post({"type": "save-failed", "id": save_id, "message": f"could not write to {folder} ({e.strerror or e})"})

    class PhotoTab(orca.pages.PagesPluginCapabilityBase):
        def get_name(self):
            return "Photo"

        def get_icon(self):
            # A tab without an icon has no width once OrcaSlicer shortens the tab labels to fit.
            path = os.path.join(orca.host.plugin.storage(), "photo-tab.svg")
            with open(path, "w", encoding="utf-8") as f:
                f.write(TAB_ICON)
            return path

        def get_ui(self):
            return loader_page(app_url())

        def on_load(self):
            _tab["cap"] = self
            _tab["storage"] = orca.host.plugin.storage()

        def on_unload(self):
            _tab["cap"] = None

        def on_lifecycle_event(self, event, ctx):
            name = _event_name(event)
            ok = getattr(getattr(ctx, "code", None), "name", "Ok") == "Ok"
            if name == "SlicingJobComplete":
                ok = ok and not getattr(ctx, "msg", "")  # "cancelled" or an error comes with a message
                path = slices.written()
                label = _slice_name(ctx) if ok and path else ""

                def describe(p):
                    return describe_gcode(p, label)

                try:
                    changed = slices.complete(ok, describe)
                except OSError:
                    changed = slices.complete(False, describe)
            else:
                changed = slices.event(name, ok, getattr(ctx, "msg", "") or "", getattr(ctx, "index", -1))
            if changed:
                _post(slices.state())

        def on_message(self, data):
            """The booth's messages, on the UI thread."""
            if not isinstance(data, dict):
                return
            kind = data.get("type")
            if kind == "hello":
                _post(slices.state())
            elif kind == "fetch":
                gcode_id = str(data.get("id") or "")
                path = slices.path_of(gcode_id)
                if path is None:
                    _post({"type": "fetch-failed", "id": gcode_id, "message": "That slice is gone. Slice the plate again."})
                    return
                threading.Thread(target=_send_gcode, args=(gcode_id, path), daemon=True).start()
            elif kind == "reveal":
                # On the UI thread, where OrcaSlicer can ask about starting the file manager.
                reveal_id, path = str(data.get("id") or ""), str(data.get("path") or "")
                if path not in _saved or not os.path.isfile(path):
                    _post({"type": "reveal-failed", "id": reveal_id, "message": "that photo is not where it was saved"})
                    return
                try:
                    subprocess.Popen(reveal_command(path), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                                     stderr=subprocess.DEVNULL, start_new_session=os.name != "nt")
                except (OSError, PermissionError) as e:
                    _post({"type": "reveal-failed", "id": reveal_id, "message": e.strerror or str(e)})
                    return
                _post({"type": "revealed", "id": reveal_id})
            elif kind == "save":
                save_id = str(data.get("id") or "")
                try:
                    whole = saves.add(data)
                except ValueError as e:
                    _post({"type": "save-failed", "id": save_id, "message": str(e)})
                    return
                if whole is not None:
                    threading.Thread(target=_save, args=(*whole, save_id), daemon=True).start()

    @orca.plugin
    class FilamentBooth(orca.base):
        def register_capabilities(self):
            # One prompt at install: read the G-code OrcaSlicer slices to (its own temporary folder),
            # write photos to the Pictures folder, and a thread to do both without holding OrcaSlicer up.
            temp = tempfile.gettempdir()
            if os.name != "nt":
                temp = os.path.join(temp, f"orcaslicer_{os.getuid()}")  # per_user_temp_dir()
            grants: dict = {"fs_read": [os.path.join(temp, "orcaslicer_model", "*")], "threading": True}
            if os.path.isdir(pictures_dir()):
                grants["fs_readwrite"] = [os.path.join(pictures_dir(), "*")]
            orca.request_permissions(**grants)
            orca.register_capability(PhotoTab)


if __name__ == "__main__" and orca is None:
    print("Filament booth is an OrcaSlicer 2.5 plugin: install it from OrcaSlicer's Plugins dialog.", file=sys.stderr)
    sys.exit(2)
