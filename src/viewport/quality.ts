/**
 * Only moving frames adapt. Aim for 24 fps with headroom to spare. Below
 * 15 fps, cut both pixels and triangles promptly, then drop the normal and
 * velocity prepass, AO and temporal AA if the lite mesh is still too slow.
 */

/** [render scale, AO scale]: each step is about 0.7x the frame. */
export const LEVELS: readonly (readonly [number, number])[] = [
  [1, 1], [1, 0.5], [0.85, 0.5], [0.7, 0.5], [0.6, 0.5], [0.5, 0.5], [0.42, 0.5], [0.35, 0.5], [0.3, 0.5],
];
/** ms. Calibration knob: step down under 24 fps, back up over 48 (no step costs 2x: no ping-pong). */
export const BUDGET_MS = 1000 / 24;
const FLOOR_MS = 1000 / 15;
const WINDOW = 30;
const STEP = 0.7;
const SLOW_START_LEVEL = 5;

/** Phones, tablets and integrated or mobile GPUs other than Apple's start at half scale on the lite mesh. */
export function looksSlow(gpuName: string, coarsePointer: boolean): boolean {
  return coarsePointer || /intel|\barm\b|qualcomm|adreno|mali|powervr|swiftshader|llvmpipe|basic render/i.test(gpuName);
}

export interface QualitySetting {
  readonly renderScale: number;
  /** Zero skips the entire prepass and renders the scene once. */
  readonly aoScale: number;
  readonly lite: boolean;
}

export class QualityState {
  level: number;
  /** The lite mesh is used only while moving. */
  lite: boolean;
  #times: number[] = [];
  #fast = false;
  readonly #slowDevice: boolean;

  constructor(slowDevice: boolean) {
    this.#slowDevice = slowDevice;
    this.lite = slowDevice;
    this.level = slowDevice ? SLOW_START_LEVEL : 0;
  }

  /** A big part can already cost two passes over millions of triangles
   * before the first measurements arrive. Start conservatively and let
   * the new part earn detail back on its own timings. */
  startPart(triangles: number): void {
    this.#times = [];
    this.#fast = false;
    this.lite = this.#slowDevice || triangles >= 8_000_000;
    this.level = this.lite ? SLOW_START_LEVEL : 0;
  }

  /** `dtMs`: wall time between two moving frames, the GPU's pace once it is the bottleneck. */
  adapt(dtMs: number): void {
    const times = [...this.#times.slice(-(WINDOW - 1)), dtMs];
    this.#times = times;
    const n = times.length;
    // GPU backpressure can alternate long and short frames. Catch two
    // misses in four, even after a fast stretch, but ignore one upload hitch.
    if (dtMs > FLOOR_MS && times.slice(-4, -1).some((t) => t > FLOOR_MS)) {
      if (this.lite) this.#fast = true;
      this.lite = true;
      this.level = Math.min(LEVELS.length - 1, Math.max(SLOW_START_LEVEL, this.level + 2));
      this.#times = [];
      return;
    }
    if (n < 4) return;
    // The mean without the slowest eighth: a hitch does not count.
    const k = n - Math.ceil(n / 8);
    const mean = times.toSorted((a, b) => a - b).slice(0, k).reduce((s, x) => s + x, 0) / k;
    const last = LEVELS.length - 1;
    if (mean > BUDGET_MS) {
      if (this.level === last) {
        if (this.lite) this.#fast = true;
        this.lite = true;
      }
      this.level = Math.min(last, this.level + Math.ceil(Math.log(mean / BUDGET_MS) / Math.log(1 / STEP)));
    } else if (n >= WINDOW && mean < BUDGET_MS / 2) {
      if (this.#fast) this.#fast = false;
      else if (this.level > 0) this.level--;
      else this.lite = this.#slowDevice;
    } else {
      return;
    }
    this.#times = [];
  }

  setting(moving: boolean): QualitySetting {
    const [renderScale, aoScale] = LEVELS[moving ? this.level : 0];
    return { renderScale, aoScale: moving && this.#fast ? 0 : aoScale, lite: moving && this.lite };
  }

  describe(): string {
    const [s, a] = LEVELS[this.level];
    return [`level ${this.level}`, s < 1 ? `${Math.round(s * 100)}% res` : "", this.#fast ? "single pass" : a < 1 ? "AO 1/2" : "", this.lite ? "lite mesh" : ""]
      .filter(Boolean).join(", ");
  }
}
