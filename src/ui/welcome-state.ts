/**
 * welcome-state.ts: whether this device has seen the welcome splash. One key in
 * localStorage, written when the splash closes, so it shows once per device.
 * `?welcome` in the URL shows it again (for design work and screenshots).
 * Automated browsers skip it so the drivers in tools/ are not blocked by a modal.
 */

export const WELCOME_KEY = "booth.welcomed";

type ReadStorage = Pick<Storage, "getItem">;
type WriteStorage = Pick<Storage, "setItem">;

export interface WelcomeContext {
  readonly storage: ReadStorage | null;
  readonly search: string;
  /** `navigator.webdriver`: true under Playwright and other automation. */
  readonly automated: boolean;
}

export function shouldWelcome({ storage, search, automated }: WelcomeContext): boolean {
  if (new URLSearchParams(search).has("welcome")) return true;
  if (automated) return false;
  try {
    return storage?.getItem(WELCOME_KEY) === null;
  } catch {
    // Storage that throws (blocked site data) cannot remember a dismissal, so the splash would come back on every visit.
    return false;
  }
}

export function markWelcomed(storage: WriteStorage | null): void {
  try {
    storage?.setItem(WELCOME_KEY, "1");
  } catch {
    // Nothing to remember it in. The splash already closed.
  }
}
