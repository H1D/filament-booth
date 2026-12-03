/**
 * PrusaSlicer's binary G-code (`.bgcode`, for the MK4, MINI, XL and CORE One)
 * back to text, as libbgcode's converter writes it: the G-code blocks in
 * order, then the metadata as `; key = value` lines, which readHeader reads.
 * Blocks are stored plain, deflated, or heatshrunk; G-code blocks may also be
 * MeatPacked. Both decoders are ports of libbgcode's (AGPL-3.0).
 */

const MAGIC = 0x45444347; // "GCDE"
/** Block types; 0 file, 2 slicer, 3 printer and 4 print metadata are `key=value` lines. */
const GCODE_BLOCK = 1, LAST_METADATA_BLOCK = 4, THUMBNAIL_BLOCK = 5;

export const isBgcode = (buf: ArrayBuffer): boolean => buf.byteLength >= 10 && new DataView(buf).getUint32(0, true) === MAGIC;

export async function gcodeFromBgcode(buf: ArrayBuffer): Promise<string> {
  if (!isBgcode(buf)) throw new Error("not a binary G-code file");
  const dv = new DataView(buf), crc = dv.getUint16(8, true) === 1 ? 4 : 0;
  const gcode: string[] = [], meta: string[] = [];
  for (let p = 10; p < buf.byteLength;) {
    const truncated = new Error("corrupt binary G-code (truncated block)");
    if (p + 8 > buf.byteLength) throw truncated;
    const type = dv.getUint16(p, true), compression = dv.getUint16(p + 2, true), size = dv.getUint32(p + 4, true);
    if (compression !== 0 && p + 12 > buf.byteLength) throw truncated;
    const stored = compression === 0 ? size : dv.getUint32(p + 8, true);
    const head = p + (compression === 0 ? 8 : 12), params = type === THUMBNAIL_BLOCK ? 6 : 2;
    if (head + params + stored + crc > buf.byteLength) throw truncated;
    const data = new Uint8Array(buf, head + params, stored);
    if (type !== THUMBNAIL_BLOCK) {
      const encoding = dv.getUint16(head, true);
      const raw = await inflate(data, compression, size);
      if (type === GCODE_BLOCK) gcode.push(encoding === 0 ? new TextDecoder().decode(raw) : unMeatPack(raw));
      else if (type <= LAST_METADATA_BLOCK) {
        if (encoding !== 0) throw new Error("binary G-code metadata in JSON is not supported");
        for (const line of new TextDecoder().decode(raw).split("\n")) {
          const eq = line.indexOf("=");
          if (eq > 0) meta.push(`; ${line.slice(0, eq)} = ${line.slice(eq + 1)}`);
        }
      }
    }
    p = head + params + stored + crc;
  }
  return `${gcode.join("")}\n${meta.join("\n")}\n`;
}

async function inflate(data: Uint8Array<ArrayBuffer>, compression: number, size: number): Promise<Uint8Array> {
  switch (compression) {
    case 0: return data;
    case 1: return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate"))).arrayBuffer());
    case 2: return unHeatshrink(data, 11, 4, size);
    case 3: return unHeatshrink(data, 12, 4, size);
    default: throw new Error(`unsupported binary G-code compression (${compression})`);
  }
}

/** Heatshrink LZSS: a 1 bit tag, then a literal byte, or a back reference of `window` index bits and `lookahead` count bits, MSB first. */
export function unHeatshrink(src: Uint8Array, window: number, lookahead: number, size: number): Uint8Array {
  const out = new Uint8Array(size);
  let o = 0, bit = 0;
  const total = src.length * 8;
  const read = (n: number): number => {
    let v = 0;
    for (let k = 0; k < n; k++, bit++) v = (v << 1) | ((src[bit >> 3] >> (7 - (bit & 7))) & 1);
    return v;
  };
  while (o < size && bit < total) {
    if (read(1)) {
      if (bit + 8 > total) break;
      out[o++] = read(8);
    } else {
      if (bit + window + lookahead > total) break;
      const back = read(window) + 1, count = read(lookahead) + 1;
      if (back > o) throw new Error("corrupt binary G-code (heatshrink)");
      for (let k = 0; k < count && o < size; k++, o++) out[o] = out[o - back];
    }
  }
  if (o !== size) throw new Error("corrupt binary G-code (heatshrink)");
  return out;
}

const PACKED = Array.from("0123456789. \nGX", (c) => c.charCodeAt(0));
const SIGNAL = 0xff, ENABLE = 251, DISABLE = 250, RESET = 249, NO_SPACES = 247, SPACES = 246;
const NL = 10, SPACE = 32, G = 71, E = 69;
/** Letters before which the encoder dropped the space in a G line. */
const PARAMETERS = new Set(Array.from("XYZEFIJRSGPWHCA", (c) => c.charCodeAt(0)));

/** MeatPack: two 4-bit codes a byte for the common characters, 0b1111 for "a full byte follows". */
export function unMeatPack(src: Uint8Array): string {
  let packing = false, noSpaces = false, cmdActive = false, cmdCount = 0, fullQueue = 0, held = 0;
  let out = new Uint8Array(src.length * 2 + 16), n = 0, addSpace = false, last = -1;
  const push = (c: number): void => {
    if (n === out.length) { const grown = new Uint8Array(out.length * 2); grown.set(out); out = grown; }
    out[n++] = c;
    last = c;
  };
  const emit = (c: number): void => {
    const newLine = c === G && (last === -1 || last === NL);
    if (newLine) addSpace = true;
    else if (c === NL || c === SPACE) addSpace = false;
    if (!newLine && addSpace && PARAMETERS.has(c)) push(SPACE);
    if (c !== NL || last !== NL) push(c); // blank lines dropped, as libbgcode does
  };
  const code = (k: number): number => (k === 0b1011 && noSpaces ? E : PACKED[k]);
  const rx = (b: number): void => {
    if (!packing) { emit(b); return; }
    if (fullQueue > 0) {
      emit(b);
      if (held) { emit(held); held = 0; }
      fullQueue--;
      return;
    }
    const lo = b & 0xf, hi = b >> 4;
    if (lo === 0xf) {
      fullQueue++;
      if (hi === 0xf) fullQueue++;
      else held = code(hi);
    } else {
      const first = code(lo);
      emit(first);
      if (first !== NL) {
        if (hi === 0xf) fullQueue++;
        else emit(code(hi));
      }
    }
  };
  for (const b of src) {
    if (b === SIGNAL) {
      if (cmdCount > 0) { cmdActive = true; cmdCount = 0; } else cmdCount++;
    } else if (cmdActive) {
      if (b === ENABLE) packing = true;
      else if (b === DISABLE || b === RESET) packing = false;
      else if (b === NO_SPACES) noSpaces = true;
      else if (b === SPACES) noSpaces = false;
      cmdActive = false;
    } else {
      if (cmdCount > 0) { rx(SIGNAL); cmdCount = 0; }
      rx(b);
    }
  }
  return new TextDecoder().decode(out.subarray(0, n));
}
