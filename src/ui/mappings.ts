/**
 * mappings.ts: how a value maps onto a range input, and how far a typed value
 * may go. Pure, so it is tested without a DOM.
 */
import type { Bounds } from "../document";

/**
 * How a value maps onto the range input, and how far a typed value may go.
 * A slider spans the useful range. The typed field accepts the whole valid
 * range, so a value past the slider's end pins the thumb and still counts.
 */
export interface Mapping {
  readonly range: { readonly min: number; readonly max: number; readonly step: number };
  readonly toRange: (value: number) => number;
  readonly fromRange: (position: number) => number;
  /** What a typed value is clamped to. */
  readonly limits: { readonly min: number; readonly max: number };
  /** The value one arrow press in the number field moves to. */
  readonly nudge: (value: number, direction: 1 | -1, big: boolean) => number;
  /** Decimals to show. */
  readonly digits: number;
  readonly int: boolean;
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const decimalsOf = (step: number): number => (step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) - 1e-9)));

function sliderSpan(b: Bounds): { min: number; max: number; step: number } {
  const step = b.step ?? 1;
  const min = b.slider?.min ?? b.min ?? (b.gt !== undefined ? b.gt + step : Number.NaN);
  const max = b.slider?.max ?? b.max ?? Number.NaN;
  if (!Number.isFinite(min) || !Number.isFinite(max)) throw new Error("a slider needs a finite range in BOUNDS");
  return { min, max, step };
}

function typedLimits(b: Bounds, step: number): { min: number; max: number } {
  return { min: b.min ?? (b.gt !== undefined ? b.gt + step : -Infinity), max: b.max ?? Infinity };
}

/** Evenly spaced between the slider's ends, as the browser spaces a range input. */
export function linear(b: Bounds): Mapping {
  const span = sliderSpan(b);
  const limits = typedLimits(b, span.step);
  return {
    range: span,
    toRange: (v) => clamp(v, span.min, span.max),
    fromRange: (p) => p,
    limits,
    nudge: (v, dir, big) => clamp(v + dir * span.step * (big ? 10 : 1), limits.min, limits.max),
    digits: decimalsOf(span.step),
    int: b.int === true,
  };
}

const LOG_POSITIONS = 1000;

/** Equal distance per doubling, for values like samples where each step up matters less. */
export function logarithmic(b: Bounds): Mapping {
  const span = sliderSpan(b);
  const limits = typedLimits(b, span.step);
  const ratio = Math.log(span.max / span.min);
  return {
    range: { min: 0, max: LOG_POSITIONS, step: 1 },
    toRange: (v) => Math.round(clamp(Math.log(Math.max(v, span.min) / span.min) / ratio, 0, 1) * LOG_POSITIONS),
    fromRange: (p) => {
      const v = span.min * Math.exp((p / LOG_POSITIONS) * ratio);
      return b.int === true ? Math.round(v) : v;
    },
    limits,
    // A step is a share of the value, as the slider spaces them: about 12 percent, or a doubling with Shift.
    // A whole-number value always moves by at least one, so 32 goes to 36 and back, never stays put.
    nudge: (v, dir, big) => {
      const factor = big ? 2 : 1.12;
      const raw = dir > 0 ? v * factor : v / factor;
      const next = b.int === true ? (dir > 0 ? Math.max(Math.round(raw), v + 1) : Math.min(Math.round(raw), v - 1)) : raw;
      return clamp(next, limits.min, limits.max);
    },
    digits: decimalsOf(span.step),
    int: b.int === true,
  };
}

/** A fixed ladder of values, like the f-stop scale. The thumb snaps to the nearest rung. */
export function ladder(rungs: readonly number[], b: Bounds): Mapping {
  const last = rungs.length - 1;
  const nearest = (v: number): number => {
    let best = 0;
    for (let i = 1; i <= last; i++) if (Math.abs(Math.log(rungs[i] / v)) < Math.abs(Math.log(rungs[best] / v))) best = i;
    return best;
  };
  return {
    range: { min: 0, max: last, step: 1 },
    toRange: (v) => nearest(v),
    fromRange: (p) => rungs[clamp(Math.round(p), 0, last)],
    limits: typedLimits(b, 0.1),
    nudge: (v, dir) => rungs[clamp(nearest(v) + dir, 0, last)],
    digits: 1,
    int: false,
  };
}


const NUMBER_JUNK = /[^0-9eE+\-.,]/g;

/** Commas that group thousands, as English writes 1,600 or 12,000.5. A leading 0 makes it a decimal comma: 0,005. */
const THOUSANDS = /^[+-]?[1-9]\d{0,2}(,\d{3})+(\.\d+)?$/;
/** Dots that group thousands, as much of Europe writes 1.600: read so only where a whole number is wanted. */
const THOUSANDS_DOT = /^[+-]?[1-9]\d{0,2}(\.\d{3})+$/;

/** The words a field's unit may be typed as, lower case. A unit the field does not use is not a number. */
const UNIT_WORDS: Readonly<Record<string, readonly string[]>> = {
  px: ["px", "pixel", "pixels"],
  W: ["w", "watt", "watts"],
  mm: ["mm"],
  m: ["m", "metre", "metres", "meter", "meters"],
  "°": ["°", "deg", "degree", "degrees"],
  s: ["s", "sec", "secs", "second", "seconds"],
  K: ["k", "kelvin"],
  x: ["x", "×"],
};

/**
 * What a typed value says, or NaN when it is not a number for this field. A
 * number may carry the field's prefix ("f/8") and its unit in any usual
 * spelling ("25 W", "1600 pixels", "45°"); any other letters ("12abc34",
 * "100cm", "50%") make it not a number, never a misread. A comma that groups
 * thousands ("1,600") is dropped, any other comma is a decimal point ("0,5"),
 * and in a whole-number field "1.600" is sixteen hundred.
 */
export function parseTyped(text: string, field: { readonly prefix?: string; readonly unit?: string; readonly int?: boolean } = {}): number {
  let t = text.trim();
  // The prefix as photographers write it: "f/8", "f8" and "f 8" all mean f/8.
  if (field.prefix !== undefined) {
    const letters = field.prefix.replace(/[^a-z]/gi, "");
    const written = new RegExp(`^${letters}\\s*/?\\s*`, "i");
    if (letters !== "" && written.test(t)) t = t.replace(written, "");
  }
  // In a whole-number field, spaces may group thousands: "1 600".
  if (field.int === true) t = t.replace(/^([+-]?\d{1,3})((?:[ \u00a0\u202f]\d{3})+)(?!\d)/, (_m, head: string, rest: string) => head + rest.replace(/\D/g, ""));
  const m = /^([+-]?[\d.,]+(?:[eE][+-]?\d+)?)\s*(.*)$/.exec(t);
  if (m === null) return Number.NaN;
  const word = m[2]!.trim().toLowerCase();
  if (word !== "" && !(field.unit !== undefined && (UNIT_WORDS[field.unit] ?? [field.unit.toLowerCase()]).includes(word))) return Number.NaN;
  const stripped = m[1]!.replace(NUMBER_JUNK, "");
  const cleaned = THOUSANDS.test(stripped) ? stripped.replaceAll(",", "")
    : field.int === true && THOUSANDS_DOT.test(stripped) ? stripped.replaceAll(".", "")
      : stripped.replace(",", ".");
  return /\d/.test(cleaned) ? Number(cleaned) : Number.NaN;
}

export function formatValue(value: number, digits: number): string {
  const text = value.toFixed(digits);
  return digits > 0 ? text.replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : text;
}

