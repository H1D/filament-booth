/**
 * The Muon3D slicer engine (OrcaSlicer in WebAssembly, AGPL-3.0) behind one
 * function. Every call starts a fresh engine host worker and ends it, because
 * an engine that slices several large parts runs out of memory. The engine
 * files are served from this origin, from public/slicer/engine.
 */
import { EngineConnection, workerTransport } from "@muon3d/slicer-engine-protocol";
import type { SliceSettings } from "../document";
import type { FilamentSlot } from "../print";
import presets from "./a1mini-0.4.json";
import { orcaOverrides } from "./orca";
import { triangleSoup } from "./stl";
import { isZip, projectFrom3mf } from "./threemf";
import type { ProjectMesh } from "./threemf";

const ENGINE_FOLDER = `${import.meta.env.BASE_URL}slicer/engine/`;

/** Boundary: the build manifest is JSON from the network. */
function hostFileOf(manifest: unknown): string {
  if (typeof manifest === "object" && manifest !== null && "host" in manifest) {
    const host = manifest.host;
    if (typeof host === "object" && host !== null && "file" in host && typeof host.file === "string") return host.file;
  }
  throw new Error("the slicer engine manifest names no host file");
}

// Bound the virtual extension to twice the larger plate so a unit mismatch cannot request an enormous slice.
const LARGE_PLATE_MM = 256;
const MAX_SPAN_MM = 2 * LARGE_PLATE_MM;

/** Grow only the virtual volume. Keep the preset's placement for parts that already fit. */
export function placeForSlice(soup: Float32Array) {
  let minx = Infinity, miny = Infinity, minz = Infinity, maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0; i < soup.length; i += 3) {
    minx = Math.min(minx, soup[i]); maxx = Math.max(maxx, soup[i]);
    miny = Math.min(miny, soup[i + 1]); maxy = Math.max(maxy, soup[i + 1]);
    minz = Math.min(minz, soup[i + 2]); maxz = Math.max(maxz, soup[i + 2]);
  }
  const span = Math.max(maxx - minx, maxy - miny), height = maxz - minz;
  if (!Number.isFinite(span + height) || Math.max(span, height) > MAX_SPAN_MM) {
    throw new Error(`Invalid model dimensions. Use a model up to ${MAX_SPAN_MM} mm per axis.`);
  }

  const machine = { ...presets.machine };
  // The preset is a square with its origin at the lower left. Leave 10 mm per side for the automatic brim.
  let side = Math.max(...machine.printable_area.map((point) => Number(point.split("x")[0])));
  if (span > side) {
    side = Math.max(LARGE_PLATE_MM, Math.ceil(span) + 20);
    machine.printable_area = ["0x0", `${side}x0`, `${side}x${side}`, `0x${side}`];
  }
  if (height > Number(machine.printable_height)) machine.printable_height = String(Math.ceil(height) + 1);

  const dx = side / 2 - (minx + maxx) / 2, dy = side / 2 - (miny + maxy) / 2, dz = -minz;
  const out = new Float32Array(soup.length);
  for (let i = 0; i < soup.length; i += 3) { out[i] = soup[i] + dx; out[i + 1] = soup[i + 1] + dy; out[i + 2] = soup[i + 2] + dz; }
  return { positions: out, machine };
}

/**
 * G-code and source filaments for an STL or project 3MF. Aborting `signal` ends the
 * engine worker at once and rejects the call.
 */
export async function sliceModel(bytes: ArrayBuffer, settings: SliceSettings, signal: AbortSignal): Promise<{ text: string; palette?: FilamentSlot[] }> {
  signal.throwIfAborted();
  const model: ProjectMesh = isZip(bytes) ? await projectFrom3mf(bytes) : { positions: triangleSoup(bytes) };
  signal.throwIfAborted();
  const base = new URL(ENGINE_FOLDER, globalThis.location.href);
  const manifestRes = await fetch(new URL("manifest.json", base), { signal });
  if (!manifestRes.ok) throw new Error(`slicer engine manifest: HTTP ${manifestRes.status}`);
  const host = hostFileOf(await manifestRes.json());
  const worker = new Worker(new URL(host, base), { type: "module", name: "muon3d-slicer-engine" });
  const conn = new EngineConnection(workerTransport(worker));
  const stop = (): void => { conn.close(); worker.terminate(); };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const { paint } = model;
    await conn.open({ name: "filament-booth", version: "0.0.0" }, { required: paint ? ["slice", "paint.v1"] : ["slice"] });
    await conn.request("load", { variant: "auto" });
    const { machine, positions } = placeForSlice(model.positions);
    const filaments = paint ? paint.palette.map(({ colorHex }) => ({ ...presets.filaments[0], filament_colour: [colorHex ?? ""] })) : presets.filaments;
    // The booth never prints or needs a purge tower. Orca's default tower sits outside this bed.
    const process = { ...presets.process, ...orcaOverrides(settings), ...(paint && { enable_prime_tower: "0" }) };
    const res = await conn.request("slice", {
      configs: { machine, process, filaments },
      objects: [{ name: "part.stl", mesh: { positions }, paint: paint && { filaments: paint.filaments } }],
      output: { toolpaths: false, toolpathExtras: false },
    }, { transfer: "auto", signal });
    return { text: new TextDecoder().decode(res.gcode), palette: paint?.palette };
  } finally {
    signal.removeEventListener("abort", stop);
    stop();
  }
}
