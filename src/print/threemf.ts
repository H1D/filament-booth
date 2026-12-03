/**
 * A 3MF is a zip. A sliced one (Bambu / Orca `.gcode.3mf`) holds one `.gcode`
 * per plate; a project or model one holds the meshes, which the booth slices
 * like an STL.
 */
import { stlOfSoup } from "./stl";

export interface UnzippedGcode {
  text: string;
  /** Set when the file holds several plates, naming the one shown. */
  note: string | null;
}

interface ZipEntry { name: string; p: number }

/** The central directory's entries: name and offset of each. */
function zipEntries(buf: ArrayBuffer): ZipEntry[] {
  const dv = new DataView(buf);
  let e = buf.byteLength - 22; // end-of-central-directory record, whose comment must reach the end of the file
  while (e >= 0 && !(dv.getUint32(e, true) === 0x06054b50 && e + 22 + dv.getUint16(e + 20, true) === buf.byteLength)) e--;
  if (e < 0) throw new Error("not a zip / .3mf file");
  if (dv.getUint32(e + 16, true) === 0xffffffff) throw new Error("zip64 .3mf is not supported");
  const entries: ZipEntry[] = [];
  for (let i = 0, p = dv.getUint32(e + 16, true); i < dv.getUint16(e + 10, true); i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error("corrupt .3mf (central directory)");
    const nlen = dv.getUint16(p + 28, true);
    entries.push({ name: new TextDecoder().decode(new Uint8Array(buf, p + 46, nlen)), p });
    p += 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
  }
  return entries;
}

async function entryText(buf: ArrayBuffer, { p }: ZipEntry): Promise<string> {
  const dv = new DataView(buf);
  const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true), lho = dv.getUint32(p + 42, true);
  if (size === 0xffffffff || dv.getUint32(lho, true) !== 0x04034b50) throw new Error("unsupported .3mf entry (zip64 or corrupt)");
  if (method !== 0 && method !== 8) throw new Error(`unsupported zip compression (method ${method})`);
  const raw = new Uint8Array(buf, lho + 30 + dv.getUint16(lho + 26, true) + dv.getUint16(lho + 28, true), size);
  return method === 0
    ? new TextDecoder().decode(raw)
    : new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).text();
}

const plates = (entries: ZipEntry[]): ZipEntry[] => entries.filter((e) => /\.gcode$/i.test(e.name));

/** The 3MF holds sliced plates, not only meshes. */
export const hasGcode = (buf: ArrayBuffer): boolean => plates(zipEntries(buf)).length > 0;

export async function gcodeFrom3mf(buf: ArrayBuffer): Promise<UnzippedGcode> {
  const found = plates(zipEntries(buf));
  if (!found.length) throw new Error("no .gcode inside this .3mf (export it from the slicer as a sliced plate file)");
  found.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const text = await entryText(buf, found[0]);
  return { text, note: found.length > 1 ? `showing ${found[0].name.split("/").pop()}, 1 of ${found.length} plates` : null };
}

/** Millimetres per 3MF model unit. */
const UNITS: Readonly<Record<string, number>> = { micron: 1e-3, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };

const attrsOf = (s: string): Map<string, string> => new Map([...s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1], m[2]]));

/** A 3MF transform "m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32" maps a row vector p to p M. Its translation is kept in mm. */
type Affine = readonly number[];
const IDENTITY: Affine = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];
const affineOf = (s: string | undefined, unit: number): Affine => {
  const m = s?.trim().split(/\s+/).map(Number);
  return m?.length === 12 && m.every(Number.isFinite) ? m.map((v, k) => (k >= 9 ? v * unit : v)) : IDENTITY;
};
/** A mirroring transform turns the triangles' winding over. */
const mirrors = (m: Affine): boolean =>
  m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]) < 0;
/** a then b. */
const then = (a: Affine, b: Affine): Affine => [
  a[0] * b[0] + a[1] * b[3] + a[2] * b[6], a[0] * b[1] + a[1] * b[4] + a[2] * b[7], a[0] * b[2] + a[1] * b[5] + a[2] * b[8],
  a[3] * b[0] + a[4] * b[3] + a[5] * b[6], a[3] * b[1] + a[4] * b[4] + a[5] * b[7], a[3] * b[2] + a[4] * b[5] + a[5] * b[8],
  a[6] * b[0] + a[7] * b[3] + a[8] * b[6], a[6] * b[1] + a[7] * b[4] + a[8] * b[7], a[6] * b[2] + a[7] * b[5] + a[8] * b[8],
  a[9] * b[0] + a[10] * b[3] + a[11] * b[6] + b[9], a[9] * b[1] + a[10] * b[4] + a[11] * b[7] + b[10], a[9] * b[2] + a[10] * b[5] + a[11] * b[8] + b[11],
];

interface ModelObject { vertices: number[]; triangles: number[]; components: { id: string; path: string | undefined; m: Affine }[] }
interface ModelPart { unit: number; objects: Map<string, ModelObject>; items: { id: string; path: string | undefined; m: Affine }[] }

function modelPart(xml: string): ModelPart {
  const unit = UNITS[attrsOf(xml.match(/<(?:\w+:)?model\b([^>]*)>/)?.[1] ?? "").get("unit") ?? "millimeter"] ?? 1;
  const objects = new Map<string, ModelObject>();
  for (const [, head, body] of xml.matchAll(/<(?:\w+:)?object\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?object>/g)) {
    const a = attrsOf(head), type = a.get("type") ?? "model";
    if (type !== "model") continue;
    const vertices: number[] = [], triangles: number[] = [];
    for (const [, v] of body.matchAll(/<(?:\w+:)?vertex\b([^>]*)>/g)) {
      const va = attrsOf(v);
      vertices.push(Number(va.get("x")), Number(va.get("y")), Number(va.get("z")));
    }
    for (const [, t] of body.matchAll(/<(?:\w+:)?triangle\b([^>]*)>/g)) {
      const ta = attrsOf(t);
      triangles.push(Number(ta.get("v1")), Number(ta.get("v2")), Number(ta.get("v3")));
    }
    const components = [...body.matchAll(/<(?:\w+:)?component\b([^>]*)>/g)].map(([, c]) => {
      const ca = attrsOf(c);
      return { id: ca.get("objectid") ?? "", path: ca.get("p:path"), m: affineOf(ca.get("transform"), unit) };
    });
    objects.set(a.get("id") ?? "", { vertices, triangles, components });
  }
  const items = [...xml.matchAll(/<(?:\w+:)?item\b([^>]*)>/g)].map(([, s]) => attrsOf(s))
    .filter((a) => a.get("printable") !== "0")
    .map((a) => ({ id: a.get("objectid") ?? "", path: a.get("p:path"), m: affineOf(a.get("transform"), unit) }));
  return { unit, objects, items };
}

/** The printable meshes of a model 3MF, placed by its build, as binary STL. */
export async function stlFrom3mf(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const entries = zipEntries(buf), byName = new Map(entries.map((e) => [e.name.replace(/^\//, "").toLowerCase(), e]));
  const rels = byName.get("_rels/.rels");
  const root = (rels && (await entryText(buf, rels)).match(/Target="\/?([^"]+)"[^>]*Type="[^"]*\/3dmodel"|Type="[^"]*\/3dmodel"[^>]*Target="\/?([^"]+)"/)?.slice(1).find(Boolean))
    ?? "3D/3dmodel.model";
  const parts = new Map<string, ModelPart>();
  const part = async (path: string): Promise<ModelPart> => {
    const key = path.replace(/^\//, "").toLowerCase();
    let got = parts.get(key);
    if (!got) {
      const entry = byName.get(key);
      if (!entry) throw new Error(`this .3mf names ${path}, which it does not hold`);
      got = modelPart(await entryText(buf, entry));
      parts.set(key, got);
    }
    return got;
  };
  const soup: number[] = [];
  const add = async (path: string, id: string, m: Affine, depth: number): Promise<void> => {
    if (depth > 16) throw new Error("this .3mf nests its components too deep");
    const { unit, objects } = await part(path), o = objects.get(id);
    if (!o) return;
    const t = o.triangles, v = o.vertices, order = mirrors(m) ? [0, 2, 1] : [0, 1, 2];
    for (let k = 0; k + 2 < t.length; k += 3) {
      for (const c of order) {
        const i = 3 * t[k + c], x = v[i] * unit, y = v[i + 1] * unit, z = v[i + 2] * unit;
        soup.push(x * m[0] + y * m[3] + z * m[6] + m[9], x * m[1] + y * m[4] + z * m[7] + m[10], x * m[2] + y * m[5] + z * m[8] + m[11]);
      }
    }
    for (const c of o.components) await add(c.path ?? path, c.id, then(c.m, m), depth + 1);
  };
  if (!byName.has(root.toLowerCase())) throw new Error("no .gcode or 3D model inside this .3mf");
  const model = await part(root);
  for (const item of model.items) await add(item.path ?? root, item.id, item.m, 0);
  if (!soup.length || soup.some((n) => !Number.isFinite(n))) throw new Error("no printable mesh found in this .3mf");
  return stlOfSoup(Float32Array.from(soup));
}

/** A zip starts with "PK". */
export const isZip = (buf: ArrayBuffer): boolean => {
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  return head[0] === 0x50 && head[1] === 0x4b;
};
