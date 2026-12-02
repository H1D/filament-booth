/** The sample part "Try a sample part" opens, made by tools/samples/twist.ts. */
export const SAMPLE = { url: `${import.meta.env.BASE_URL}samples/twist.stl`, name: "twist.stl" } as const;

/** One press of a turn button. 45 degrees gives the front, three-quarter and side views a product listing wants. */
export const TURN_STEP = 45;

/** Turns the part by a step, keeping the angle within a half turn either way. */
export function turnedBy(degrees: number, step: number): number {
  return ((((degrees + step + 180) % 360) + 360) % 360) - 180;
}

/** Whether the person last used a pointer or the keyboard, for deciding where focus may move on its own. */
let input: "pointer" | "keyboard" = "pointer";
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", () => { input = "pointer"; }, true);
  window.addEventListener("keydown", () => { input = "keyboard"; }, true);
}
export const lastInput = (): "pointer" | "keyboard" => input;

/** A touch screen, where people tap rather than click. */
export const coarse = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
