/** STL bytes to the triangle soup the slicer engine takes. */

/** The engine takes binary STL: an ASCII one is rewritten. */
export function binaryStl(buf: ArrayBuffer): ArrayBuffer {
  if (buf.byteLength >= 84 && buf.byteLength === 84 + 50 * new DataView(buf).getUint32(80, true)) return buf; // binary (its header may say 'solid' too)
  const v = [...new TextDecoder().decode(buf).matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)].flatMap((m) => [+m[1], +m[2], +m[3]]);
  if (v.length < 9) throw new Error("no triangles found in this STL");
  return stlOfSoup(Float32Array.from(v.slice(0, v.length - (v.length % 9))));
}

/** Nine floats per triangle to binary STL. Normals are left 0: the engine recomputes them. */
export function stlOfSoup(soup: Float32Array): ArrayBuffer {
  const n = Math.floor(soup.length / 9), out = new DataView(new ArrayBuffer(84 + 50 * n));
  out.setUint32(80, n, true);
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 9; k++) out.setFloat32(84 + 50 * t + 12 + 4 * k, soup[9 * t + k], true);
  }
  return out.buffer;
}

/** Wavefront OBJ (millimetres, as printing sites share them) to binary STL. Polygons are split into fans. */
export function stlFromObj(text: string): ArrayBuffer {
  const v: number[] = [], soup: number[] = [];
  for (const line of text.split("\n")) {
    const t = line.replace(/#.*/, "").trim().split(/\s+/);
    if (t[0] === "v") v.push(+t[1], +t[2], +t[3]);
    else if (t[0] === "f") {
      const idx = t.slice(1).map((s) => { const i = parseInt(s, 10); return i < 0 ? v.length / 3 + i : i - 1; });
      for (let k = 1; k + 1 < idx.length; k++) for (const i of [idx[0], idx[k], idx[k + 1]]) soup.push(v[3 * i], v[3 * i + 1], v[3 * i + 2]);
    }
  }
  if (!soup.length) throw new Error("no faces found in this OBJ");
  if (soup.some((n) => !Number.isFinite(n))) throw new Error("this OBJ names vertices it does not hold");
  return stlOfSoup(Float32Array.from(soup));
}

/** Nine floats per triangle, as in an STL. */
export function triangleSoup(stl: ArrayBuffer): Float32Array {
  const bin = binaryStl(stl), dv = new DataView(bin), n = dv.getUint32(80, true);
  const out = new Float32Array(n * 9);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
  }
  return out;
}
