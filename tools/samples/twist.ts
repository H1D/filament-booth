/**
 * twist.ts: writes public/samples/twist.stl, the part "Try a sample" opens: a
 * six-lobed column that twists as it rises, 30 mm across and 40 mm tall, so the
 * layer lines catch the light on every face. Made here, so it carries no
 * licence but the app's own.
 *
 *   bun tools/samples/twist.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const N = 72;          // points around
const K = 40;          // rings up
const H = 40;          // mm tall
const R = 15;          // mm, mean radius at the foot
const LOBES = 6;
const TWIST = Math.PI / 3;

type V = readonly [number, number, number];
const ring = (k: number): V[] => {
  const z = (k / K) * H;
  const t = k / K;
  const r0 = R * (1 - 0.18 * t + 0.1 * Math.sin(Math.PI * t));
  return Array.from({ length: N }, (_, i) => {
    const a = (i / N) * Math.PI * 2;
    const r = r0 * (1 + 0.1 * Math.cos(LOBES * a));
    const b = a + TWIST * t;
    return [r * Math.cos(b), r * Math.sin(b), z] as const;
  });
};

const tris: [V, V, V][] = [];
const rings = Array.from({ length: K + 1 }, (_, k) => ring(k));
for (let k = 0; k < K; k++) {
  for (let i = 0; i < N; i++) {
    const a = rings[k]![i]!, b = rings[k]![(i + 1) % N]!, c = rings[k + 1]![i]!, d = rings[k + 1]![(i + 1) % N]!;
    tris.push([a, b, d], [a, d, c]);
  }
}
const bottom: V = [0, 0, 0], top: V = [0, 0, H];
for (let i = 0; i < N; i++) {
  tris.push([bottom, rings[0]![(i + 1) % N]!, rings[0]![i]!]);
  tris.push([top, rings[K]![i]!, rings[K]![(i + 1) % N]!]);
}

const buf = Buffer.alloc(84 + tris.length * 50);
buf.write("Filament Booth sample: twisted column", 0, "ascii");
buf.writeUInt32LE(tris.length, 80);
let o = 84;
for (const [a, b, c] of tris) {
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
  const l = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
  for (const x of [n[0]! / l, n[1]! / l, n[2]! / l, ...a, ...b, ...c]) { buf.writeFloatLE(x, o); o += 4; }
  o += 2;
}
const out = join(import.meta.dirname, "../../public/samples/twist.stl");
writeFileSync(out, buf);
console.log(`${tris.length} triangles, ${buf.length} bytes, ${out}`);
