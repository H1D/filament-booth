/**
 * usability.ts: how easy the booth is to understand and operate, as one number out of 10
 * and the measurements behind it.
 *
 *   bun tools/ui/usability.ts [label]
 *
 * Drives dev/panels.html (the real shell and panels over fakes) in headless Chromium at a
 * desktop (1440x900, mouse) and a phone (390x844, touch) viewport. Two halves:
 *
 * TASKS (50 percent: desktop 35, phone 15). Twenty things a seller photographing a print
 * wants to do, each with a goal in plain words, the words a person would scan for, a
 * success check on the Booth document (never on the DOM), and a scripted path through the
 * UI. A path may only use what a person sees: a role and its accessible name, a visible
 * text, or a section heading. Every step is executed for real and costed with the
 * Keystroke-Level Model (Card, Moran and Newell):
 *
 *   M  1.2 s     deciding on a step
 *   Hick         0.15 s * log2(n + 1), n = interactive controls visible at that moment
 *   Fitts        0.1 + 0.15 * log2(D / W + 1) s from the last pointer position (W = smaller side)
 *   B  0.2 s     a click or tap
 *   K  0.28 s    a key, per character typed
 *   H  0.4 s     moving the hand between keyboard and pointer
 *   scroll 0.9 s per 75 percent of a screen the target was out of view
 *   no scent +3 s when a step's visible words share nothing with the goal's words (a guess)
 *   recall +4 s  when a step needs a value the person has to remember
 *   small touch target +0.5 s on the phone when the target is under 32 px
 *   file pick 3 s in the system file dialog
 *
 * A task scores floor / measured, where the floor is the same model with every essential
 * operation on a big target in view, with scent, and 8 visible controls. A failed task
 * scores 0.
 *
 * CHECKS (50 percent, equal weights). Each is 0 to 1:
 *   axe            axe-core on the loaded app with every section and fold open
 *   targets        share of controls at least 24 px (desktop) and 40 px (phone) on the smaller side
 *   hover-only     share of hints readable without a mouse hover (title attributes are hover-only)
 *   jargon         share of controls named with a term of art that explain it without hover
 *   undo           Ctrl+Z walks back three edits, Ctrl+Shift+Z redoes one, an Undo control is visible
 *   destructive    removing a light or a scene can be taken back (confirm or undo)
 *   keyboard       Tab presses from the top to PHOTO, and a visible focus ring on sampled controls
 *   first-run      with nothing open: a call to open a file in view, words on what to do, a sample to try
 *   phone-layout   no sideways scroll, PHOTO and the preview in view, no clipped text
 *   load           controls on show in the rail after a part opens (20 or fewer is full marks, 60 is none)
 *   preview-help   visible words on the preview saying how to turn and zoom the view
 *   names          share of visible controls whose accessible name is unique
 *
 * The task list, the cost model, the floors and the checks were written before any UI change.
 * Since then only paths (which follow the UI) and these measurement bugs have changed, and the
 * baseline was scored again after each fix:
 *   - scent read nothing from a visually hidden switch operated through its label; it now
 *     reads the input's own accessible name.
 *   - the focus-ring check missed a ring drawn on the control's wrapper (a number field's box).
 *   - the clipped-text check counted visually hidden text (1 px boxes for screen readers).
 *
 * VERSION 2 (after the round 1 council, before any round 2 change; round 1 was scored again with it):
 *   - six more checks on what the judges found the first twelve blind to: overwrite (a look or
 *     material choice that silently throws edits away), input-feedback (a refused or clamped value
 *     says so), recovery (a bad file keeps the way back in), photo-card (on the phone, Save, Cancel
 *     and Close in view and working without scrolling), narrow-bar (the top bar whole at 360 px),
 *     live-regions (no live region repeats the viewport's frame rate, and the photo's progress is
 *     announced) and keyboard-view (the preview takes focus and orbits with the arrow keys).
 *   - axe also runs with the dynamic UI up: a prop row, a toast, an error banner.
 *   - a phone has no shortcut keys (such a step fails), and typing on it costs 0.45 s a key.
 *   - the stand-in viewport now orbits like OrbitControls: dragging down raises the camera.
 *
 * VERSION 3 (after the round 2 council, before any round 3 change; round 2 was scored again with it):
 *   - fixed: the decision-time count and the target sizes skipped every chip and switch (a
 *     visually hidden input failed the visibility test before its label was looked at).
 *   - scent reads only words on screen; a control with none (an icon) is half a guess even when
 *     its hidden name fits.
 *   - six more checks: keyboard-flow (Save, Undo after a removal and a reopened photo within reach
 *     by Tab), label-in-name (WCAG 2.5.3), feedback-wide (the light power field, a thousands comma,
 *     an error that lasts as long as the bad text), overwrite-wide (gloss, a custom setup, a lens
 *     profile, a section Reset), phone-popups (the full-size photo and Reset everything at 360 px)
 *     and tab-order (Tab never jumps back up the rail).
 *
 * VERSION 4 (after the round 3 council, before any round 4 change; round 3 was scored again with it):
 *   - five more checks: keyboard-landing (Enter where focus lands after a keyboard photo saves it,
 *     Escape in a field keeps the photo card, focus after a toast's Undo, a confirmation takes
 *     focus), row-order (Tab goes left to right along a row), parsing (no false slider note on a
 *     log slider, "12abc34" refused, the swatch clears a refused hex), undo-keeps (a toast's Undo
 *     keeps an edit made since) and phone-cover (nothing unseen covers the status line).
 *
 * VERSION 5 (after the round 4 council, before any round 5 change; round 4 was scored again with it):
 *   - six more checks: slider-keys (every slider moves with the arrow keys), name-purity (no
 *     button carries a message or a dangling comma in its name), stale-draft (refused text goes
 *     when the value changes another way), safe-focus (focus after Undo is never on the button
 *     that did the damage; Escape from an idle field puts the photo card away), orbit-said (moving
 *     the view by keyboard is announced) and phone-width (no sideways scroll at 390, 360 and 320 px
 *     against the screen width; phone-layout's own test is fooled by the widened mobile viewport).
 *   - keyboard-landing accepts a modal dialog, as well as a popover, as a confirmation that took focus.
 *
 * VERSION 6 (after the round 5 council, before any round 6 change; round 5 was scored again with it):
 *   - fixed: load counted visually hidden controls (1 px skip links) as on show; overwrite-wide judged a
 *     reset's toast by its wording, so a toast with Undo that said "Put back" failed; it now also counts
 *     an Undo offered beside the change.
 *   - keyboard-landing gives full marks only when focus after Undo is on the light that came back.
 *   - four more checks: keyboard-reach (key presses from Take photo to the 50 mm lens and to the
 *     transparent background), escape-order (a message before the photo card; typing before the focus
 *     tool), clear-and-state (an emptied box loses its error; an off light's switch says Off) and
 *     card-edges (Save in reach at 1280x720; after a cancel, the earlier photo one click away).
 *   - (round 6) fixed: targets measured 1 px visually hidden skip links as targets; keyboard-reach
 *     opened any section whose name held "photo" on the way to the lens, not just the one it is in.
 *
 * VERSION 7 (after the round 6 council, before any round 7 change; round 6 was scored again with it):
 *   - fixed: undo looked for the transparent switch removed in round 6, so it undid two edits, not three;
 *     jargon counted an explanation hidden in a closed fold as read. "sweep" and "orbit" join the terms.
 *   - thirteen more checks on what the judges found: section-scope (a section's marker and Reset cover only
 *     what is in it), stale-choice (no picked chip or typed name outlives a look, a scene, an Undo; a scrim
 *     at 0 and back keeps its fade), state-names (no switch named with a state it is not in), live-ready
 *     (a message lands in a live region that was already there), escape-in-card (Escape closes what focus
 *     is in; a banner before the card), focus-home (focus stays on screen after a removal's message goes),
 *     phone-tap (a tap right after typing lands), tab-tax (Tab stops between the preview and the rail),
 *     estimate (the quality's time follows the photo's size), states-axe (axe with lights off and a custom
 *     backdrop), undo-says (Undo of a look names it), swatches (small, steady on hover, Custom unlike
 *     Transparent) and tray-live (a thumbnail never does nothing while another photo renders).
 *   - keyboard-reach arrows along a toolbar (one Tab stop, arrow keys inside) to the section's button, as a
 *     person does; before, only a row of separate Tab stops was followed. Where a jump puts focus is looked
 *     at before the next Tab (it may land on a control in the section, not on its header).
 *
 * VERSION 8 (after the round 7 council, before any round 8 change; round 7 was scored again with it):
 *   - fixed: controls inside a 1 px clipped wrapper (the skip toolbar's buttons) counted as on screen in
 *     the decision time, targets and load; escape-in-card looked for the wrong banner words and scored a
 *     missed setup as nothing to test; the preview read as wordless though its hint is on it.
 *   - fourteen more checks: peek-reset (a looked-at photo does not take over the next one; Back keeps
 *     focus), queue-prune (Render all survives a removed scene), camera-scope (zoom marks the camera; a lens
 *     chip keeps Distance at its default; Reset Photo settings after a shape leaves the camera unmarked),
 *     field-errors (an error stays with its scene and goes with a Reset), toast-mouse (a message after a
 *     click neither takes focus nor stays up), undo-wide (Undo of Reset everything is not a look switch),
 *     reapply-look (a changed look put back in one step), skip-escape, focus-touch (Tap words and a Cancel
 *     on the preview), switch-words (a switch's name carries the state word it shows), file-names, prop-clear
 *     (a new prop beside the part), back-to-photo (keys from deep in the rail to a photo) and look-words.
 *   - (round 8) fixed: the focus tool was read from any [data-focus-tool], which the stand-in canvas always
 *     carries ("false"), so escape-order and focus-touch saw it on; clear-and-state found its switch by a
 *     name that changes with the state it switches (now it holds the element).
 * Writes report.json, report.md and screenshots to tools/ui/out/usability/<label>/.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";
import { createServer, type ViteDevServer } from "vite";
import { CHROMIUM } from "./harness";

const args = process.argv.slice(2);
const onlyArg = args.find((a) => a.startsWith("--only="));
/** `--only=id,id` runs just those tasks and skips the checks, for quick iteration. The score is then partial. */
const ONLY = onlyArg === undefined ? null : new Set(onlyArg.slice(7).split(","));
const label = args.find((a) => !a.startsWith("--")) ?? "current";
/** `--checks` runs only the checks, for quick iteration. The score is then partial. */
const CHECKS_ONLY = args.includes("--checks");
const OUT = join(import.meta.dirname, "out", "usability", label);
mkdirSync(OUT, { recursive: true });

// ---- the cost model ------------------------------------------------------------

const KLM = {
  M: 1.2, B: 0.2, K: 0.28, H: 0.4, Ktouch: 0.45,
  fittsA: 0.1, fittsB: 0.15, hickB: 0.15,
  scroll: 0.9, noScent: 3, recall: 4, smallTouch: 0.5, filePick: 3,
} as const;
const FLOOR_VISIBLE = 8;

/** One essential operation on a big target in view: M + Hick(8) + Fitts(D = W) + B. */
const FLOOR_POINT = KLM.M + KLM.hickB * Math.log2(FLOOR_VISIBLE + 1) + KLM.fittsA + KLM.fittsB + KLM.B;
/** One essential keyboard shortcut: M + two keys. */
const FLOOR_SHORTCUT = KLM.M + 2 * KLM.K;

// ---- tasks ---------------------------------------------------------------------

/** What a person can see: a role and its accessible name, a visible text, a section heading. */
type Target =
  | { readonly role: Parameters<Page["getByRole"]>[0]; readonly name: string | RegExp; readonly exact?: boolean }
  | { readonly text: string | RegExp }
  | { readonly summary: string | RegExp }
  | { readonly label: string | RegExp };

type Step =
  | { readonly do: "click"; readonly by: Target }
  | { readonly do: "type"; readonly by: Target; readonly text: string; readonly enter?: boolean; readonly recall?: boolean }
  | { readonly do: "select"; readonly by: Target; readonly option: string }
  | { readonly do: "file"; readonly by: Target }
  | { readonly do: "keys"; readonly keys: string; readonly count: number }
  | { readonly do: "drag"; readonly by: Target; readonly dx: number; readonly dy: number }
  /** The system's time, not the person's: not costed. */
  | { readonly do: "wait"; readonly until: string; readonly ms?: number };

interface Essential { readonly points: number; readonly chars?: number; readonly shortcuts?: number; readonly files?: number }

interface Task {
  readonly id: string;
  readonly goal: string;
  /** The words a person scans for, lower case. A step whose visible words share none of them is a guess. */
  readonly words: readonly string[];
  readonly start: "empty" | "loaded";
  /** Run in the page before the task, as Booth calls. Not costed. */
  readonly setup?: string;
  /** A function body over `booth` (and `extra`) that returns true once the goal is met. */
  readonly done: string;
  readonly essential: Essential;
  /** The path on each viewport. A phone path may differ, for example when the rail is below the preview. */
  readonly path: readonly Step[];
  readonly phonePath?: readonly Step[];
}

const PICK_STL = "bracket.stl";
const TOP = `booth.doc.studio.lights.find((l) => l.id === "top")`;

/** The tasks. Written before any UI change; a path may change with the UI, a goal, its words, its check and its floor may not. */
export const TASKS: readonly Task[] = [
  {
    id: "open-file", goal: "Open the STL file bracket.stl from your computer.", start: "empty",
    words: ["open", "file", "choose", "upload", "stl", "import", "load", "drop", "browse", "add"],
    done: `return booth.print.status === "ready";`,
    essential: { points: 1, files: 1 },
    path: [{ do: "file", by: { role: "button", name: /^(Open file|Choose a file)$/ } }, { do: "wait", until: `return booth.print.status === "ready";` }],
  },
  {
    id: "photo-save", goal: "Take the photo and save it as a PNG.", start: "loaded",
    words: ["photo", "render", "take", "shoot", "capture", "save", "download", "png", "export", "picture"],
    done: `return extra.downloads.some((n) => n.endsWith(".png"));`,
    essential: { points: 2 },
    path: [
      { do: "click", by: { role: "button", name: "Take photo" } },
      { do: "wait", until: `return document.querySelector(".photo-card")?.textContent?.includes("Done") ?? false;`, ms: 15000 },
      { do: "click", by: { role: "button", name: "Save" } },
    ],
  },
  {
    id: "filament-colour", goal: "Make the filament red (#d32f2f).", start: "loaded",
    words: ["filament", "colour", "color", "material", "red", "hex", "plastic"],
    done: `return booth.doc.filament.recipe.colorHex === "#d32f2f";`,
    essential: { points: 1, chars: 7 },
    path: [{ do: "type", by: { role: "textbox", name: "Filament: Colour hex", exact: true }, text: "d32f2f", enter: true }],
  },
  {
    id: "material", goal: "Switch the material to PLA Matte.", start: "loaded",
    words: ["material", "filament", "pla", "matte", "preset", "type", "plastic"],
    done: `return booth.doc.filament.presetId === "pla-matte";`,
    essential: { points: 2 },
    path: [{ do: "select", by: { role: "combobox", name: "Filament: Material", exact: true }, option: "pla-matte" }],
  },
  {
    id: "look-dark", goal: "Use the Dark lighting look.", start: "loaded",
    words: ["look", "dark", "lighting", "light", "style", "mood", "preset"],
    done: `return booth.doc.lookBase === "dark";`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "radio", name: "Dark", exact: true } }],
  },
  {
    id: "portrait", goal: "Make the photo portrait, 4:5.", start: "loaded",
    words: ["portrait", "aspect", "ratio", "4:5", "frame", "shape", "crop", "orientation", "vertical"],
    done: `const a = booth.doc.output.aspect; return a.w * 5 === a.h * 4;`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "radio", name: "4:5", exact: true } }],
  },
  {
    id: "turntable", goal: "Turn the part 90 degrees so another side faces the camera.", start: "loaded",
    words: ["turn", "rotate", "spin", "turntable", "angle", "side", "pose", "orientation", "degrees"],
    done: `return booth.doc.pose.turntableDeg === 90;`,
    essential: { points: 1, chars: 3 },
    path: [
      { do: "click", by: { role: "button", name: "Turn right 45°" } },
      { do: "click", by: { role: "button", name: "Turn right 45°" } },
    ],
  },
  {
    id: "backdrop-white", goal: "Make the background white (#ffffff).", start: "loaded",
    words: ["background", "backdrop", "white", "colour", "color", "wall", "sweep", "world"],
    done: `return booth.doc.studio.backdrop.color.every((c) => c > 0.99);`,
    essential: { points: 1, chars: 7 },
    path: [{ do: "click", by: { role: "radio", name: "White", exact: true } }],
  },
  {
    id: "transparent", goal: "Make the photo's background transparent, for a cut-out.", start: "loaded",
    words: ["transparent", "background", "alpha", "cut", "cutout", "remove", "png"],
    done: `return booth.doc.output.transparentBackground === true;`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "radio", name: /^Transparent/ } }],
  },
  {
    id: "photo-size", goal: "Make the photo 3000 px on its long edge.", start: "loaded",
    words: ["size", "resolution", "px", "pixels", "long", "edge", "large", "big", "dimension", "width", "output"],
    done: `return booth.doc.output.longEdgePx === 3000;`,
    essential: { points: 1, chars: 5 },
    path: [{ do: "type", by: { role: "textbox", name: /^Long edge value/ }, text: "3000", enter: true }],
  },
  {
    id: "quality", goal: "Raise the photo's quality so it has less noise.", start: "loaded",
    words: ["quality", "noise", "noisy", "clean", "samples", "detail", "grain", "high", "best"],
    done: `return booth.doc.output.samples >= 64;`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "radio", name: "High", exact: true } }],
  },
  {
    id: "light-off", goal: "Switch off the top light.", start: "loaded",
    words: ["top", "light", "off", "switch", "lamp", "softbox", "on"],
    done: `return ${TOP}?.on === false;`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "switch", name: /^Top softbox(: On)?$/ } }],
  },
  {
    id: "light-brighter", goal: "Make the top light twice as bright (25 W).", start: "loaded",
    words: ["top", "light", "bright", "brighter", "brightness", "power", "watts", "w", "intensity", "softbox"],
    done: `return ${TOP}?.powerW === 25;`,
    essential: { points: 1, chars: 3 },
    path: [
      { do: "type", by: { role: "textbox", name: /^Top softbox: power in watts/ }, text: "25", enter: true },
    ],
  },
  {
    id: "lens", goal: "Use a 50 mm lens.", start: "loaded",
    words: ["lens", "mm", "focal", "zoom", "50", "camera"],
    done: `return booth.doc.camera.focalMm === 50;`,
    essential: { points: 1 },
    path: [
      { do: "click", by: { summary: "Camera" } },
      { do: "click", by: { role: "radio", name: /^50\b/ } },
    ],
  },
  {
    id: "add-scene", goal: "Make a second version of this setup to try another look on.", start: "loaded",
    words: ["scene", "version", "copy", "duplicate", "another", "variant", "new", "add", "setup"],
    done: `return booth.scenes.length === 2;`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "button", name: "Add scene" } }],
  },
  {
    id: "reset-lights", goal: "Put the lights back the way the look had them.", start: "loaded",
    setup: `booth.update((d) => { const t = d.studio.lights.find((l) => l.id === "top"); t.powerW = 40; t.azimuth = 70; });`,
    words: ["reset", "restore", "back", "default", "lights", "light", "undo", "revert"],
    done: `return extra.canon(booth.doc.studio.lights) === extra.lookLights;`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "button", name: /^Reset Lights/ } }],
  },
  {
    id: "undo-mistake", goal: "You just made the background black by mistake. Undo that last change.", start: "loaded",
    setup: `booth.update((d) => { d.studio.backdrop.color = [0.0331, 0.0997, 0.402]; }); booth.update((d) => { d.studio.backdrop.color = [0, 0, 0]; });`,
    words: ["undo", "back", "revert", "previous", "mistake", "restore"],
    done: `const c = booth.doc.studio.backdrop.color; return Math.abs(c[0] - 0.0331) < 0.01 && Math.abs(c[2] - 0.402) < 0.01;`,
    essential: { points: 0, shortcuts: 1 },
    path: [{ do: "keys", keys: "Control+z", count: 2 }],
    phonePath: [{ do: "click", by: { role: "button", name: "Undo", exact: true } }],
  },
  {
    id: "share", goal: "Get a link to share this setup.", start: "loaded",
    words: ["share", "link", "url", "copy", "send"],
    done: `return (extra.clipboard ?? "").includes("#");`,
    essential: { points: 1 },
    path: [{ do: "click", by: { role: "button", name: /^Copy link/ } }],
  },
  {
    id: "view-higher", goal: "Look at the part from higher up.", start: "loaded",
    words: ["camera", "angle", "view", "higher", "above", "orbit", "elevation", "top", "tilt"],
    done: `return booth.doc.camera.elevation >= extra.elevation0 + 15;`,
    essential: { points: 1 },
    path: [{ do: "drag", by: { role: "group", name: /^Preview/ }, dx: 0, dy: 120 }],
  },
  {
    id: "material-shine", goal: "Make the part look glossier.", start: "loaded",
    words: ["gloss", "glossy", "glossier", "shine", "shiny", "finish", "matte", "filament", "material", "reflective"],
    done: `return booth.doc.filament.gloss >= extra.gloss0 + 0.2;`,
    essential: { points: 1, chars: 3 },
    path: [{ do: "type", by: { role: "textbox", name: /^Filament: Gloss value/ }, text: "0.9", enter: true }],
  },
];

// ---- the browser ------------------------------------------------------------------

interface View { readonly name: "desktop" | "phone"; readonly width: number; readonly height: number; readonly touch: boolean }
const DESKTOP: View = { name: "desktop", width: 1440, height: 900, touch: false };
const PHONE: View = { name: "phone", width: 390, height: 844, touch: true };

const server: ViteDevServer = await createServer({ logLevel: "error", server: { port: 0, host: "127.0.0.1" } });
await server.listen();
const address = server.httpServer?.address();
if (address === null || address === undefined || typeof address === "string") throw new Error("no port");
const origin = `http://127.0.0.1:${address.port}`;
const browser: Browser = await chromium.launch({ executablePath: CHROMIUM, headless: true, args: ["--no-sandbox"] });
const axeSource = readFileSync(join(import.meta.dirname, "../../node_modules/axe-core/axe.min.js"), "utf8");

interface Tab { readonly page: Page; readonly context: BrowserContext; readonly downloads: string[] }

async function openTab(view: View): Promise<Tab> {
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height }, hasTouch: view.touch, isMobile: view.touch,
    deviceScaleFactor: 1, acceptDownloads: true,
  });
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
  const page = await context.newPage();
  const downloads: string[] = [];
  page.on("download", (d) => { downloads.push(d.suggestedFilename()); });
  page.on("pageerror", (e) => { console.error(`[${view.name}] page error:`, e.message); });
  await page.goto(`${origin}/dev/panels.html`);
  await page.evaluate(() => { localStorage.clear(); });
  await page.goto(`${origin}/dev/panels.html`);
  await page.waitForSelector(".app");
  return { page, context, downloads };
}

function stlBytes(): Buffer {
  const bytes = new Uint8Array(84 + 50);
  new DataView(bytes.buffer).setUint32(80, 1, true);
  return Buffer.from(bytes);
}

async function loadPart(page: Page): Promise<void> {
  await page.evaluate(async (name) => {
    const bytes = new Uint8Array(84 + 50);
    new DataView(bytes.buffer).setUint32(80, 1, true);
    await window.booth.open(new File([bytes], name));
  }, PICK_STL);
  await page.waitForFunction(() => window.booth.print.status === "ready");
  await page.waitForTimeout(150);
}

function locate(page: Page, t: Target): Locator {
  if ("role" in t) return page.getByRole(t.role, { name: t.name, exact: t.exact });
  if ("text" in t) return page.getByText(t.text, { exact: typeof t.text === "string" });
  if ("label" in t) return page.getByLabel(t.label);
  // A section's header: a <summary> or a disclosure button (aria-expanded), found by its words.
  return page.locator("summary, button[aria-expanded]").filter({ hasText: t.summary });
}

/** The first match a person could see now: rendered, not inside a closed section. Scrolling may still be needed. */
async function visibleOne(page: Page, t: Target): Promise<Locator | null> {
  const all = locate(page, t);
  const n = await all.count();
  for (let i = 0; i < n; i++) {
    const el = all.nth(i);
    const how = await el.evaluate((e) => {
      const shown = (x: Element) => x.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && x.getBoundingClientRect().width >= 4;
      if (shown(e)) return "self";
      // A visually hidden radio or checkbox is seen, and operated, through its label.
      if (e instanceof HTMLInputElement && (e.type === "radio" || e.type === "checkbox")) {
        const host = e.closest("label");
        if (host !== null && shown(host)) return "label";
      }
      return "none";
    });
    if (how === "self") return el;
    if (how === "label") return el.locator("xpath=ancestor::label[1]");
  }
  return null;
}

const INTERACTIVE = `button, input:not([type=hidden]), select, textarea, summary, a[href], [role=button], [role=switch], [role=radio], [role=tab], [role=menuitem]`;

/** The headers that open something in the rail and are closed now: <summary> of a closed <details>, or a disclosure button. */
const CLOSED_EXPANDERS = `.rail details:not([open]) > summary, .rail button[aria-expanded="false"]`;

/** Interactive controls rendered and on screen now. */
async function visibleControls(page: Page): Promise<number> {
  return page.evaluate((sel) => {
    let n = 0;
    for (const raw of document.querySelectorAll(sel)) {
      // A visually hidden radio or switch is seen, and counted, as its label.
      const hidden = raw instanceof HTMLInputElement && (raw.type === "radio" || raw.type === "checkbox");
      const el = hidden ? raw.closest("label") ?? raw : raw;
      if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // v8: a control inside a 1 px clipped wrapper (skip links until focused) is not on screen.
      let clipped = false;
      for (let a = el.parentElement; a !== null; a = a.parentElement) { const b = a.getBoundingClientRect(); if ((b.width <= 1 || b.height <= 1) && getComputedStyle(a).overflow !== "visible") { clipped = true; break; } }
      if (clipped) continue;
      if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
      n++;
    }
    return n;
  }, INTERACTIVE);
}

/**
 * What a person reads on a control: the words on it and on the label around it that are
 * actually on screen. A control with no visible words at all (an icon) is read by its
 * accessible name, as a guess: `icon` is true then.
 */
async function scentText(el: Locator): Promise<{ text: string; icon: boolean }> {
  return el.evaluate((e) => {
    const seen = (root: Element | null): string => {
      if (root === null) return "";
      const out: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const host = n.parentElement;
        if (host === null || !host.checkVisibility({ visibilityProperty: true })) continue;
        const r = host.getBoundingClientRect();
        if (r.width <= 1 || r.height <= 1) continue;
        out.push(n.textContent ?? "");
      }
      return out.join(" ");
    };
    const parts = [seen(e)];
    const labelled = e.getAttribute("aria-labelledby");
    if (labelled) for (const id of labelled.split(/\s+/)) parts.push(seen(document.getElementById(id)));
    // The words around a control on screen: its label, its row, or the header row it sits in.
    const wrap = e.closest("label, .row, .slider, .segmented, .switch, .chip, .light-wrap, .disclosure-head");
    if (wrap !== null && wrap !== e) parts.push(seen(wrap));
    if (e instanceof HTMLInputElement && e.labels) for (const l of e.labels) parts.push(seen(l));
    if (e instanceof HTMLInputElement && (e.type === "text" || e.type === "range")) parts.push(e.value);
    // v8: the preview has no words of its own; a person reads the hint on it.
    if (e.matches(".canvas-slot")) parts.push(seen(e.closest(".stage")?.querySelector(".stage-dock") ?? null));
    const text = parts.join(" ").trim();
    if (text.replace(/[^a-z0-9]/gi, "") !== "") return { text: text.toLowerCase(), icon: false };
    const names = [e.getAttribute("aria-label") ?? "", ...[...e.querySelectorAll("input[aria-label]")].map((i) => i.getAttribute("aria-label") ?? "")];
    return { text: names.join(" ").toLowerCase(), icon: true };
  });
}

function hasScent(text: string, words: readonly string[]): boolean {
  const tokens = text.split(/[^a-z0-9:]+/).filter(Boolean);
  return words.some((w) => tokens.some((t) => t === w || (w.length >= 4 && t.startsWith(w)) || (t.length >= 4 && w.startsWith(t))));
}

interface StepCost {
  readonly step: string; readonly seconds: number;
  readonly parts: Record<string, number>; readonly scent: boolean; readonly visible: number; readonly scrolled: number;
}

interface TaskResult {
  readonly id: string; readonly ok: boolean; readonly seconds: number; readonly floor: number; readonly score: number;
  readonly steps: readonly StepCost[]; readonly error?: string;
}

const describe = (t: Target): string =>
  "role" in t ? `${t.role} "${String(t.name)}"` : "text" in t ? `text "${String(t.text)}"` : "label" in t ? `label "${String(t.label)}"` : `section "${String(t.summary)}"`;

function floorOf(e: Essential, view: View): number {
  // A phone has no shortcut keys: its floor for one is a tap.
  const shortcut = view.touch ? FLOOR_POINT : FLOOR_SHORTCUT;
  return (e.points * FLOOR_POINT) + (e.chars ?? 0) * (view.touch ? KLM.Ktouch : KLM.K) + (e.shortcuts ?? 0) * shortcut + (e.files ?? 0) * KLM.filePick
    + (e.chars !== undefined && e.points > 0 && !view.touch ? KLM.H : 0);
}

async function runTask(view: View, task: Task): Promise<TaskResult> {
  const tab = await openTab(view);
  const { page } = tab;
  const steps: StepCost[] = [];
  let pointer = { x: view.width / 2, y: view.height / 2 };
  let hand: "pointer" | "keys" = "pointer";
  try {
    if (task.start === "loaded") await loadPart(page);
    if (task.setup !== undefined) await page.evaluate((body) => { new Function("booth", body)(window.booth); }, task.setup);
    await page.waitForTimeout(100);
    const extra = await page.evaluate(async () => {
      const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
      const base = window.booth.doc.lookBase;
      // @ts-expect-error: a module path the dev server serves, not one tsc resolves from here.
      const { LOOK_PRESETS } = await import("/src/presets.ts");
      return {
        lookLights: base === null ? "null" : canon(LOOK_PRESETS[base].studio.lights),
        elevation0: window.booth.doc.camera.elevation, gloss0: window.booth.doc.filament.gloss,
      };
    });

    const path = view.name === "phone" && task.phonePath !== undefined ? task.phonePath : task.path;
    for (const step of path) {
      if (step.do === "wait") {
        await page.waitForFunction(new Function(step.until) as () => boolean, undefined, { timeout: step.ms ?? 8000 });
        continue;
      }
      const parts: Record<string, number> = { M: KLM.M };
      let scent = true;
      let visible = 0;
      let scrolled = 0;
      if (step.do === "keys") {
        if (view.touch) throw new Error(`keys ${step.keys}: a phone has no keyboard shortcuts`);
        parts.K = KLM.K * step.count;
        if (hand === "pointer") parts.H = KLM.H;
        hand = "keys";
        await page.keyboard.press(step.keys);
        scent = true;
      } else {
        const el = await visibleOne(page, step.by);
        if (el === null) throw new Error(`${step.do} ${describe(step.by)}: nothing a person can see matches`);
        visible = await visibleControls(page);
        parts.hick = KLM.hickB * Math.log2(visible + 1);
        const read = await scentText(el);
        scent = hasScent(read.text, task.words) && !read.icon;
        // An icon whose name fits is a half guess; anything else that fits nothing is a full one.
        if (!scent) parts.noScent = read.icon && hasScent(read.text, task.words) ? KLM.noScent / 2 : KLM.noScent;
        const before = await el.boundingBox();
        await el.scrollIntoViewIfNeeded();
        const box = await el.boundingBox();
        if (before === null || box === null) throw new Error(`${describe(step.by)} has no box`);
        const outBy = Math.abs(before.y - box.y) + Math.abs(before.x - box.x);
        if (outBy > 0) {
          scrolled = Math.ceil(outBy / (0.75 * view.height));
          parts.scroll = scrolled * KLM.scroll;
        }
        const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
        const w = Math.max(1, Math.min(box.width, box.height));
        const d = Math.hypot(cx - pointer.x, cy - pointer.y);
        parts.fitts = KLM.fittsA + KLM.fittsB * Math.log2(d / w + 1);
        parts.B = KLM.B;
        if (view.touch && w < 32) parts.smallTouch = KLM.smallTouch;
        if (hand === "keys") parts.H = KLM.H;
        hand = "pointer";
        pointer = { x: cx, y: cy };
        if (step.do === "click") {
          await el.click();
        } else if (step.do === "file") {
          const chooser = page.waitForEvent("filechooser", { timeout: 4000 });
          await el.click();
          await (await chooser).setFiles({ name: PICK_STL, mimeType: "model/stl", buffer: stlBytes() });
          parts.file = KLM.filePick;
        } else if (step.do === "drag") {
          await page.mouse.move(cx, cy);
          await page.mouse.down();
          await page.mouse.move(cx + step.dx, cy + step.dy, { steps: 8 });
          await page.mouse.up();
          parts.drag = KLM.fittsA + KLM.fittsB * Math.log2(Math.hypot(step.dx, step.dy) / 20 + 1);
        } else if (step.do === "select") {
          await el.click();
          const options = await el.evaluate((s) => (s instanceof HTMLSelectElement ? s.options.length : 1));
          await el.selectOption(step.option);
          await page.keyboard.press("Escape").catch(() => {});
          parts.choose = KLM.hickB * Math.log2(options + 1) + KLM.fittsA + KLM.fittsB * Math.log2(options + 1) + KLM.B;
        } else {
          await el.click();
          const selected = await el.evaluate((e) => e instanceof HTMLInputElement && e.selectionStart === 0 && e.selectionEnd === e.value.length && e.value.length > 0);
          const keys = step.text.length + (step.enter ? 1 : 0) + (selected ? 0 : 2);
          parts.K = (view.touch ? KLM.Ktouch : KLM.K) * keys;
          if (!view.touch) parts.H = (parts.H ?? 0) + KLM.H;
          hand = "keys";
          if (step.recall) parts.recall = KLM.recall;
          await el.fill(step.text);
          if (step.enter) await el.press("Enter");
        }
      }
      await page.waitForTimeout(60);
      const seconds = Object.values(parts).reduce((a, b) => a + b, 0);
      steps.push({ step: step.do === "keys" ? `keys ${step.keys}` : `${step.do} ${describe(step.by)}`, seconds, parts, scent, visible, scrolled });
    }
    const ok = await page.waitForFunction(
      ({ body, extra, downloads }) => {
        const clipboard = (window as unknown as { __clip?: string }).__clip;
        const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (x !== null && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));
        return new Function("booth", "extra", body)(window.booth, { ...extra, downloads, clipboard, canon }) === true;
      },
      { body: task.done, extra, downloads: tab.downloads },
      { timeout: 2500 },
    ).then(() => true, () => false);
    let okFinal = ok;
    if (!ok && task.done.includes("clipboard")) {
      const clip = await page.evaluate(() => navigator.clipboard.readText().catch(() => ""));
      okFinal = clip.includes("#");
    }
    if (!ok && task.done.includes("downloads")) {
      await page.waitForTimeout(500);
      okFinal = tab.downloads.some((n) => n.endsWith(".png"));
    }
    await page.screenshot({ path: join(OUT, `${view.name}-${task.id}.png`) });
    const seconds = steps.reduce((a, s) => a + s.seconds, 0);
    const floor = floorOf(task.essential, view);
    return { id: task.id, ok: okFinal, seconds, floor, score: okFinal ? Math.min(1, floor / Math.max(seconds, 1e-9)) : 0, steps, error: okFinal ? undefined : "the goal was not met" };
  } catch (e) {
    await page.screenshot({ path: join(OUT, `${view.name}-${task.id}-failed.png`) }).catch(() => {});
    const seconds = steps.reduce((a, s) => a + s.seconds, 0);
    return { id: task.id, ok: false, seconds, floor: floorOf(task.essential, view), score: 0, steps, error: e instanceof Error ? e.message.split("\n")[0] : String(e) };
  } finally {
    await tab.context.close();
  }
}

// ---- checks -----------------------------------------------------------------------

interface Check { readonly id: string; readonly score: number; readonly detail: string; readonly data?: unknown }

/** Opens every section, light, fold and prop row, so a check sees every control there is. */
async function openEverything(page: Page): Promise<void> {
  for (let pass = 0; pass < 3; pass++) {
    await page.evaluate(() => {
      for (const d of document.querySelectorAll("details")) d.open = true;
      for (const b of document.querySelectorAll<HTMLButtonElement>(".rail button[aria-expanded='false']")) b.click();
    });
    await page.waitForTimeout(80);
  }
}

/** Terms of art a person new to photography or slicing may not know. Fixed before any UI change. */
const JARGON = [
  "azimuth", "elevation", "scrim", "radiance", "agx", "samples", "ior", "anisotropy", "subsurface", "chromatic",
  "hdr", "aperture", "f-stop", "focal", "rest face", "turntable", "seam", "top shell", "line width", "pei",
  "overlay", "floor cards", "key side", "far side", "long edge", "spread", "denoise", "glare", "vignette",
  "softness", "grain", "roughness", "anisotropic", "bridges", "heat gloss", "speed gloss", "soft lines",
  // v7
  "sweep", "orbit",
];

async function checkAxe(page: Page): Promise<Check> {
  await page.addScriptTag({ content: axeSource });
  const result = await page.evaluate(async () => {
    const r = await (window as unknown as { axe: { run: (ctx: unknown, opts: unknown) => Promise<{ violations: { id: string; impact: string; nodes: unknown[] }[] }> } })
      .axe.run(document, { resultTypes: ["violations"] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length }));
  });
  const weight: Record<string, number> = { critical: 0.25, serious: 0.15, moderate: 0.05, minor: 0.02 };
  const penalty = result.reduce((a, v) => a + (weight[v.impact] ?? 0.05) * Math.min(3, v.nodes), 0);
  return { id: "axe", score: Math.max(0, 1 - penalty), detail: result.length === 0 ? "no violations" : result.map((v) => `${v.id} (${v.impact}, ${v.nodes})`).join("; "), data: result };
}

async function targetSizes(page: Page, min: number): Promise<{ share: number; small: string[]; total: number }> {
  return page.evaluate(({ sel, min }) => {
    let total = 0;
    const small: string[] = [];
    for (const el of document.querySelectorAll(sel)) {
      // A visually hidden radio or checkbox is seen and operated through its label.
      const hidden = el instanceof HTMLInputElement && (el.type === "radio" || el.type === "checkbox");
      const shown = hidden ? el.closest("label") ?? el : el;
      if (!shown.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const r = shown.getBoundingClientRect();
      // Visually hidden controls (1 px skip links until focused) are not targets anyone aims at.
      if (r.width <= 1 || r.height <= 1) continue;
      // v8: nor are controls inside a 1 px clipped wrapper.
      let clipped = false;
      for (let a = shown.parentElement; a !== null; a = a.parentElement) { const b = a.getBoundingClientRect(); if ((b.width <= 1 || b.height <= 1) && getComputedStyle(a).overflow !== "visible") { clipped = true; break; } }
      if (clipped) continue;
      total++;
      if (Math.min(r.width, r.height) < min) {
        const name = el.getAttribute("aria-label") ?? el.textContent?.trim().slice(0, 30) ?? el.tagName;
        small.push(`${name} ${Math.round(r.width)}x${Math.round(r.height)}`);
      }
    }
    return { share: total === 0 ? 1 : 1 - small.length / total, small, total };
  }, { sel: INTERACTIVE, min });
}

async function checkHoverOnly(page: Page): Promise<Check> {
  const r = await page.evaluate(() => {
    const texts: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) texts.push(n.textContent ?? "");
    for (const el of document.querySelectorAll("[aria-description]")) texts.push(el.getAttribute("aria-description") ?? "");
    const all = texts.join("\n").replace(/\s+/g, " ");
    let reachable = 0;
    const hoverOnly: string[] = [];
    for (const el of document.querySelectorAll("[title]")) {
      const title = (el.getAttribute("title") ?? "").trim();
      if (title.length < 12) continue;
      const name = el.getAttribute("aria-label") ?? "";
      if (title === name) continue;
      if (all.includes(title.replace(/\s+/g, " ").slice(0, 60))) reachable++;
      else hoverOnly.push(title.slice(0, 50));
    }
    return { reachable, hoverOnly };
  });
  const total = r.reachable + r.hoverOnly.length;
  return {
    id: "hover-only", score: total === 0 ? 1 : r.reachable / total,
    detail: `${r.hoverOnly.length} of ${total} hints only on hover`, data: r.hoverOnly,
  };
}

async function checkJargon(page: Page): Promise<Check> {
  const r = await page.evaluate((jargon) => {
    const nameOf = (el: Element): string => el.getAttribute("aria-label") ?? (el instanceof HTMLInputElement ? el.labels?.[0]?.textContent : null) ?? el.textContent ?? "";
    const controls = document.querySelectorAll("input:not([type=hidden]), select, [role=switch], fieldset.segmented, button");
    let total = 0;
    const unexplained: string[] = [];
    const seen = new Set<string>();
    for (const el of controls) {
      if (!el.checkVisibility()) continue;
      const name = nameOf(el).toLowerCase();
      const term = jargon.find((j) => name.includes(j));
      if (term === undefined) continue;
      const key = name.replace(/ value.*$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      total++;
      // v7: an explanation counts only when it is on screen too, not hidden in a closed fold.
      const described = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean)
        .map((id) => document.getElementById(id)).filter((d) => d !== null && d.checkVisibility())
        .map((d) => d?.textContent ?? "").join(" ").trim();
      const own = el.getAttribute("aria-description") ?? "";
      if (described.length + own.length < 15) unexplained.push(key);
    }
    return { total, unexplained };
  }, JARGON);
  return {
    id: "jargon", score: r.total === 0 ? 1 : 1 - r.unexplained.length / r.total,
    detail: `${r.unexplained.length} of ${r.total} terms of art unexplained without hover`, data: r.unexplained,
  };
}

/** Opens a rail section by its heading when it is closed. */
async function ensureOpen(page: Page, title: string): Promise<void> {
  const header = page.locator(CLOSED_EXPANDERS).filter({ has: page.locator("h2, .section-title", { hasText: new RegExp(`^${title}$`) }) });
  const alsoH2 = page.locator(".rail h2").filter({ hasText: new RegExp(`^${title}(changed)?$`) }).locator("button[aria-expanded='false']");
  for (const h of [header, alsoH2]) if (await h.count() > 0) { await h.first().click(); return; }
}

/** Opens rail sections one at a time until the target shows, for checks that must not depend on where a control lives. */
async function openUntilVisible(page: Page, t: Target): Promise<Locator | null> {
  const found = await visibleOne(page, t);
  if (found !== null) return found;
  // Each closed header in turn, outer ones first since inner ones are hidden until their outer one opens.
  const tried = new Set<string>();
  for (let round = 0; round < 3; round++) {
    const headers = page.locator(CLOSED_EXPANDERS);
    for (let i = 0; i < await headers.count(); i++) {
      const h = headers.nth(i);
      if (!(await h.isVisible())) continue;
      const key = await h.evaluate((e) => e.textContent ?? "");
      if (tried.has(key)) continue;
      tried.add(key);
      await h.click();
      const hit = await visibleOne(page, t);
      if (hit !== null) return hit;
      await h.click();
    }
    // Open the outer headers for good so the next round reaches what is inside them.
    const outer = page.locator(".rail .section button[aria-expanded='false'], .rail details.section:not([open]) > summary");
    for (let i = 0; i < await outer.count(); i++) await outer.nth(i).click();
  }
  return null;
}

async function checkUndo(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    const original = await page.evaluate(() => JSON.stringify(window.booth.doc));
    // Three edits through the UI, as a person makes them.
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await ensureOpen(page, "Output");
    await ensureOpen(page, "Photo");
    // v7: the transparent background moved from a switch to a Backdrop choice in round 6; a missed click made this two edits.
    const transparent = await visibleOne(page, { role: "switch", name: "Transparent background" }) ?? await visibleOne(page, { role: "radio", name: /^Transparent/ });
    if (transparent === null) throw new Error("no transparent background control");
    await transparent.click();
    const turn = await openUntilVisible(page, { role: "textbox", name: /^(Turntable|Part angle) value/ });
    if (turn === null) throw new Error("no turntable field anywhere");
    await turn.fill("45");
    await turn.press("Enter");
    await page.locator("body").click({ position: { x: 300, y: 300 } }).catch(() => {});
    await page.waitForTimeout(100);
    const edited = await page.evaluate(() => JSON.stringify(window.booth.doc));
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    for (let i = 0; i < 3; i++) { await page.keyboard.press(`${mod}+z`); await page.waitForTimeout(60); }
    const undone = await page.evaluate(() => JSON.stringify(window.booth.doc));
    await page.keyboard.press(`${mod}+Shift+z`);
    await page.waitForTimeout(60);
    const redone = await page.evaluate(() => JSON.stringify(window.booth.doc));
    const lookAfterRedo = await page.evaluate(() => window.booth.doc.lookBase);
    const visibleUndo = await visibleOne(page, { role: "button", name: /undo/i }) !== null;
    const undoOk = edited !== original && undone === original;
    const redoOk = undoOk && redone !== original && lookAfterRedo === "dark";
    const score = (undoOk ? 0.5 : 0) + (redoOk ? 0.25 : 0) + (visibleUndo ? 0.25 : 0);
    return { id: "undo", score, detail: `undo of three edits ${undoOk ? "restores" : "does not restore"} the document, redo ${redoOk ? "works" : "does not work"}, undo control ${visibleUndo ? "visible" : "not visible"}` };
  } finally {
    await tab.context.close();
  }
}

async function checkDestructive(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const outcomes: string[] = [];
  let ok = 0;
  try {
    await loadPart(page);
    // A light.
    const lights0 = await page.evaluate(() => window.booth.doc.studio.lights.length);
    await ensureOpen(page, "Lights");
    await page.getByText("Top softbox", { exact: true }).first().click();
    await page.getByRole("button", { name: /^Remove (light|Top softbox)/ }).first().click();
    await page.waitForTimeout(100);
    let lights = await page.evaluate(() => window.booth.doc.studio.lights.length);
    if (lights === lights0) { ok++; outcomes.push("light: asked first"); }
    else {
      const undoButton = await visibleOne(page, { role: "button", name: /undo/i });
      if (undoButton !== null) await undoButton.click(); else await page.keyboard.press(`${mod}+z`);
      await page.waitForTimeout(100);
      lights = await page.evaluate(() => window.booth.doc.studio.lights.length);
      if (lights === lights0) { ok++; outcomes.push("light: undo brings it back"); } else outcomes.push("light: gone for good");
    }
    // A scene.
    await page.getByRole("button", { name: "Add scene" }).click();
    await page.waitForTimeout(100);
    const scenes0 = await page.evaluate(() => window.booth.scenes.length);
    await page.getByRole("button", { name: /^Remove/ }).filter({ hasNotText: "light" }).first().click();
    await page.waitForTimeout(100);
    let scenes = await page.evaluate(() => window.booth.scenes.length);
    outcomes.push(`scenes ${scenes0} -> ${scenes}`);
    if (scenes === scenes0) { ok++; outcomes.push("scene: asked first"); }
    else {
      const undoButton = await visibleOne(page, { role: "button", name: /undo/i });
      if (undoButton !== null) await undoButton.click(); else await page.keyboard.press(`${mod}+z`);
      await page.waitForTimeout(100);
      scenes = await page.evaluate(() => window.booth.scenes.length);
      if (scenes === scenes0) { ok++; outcomes.push("scene: undo brings it back"); } else outcomes.push("scene: gone for good");
    }
  } catch (e) {
    outcomes.push(`error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`);
  } finally {
    await tab.context.close();
  }
  return { id: "destructive", score: ok / 2, detail: outcomes.join("; ") };
}

async function checkKeyboard(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await page.mouse.click(5, 895).catch(() => {});
    let tabs = 0;
    for (; tabs < 60; tabs++) {
      await page.keyboard.press("Tab");
      const name = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
      if (/^(PHOTO|Take photo)$/i.test(name)) { tabs++; break; }
    }
    const reach = tabs <= 4 ? 1 : tabs >= 30 ? 0 : 1 - (tabs - 4) / 26;
    // Focus rings: Tab through the first 25 stops and check each draws an outline or ring.
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    let ringed = 0, stops = 0;
    for (let i = 0; i < 25; i++) {
      await page.keyboard.press("Tab");
      const has = await page.evaluate(() => {
        const el = document.activeElement;
        if (el === null || el === document.body) return null;
        const s = getComputedStyle(el);
        const outline = s.outlineStyle !== "none" && parseFloat(s.outlineWidth) >= 1;
        const ring = s.boxShadow !== "none";
        // A visually hidden input shows its ring on its label.
        const ringed = (x: Element | null) => x !== null && (getComputedStyle(x).outlineStyle !== "none" || getComputedStyle(x).boxShadow !== "none");
        // A ring drawn on the control's own wrapper (a chip's label, a number field's box) counts.
        return outline || ring || ringed(el.closest("label")) || ringed(el.parentElement);
      });
      if (has === null) continue;
      stops++;
      if (has) ringed++;
    }
    const rings = stops === 0 ? 0 : ringed / stops;
    return { id: "keyboard", score: 0.5 * reach + 0.5 * rings, detail: `PHOTO after ${tabs} Tab presses, focus ring on ${ringed} of ${stops} stops` };
  } finally {
    await tab.context.close();
  }
}

async function checkFirstRun(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    const cta = await page.evaluate(() => [...document.querySelectorAll("button")].some((b) => {
      const r = b.getBoundingClientRect();
      return /open|choose|upload/i.test(b.textContent ?? "") && b.checkVisibility() && r.top >= 0 && r.bottom <= innerHeight;
    }));
    const words = await page.evaluate(() => /drop|open|choose/i.test(document.querySelector("main")?.textContent ?? ""));
    const sample = (await visibleOne(page, { role: "button", name: /sample|example|try|demo/i })) !== null;
    const score = (cta ? 0.4 : 0) + (words ? 0.2 : 0) + (sample ? 0.4 : 0);
    return { id: "first-run", score, detail: `open call in view ${cta}, guidance ${words}, sample to try ${sample}` };
  } finally {
    await tab.context.close();
  }
}

async function checkPhoneLayout(): Promise<Check> {
  const tab = await openTab(PHONE);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.screenshot({ path: join(OUT, "phone-loaded.png") });
    const r = await page.evaluate(() => {
      const sideways = document.documentElement.scrollWidth > innerWidth + 1;
      const photo = [...document.querySelectorAll("button")].find((b) => /^(PHOTO|Take photo)$/i.test(b.textContent?.trim() ?? ""));
      const pr = photo?.getBoundingClientRect();
      const photoInView = pr !== undefined && pr.top >= 0 && pr.bottom <= innerHeight && pr.left >= 0 && pr.right <= innerWidth;
      const canvas = document.querySelector(".canvas-slot")?.getBoundingClientRect();
      const previewShare = canvas === undefined ? 0 : Math.max(0, Math.min(canvas.bottom, innerHeight) - Math.max(canvas.top, 0)) / innerHeight;
      const clipped: string[] = [];
      for (const el of document.querySelectorAll("body *")) {
        if (!(el instanceof HTMLElement) || !el.checkVisibility() || el.children.length > 0) continue;
        // Visually hidden text (a screen reader's name) is not text a person sees clipped.
        const box = el.getBoundingClientRect();
        if (box.width <= 1 || box.height <= 1) continue;
        if ((el.textContent ?? "").trim() === "") continue;
        if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== "visible") clipped.push((el.textContent ?? "").trim().slice(0, 30));
      }
      return { sideways, photoInView, previewShare, clipped };
    });
    const score = (r.sideways ? 0 : 0.3) + (r.photoInView ? 0.3 : 0) + Math.min(1, r.previewShare / 0.35) * 0.2 + (r.clipped.length === 0 ? 0.2 : Math.max(0, 0.2 - 0.05 * r.clipped.length));
    return { id: "phone-layout", score, detail: `sideways scroll ${r.sideways}, PHOTO in view ${r.photoInView}, preview ${(r.previewShare * 100).toFixed(0)} percent of the screen, clipped text: ${r.clipped.join(" | ") || "none"}` };
  } finally {
    await tab.context.close();
  }
}

async function checkLoad(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.screenshot({ path: join(OUT, "desktop-loaded.png") });
    const n = await page.evaluate((sel) => {
      const rail = document.querySelector(".rail");
      if (rail === null) return 0;
      let count = 0;
      for (const el of rail.querySelectorAll(sel)) {
        if (!el.checkVisibility({ visibilityProperty: true })) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (el instanceof HTMLInputElement && (el.type === "radio" || el.type === "checkbox") && r.width < 4) continue;
        // A slider's range and its number field are one control to a person.
        if (el instanceof HTMLInputElement && el.type === "text" && el.closest(".slider") !== null) continue;
        // Visually hidden controls (skip links until focused) are not on show.
        if (r.width <= 1 || r.height <= 1) continue;
        // v8: nor are controls inside a 1 px clipped wrapper.
        let clipped = false;
        for (let a = el.parentElement; a !== null; a = a.parentElement) { const b = a.getBoundingClientRect(); if ((b.width <= 1 || b.height <= 1) && getComputedStyle(a).overflow !== "visible") { clipped = true; break; } }
        if (clipped) continue;
        count++;
      }
      return count;
    }, INTERACTIVE);
    const score = n <= 20 ? 1 : n >= 60 ? 0 : 1 - (n - 20) / 40;
    return { id: "load", score, detail: `${n} controls on show in the rail with a part open` };
  } finally {
    await tab.context.close();
  }
}

async function checkPreviewHelp(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    const text = await page.evaluate(() => {
      const stage = document.querySelector("main");
      if (stage === null) return "";
      const parts: string[] = [];
      const walker = document.createTreeWalker(stage, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const host = n.parentElement;
        if (host !== null && host.checkVisibility()) parts.push(n.textContent ?? "");
      }
      return parts.join(" ").toLowerCase();
    });
    const turn = /drag/.test(text);
    const zoom = /(scroll|wheel|pinch|zoom)/.test(text);
    return { id: "preview-help", score: (turn ? 0.5 : 0) + (zoom ? 0.5 : 0), detail: `drag to turn ${turn ? "explained" : "not explained"}, zoom ${zoom ? "explained" : "not explained"}` };
  } finally {
    await tab.context.close();
  }
}

async function checkNames(page: Page): Promise<Check> {
  const r = await page.evaluate((sel) => {
    const nameOf = (el: Element): string => el.getAttribute("aria-label") ?? (el instanceof HTMLInputElement ? el.labels?.[0]?.textContent : null) ?? el.textContent ?? "";
    const names = new Map<string, number>();
    for (const el of document.querySelectorAll(sel)) {
      if (!el.checkVisibility()) continue;
      if (el.tagName === "SUMMARY") continue;
      const name = nameOf(el).trim();
      if (name === "" || (el instanceof HTMLInputElement && el.type === "radio")) continue;
      names.set(name, (names.get(name) ?? 0) + 1);
    }
    let total = 0, dup = 0;
    const dups: string[] = [];
    for (const [n, c] of names) { total += c; if (c > 1) { dup += c; dups.push(`${n} x${c}`); } }
    return { total, dup, dups };
  }, INTERACTIVE);
  return { id: "names", score: r.total === 0 ? 1 : 1 - r.dup / r.total, detail: `${r.dup} of ${r.total} controls share a name: ${r.dups.slice(0, 8).join(", ") || "none"}`, data: r.dups };
}


// ---- version 2 checks ------------------------------------------------------------------

const TAKE_PHOTO = /^(PHOTO|Take photo|Photo)$/i;

/** Text a person can see now, line by line. */
const visibleLines = (page: Page): Promise<string[]> =>
  page.evaluate(() => document.body.innerText.split("\n").map((l) => l.trim()).filter(Boolean));

/** Lines that appeared since `before`. */
async function newLines(page: Page, before: readonly string[]): Promise<string[]> {
  const had = new Set(before);
  return (await visibleLines(page)).filter((l) => !had.has(l));
}

const errorText = (e: unknown): string => `error: ${e instanceof Error ? e.message.split("\n")[0] : String(e)}`;

async function checkOverwrite(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    // A light edited by hand, then another look picked.
    await page.evaluate(() => {
      window.booth.update((d) => { const t = d.studio.lights.find((l) => l.id === "top"); if (t !== undefined && t.kind === "area") t.powerW = 40 as never; });
    });
    await page.waitForTimeout(100);
    const before = await visibleLines(page);
    const dark = await visibleOne(page, { role: "radio", name: "Dark", exact: true });
    if (dark === null) throw new Error("no Dark look on show");
    await dark.click();
    await page.waitForTimeout(300);
    const said = (await newLines(page, before)).filter((l) => /replac|lost|overwr|your (light|change)|changes/i.test(l));
    if (said.length > 0) { score += 0.4; notes.push(`look: said "${said[0]}"`); } else notes.push("look: replaced the edited light without a word");
    const undo = await visibleOne(page, { role: "button", name: /undo/i });
    if (undo !== null) await undo.click();
    await page.waitForTimeout(150);
    const power = await page.evaluate(() => { const t = window.booth.doc.studio.lights.find((l) => l.id === "top"); return t !== undefined && t.kind === "area" ? t.powerW : null; });
    if (power === 40) { score += 0.2; notes.push("undo brings the 40 W back"); } else notes.push(`after undo the top light is ${power} W`);
    // A colour picked by hand, then another material.
    await page.evaluate(() => { window.booth.update((d) => { d.filament.recipe.colorHex = "#d32f2f"; }); });
    await page.waitForTimeout(100);
    const before2 = await visibleLines(page);
    const material = await visibleOne(page, { role: "combobox", name: /material|preset/i });
    if (material === null) throw new Error("no material picker on show");
    await material.selectOption("pla-matte");
    await page.waitForTimeout(300);
    const colour = await page.evaluate(() => window.booth.doc.filament.recipe.colorHex);
    const said2 = (await newLines(page, before2)).filter((l) => /replac|lost|overwr|colou?r/i.test(l));
    if (colour === "#d32f2f") { score += 0.4; notes.push("material: kept the chosen colour"); }
    else if (said2.length > 0) { score += 0.3; notes.push(`material: changed the colour and said "${said2[0]}"`); }
    else notes.push(`material: colour went to ${colour} without a word`);
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "overwrite", score, detail: notes.join("; ") };
}

async function checkInputFeedback(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    const hex = await visibleOne(page, { role: "textbox", name: /colou?r hex$/i });
    if (hex === null) throw new Error("no colour field on show");
    let before = await visibleLines(page);
    await hex.fill("banana");
    await hex.press("Enter");
    await page.waitForTimeout(200);
    const invalid = await hex.getAttribute("aria-invalid");
    const said = (await newLines(page, before)).filter((l) => /hex|colou?r|#/i.test(l));
    if (said.length > 0) { score += 0.5; notes.push(`colour: "${said[0]}"${invalid === "true" ? ", marked invalid" : ""}`); }
    else notes.push("colour: banana refused without a word");
    await page.keyboard.press("Escape");
    const edge = await visibleOne(page, { role: "textbox", name: /^Long edge value/ });
    if (edge === null) throw new Error("no long edge field on show");
    before = await visibleLines(page);
    await edge.fill("99999");
    await edge.press("Enter");
    await page.waitForTimeout(200);
    const said2 = (await newLines(page, before)).filter((l) => /\b(max|maximum|most|largest|limit|up to|at most|can't|cannot)\b/i.test(l));
    if (said2.length > 0) { score += 0.5; notes.push(`size: "${said2[0]}"`); } else notes.push("size: 99999 clamped without a word");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "input-feedback", score, detail: notes.join("; ") };
}

async function dropNamed(page: Page, name: string, text: string): Promise<void> {
  await page.evaluate(({ name, text }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([text], name));
    for (const type of ["dragenter", "dragover", "drop"]) window.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, { name, text });
}

async function checkRecovery(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await dropNamed(page, "notes.txt", "shopping list");
    const banner = page.locator("[role=alert]").first();
    await banner.waitFor({ timeout: 4000 });
    const said = (await banner.innerText()).replace(/\s+/g, " ").trim();
    if (/notes\.txt/.test(said)) { score += 0.2; notes.push(`banner: "${said}"`); } else notes.push(`banner does not name the file: "${said}"`);
    // Two sentences glued together ("... file The last part") read as one broken one.
    if (!/[a-z0-9] [A-Z][a-z]+ /.test(said.replace(/^[^.]*\.\s*/, ""))) score += 0.1; else notes.push("two sentences run together");
    const dismiss = banner.getByRole("button", { name: /dismiss|close/i });
    if (await dismiss.count() > 0) await dismiss.first().click();
    await page.waitForTimeout(150);
    const back = await page.evaluate(() => [...document.querySelectorAll("main button")].some((b) => /choose|open/i.test(b.textContent ?? "") && b.checkVisibility()));
    if (back) { score += 0.5; notes.push("after dismissing, the stage still offers a file"); } else notes.push("after dismissing, the stage offers nothing to open");
    const status = await page.evaluate(() => document.querySelector(".statusline")?.textContent ?? "");
    if (!/notes\.txt|drop an/i.test(status)) { score += 0.2; notes.push("status line cleared"); } else notes.push(`status line still says "${status.trim().slice(0, 60)}"`);
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "recovery", score, detail: notes.join("; ") };
}

/** True when the element's centre is on screen and the topmost thing there, so a tap lands on it without scrolling. */
const reachable = (el: Locator): Promise<boolean> => el.evaluate((e) => {
  const r = e.getBoundingClientRect();
  if (r.width === 0 || r.top < 0 || r.left < 0 || r.bottom > innerHeight || r.right > innerWidth) return false;
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit !== null && (hit === e || e.contains(hit));
});

const shownArea = (el: Locator): Promise<number> => el.evaluate((e) => {
  if (!e.checkVisibility()) return 0;
  const r = e.getBoundingClientRect();
  return r.width * r.height;
}).catch(() => 0);

async function checkPhotoCard(): Promise<Check> {
  const tab = await openTab(PHONE);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    const cancel = page.getByRole("button", { name: /^Cancel/ }).first();
    await cancel.waitFor({ timeout: 4000 });
    await page.waitForTimeout(800);
    if (await reachable(cancel)) { score += 0.2; notes.push("Cancel in reach while rendering"); } else notes.push("Cancel out of reach while rendering");
    const save = page.getByRole("button", { name: /^Save/ }).first();
    await save.waitFor({ timeout: 15000 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(OUT, "phone-photo-done.png") });
    if (await reachable(save)) { score += 0.4; notes.push("Save in reach when done"); } else notes.push("Save out of reach when done");
    const card = page.locator(".photo-card").first();
    const area0 = await shownArea(card);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const areaEsc = await shownArea(card);
    if (areaEsc < area0 * 0.25) { score += 0.2; notes.push("Escape puts the card away"); } else notes.push("Escape leaves the card");
    // Bring it back if there is a way, then close it with its own button.
    if (areaEsc < area0 * 0.25) {
      // A way back to the photo, other than taking a new one.
      const reopen = page.locator("main, .rail").getByRole("button", { name: /photos?\b/i }).first();
      if (await reopen.count() > 0 && await reopen.isVisible()) await reopen.click();
      await page.waitForTimeout(150);
    }
    const close = await visibleOne(page, { role: "button", name: /close/i });
    if (close !== null) {
      await close.click();
      await page.waitForTimeout(200);
      const areaClose = await shownArea(card);
      if (areaClose < area0 * 0.25) { score += 0.2; notes.push("Close puts the card away"); }
      else notes.push(`Close leaves ${Math.round((100 * areaClose) / Math.max(1, area0))} percent of the card on the preview`);
    } else notes.push("no Close button in view");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "photo-card", score, detail: notes.join("; ") };
}

async function checkNarrowBar(): Promise<Check> {
  const tab = await openTab({ name: "phone", width: 360, height: 640, touch: true });
  const { page } = tab;
  try {
    await loadPart(page);
    await page.screenshot({ path: join(OUT, "narrow-360.png") });
    const r = await page.evaluate(() => {
      const bar = document.querySelector(".topbar");
      if (bar === null) return { total: 0, whole: 0, cut: ["no top bar"] };
      const cut: string[] = [];
      let total = 0;
      for (const b of bar.querySelectorAll("button")) {
        if (!b.checkVisibility()) continue;
        total++;
        const rect = b.getBoundingClientRect();
        if (rect.right > document.documentElement.clientWidth + 0.5 || rect.left < 0 || b.scrollWidth > b.clientWidth + 1) cut.push(b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "?");
      }
      return { total, whole: total - cut.length, cut };
    });
    return { id: "narrow-bar", score: r.total === 0 ? 0 : r.whole / r.total, detail: `${r.whole} of ${r.total} top bar buttons whole at 360 px${r.cut.length ? `, cut: ${r.cut.join(", ")}` : ""}` };
  } finally {
    await tab.context.close();
  }
}

async function checkLiveRegions(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    const noisy = await page.evaluate(() => {
      const live = [...document.querySelectorAll("[aria-live], [role=status], [role=alert], [role=log]")].filter((el) => el.getAttribute("aria-live") !== "off");
      return live.filter((el) => el.querySelector(".status-viewport, .status-film") !== null || el.matches(".status-viewport, .status-film")).length;
    });
    if (noisy === 0) { score += 0.5; notes.push("no live region carries the viewport's status"); } else notes.push(`${noisy} live region(s) announce the viewport's status`);
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __said: string[] }).__said = seen;
      new MutationObserver((records) => {
        for (const rec of records) {
          const at = rec.target instanceof Element ? rec.target : rec.target.parentElement;
          const host = at?.closest("[aria-live]:not([aria-live=off]), [role=status], [role=alert]");
          if (host) seen.push((host.textContent ?? "").trim());
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(300);
    const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said);
    const started = said.some((t) => /render|start|taking/i.test(t));
    const done = said.some((t) => /done|ready|finished/i.test(t));
    if (started && done) { score += 0.5; notes.push("the photo's start and finish are announced"); }
    else notes.push(`photo announced: start ${started}, done ${done}`);
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "live-regions", score, detail: notes.join("; ") };
}

async function checkKeyboardView(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    let tabs = 0;
    let found = false;
    for (; tabs < 40; tabs++) {
      await page.keyboard.press("Tab");
      found = await page.evaluate(() => {
        const el = document.activeElement;
        return el !== null && (el.matches("canvas") || el.querySelector("canvas") !== null || el.closest(".canvas-slot") !== null);
      });
      if (found) break;
    }
    if (!found) return { id: "keyboard-view", score: 0, detail: "the preview never takes focus" };
    const before = await page.evaluate(() => ({ ...window.booth.doc.camera }));
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowLeft");
    await page.waitForTimeout(150);
    const after = await page.evaluate(() => ({ ...window.booth.doc.camera }));
    const moved = after.elevation !== before.elevation && after.azimuth !== before.azimuth;
    return { id: "keyboard-view", score: moved ? 1 : 0.3, detail: `preview focused after ${tabs + 1} Tab presses; arrow keys ${moved ? "orbit" : "do nothing"}` };
  } finally {
    await tab.context.close();
  }
}

/** axe with the dynamic UI up: a prop row, a toast, an error banner. */
async function checkDynamicAxe(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await ensureOpen(page, "Props");
    const add = await visibleOne(page, { role: "button", name: /^Add prop/ });
    if (add !== null) {
      await add.click();
      await (await visibleOne(page, { role: "button", name: "Cube", exact: true }))?.click();
    }
    await ensureOpen(page, "Lights");
    await page.getByText("Top softbox", { exact: true }).first().click().catch(() => {});
    await page.getByRole("button", { name: /^Remove (light|Top softbox)/ }).first().click().catch(() => {});
    await dropNamed(page, "notes.txt", "shopping list");
    await page.waitForTimeout(400);
    await openEverything(page);
    return { ...(await checkAxe(page)), id: "axe-dynamic" };
  } finally {
    await tab.context.close();
  }
}


// ---- version 3 checks ------------------------------------------------------------------

/** Presses Tab until `match` has focus, up to `limit` presses. Returns the presses, or null if never. */
async function tabsTo(page: Page, match: (el: Element) => boolean, limit = 60): Promise<number | null> {
  const fn = match.toString();
  for (let i = 1; i <= limit; i++) {
    await page.keyboard.press("Tab");
    const hit = await page.evaluate((src) => {
      const el = document.activeElement;
      // eslint-disable-next-line no-new-func
      return el !== null && (new Function(`return (${src})`)() as (e: Element) => boolean)(el);
    }, fn);
    if (hit) return i;
  }
  return null;
}

const tabScore = (n: number | null): number => (n === null ? 0 : n <= 3 ? 1 : n >= 30 ? 0 : 1 - (n - 3) / 27);

async function checkKeyboardFlow(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    // Take a photo by keyboard, then reach Save.
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    await take.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(200);
    const onSave = await page.evaluate(() => /^Save/.test(document.activeElement?.textContent?.trim() ?? ""));
    const toSave = onSave ? 0 : await tabsTo(page, (el) => /^Save/.test(el.textContent?.trim() ?? ""));
    score += 0.4 * (onSave ? 1 : tabScore(toSave));
    notes.push(onSave ? "focus lands on Save when the photo is done" : `Save is ${toSave ?? "60+"} Tab presses from where focus is`);
    await page.keyboard.press("Escape");
    // Remove a light by keyboard: focus must not fall to the page, and Undo must be near.
    await ensureOpen(page, "Lights");
    await page.getByText("Top softbox", { exact: true }).first().click();
    const remove = page.getByRole("button", { name: /^Remove (light|Top softbox)/ }).first();
    await remove.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    const where = await page.evaluate(() => {
      const el = document.activeElement;
      return el === null || el === document.body ? "the page" : (el.getAttribute("aria-label") ?? el.textContent?.trim() ?? el.tagName).slice(0, 40);
    });
    const onUndo = /undo|put back|restore/i.test(where);
    const toUndo = onUndo ? 0 : await tabsTo(page, (el) => /undo|put back|restore/i.test((el.getAttribute("aria-label") ?? "") + (el.textContent ?? "")));
    score += 0.2 * (where === "the page" ? 0 : 1) + 0.2 * (onUndo ? 1 : tabScore(toUndo));
    notes.push(`after Remove, focus is on ${where}; an undo is ${onUndo ? "right there" : `${toUndo ?? "60+"} Tab presses away`}`);
    // Put the photo card away and bring it back by keyboard: focus must land in the card.
    const reopen = page.locator("main").getByRole("button", { name: /photos?\b/i }).first();
    if (await reopen.count() > 0 && await reopen.isVisible()) {
      await reopen.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(200);
      const inCard = await page.evaluate(() => document.activeElement?.closest(".photo-card") !== null);
      if (inCard) score += 0.2;
      notes.push(inCard ? "reopening the photo puts focus in its card" : "reopening the photo leaves focus outside its card");
    } else notes.push("no way back to the photo once it is put away");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "keyboard-flow", score, detail: notes.join("; ") };
}

/** WCAG 2.5.3: a control's accessible name contains the words it shows, so speech control can say them. */
async function checkLabelInName(page: Page): Promise<Check> {
  const r = await page.evaluate(() => {
    const seen = (root: Element): string => {
      const out: string[] = [];
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
        const host = n.parentElement;
        if (host === null || !host.checkVisibility()) continue;
        const b = host.getBoundingClientRect();
        if (b.width <= 1 || b.height <= 1) continue;
        out.push(n.textContent ?? "");
      }
      // Text nodes side by side in one element ("45" and "°") read as one word, so they join without a space.
      return out.join("").replace(/\s+/g, " ").trim();
    };
    let total = 0;
    const bad: string[] = [];
    for (const el of document.querySelectorAll("button[aria-label], a[aria-label], [role=button][aria-label]")) {
      if (!el.checkVisibility()) continue;
      const shown = seen(el);
      if (shown.replace(/[^a-z0-9]/gi, "") === "") continue;
      total++;
      const name = (el.getAttribute("aria-label") ?? "").toLowerCase();
      if (!name.includes(shown.toLowerCase())) bad.push(`"${shown}" named "${el.getAttribute("aria-label")}"`);
    }
    return { total, bad };
  });
  return { id: "label-in-name", score: r.total === 0 ? 1 : 1 - r.bad.length / r.total, detail: `${r.bad.length} of ${r.total} labelled controls are named without their visible words${r.bad.length ? `: ${r.bad.slice(0, 5).join(", ")}` : ""}`, data: r.bad };
}

async function checkFeedbackWide(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  const probe = async (what: string, field: Locator | null, typed: string, says: RegExp) => {
    of++;
    if (field === null) { notes.push(`${what}: not found`); return; }
    const before = await visibleLines(page);
    await field.fill(typed);
    await field.press("Enter");
    await page.waitForTimeout(250);
    const said = (await newLines(page, before)).filter((l) => says.test(l));
    if (said.length > 0) { got++; notes.push(`${what}: "${said[0]}"`); } else notes.push(`${what}: said nothing`);
    await field.press("Escape").catch(() => {});
  };
  try {
    await loadPart(page);
    await ensureOpen(page, "Lights");
    const power = await openUntilVisible(page, { role: "textbox", name: /^Top softbox: power/i });
    await probe("light power abc", power, "abc", /number/i);
    await probe("light power 99999", power, "99999", /\b(max|most|far|brighter|slider|up to|limit)\b/i);
    // A thousands comma, as English writes it, is not a decimal point.
    const edgeField = await visibleOne(page, { role: "textbox", name: /^Long edge value/ });
    await edgeField?.fill("1,600");
    await edgeField?.press("Enter");
    await page.waitForTimeout(150);
    const edge = await page.evaluate(() => window.booth.doc.output.longEdgePx);
    of++;
    if (edge === 1600) { got++; notes.push("1,600 reads as 1600 px"); } else notes.push(`1,600 became ${edge} px`);
    // An error stays while the bad value does.
    const hex = await visibleOne(page, { role: "textbox", name: /colou?r hex$/i });
    if (hex !== null) {
      await hex.fill("banana");
      await hex.press("Enter");
      await page.waitForTimeout(6500);
      of++;
      const still = (await hex.inputValue()) === "banana" ? await hex.getAttribute("aria-invalid") === "true" && (await visibleLines(page)).some((l) => /not a colou?r/i.test(l)) : true;
      if (still) { got++; notes.push("a refused colour stays explained while it is in the box"); } else notes.push("the explanation of a refused colour vanishes while the bad text stays");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "feedback-wide", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

async function checkOverwriteWide(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  // A message that names what was replaced, or one that offers Undo outside the top bar, says so.
  const saidSince = async (before: readonly string[]) => {
    const said = (await newLines(page, before)).filter((l) => /replac|lost|reset|overwr|changes|undo/i.test(l));
    const offered = await page.locator("main [role=status]").filter({ has: page.locator("xpath=..").getByRole("button", { name: /^Undo/ }) }).count()
      + await page.locator("main").getByRole("button", { name: /^Undo/ }).count();
    return offered > 0 ? [...said, "an Undo is offered"] : said;
  };
  try {
    await loadPart(page);
    // Material over a hand-set gloss.
    await page.evaluate(() => { window.booth.update((d) => { d.filament.gloss = 0.9; }); });
    await page.waitForTimeout(100);
    let before = await visibleLines(page);
    const material = await openUntilVisible(page, { role: "combobox", name: /material|preset/i });
    await material?.selectOption("pla-matte");
    await page.waitForTimeout(250);
    const gloss = await page.evaluate(() => window.booth.doc.filament.gloss);
    if (gloss === 0.9 || (await saidSince(before)).length > 0) { score += 0.25; notes.push(gloss === 0.9 ? "material keeps a set gloss" : "material says it replaced the gloss"); } else notes.push("material reset the gloss without a word");
    // A look over a setup that came from no look.
    await page.evaluate(() => { window.booth.update((d) => { d.lookBase = null; const t = d.studio.lights[0]; if (t !== undefined) t.on = false; }); });
    await page.waitForTimeout(100);
    before = await visibleLines(page);
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await page.waitForTimeout(250);
    if ((await saidSince(before)).length > 0) { score += 0.25; notes.push("a look over a custom setup says so"); } else notes.push("a look replaced a custom setup without a word");
    // A lens and film profile over hand-set sliders.
    await page.evaluate(() => { window.booth.update((d) => { d.output.optics.grain = 0.77; }); });
    await page.waitForTimeout(100);
    before = await visibleLines(page);
    const profile = await openUntilVisible(page, { role: "combobox", name: /profile/i });
    if (profile !== null) {
      const first = await profile.evaluate((el) => (el instanceof HTMLSelectElement ? [...el.options].find((o) => !o.disabled)?.value ?? "" : ""));
      await profile.selectOption(first);
      await page.waitForTimeout(250);
      const grain = await page.evaluate(() => window.booth.doc.output.optics.grain);
      if (grain === 0.77 || (await saidSince(before)).length > 0) { score += 0.25; notes.push("a profile over set sliders says so"); } else notes.push("a profile replaced set sliders without a word");
    } else notes.push("no profile picker");
    // A section's Reset.
    await page.evaluate(() => { window.booth.update((d) => { const t = d.studio.lights.find((l) => l.kind === "area"); if (t !== undefined && t.kind === "area") t.powerW = 33 as never; }); });
    await page.waitForTimeout(150);
    before = await visibleLines(page);
    const reset = await visibleOne(page, { role: "button", name: /^Reset Lights/ });
    if (reset !== null) {
      await reset.click();
      await page.waitForTimeout(250);
      if ((await saidSince(before)).length > 0) { score += 0.25; notes.push("a section reset says what it reset, with undo"); } else notes.push("a section reset wiped edits without a word");
    } else notes.push("no Reset Lights");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "overwrite-wide", score, detail: notes.join("; ") };
}

async function checkPhonePopups(): Promise<Check> {
  const tab = await openTab({ name: "phone", width: 360, height: 640, touch: true });
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    // The full-size photo fits the screen.
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    const zoom = await visibleOne(page, { role: "button", name: /full size/i });
    if (zoom !== null) {
      await zoom.click();
      await page.waitForTimeout(300);
      const fit = await page.evaluate(() => {
        const img = document.querySelector("dialog[open] img");
        if (img === null) return 0;
        const r = img.getBoundingClientRect();
        const w = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0));
        const h = Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
        return (w * h) / Math.max(1, r.width * r.height);
      });
      await page.screenshot({ path: join(OUT, "phone-full-size.png") });
      score += 0.5 * fit;
      notes.push(`${Math.round(fit * 100)} percent of the full-size photo is on screen`);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
    } else notes.push("no full-size view");
    await page.keyboard.press("Escape");
    // A confirmation opened near the foot of the rail stays on screen.
    const resetAll = await openUntilVisible(page, { role: "button", name: /^Reset everything/ });
    if (resetAll !== null) {
      await resetAll.scrollIntoViewIfNeeded();
      await resetAll.click();
      await page.waitForTimeout(250);
      const keep = page.getByRole("button", { name: /keep/i }).first();
      const ok = await keep.count() > 0 && await reachable(keep);
      if (ok) score += 0.5;
      notes.push(ok ? "the Reset everything confirmation is in reach" : "the Reset everything confirmation opens out of reach");
    } else notes.push("no Reset everything");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "phone-popups", score, detail: notes.join("; ") };
}

/** Tab order follows reading order: in the one-column rail, Tab should not jump back up. */
async function checkTabOrder(page: Page): Promise<Check> {
  const r = await page.evaluate(() => {
    const rail = document.querySelector(".rail");
    if (rail === null) return { total: 0, back: [] as string[] };
    const stops = [...rail.querySelectorAll<HTMLElement>("button, input, select, textarea, summary, [tabindex]")]
      .filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.checkVisibility())
      .filter((el) => !(el instanceof HTMLInputElement && (el.type === "hidden" || el.type === "file")))
      .map((el) => {
        const host = el instanceof HTMLInputElement && (el.type === "radio" || el.type === "checkbox") ? el.closest("label") ?? el : el;
        const b = host.getBoundingClientRect();
        return { el, top: b.top, name: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30) };
      })
      .filter((s, i, all) => !(s.el instanceof HTMLInputElement && s.el.type === "radio" && i > 0 && all[i - 1]!.el instanceof HTMLInputElement && (all[i - 1]!.el as HTMLInputElement).name === s.el.name));
    const back: string[] = [];
    for (let i = 1; i < stops.length; i++) if (stops[i]!.top < stops[i - 1]!.top - 12) back.push(`${stops[i - 1]!.name} → ${stops[i]!.name}`);
    return { total: stops.length, back };
  });
  return { id: "tab-order", score: r.total === 0 ? 1 : Math.max(0, 1 - (5 * r.back.length) / r.total), detail: `${r.back.length} jumps back up in ${r.total} rail stops${r.back.length ? `: ${r.back.slice(0, 4).join("; ")}` : ""}`, data: r.back };
}


// ---- version 4 checks ------------------------------------------------------------------

/** Where keyboard focus is, as a short readable name, or "the page". */
const focusName = (page: Page): Promise<string> => page.evaluate(() => {
  const el = document.activeElement;
  return el === null || el === document.body ? "the page" : (el.getAttribute("aria-label") ?? el.textContent ?? el.tagName).trim().slice(0, 40);
});

/** Keyboard work done by pressing Enter where focus lands, not by counting Tabs to the right button. */
async function checkKeyboardLanding(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    // A photo by keyboard: Enter, wait, Enter again saves it.
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    await take.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    await page.waitForTimeout(300);
    const before = tab.downloads.length;
    await page.keyboard.press("Enter");
    await page.waitForTimeout(400);
    if (tab.downloads.length > before) { score += 0.3; notes.push("Enter after a keyboard photo saves it"); } else notes.push(`Enter after a keyboard photo hit ${await focusName(page)}, nothing saved`);
    // Escape in a field drops the typing, not the photo card.
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    const field = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (field !== null) {
      await field.click();
      await field.fill("123");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(200);
      const cardShown = await page.locator(".photo-card").evaluate((e) => e.checkVisibility() && e.getBoundingClientRect().height > 60).catch(() => false);
      if (cardShown) { score += 0.2; notes.push("Escape in a field leaves the photo card"); } else notes.push("Escape in a field also closed the photo card");
    }
    // After a toast's Undo, focus stays somewhere useful.
    await ensureOpen(page, "Lights");
    await page.getByText("Top softbox", { exact: true }).first().click();
    const remove = page.getByRole("button", { name: /^Remove (light|Top softbox)/ }).first();
    await remove.focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    const onUndo = /^undo/i.test(await focusName(page));
    if (onUndo) await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    const after = await focusName(page);
    if (onUndo && /top softbox/i.test(after)) { score += 0.25; notes.push(`after Undo, focus is on ${after}`); }
    else if (onUndo && after !== "the page") { score += 0.1; notes.push(`after Undo, focus is on ${after}, not the light that came back`); } else notes.push(onUndo ? "after Undo, focus falls to the page" : "focus was not on Undo after a removal");
    // A confirmation takes focus when it opens.
    const resetAll = await openUntilVisible(page, { role: "button", name: /^Reset everything/ });
    if (resetAll !== null) {
      await resetAll.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(250);
      const inside = await page.evaluate(() => {
        const box = document.activeElement?.closest("[popover], dialog");
        return box !== null && box !== undefined && (box.matches(":popover-open") || box.matches("dialog[open]"));
      });
      if (inside) { score += 0.25; notes.push(`the Reset everything confirmation takes focus (${await focusName(page)})`); } else notes.push("the Reset everything confirmation leaves focus behind it");
      await page.keyboard.press("Escape");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "keyboard-landing", score, detail: notes.join("; ") };
}

/** Within one row, Tab goes left to right: a row's name comes before the controls to its right. */
async function checkRowOrder(page: Page): Promise<Check> {
  const r = await page.evaluate(() => {
    const rail = document.querySelector(".rail");
    if (rail === null) return { total: 0, back: [] as string[] };
    const stops = [...rail.querySelectorAll<HTMLElement>("button, input, select, textarea, summary, [tabindex]")]
      .filter((el) => el.tabIndex >= 0 && !(el as HTMLButtonElement).disabled && el.checkVisibility())
      .filter((el) => !(el instanceof HTMLInputElement && (el.type === "hidden" || el.type === "file" || el.type === "radio")))
      .map((el) => {
        const host = el instanceof HTMLInputElement && el.type === "checkbox" ? el.closest("label") ?? el : el;
        const b = host.getBoundingClientRect();
        return { top: b.top, mid: b.top + b.height / 2, left: b.left, name: (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24) };
      });
    const back: string[] = [];
    let rows = 0;
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1]!, b = stops[i]!;
      if (Math.abs(a.mid - b.mid) > 8) continue;
      rows++;
      if (b.left < a.left - 4) back.push(`${a.name} → ${b.name}`);
    }
    return { total: rows, back };
  });
  return { id: "row-order", score: r.total === 0 ? 1 : 1 - r.back.length / r.total, detail: `${r.back.length} of ${r.total} steps along a row go right to left${r.back.length ? `: ${r.back.slice(0, 4).join("; ")}` : ""}`, data: r.back };
}

async function checkParsing(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    // A value inside the limits says nothing false about the slider.
    const samples = await openUntilVisible(page, { role: "textbox", name: /^Samples value/ });
    if (samples !== null) {
      of++;
      const before = await visibleLines(page);
      await samples.fill("2048");
      await samples.press("Enter");
      await page.waitForTimeout(200);
      const wrong = (await newLines(page, before)).filter((l) => /past the slider'?s? 1000\b|\b1000\b/.test(l));
      if (wrong.length === 0) { got++; notes.push("2048 samples: no false slider note"); } else notes.push(`2048 samples: "${wrong[0]}"`);
    }
    // Text that is not a number is refused, not read as the digits in it.
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (edge !== null) {
      of++;
      const was = await page.evaluate(() => window.booth.doc.output.longEdgePx);
      const before = await visibleLines(page);
      await edge.fill("12abc34");
      await edge.press("Enter");
      await page.waitForTimeout(200);
      const now = await page.evaluate(() => window.booth.doc.output.longEdgePx);
      const said = (await newLines(page, before)).some((l) => /number/i.test(l));
      if (now === was && said) { got++; notes.push("12abc34 is refused and said so"); } else notes.push(`12abc34 became ${now} px${said ? "" : " without a word"}`);
      await edge.press("Escape");
    }
    // Picking a colour with the swatch clears a refused hex.
    const hex = await openUntilVisible(page, { role: "textbox", name: /colou?r hex$/i });
    if (hex !== null) {
      of++;
      await hex.fill("banana");
      await hex.press("Enter");
      await page.waitForTimeout(150);
      const swatchId = await hex.evaluate((e) => e.parentElement?.querySelector("input[type=color]")?.id ?? "");
      await page.evaluate((id) => {
        const s = document.getElementById(id) as HTMLInputElement | null;
        if (s === null) return;
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
        set?.call(s, "#00ff00");
        s.dispatchEvent(new Event("input", { bubbles: true }));
        s.dispatchEvent(new Event("change", { bubbles: true }));
      }, swatchId);
      await page.waitForTimeout(200);
      const box = await hex.inputValue();
      if (box.toLowerCase() === "#00ff00" && (await hex.getAttribute("aria-invalid")) !== "true") { got++; notes.push("the swatch clears a refused hex"); } else notes.push(`after the swatch the box still reads "${box}"`);
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "parsing", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** A toast's Undo puts back what it announced and keeps what was done since. */
async function checkUndoKeeps(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { d.filament.recipe.ior = 1.6; }); });
    await page.waitForTimeout(100);
    const material = await openUntilVisible(page, { role: "combobox", name: /material|preset/i });
    await material?.selectOption("pla-matte");
    await page.waitForTimeout(200);
    await page.evaluate(() => { window.booth.update((d) => { d.filament.recipe.colorHex = "#123456"; }); });
    await page.waitForTimeout(100);
    const undo = page.locator(".toast").getByRole("button", { name: /^Undo/ }).first();
    if (await undo.count() > 0) {
      await undo.click();
      await page.waitForTimeout(200);
      const f = await page.evaluate(() => ({ preset: window.booth.doc.filament.presetId, ior: window.booth.doc.filament.recipe.ior, colour: window.booth.doc.filament.recipe.colorHex }));
      if (f.ior === 1.6 && f.preset !== "pla-matte") { score += 0.5; notes.push("material Undo brings the material back"); } else notes.push(`material Undo left ${f.preset}, IOR ${f.ior}`);
      if (f.colour === "#123456") { score += 0.5; notes.push("and keeps the colour set since"); } else notes.push(`and lost the colour set since (now ${f.colour})`);
    } else notes.push("no toast with Undo after replacing Advanced material settings");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "undo-keeps", score, detail: notes.join("; ") };
}

/** Nothing sits unseen over the status line or the preview on a phone. */
async function checkPhoneCover(): Promise<Check> {
  const tab = await openTab({ name: "phone", width: 360, height: 640, touch: true });
  const { page } = tab;
  try {
    await loadPart(page);
    const r = await page.evaluate(() => {
      const status = document.querySelector(".status-main");
      if (status === null) return { ok: false, what: "no status line" };
      const b = status.getBoundingClientRect();
      const hit = document.elementFromPoint(b.left + Math.min(20, b.width / 2), b.top + b.height / 2);
      return { ok: hit !== null && (hit === status || status.contains(hit) || hit.closest(".statusline") !== null), what: hit?.className.toString() ?? "nothing" };
    });
    return { id: "phone-cover", score: r.ok ? 1 : 0, detail: r.ok ? "the status line is not covered" : `the status line is covered by ${r.what}` };
  } finally {
    await tab.context.close();
  }
}


// ---- version 5 checks ------------------------------------------------------------------

/** Every slider in the rail moves with the arrow keys, as a keyboard or screen reader user drives it. */
async function checkSliderKeys(page: Page): Promise<Check> {
  const ranges = page.locator(".rail input[type=range]:not(:disabled)");
  const n = await ranges.count();
  const stuck: string[] = [];
  let tried = 0;
  for (let i = 0; i < n; i++) {
    const r = ranges.nth(i);
    if (!(await r.isVisible())) continue;
    tried++;
    const name = (await r.getAttribute("aria-label")) ?? "?";
    const before = await r.getAttribute("aria-valuetext");
    await r.focus();
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(30);
    let after = await r.getAttribute("aria-valuetext");
    if (after === before) {
      // At the top end, the other way must move it.
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowLeft");
      await page.waitForTimeout(30);
      after = await r.getAttribute("aria-valuetext");
    }
    if (after === before) stuck.push(name);
    await page.keyboard.press("Control+z").catch(() => {});
  }
  return { id: "slider-keys", score: tried === 0 ? 1 : 1 - stuck.length / tried, detail: `${stuck.length} of ${tried} sliders do not move with the arrow keys${stuck.length ? `: ${stuck.slice(0, 5).join(", ")}` : ""}`, data: stuck };
}

/** A toggle or button is named by its own words, not by an error or note that happens to sit inside it. */
async function checkNamePurity(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let score = 0;
  try {
    await loadPart(page);
    await ensureOpen(page, "Lights");
    const power = await openUntilVisible(page, { role: "textbox", name: /^Top softbox: power/i });
    if (power !== null) {
      await power.fill("999999");
      await power.press("Enter");
      await page.waitForTimeout(200);
    }
    const r = await page.evaluate(() => {
      const bad: string[] = [];
      for (const b of document.querySelectorAll(".rail button")) {
        if (b.querySelector("p, [role=alert], [role=status]") !== null) bad.push((b.textContent ?? "").trim().slice(0, 40));
        const text = (b.textContent ?? "").replace(/\s+/g, " ").trim();
        if (/[,:]\s*$/.test(text)) bad.push(`"${text}" ends in punctuation`);
      }
      return bad;
    });
    score = r.length === 0 ? 1 : Math.max(0, 1 - 0.25 * r.length);
    notes.push(r.length === 0 ? "no button carries a message or a dangling comma in its name" : r.slice(0, 4).join("; "));
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "name-purity", score, detail: notes.join("; ") };
}

/** Refused text does not outlive a value that changed another way (the slider, Undo, a reset). */
async function checkStaleDraft(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    const range = page.getByRole("slider", { name: /^Long edge/ }).first();
    if (edge !== null) {
      of++;
      await edge.fill("abc");
      await edge.press("Enter");
      await range.focus();
      await page.keyboard.press("PageUp");
      await page.waitForTimeout(200);
      const box = await edge.inputValue();
      const stale = box === "abc" || (await edge.getAttribute("aria-invalid")) === "true";
      if (!stale) { got++; notes.push("moving the slider replaces refused text with the value"); } else notes.push(`after the slider moved the box still reads "${box}"`);
    }
    // Arrow keys in the field replace refused text and its error.
    if (edge !== null) {
      of++;
      await edge.fill("abc");
      await edge.press("Enter");
      await edge.press("ArrowUp");
      await page.waitForTimeout(150);
      const stuck = (await visibleLines(page)).some((l) => /is not a number/.test(l));
      if (!stuck) { got++; notes.push("an arrow key clears the error"); } else notes.push("the error stays after an arrow key set a value");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "stale-draft", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** Focus after Undo never sits on the button that would do the damage again. */
async function checkSafeFocus(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    // A scene removed and put back.
    await page.getByRole("button", { name: "Add scene" }).click();
    await page.waitForTimeout(150);
    const remove = page.getByRole("button", { name: /^Remove/ }).filter({ hasNotText: "light" }).first();
    if (await remove.count() > 0) {
      of++;
      await remove.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(250);
      if (/^undo/i.test(await focusName(page))) await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
      const at = await focusName(page);
      if (!/remove|reset|delete/i.test(at) && at !== "the page") { got++; notes.push(`after a scene comes back, focus is on ${at}`); } else notes.push(`after a scene comes back, focus is on ${at}`);
    }
    // Escape from a field with nothing typed puts the photo card away.
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (edge !== null) {
      of++;
      await edge.focus();
      await page.keyboard.press("Escape");
      await page.waitForTimeout(250);
      const shown = await page.locator(".photo-card").evaluate((e) => e.checkVisibility()).catch(() => false);
      if (!shown) { got++; notes.push("Escape from an idle field puts the photo card away"); } else notes.push("Escape from an idle field leaves the photo card");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "safe-focus", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** Moving the view by keyboard is said, as turning the part is. */
async function checkOrbitSaid(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __said: string[] }).__said = seen;
      new MutationObserver((records) => {
        for (const rec of records) {
          const at = rec.target instanceof Element ? rec.target : rec.target.parentElement;
          const host = at?.closest("[aria-live]:not([aria-live=off]), [role=status], [role=alert]");
          if (host) seen.push((host.textContent ?? "").trim());
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    await page.locator(".canvas-slot").focus();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(1200);
    const said = await page.evaluate(() => (window as unknown as { __said: string[] }).__said);
    const ok = said.some((t) => /\d+\s*°|degrees|above|higher|camera/i.test(t));
    return { id: "orbit-said", score: ok ? 1 : 0, detail: ok ? `orbiting by keyboard is said: "${said.find((t) => /\d/.test(t))}"` : "orbiting by keyboard says nothing" };
  } finally {
    await tab.context.close();
  }
}

/** No sideways scroll on a phone, measured against the screen, not the widened layout viewport. */
async function checkPhoneWidth(): Promise<Check> {
  const notes: string[] = [];
  let ok = 0, of = 0;
  for (const width of [390, 360, 320]) {
    const tab = await openTab({ name: "phone", width, height: 700, touch: true });
    try {
      await loadPart(tab.page);
      of++;
      const w = await tab.page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
      if (w <= width + 1) ok++; else notes.push(`${width} px screen: ${w} px of content`);
    } finally {
      await tab.context.close();
    }
  }
  return { id: "phone-width", score: of === 0 ? 0 : ok / of, detail: notes.length === 0 ? "no sideways scroll at 390, 360 or 320 px" : notes.join("; ") };
}


// ---- version 6 checks ------------------------------------------------------------------

/** Tab presses from Take photo to deep controls: the 50 mm lens chip and the transparent background. */
async function checkKeyboardReach(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let sum = 0;
  try {
    await loadPart(page);
    // A radio group is one Tab stop; inside it the arrow keys move to the choice, one press a step.
    const radioSteps = (want: string) => `(el) => {
      const words = (e) => ((e.closest("label")?.textContent ?? "") + " " + (e.getAttribute("aria-label") ?? "")).trim();
      if (new RegExp(${JSON.stringify(want)}, "i").test(words(el) + " " + (el.textContent ?? ""))) return 0;
      if (!(el instanceof HTMLInputElement) || el.type !== "radio") return -1;
      const group = [...document.querySelectorAll('input[type=radio][name="' + el.name + '"]')];
      const at = group.findIndex((r) => new RegExp(${JSON.stringify(want)}, "i").test(words(r)));
      return at < 0 ? -1 : Math.abs(at - group.indexOf(el));
    }`;
    for (const [what, want, section] of [["the 50 mm lens", "^50\\b", "camera|lens"], ["the transparent background", "transparent", "^(jump to )?look$|backdrop"]] as const) {
      const match = radioSteps(want);
      await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).focus();
      // Opening a section on the way counts: Enter on a header reached by Tab, as a person does.
      let presses = 0;
      let found = false;
      for (; presses < 120 && !found; presses++) {
        await page.keyboard.press("Tab");
        const state = await page.evaluate(({ src, section }) => {
          const el = document.activeElement;
          if (el === null) return "none";
          const steps = (new Function(`return (${src})`)() as (e: Element) => number)(el);
          if (steps >= 0) return `hit:${steps}`;
          // A closed section header or skip link whose words name the target's section is opened.
          // A closed header or a skip link for the section the target is in is opened, as a person would.
          const words = (el.textContent ?? "").toLowerCase().trim();
          if (el.matches("button[aria-expanded='false'], .skip-links button, a[href^='#']") && new RegExp(section).test(words)) return "open";
          // v7: in a toolbar (one Tab stop, arrows inside) a person arrows to the section's button, a press a step.
          const bar = el.closest("[role=toolbar]");
          if (bar !== null) {
            const items = [...bar.querySelectorAll("button")];
            const at = items.findIndex((b) => new RegExp(section).test((b.textContent ?? "").toLowerCase().trim()));
            if (at >= 0) return `bar:${at - items.indexOf(el as HTMLButtonElement)}`;
          }
          return "no";
        }, { src: match, section });
        if (state.startsWith("hit:")) { found = true; presses += Number(state.slice(4)); }
        if (state === "open") { await page.keyboard.press("Enter"); presses++; }
        if (state.startsWith("bar:")) {
          const steps = Number(state.slice(4));
          for (let k = 0; k < Math.abs(steps); k++) await page.keyboard.press(steps > 0 ? "ArrowRight" : "ArrowLeft");
          await page.keyboard.press("Enter");
          presses += Math.abs(steps) + 1;
        }
        // v7: a jump may put focus straight on a control in the section; where it lands is looked at before the next Tab.
        if (state === "open" || state.startsWith("bar:")) {
          await page.waitForTimeout(50);
          const landed = await page.evaluate((src) => {
            const el = document.activeElement;
            return el === null ? -1 : (new Function(`return (${src})`)() as (e: Element) => number)(el);
          }, match);
          if (landed >= 0) { found = true; presses += landed; }
        }
      }
      const s = !found ? 0 : presses <= 15 ? 1 : presses >= 80 ? 0 : 1 - (presses - 15) / 65;
      sum += s;
      notes.push(found ? `${what}: ${presses} key presses` : `${what}: not reached in 120`);
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "keyboard-reach", score: sum / 2, detail: notes.join("; ") };
}

/** One Escape, one thing, in the order a person expects: typing, then a message, then a tool, then the photo card. */
async function checkEscapeOrder(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    const cardShown = () => page.locator(".photo-card").evaluate((e) => e.checkVisibility()).catch(() => false);
    // A message up (Undo's own note), focus elsewhere: Escape takes the message first, the card stays.
    of++;
    await page.evaluate(() => { window.booth.update((d) => { d.output.samples = 64; }); });
    await page.locator("body").press("Control+z");
    await page.waitForTimeout(200);
    const toastUp = await page.locator(".toast").isVisible().catch(() => false);
    if (toastUp) {
      await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      const toastGone = !(await page.locator(".toast").isVisible().catch(() => false));
      if (toastGone && await cardShown()) { got++; notes.push("Escape takes a message before the photo card"); } else notes.push(`Escape: message gone ${toastGone}, card still up ${await cardShown()}`);
    } else notes.push("no message after Ctrl+Z");
    // Typing in a field with the focus tool on: Escape drops the typing only.
    of++;
    const focusButton = await openUntilVisible(page, { role: "button", name: /^Focus on part/ });
    await focusButton?.click();
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (edge !== null) {
      await edge.fill("2000");
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      const toolOn = await page.evaluate(() => document.querySelector(".stage[data-focus-tool]") !== null);
      const box = await edge.inputValue();
      if (toolOn && box !== "2000") { got++; notes.push("Escape drops the typing and leaves the focus tool on"); } else notes.push(`Escape: focus tool still on ${toolOn}, box reads ${box}`);
      await page.keyboard.press("Escape");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "escape-order", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** Clearing a refused box clears its error, and the state on a row's switch is written beside it. */
async function checkClearAndState(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (edge !== null) {
      of++;
      await edge.fill("abc");
      await edge.press("Enter");
      await edge.fill("");
      await edge.press("Enter");
      await page.waitForTimeout(150);
      const stuck = (await visibleLines(page)).some((l) => /is not a number/.test(l));
      if (!stuck) { got++; notes.push("an emptied box loses its error"); } else notes.push("an emptied box keeps its error");
    }
    const sw = await openUntilVisible(page, { role: "switch", name: /^Top softbox(: On)?$/ }).then((l) => l?.elementHandle() ?? null);
    if (sw !== null) {
      of++;
      await sw.evaluate((e) => { (e as HTMLInputElement).click(); });
      await page.waitForTimeout(150);
      const label = await sw.evaluate((e) => (e.closest("label")?.textContent ?? "").trim());
      if (/off/i.test(label)) { got++; notes.push(`an off light's switch reads "${label}"`); } else notes.push(`an off light's switch reads "${label}"`);
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "clear-and-state", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** After a photo is cancelled, the one taken before is still one click away; and on a 1280x720 laptop Save is in reach. */
async function checkCardEdges(): Promise<Check> {
  const notes: string[] = [];
  let got = 0, of = 0;
  const tab = await openTab({ name: "desktop", width: 1280, height: 720, touch: false });
  const { page } = tab;
  try {
    await loadPart(page);
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    await take.click();
    const save = page.getByRole("button", { name: /^Save/ }).first();
    await save.waitFor({ timeout: 15000 });
    of++;
    if (await reachable(save)) { got++; notes.push("Save in reach on a 1280x720 screen"); } else notes.push("Save out of reach on a 1280x720 screen");
    // A second photo, cancelled.
    await take.click();
    await page.getByRole("button", { name: /^Cancel/ }).first().click();
    await page.waitForTimeout(200);
    of++;
    const back = page.locator(".photo-card").getByRole("button", { name: /photo 1|show|back|previous/i }).first();
    if (await back.count() > 0 && await back.isVisible()) { got++; notes.push("after a cancel, the earlier photo is one click away"); } else notes.push("after a cancel, nothing leads back to the earlier photo");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "card-edges", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}


// ---- version 7 checks ------------------------------------------------------------------

/** A section header's own Reset, shown only while the section differs from its default. */
const headerReset = (page: Page, id: string): Locator => page.locator(`[data-section="${id}"] > .disclosure-head button.reset`);
const resetShows = async (page: Page, id: string): Promise<boolean> => (await headerReset(page, id).count()) > 0 && await headerReset(page, id).first().isVisible();

/** The sample part, a real mesh with a size, for checks where the part's size matters (the aperture). */
async function loadSample(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const bytes = await (await fetch("/samples/twist.stl")).arrayBuffer();
    await window.booth.open(new File([bytes], "twist.stl"));
  });
  await page.waitForFunction(() => window.booth.print.status === "ready");
  await page.waitForTimeout(150);
}

/** Each section's marker and Reset cover what is in that section and nothing else. */
async function checkSectionScope(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadSample(page);
    await (await visibleOne(page, { role: "radio", name: /^Transparent/ }))?.click();
    await page.waitForTimeout(100);
    of++;
    if (!(await resetShows(page, "photo"))) { got++; notes.push("Transparent marks only Look"); } else notes.push("Transparent also marks Photo settings as changed");
    await (await openUntilVisible(page, { role: "radio", name: "High", exact: true }))?.click();
    await page.waitForTimeout(100);
    if (await resetShows(page, "photo")) {
      of++;
      await headerReset(page, "photo").first().click();
      await page.waitForTimeout(100);
      const still = await page.evaluate(() => window.booth.doc.output.transparentBackground);
      if (still) { got++; notes.push("Reset Photo settings keeps the transparent background"); } else notes.push("Reset Photo settings turns the transparent background off");
    } else notes.push("no Reset on Photo settings after choosing High");
    await (await openUntilVisible(page, { role: "radio", name: "16:9", exact: true }))?.click();
    await page.waitForTimeout(100);
    of++;
    if (!(await resetShows(page, "camera"))) { got++; notes.push("a new shape leaves Camera and lens unmarked"); } else notes.push("a new shape marks Camera and lens as changed");
    await ensureOpen(page, "Camera and lens");
    const before = await page.evaluate(() => window.booth.doc.camera.elevation);
    const angle = page.locator('[data-section="camera"]').getByRole("textbox", { name: /^(Height|Height angle|Elevation|Angle above (the )?floor|Camera height) value/i }).first();
    if (await angle.count() > 0) {
      await angle.fill(String(Math.round(before) + 25));
      await angle.press("Enter");
      await page.waitForTimeout(100);
      of++;
      if (await resetShows(page, "camera")) {
        got++;
        notes.push("moving the camera marks Camera and lens");
        of++;
        await headerReset(page, "camera").first().click();
        await page.waitForTimeout(100);
        const after = await page.evaluate(() => window.booth.doc.camera.elevation);
        if (Math.abs(after - before) < 0.5) { got++; notes.push("its Reset puts the camera back"); } else notes.push(`its Reset leaves the camera at ${after.toFixed(0)}°`);
      } else notes.push("moving the camera leaves Camera and lens unmarked");
    } else notes.push("no camera angle field");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "section-scope", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** What a control shows follows the document: no choice or typing outlives a look, a scene, an Undo or a zero. */
async function checkStaleChoice(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  const customChecked = () => page.getByRole("radio", { name: "Custom", exact: true }).isChecked().catch(() => false);
  try {
    await loadPart(page);
    await (await visibleOne(page, { role: "radio", name: "Custom", exact: true }))?.click();
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await page.waitForTimeout(100);
    of++;
    if (!(await customChecked())) { got++; notes.push("a new look drops Custom"); } else notes.push("Custom stays picked after a new look");
    await (await visibleOne(page, { role: "radio", name: "Custom", exact: true }))?.click();
    await (await visibleOne(page, { role: "button", name: "Add scene" }))?.click();
    await page.waitForTimeout(100);
    of++;
    if (!(await customChecked())) { got++; notes.push("a new scene drops Custom"); } else notes.push("Custom stays picked in a new scene");
    const name = page.getByRole("textbox", { name: /^(Scene )?name$/i }).first();
    if (await name.count() > 0) {
      await name.fill("Blue");
      await name.press("Enter");
      await name.fill("");
      await name.press("Enter");
      await (await visibleOne(page, { role: "button", name: "Undo", exact: true }))?.click();
      await page.waitForTimeout(150);
      of++;
      const r = await page.evaluate(() => {
        const box = document.querySelector<HTMLInputElement>("#scene-name");
        return { box: box?.value ?? null, scene: window.booth.scenes.find((s) => s.id === window.booth.activeSceneId)?.name ?? null, err: box?.getAttribute("aria-invalid") === "true" };
      });
      if (r.box === r.scene && !r.err) { got++; notes.push("Undo of a rename shows in the name box"); } else notes.push(`after Undo the name box reads "${r.box}" for "${r.scene}", error ${r.err}`);
    } else notes.push("no scene name box");
    const scrim = await page.evaluate(() => window.booth.doc.studio.lights.find((l) => l.kind === "scrim")?.name ?? null);
    if (scrim !== null) {
      const field = await openUntilVisible(page, { role: "textbox", name: new RegExp(`^${scrim}: brightness`) });
      if (field !== null) {
        await field.fill("0");
        await field.press("Enter");
        await field.fill("3");
        await field.press("Enter");
        await page.waitForTimeout(100);
        of++;
        const bottom = await page.evaluate(() => { const s = window.booth.doc.studio.lights.find((l) => l.kind === "scrim"); return s?.kind === "scrim" ? s.bottomRadiance : -1; });
        if (bottom > 0) { got++; notes.push("a scrim turned to 0 and back keeps its fade"); } else notes.push("a scrim turned to 0 and back loses its fade for good");
      } else notes.push("no scrim brightness field");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "stale-choice", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** No switch is named with a state it is not in ("On" while off). */
async function checkStateNames(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { const t = d.studio.lights[0]; if (t) t.on = false; }); });
    await openEverything(page);
    const r = await page.evaluate(() => {
      const nameOf = (el: Element): string => {
        const own = el.getAttribute("aria-label");
        if (own !== null) return own;
        const by = el.getAttribute("aria-labelledby");
        if (by !== null) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
        const label = el.closest("label");
        if (label === null) return "";
        const copy = label.cloneNode(true) as Element;
        for (const hidden of copy.querySelectorAll("[aria-hidden=true]")) hidden.remove();
        return copy.textContent ?? "";
      };
      const bad: string[] = [];
      let total = 0;
      for (const el of document.querySelectorAll("[role=switch]")) {
        total++;
        const on = el instanceof HTMLInputElement ? el.checked : el.getAttribute("aria-checked") === "true";
        const name = nameOf(el).trim();
        if ((/\bon\b/i.test(name) && !/\boff\b/i.test(name) && !on) || (/\boff\b/i.test(name) && !/\bon\b/i.test(name) && on)) bad.push(`${name} (${on ? "on" : "off"})`);
      }
      return { total, bad };
    });
    return { id: "state-names", score: r.total === 0 ? 1 : 1 - r.bad.length / r.total, detail: r.bad.length === 0 ? `none of ${r.total} switches is named with a state it is not in` : `named against their state: ${r.bad.join(", ")}` };
  } finally {
    await tab.context.close();
  }
}

/** A message is written into a live region that was already there, so screen readers say it. */
async function checkLiveReady(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  const mark = () => page.evaluate(() => {
    for (const el of document.querySelectorAll("[aria-live]:not([aria-live=off]), [role=status], [role=alert], [role=log]")) el.setAttribute("data-was-live", "");
  });
  const saidIn = (re: RegExp) => page.evaluate((src) => [...document.querySelectorAll("[data-was-live]")].some((el) => new RegExp(src, "i").test(el.textContent ?? "")), re.source);
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { d.output.samples = 64; }); });
    await mark();
    await page.locator("body").press("Control+z");
    await page.waitForTimeout(200);
    of++;
    if (await saidIn(/undid/)) { got++; notes.push("Undo's note lands in a waiting live region"); } else notes.push("Undo's note arrives with its own new live region");
    await (await openUntilVisible(page, { role: "radio", name: "High", exact: true }))?.click();
    await page.waitForTimeout(100);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    await mark();
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await page.evaluate(() => { window.booth.update((d) => { const t = d.studio.lights[0]; if (t?.kind === "area") t.powerW = 33 as typeof t.powerW; }); });
    await (await visibleOne(page, { role: "radio", name: "Studio", exact: true }))?.click();
    await page.waitForTimeout(200);
    of++;
    if (await saidIn(/switched/)) { got++; notes.push("a look's replacement note lands in a waiting live region"); } else notes.push("a look's replacement note arrives with its own new live region");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "live-ready", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** Escape closes what focus is in: the photo card when focus is in it; a banner before the card when it is not. */
async function checkEscapeInCard(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  const cardShown = () => page.locator(".photo-card").evaluate((e) => e.checkVisibility()).catch(() => false);
  try {
    await loadPart(page);
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    await take.click();
    const save = page.getByRole("button", { name: /^Save/ }).first();
    await save.waitFor({ timeout: 15000 });
    await save.focus();
    await page.evaluate(() => { window.booth.update((d) => { d.output.samples = 64; }); });
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(200);
    const toast = await page.locator(".toast").isVisible().catch(() => false);
    const inCard = await page.evaluate(() => document.querySelector(".photo-card")?.contains(document.activeElement) ?? false);
    of++;
    if (toast && inCard) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      if (!(await cardShown())) { got++; notes.push("Escape in the card closes the card, though a message is up"); } else notes.push("Escape in the card takes the message first; the card stays");
    } else notes.push(`setup: message up ${toast}, focus in card ${inCard}`);
    // A banner up and focus outside the card: the banner goes first.
    if (!(await cardShown())) await take.click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    if (await page.locator(".toast").isVisible().catch(() => false)) await page.locator(".toast").getByRole("button", { name: "Dismiss" }).click();
    await page.evaluate(async () => { await window.booth.open(new File(["hello"], "notes.txt")).catch(() => {}); });
    await page.waitForTimeout(300);
    await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); });
    // v8: with a part open the banner says "That did not work."; and a setup that misses scores 0, not nothing.
    const banner = () => page.locator(".stage .banner[role=alert]").first().isVisible().catch(() => false);
    of++;
    if (await banner() && await cardShown()) {
      await page.keyboard.press("Escape");
      await page.waitForTimeout(150);
      if (!(await banner()) && await cardShown()) { got++; notes.push("Escape takes an error banner before the card"); } else notes.push(`Escape: banner gone ${!(await banner())}, card up ${await cardShown()}`);
    } else notes.push("setup: no banner with the card up");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "escape-in-card", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** After a removal's message is dismissed, by Escape or its Dismiss button, focus is on something on screen. */
async function checkFocusHome(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  const where = () => page.evaluate(() => {
    const el = document.activeElement;
    if (el === null || el === document.body) return "nowhere";
    return el.checkVisibility() ? "ok" : `hidden ${el.textContent?.trim().slice(0, 20)}`;
  });
  try {
    await loadPart(page);
    for (const how of ["Escape", "Dismiss"] as const) {
      const name = await page.evaluate((i) => window.booth.doc.studio.lights[i]?.name ?? null, 0);
      if (name === null) break;
      const remove = await openUntilVisible(page, { role: "button", name: `Remove light: ${name}` });
      if (remove === null) { notes.push(`no Remove for ${name}`); continue; }
      await remove.focus();
      await page.keyboard.press("Enter");
      await page.waitForTimeout(200);
      of++;
      if (how === "Escape") await page.keyboard.press("Escape");
      else { await page.locator(".toast").getByRole("button", { name: "Dismiss" }).focus(); await page.keyboard.press("Enter"); }
      await page.waitForTimeout(200);
      const w = await where();
      if (w === "ok") { got++; notes.push(`after ${how}, focus is on screen`); } else notes.push(`after ${how}, focus is ${w}`);
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "focus-home", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** On a phone, a tap on another rail control right after typing lands on that control, not on what slid under the finger. */
async function checkPhoneTap(): Promise<Check> {
  const tab = await openTab(PHONE);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    for (const [what, target, ok] of [
      ["the High quality chip", { role: "radio", name: "High", exact: true }, () => page.evaluate(() => window.booth.doc.output.samples === 128)],
      ["Add scene", { role: "button", name: "Add scene" }, () => page.evaluate(() => window.booth.scenes.length === 2)],
    ] as const) {
      const field = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
      if (field === null) { notes.push("no Long edge box"); break; }
      await field.scrollIntoViewIfNeeded();
      await field.tap();
      await page.waitForTimeout(150);
      const el = await visibleOne(page, target as Target);
      if (el === null) { notes.push(`no ${what}`); continue; }
      await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(100);
      const box = await el.boundingBox();
      if (box === null) { notes.push(`${what} has no box`); continue; }
      of++;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await page.waitForTimeout(250);
      if (await ok()) { got++; notes.push(`a tap on ${what} after typing lands`); } else notes.push(`a tap on ${what} after typing misses`);
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "phone-tap", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** Tab stops between the preview's own buttons and the first choice in the rail, both ways. */
async function checkTabTax(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let sum = 0, of = 0;
  const score = (n: number | null) => n === null ? 0 : n <= 4 ? 1 : n >= 14 ? 0 : 1 - (n - 4) / 10;
  try {
    await loadPart(page);
    await page.getByRole("button", { name: /^Turn right/ }).focus();
    let n: number | null = null;
    for (let i = 1; i <= 40; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.closest('[data-section="look"] .section-body') !== null && document.activeElement?.closest('[data-section="look"] .section-body') !== undefined)) { n = i; break; }
    }
    sum += score(n); of++;
    notes.push(n === null ? "the Look choices not reached from the preview in 40 Tabs" : `${n} Tabs from the preview to the first Look choice`);
    let back: number | null = null;
    for (let i = 1; i <= 40; i++) {
      await page.keyboard.press("Shift+Tab");
      if (await page.evaluate(() => document.activeElement?.closest(".stage") !== null && document.activeElement?.closest(".stage") !== undefined)) { back = i; break; }
    }
    sum += score(back); of++;
    notes.push(back === null ? "the preview not reached back in 40 Tabs" : `${back} Shift+Tabs back to the preview`);
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "tab-tax", score: of === 0 ? 0 : sum / of, detail: notes.join("; ") };
}

/** Seconds in a duration as formatDuration writes it. */
function secondsIn(text: string): number | null {
  const m = /About (\d+) (second|minute|hour)s?/i.exec(text) ?? null;
  const mixed = /About (\d+) min (\d+) s/i.exec(text);
  if (mixed !== null) return Number(mixed[1]) * 60 + Number(mixed[2]);
  if (m === null) return null;
  return Number(m[1]) * (m[2]!.toLowerCase() === "second" ? 1 : m[2]!.toLowerCase() === "minute" ? 60 : 3600);
}

/** The time a quality is said to take follows the photo's size, not only its samples. */
async function checkEstimate(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    const hint = () => page.locator('[data-section="photo"]').innerText();
    const first = secondsIn(await hint());
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (edge === null) return { id: "estimate", score: 0, detail: "no Long edge box" };
    const long = await page.evaluate(() => window.booth.doc.output.longEdgePx);
    await edge.fill(String(long * 4));
    await edge.press("Enter");
    await page.waitForTimeout(150);
    const second = secondsIn(await hint());
    if (first === null || second === null) return { id: "estimate", score: 0, detail: `no time said: before ${first}, after ${second}` };
    const ok = second >= first * 4;
    return { id: "estimate", score: ok ? 1 : 0, detail: `about ${first} s at ${long} px, about ${second} s at ${long * 4} px` };
  } catch (e) {
    return { id: "estimate", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** axe-core with the states people put the rail in: a light off, a custom backdrop colour open. */
async function checkStatesAxe(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { for (const l of d.studio.lights) l.on = false; }); });
    await (await visibleOne(page, { role: "radio", name: "Custom", exact: true }))?.click();
    await page.waitForTimeout(150);
    const c = await checkAxe(page);
    return { ...c, id: "states-axe" };
  } finally {
    await tab.context.close();
  }
}

/** Undo and Redo of a look say which look, not "several sections". */
async function checkUndoSays(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0;
  try {
    await loadPart(page);
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await page.waitForTimeout(100);
    for (const keys of ["Control+z", "Control+Shift+z"]) {
      await page.locator("body").press(keys);
      await page.waitForTimeout(200);
      const said = (await page.locator(".toast").innerText().catch(() => "")).split("\n")[0] ?? "";
      if (/dark|studio/i.test(said)) { got++; notes.push(`${keys}: "${said}"`); } else notes.push(`${keys} says only "${said}"`);
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "undo-says", score: got / 2, detail: notes.join("; ") };
}

/** Backdrop swatches stay small, keep their pattern on hover, and Custom does not look like Transparent. */
async function checkSwatches(): Promise<Check> {
  const notes: string[] = [];
  let got = 0, of = 0;
  for (const view of [DESKTOP, PHONE]) {
    const tab = await openTab(view);
    const { page } = tab;
    try {
      await loadPart(page);
      const r = await page.evaluate(() => {
        const sw = [...document.querySelectorAll(".swatch")].filter((s) => s.checkVisibility());
        const big = sw.map((s) => s.getBoundingClientRect()).filter((b) => Math.max(b.width, b.height) > 20).length;
        const bg = (label: string) => {
          const chip = [...document.querySelectorAll("label")].find((l) => (l.textContent ?? "").trim() === label);
          const s = chip?.querySelector(".swatch");
          return s === null || s === undefined ? null : getComputedStyle(s).backgroundImage + getComputedStyle(s).backgroundColor;
        };
        return { n: sw.length, big, custom: bg("Custom"), transparent: bg("Transparent") };
      });
      of++;
      if (r.n > 0 && r.big === 0) { got++; notes.push(`${view.name}: ${r.n} swatches, none over 20 px`); } else notes.push(`${view.name}: ${r.big} of ${r.n} swatches over 20 px`);
      if (view === DESKTOP) {
        of++;
        if (r.custom !== null && r.custom !== r.transparent) { got++; notes.push("Custom's swatch differs from Transparent's"); } else notes.push("Custom's swatch looks like Transparent's");
        const chip = page.locator("label").filter({ hasText: /^Transparent$/ }).first();
        await chip.hover();
        await page.waitForTimeout(100);
        const hovered = await chip.evaluate((l) => { const s = l.querySelector(".swatch"); return s === null ? null : getComputedStyle(s).backgroundImage + getComputedStyle(s).backgroundColor; });
        of++;
        if (hovered === r.transparent) { got++; notes.push("a swatch keeps its pattern on hover"); } else notes.push("a swatch changes on hover");
      }
    } catch (e) {
      notes.push(errorText(e));
    } finally {
      await tab.context.close();
    }
  }
  return { id: "swatches", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** While another photo renders, a thumbnail either shows its photo or says it cannot yet; it never does nothing. */
async function checkTrayLive(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    await take.click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    await take.click();
    await page.waitForTimeout(150);
    const thumb = page.locator(".photo-card .thumbs button").first();
    if (await thumb.count() === 0) return { id: "tray-live", score: 0, detail: "no tray while a second photo runs" };
    const off = await thumb.evaluate((b) => (b as HTMLButtonElement).disabled || b.getAttribute("aria-disabled") === "true");
    if (off) return { id: "tray-live", score: 1, detail: "the tray says it waits for the photo in progress" };
    await thumb.click();
    await page.waitForTimeout(150);
    const shows = await page.locator(".photo-card img[alt^='Finished photo']").first().isVisible().catch(() => false);
    return { id: "tray-live", score: shows ? 1 : 0, detail: shows ? "a thumbnail shows its photo while another renders" : "a thumbnail does nothing while another photo renders" };
  } catch (e) {
    return { id: "tray-live", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}


// ---- version 8 checks ------------------------------------------------------------------

/** A finished photo looked at while another rendered does not take over the next photo; Back keeps focus. */
async function checkPeekReset(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    await take.click();
    await page.getByRole("button", { name: /^Save/ }).first().waitFor({ timeout: 15000 });
    await take.click();
    await page.waitForTimeout(150);
    const thumb = page.locator(".photo-card .thumbs button").first();
    of++;
    if (await thumb.count() > 0) {
      await thumb.click();
      await page.waitForTimeout(150);
      const back = page.locator(".photo-card").getByRole("button", { name: /back to the photo|in progress/i }).first();
      if (await back.count() > 0 && await back.isVisible()) {
        await back.focus();
        await page.keyboard.press("Enter");
        await page.waitForTimeout(150);
        const ok = await page.evaluate(() => document.activeElement !== null && document.activeElement !== document.body && document.activeElement.checkVisibility());
        if (ok) { got++; notes.push("Back to the photo in progress keeps focus"); } else notes.push("Back to the photo in progress drops focus to the page");
        await thumb.click();
      } else notes.push("no way back to the photo in progress");
    } else notes.push("no tray while a photo renders");
    // Let the second photo finish while the first is looked at, then take a third.
    await page.waitForFunction(() => document.querySelectorAll(".photo-card .thumbs button").length >= 2, undefined, { timeout: 15000 });
    await take.click();
    await page.waitForTimeout(200);
    of++;
    const progress = await page.locator(".photo-card progress").isVisible().catch(() => false);
    if (progress) { got++; notes.push("a new photo shows its own progress"); } else notes.push("a new photo opens on an old one");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "peek-reset", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** Removing a scene waiting in Render all's queue leaves the rest of the queue to finish. */
async function checkQueuePrune(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.addScene(); window.booth.addScene(); });
    await page.waitForTimeout(150);
    await page.getByRole("button", { name: /^Render all/ }).click();
    await page.waitForTimeout(200);
    await page.evaluate(() => { const last = window.booth.scenes[window.booth.scenes.length - 1]; if (last) window.booth.removeScene(last.id); });
    await page.waitForFunction(() => {
      const card = document.querySelector(".photo-card");
      return card !== null && (card.getAttribute("data-phase") === "failed" || (card.getAttribute("data-phase") === "idle" && document.querySelectorAll(".photo-card .thumbs button").length >= 2));
    }, undefined, { timeout: 20000 });
    const failed = await page.locator(".photo-card").getAttribute("data-phase") === "failed";
    const text = failed ? (await page.locator(".photo-card").innerText()).split("\n").find((l) => /failed/i.test(l)) ?? "" : "";
    return { id: "queue-prune", score: failed ? 0 : 1, detail: failed ? `the queue fails on the removed scene: ${text}` : "the queue skips the removed scene and finishes" };
  } catch (e) {
    return { id: "queue-prune", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** Camera and lens: a zoom marks it; a lens chip leaves Distance at its own default; Reset of Photo settings after a shape change leaves the camera unmarked. */
async function checkCameraScope(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadSample(page);
    of++;
    await (await openUntilVisible(page, { role: "radio", name: "16:9", exact: true }))?.click();
    await (await openUntilVisible(page, { role: "radio", name: "High", exact: true }))?.click();
    await page.waitForTimeout(100);
    if (await resetShows(page, "photo")) {
      await headerReset(page, "photo").first().click();
      await page.waitForTimeout(100);
      if (!(await resetShows(page, "camera"))) { got++; notes.push("Reset Photo settings after a new shape leaves Camera and lens unmarked"); } else notes.push("Reset Photo settings after a new shape marks Camera and lens");
    } else notes.push("no Reset on Photo settings");
    await ensureOpen(page, "Camera and lens");
    of++;
    const fifty = await visibleOne(page, { role: "radio", name: /^50\b/ });
    if (fifty !== null) {
      await fifty.click();
      await page.waitForTimeout(100);
      const stray = await page.locator('[data-section="camera"]').getByRole("button", { name: /^Reset Distance/ }).count();
      if (stray === 0) { got++; notes.push("a lens chip keeps the framing, so Distance has nothing to reset"); } else notes.push("a lens chip leaves Distance off its own default");
      await (await visibleOne(page, { role: "radio", name: /^85\b/ }))?.click();
    } else notes.push("no 50 mm chip");
    await page.waitForTimeout(100);
    of++;
    // The stand-in viewport has no wheel zoom; the preview's own minus key zooms out through the app.
    const preview = page.getByRole("group", { name: /^Preview/ });
    await preview.focus();
    for (let i = 0; i < 3; i++) await page.keyboard.press("-");
    await page.waitForTimeout(250);
    if (await resetShows(page, "camera")) { got++; notes.push("zooming the preview marks Camera and lens"); } else notes.push("zooming the preview leaves Camera and lens unmarked");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "camera-scope", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** A refused value's error belongs to its scene and goes with a section Reset. */
async function checkFieldErrors(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  const refused = async () => (await visibleLines(page)).some((l) => /is not a (number|colour)/.test(l));
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.addScene(); });
    await page.waitForTimeout(150);
    const edge = await openUntilVisible(page, { role: "textbox", name: /^Long edge value/ });
    if (edge !== null) {
      await edge.fill("abc");
      await edge.press("Enter");
      await page.waitForTimeout(100);
      of++;
      await page.locator(".scenes button").first().click();
      await page.waitForTimeout(150);
      if (!(await refused())) { got++; notes.push("an error stays with its scene"); } else notes.push("an error follows to another scene");
    }
    const colour = await openUntilVisible(page, { role: "textbox", name: "Filament: Colour hex", exact: true });
    if (colour !== null) {
      await colour.fill("banana");
      await colour.press("Enter");
      await page.waitForTimeout(100);
      // The filament itself may be untouched: Reset is offered once anything in it changed.
      await page.evaluate(() => { window.booth.update((d) => { d.filament.bed = "smooth"; }); });
      await page.waitForTimeout(100);
      if (await resetShows(page, "filament")) {
        of++;
        await headerReset(page, "filament").first().click();
        await page.waitForTimeout(150);
        if (!(await refused())) { got++; notes.push("a section Reset clears refused typing"); } else notes.push("refused typing outlives a section Reset");
      } else notes.push("no Reset on Filament");
    }
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "field-errors", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** A message after a mouse click goes on its own: it does not take focus and hold itself up. */
async function checkToastMouse(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await (await openUntilVisible(page, { role: "radio", name: "High", exact: true }))?.click();
    await page.waitForTimeout(100);
    await headerReset(page, "photo").first().click();
    await page.mouse.move(10, 400);
    await page.waitForTimeout(200);
    const inToast = await page.evaluate(() => document.querySelector(".toast")?.contains(document.activeElement) ?? false);
    await page.waitForTimeout(10600);
    const still = await page.locator(".toast").isVisible().catch(() => false);
    const score = (inToast ? 0 : 0.5) + (still ? 0 : 0.5);
    return { id: "toast-mouse", score, detail: `after a click, focus ${inToast ? "moved into" : "stayed out of"} the message, and it ${still ? "is still up after 10.6 s" : "went by itself"}` };
  } catch (e) {
    return { id: "toast-mouse", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** Undo of Reset everything is not reported as a change of look. */
async function checkUndoWide(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await page.evaluate(() => { window.booth.update((d) => { d.output.samples = 128; d.filament.gloss = 0.9; }); });
    const reset = await openUntilVisible(page, { role: "button", name: /^Reset everything/ });
    if (reset === null) return { id: "undo-wide", score: 0, detail: "no Reset everything" };
    await reset.click();
    await page.locator("dialog[open]").getByRole("button", { name: /^Reset/ }).last().click();
    await page.waitForTimeout(150);
    await page.locator("body").press("Control+z");
    await page.waitForTimeout(200);
    const said = (await page.locator(".toast").innerText().catch(() => "")).split("\n")[0] ?? "";
    const ok = !/switch to/i.test(said);
    return { id: "undo-wide", score: ok ? 1 : 0, detail: `Undo of Reset everything says "${said}"` };
  } catch (e) {
    return { id: "undo-wide", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** A changed look can be put back as it was in one step, from the Look section. */
async function checkReapplyLook(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { const t = d.studio.lights.find((l) => l.id === "top"); if (t?.kind === "area") t.powerW = 40 as typeof t.powerW; }); });
    await page.waitForTimeout(100);
    const look = page.locator('[data-section="look"]');
    await look.getByRole("radio", { name: "Studio", exact: true }).evaluate((e) => { (e.closest("label") as HTMLElement | null)?.click(); });
    await page.waitForTimeout(100);
    let back = await page.evaluate(() => !window.booth.lookModified);
    if (!back) {
      const button = look.getByRole("button", { name: /reapply|put back|restore/i }).first();
      if (await button.count() > 0 && await button.isVisible()) { await button.click(); await page.waitForTimeout(100); back = await page.evaluate(() => !window.booth.lookModified); }
    }
    return { id: "reapply-look", score: back ? 1 : 0, detail: back ? "a changed look is put back in one step from Look" : "no one-step way to put the current look back" };
  } catch (e) {
    return { id: "reapply-look", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** Escape leaves the skip toolbar, and coming back starts at its first section. */
async function checkSkipEscape(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0, of = 0;
  try {
    await loadPart(page);
    const first = page.locator(".skip-links button").first();
    if (await first.count() === 0) return { id: "skip-escape", score: 1, detail: "no skip toolbar" };
    await first.focus();
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    of++;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(100);
    const shown = await page.evaluate(() => { const b = document.querySelector(".skip-links")?.getBoundingClientRect(); return b !== undefined && b.height > 2; });
    if (!shown) { got++; notes.push("Escape puts the toolbar away"); } else notes.push("Escape leaves the toolbar over the rail");
    of++;
    await page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO }).focus();
    for (let i = 0; i < 30; i++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement?.closest(".skip-links") !== null && document.activeElement?.closest(".skip-links") !== undefined)) break;
    }
    const at = await page.evaluate(() => document.activeElement?.textContent ?? "");
    if (/look/i.test(at)) { got++; notes.push("coming back starts at Look"); } else notes.push(`coming back starts at "${at}"`);
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "skip-escape", score: of === 0 ? 0 : got / of, detail: notes.join("; ") };
}

/** On a touch screen the focus tool says Tap and has its own Cancel, since there is no Escape key. */
async function checkFocusTouch(): Promise<Check> {
  const tab = await openTab(PHONE);
  const { page } = tab;
  try {
    await loadPart(page);
    const tool = await openUntilVisible(page, { role: "button", name: /^Focus on part/ });
    if (tool === null) return { id: "focus-touch", score: 0, detail: "no focus tool" };
    await tool.tap();
    await page.waitForTimeout(150);
    const pill = await page.locator(".stage").innerText();
    const tapWords = /tap/i.test(pill) && !/click the part/i.test(pill);
    const cancel = page.locator(".stage").getByRole("button", { name: /cancel|stop|done/i }).first();
    let cancelled = false;
    if (await cancel.count() > 0 && await cancel.isVisible()) {
      await cancel.tap();
      await page.waitForTimeout(150);
      cancelled = await page.evaluate(() => document.querySelector(".stage[data-focus-tool]") === null);
    }
    return { id: "focus-touch", score: (tapWords ? 0.5 : 0) + (cancelled ? 0.5 : 0), detail: `touch words ${tapWords}, a Cancel on the preview ${cancelled}` };
  } catch (e) {
    return { id: "focus-touch", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** A switch that shows its state in words carries that word in its name (voice control says what it sees), and never the other one. */
async function checkSwitchWords(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { const t = d.studio.lights[0]; if (t) t.on = false; }); });
    await page.waitForTimeout(100);
    const r = await page.evaluate(() => {
      let total = 0;
      const bad: string[] = [];
      for (const el of document.querySelectorAll<HTMLInputElement>("[role=switch]")) {
        const label = el.closest("label");
        if (label === null || !label.checkVisibility()) continue;
        const shown = (label.textContent ?? "").replace(/\s+/g, " ").trim();
        if (!/^(on|off)$/i.test(shown)) continue;
        total++;
        const name = (el.getAttribute("aria-label") ?? "").toLowerCase();
        if (!new RegExp(`\\b${shown.toLowerCase()}\\b`).test(name)) bad.push(`"${shown}" named "${el.getAttribute("aria-label")}"`);
      }
      return { total, bad };
    });
    return { id: "switch-words", score: r.total === 0 ? 1 : 1 - r.bad.length / r.total, detail: r.bad.length === 0 ? `${r.total} switches carry the state they show` : `named without the word they show: ${r.bad.slice(0, 4).join(", ")}` };
  } finally {
    await tab.context.close();
  }
}

/** Two photos never get one file name: not in the same minute, not in two scenes. */
async function checkFileNames(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  const notes: string[] = [];
  let got = 0;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.addScene(); });
    await page.waitForTimeout(150);
    await page.getByRole("button", { name: /^Render all/ }).click();
    await page.waitForFunction(() => document.querySelectorAll(".photo-card .thumbs button").length >= 2 && document.querySelector(".photo-card")?.getAttribute("data-phase") === "idle", undefined, { timeout: 20000 });
    const names: string[] = [];
    for (const thumb of await page.locator(".photo-card .thumbs button").all()) {
      await thumb.click();
      await page.waitForTimeout(100);
      names.push(await page.locator(".photo-card img[alt^='Finished photo']").first().getAttribute("alt") ?? "");
    }
    const files = names.map((n) => n.replace(/^Finished photo,\s*/, ""));
    if (new Set(files).size === files.length) { got++; notes.push(`distinct: ${files.join(", ")}`); } else notes.push(`the same name twice: ${files.join(", ")}`);
    const scenes = await page.evaluate(() => window.booth.scenes.map((s) => s.name));
    if (files.every((f, i) => f.includes(scenes[i]?.replace(/\s+/g, "") ?? "?") || f.toLowerCase().includes((scenes[i] ?? "?").toLowerCase()) || f.toLowerCase().includes((scenes[i] ?? "?").toLowerCase().replace(/\s+/g, "-")))) { got++; notes.push("each carries its scene's name"); } else notes.push("the scene is not in the file name");
  } catch (e) {
    notes.push(errorText(e));
  } finally {
    await tab.context.close();
  }
  return { id: "file-names", score: got / 2, detail: notes.join("; ") };
}

/** A new prop stands beside the part, not over it. */
async function checkPropClear(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadSample(page);
    const add = await openUntilVisible(page, { role: "button", name: /^Add prop/ });
    if (add === null) return { id: "prop-clear", score: 0, detail: "no Add prop" };
    await add.click();
    await page.getByRole("button", { name: /^Cube/ }).first().click();
    await page.waitForTimeout(150);
    const r = await page.evaluate(() => {
      const part = window.booth.scene.part?.mesh.bboxM;
      const prop = window.booth.doc.props[window.booth.doc.props.length - 1];
      if (part === undefined || prop === undefined) return null;
      const half = [0, 1].map((k) => (prop.size[k]! * prop.scale[k]!) / 2);
      // The part sits on the floor centred on the origin: its footprint is its bounding box less its centre.
      const pw = [(part.max[0] - part.min[0]) / 2, (part.max[1] - part.min[1]) / 2];
      const overlap = [0, 1].every((k) => Math.abs(prop.location[k]!) < half[k]! + pw[k]!);
      return { overlap, at: prop.location.map((v) => v.toFixed(3)).join(", ") };
    });
    if (r === null) return { id: "prop-clear", score: 0, detail: "no prop or part" };
    return { id: "prop-clear", score: r.overlap ? 0 : 1, detail: r.overlap ? `a new cube stands over the part (at ${r.at})` : `a new cube stands beside the part (at ${r.at})` };
  } catch (e) {
    return { id: "prop-clear", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** From deep in the rail, the keys to take a photo: a shortcut named on the button, or Shift+Tab back to it. */
async function checkBackToPhoto(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    const take = page.locator(".topbar").getByRole("button", { name: TAKE_PHOTO });
    const keys = await take.getAttribute("aria-keyshortcuts");
    const deep = await openUntilVisible(page, { role: "switch", name: /^Front/ }) ?? await openUntilVisible(page, { role: "button", name: /^Add prop/ });
    if (deep === null) return { id: "back-to-photo", score: 0, detail: "nothing deep to start from" };
    await deep.focus();
    let presses: number | null = null;
    if (keys !== null && keys.trim() !== "") {
      await page.keyboard.press(keys.split(" ")[0]!.replace("Control", "Control"));
      await page.waitForTimeout(300);
      if (await page.locator(".photo-card").isVisible().catch(() => false)) presses = 1;
    }
    if (presses === null) {
      for (let i = 1; i <= 80; i++) {
        await page.keyboard.press("Shift+Tab");
        if (await page.evaluate(() => document.activeElement?.matches(".topbar .photo") ?? false)) { presses = i + 1; break; }
      }
    }
    const score = presses === null ? 0 : presses <= 3 ? 1 : presses >= 30 ? 0 : 1 - (presses - 3) / 27;
    return { id: "back-to-photo", score, detail: presses === null ? "Take photo not reached" : `${presses} key presses from deep in the rail to a photo${keys ? ` (shortcut ${keys})` : ""}` };
  } catch (e) {
    return { id: "back-to-photo", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

/** A look's replacement note says what it replaced: only the lights, when only the lights were changed. */
async function checkLookWords(): Promise<Check> {
  const tab = await openTab(DESKTOP);
  const { page } = tab;
  try {
    await loadPart(page);
    await page.evaluate(() => { window.booth.update((d) => { const t = d.studio.lights.find((l) => l.id === "top"); if (t?.kind === "area") t.powerW = 40 as typeof t.powerW; }); });
    await (await visibleOne(page, { role: "radio", name: "Dark", exact: true }))?.click();
    await page.waitForTimeout(150);
    const said = (await page.locator(".toast").innerText().catch(() => "")).split("\n")[0] ?? "";
    const ok = /light/i.test(said) && !/backdrop/i.test(said);
    return { id: "look-words", score: ok ? 1 : 0, detail: `after changing only a light: "${said}"` };
  } catch (e) {
    return { id: "look-words", score: 0, detail: errorText(e) };
  } finally {
    await tab.context.close();
  }
}

// ---- run --------------------------------------------------------------------------

const started = Date.now();
const desktop: TaskResult[] = [];
const phone: TaskResult[] = [];
for (const task of TASKS) {
  if (CHECKS_ONLY || (ONLY !== null && !ONLY.has(task.id))) continue;
  desktop.push(await runTask(DESKTOP, task));
  phone.push(await runTask(PHONE, task));
  const d = desktop[desktop.length - 1]!, p = phone[phone.length - 1]!;
  console.log(`${task.id.padEnd(16)} desktop ${d.ok ? `${d.seconds.toFixed(1)} s` : "FAIL"} (${(d.score * 10).toFixed(1)})  phone ${p.ok ? `${p.seconds.toFixed(1)} s` : "FAIL"} (${(p.score * 10).toFixed(1)})${d.error ? `  desktop: ${d.error}` : ""}${p.error ? `  phone: ${p.error}` : ""}`);
}

const checks: Check[] = [];
if (ONLY === null) {
  const tab = await openTab(DESKTOP);
  await loadPart(tab.page);
  await openEverything(tab.page);
  checks.push(await checkAxe(tab.page));
  const desk = await targetSizes(tab.page, 24);
  checks.push(await checkHoverOnly(tab.page));
  checks.push(await checkJargon(tab.page));
  checks.push(await checkNames(tab.page));
  checks.push(await checkLabelInName(tab.page));
  checks.push(await checkTabOrder(tab.page));
  checks.push(await checkRowOrder(tab.page));
  checks.push(await checkSliderKeys(tab.page));
  await tab.context.close();
  const ptab = await openTab(PHONE);
  await loadPart(ptab.page);
  await openEverything(ptab.page);
  const touch = await targetSizes(ptab.page, 40);
  await ptab.context.close();
  checks.push({
    id: "targets", score: (desk.share + touch.share) / 2,
    detail: `desktop ${desk.small.length} of ${desk.total} under 24 px, phone ${touch.small.length} of ${touch.total} under 40 px`,
    data: { desktop: desk.small, phone: touch.small },
  });
}
if (ONLY === null) {
  checks.push(await checkUndo());
  checks.push(await checkDestructive());
  checks.push(await checkKeyboard());
  checks.push(await checkFirstRun());
  checks.push(await checkPhoneLayout());
  checks.push(await checkLoad());
  checks.push(await checkPreviewHelp());
  checks.push(await checkOverwrite());
  checks.push(await checkInputFeedback());
  checks.push(await checkRecovery());
  checks.push(await checkPhotoCard());
  checks.push(await checkNarrowBar());
  checks.push(await checkLiveRegions());
  checks.push(await checkKeyboardView());
  checks.push(await checkDynamicAxe());
  checks.push(await checkKeyboardFlow());
  checks.push(await checkFeedbackWide());
  checks.push(await checkOverwriteWide());
  checks.push(await checkPhonePopups());
  checks.push(await checkKeyboardLanding());
  checks.push(await checkParsing());
  checks.push(await checkUndoKeeps());
  checks.push(await checkPhoneCover());
  checks.push(await checkNamePurity());
  checks.push(await checkStaleDraft());
  checks.push(await checkSafeFocus());
  checks.push(await checkOrbitSaid());
  checks.push(await checkPhoneWidth());
  checks.push(await checkKeyboardReach());
  checks.push(await checkEscapeOrder());
  checks.push(await checkClearAndState());
  checks.push(await checkCardEdges());
  checks.push(await checkSectionScope());
  checks.push(await checkStaleChoice());
  checks.push(await checkStateNames());
  checks.push(await checkLiveReady());
  checks.push(await checkEscapeInCard());
  checks.push(await checkFocusHome());
  checks.push(await checkPhoneTap());
  checks.push(await checkTabTax());
  checks.push(await checkEstimate());
  checks.push(await checkStatesAxe());
  checks.push(await checkUndoSays());
  checks.push(await checkSwatches());
  checks.push(await checkTrayLive());
  checks.push(await checkPeekReset());
  checks.push(await checkQueuePrune());
  checks.push(await checkCameraScope());
  checks.push(await checkFieldErrors());
  checks.push(await checkToastMouse());
  checks.push(await checkUndoWide());
  checks.push(await checkReapplyLook());
  checks.push(await checkSkipEscape());
  checks.push(await checkFocusTouch());
  checks.push(await checkSwitchWords());
  checks.push(await checkFileNames());
  checks.push(await checkPropClear());
  checks.push(await checkBackToPhoto());
  checks.push(await checkLookWords());
}

for (const c of checks) console.log(`${c.id.padEnd(14)} ${(c.score * 10).toFixed(1)}  ${c.detail}`);

const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length);
const taskDesktop = mean(desktop.map((t) => t.score));
const taskPhone = mean(phone.map((t) => t.score));
const checkScore = mean(checks.map((c) => c.score));
const total = 10 * (0.35 * taskDesktop + 0.15 * taskPhone + 0.5 * checkScore);
const summary = {
  label, total: Number(total.toFixed(2)),
  tasksDesktop: Number((10 * taskDesktop).toFixed(2)), tasksPhone: Number((10 * taskPhone).toFixed(2)), checks: Number((10 * checkScore).toFixed(2)),
  completed: { desktop: desktop.filter((t) => t.ok).length, phone: phone.filter((t) => t.ok).length, of: TASKS.length },
  secondsDesktop: Number(desktop.reduce((a, t) => a + t.seconds, 0).toFixed(1)),
  secondsPhone: Number(phone.reduce((a, t) => a + t.seconds, 0).toFixed(1)),
  floorSeconds: Number(desktop.reduce((a, t) => a + t.floor, 0).toFixed(1)),
  ranForS: Math.round((Date.now() - started) / 1000),
};
writeFileSync(join(OUT, "report.json"), JSON.stringify({ summary, klm: KLM, desktop, phone, checks }, null, 2));

const md = [
  `# Usability benchmark: ${label}`,
  "",
  `**${summary.total.toFixed(2)} / 10**: tasks on desktop ${summary.tasksDesktop}, on phone ${summary.tasksPhone}, checks ${summary.checks}.`,
  `Tasks done: desktop ${summary.completed.desktop} of ${summary.completed.of}, phone ${summary.completed.phone} of ${summary.completed.of}. Predicted time for all tasks: desktop ${summary.secondsDesktop} s, phone ${summary.secondsPhone} s, floor ${summary.floorSeconds} s.`,
  "",
  "| Task | Desktop s | Floor s | Score | Phone s | Score | Steps (desktop) |",
  "|---|---|---|---|---|---|---|",
  ...TASKS.filter((t) => !CHECKS_ONLY && (ONLY === null || ONLY.has(t.id))).map((t, i) => {
    const d = desktop[i]!, p = phone[i]!;
    const trail = d.steps.map((s) => `${s.step}${s.scent ? "" : " (no scent)"}${s.scrolled ? ` (scroll ${s.scrolled})` : ""}`).join(" → ");
    return `| ${t.id} | ${d.ok ? d.seconds.toFixed(1) : "FAIL"} | ${d.floor.toFixed(1)} | ${(d.score * 10).toFixed(1)} | ${p.ok ? p.seconds.toFixed(1) : "FAIL"} | ${(p.score * 10).toFixed(1)} | ${trail}${d.error ? ` (${d.error})` : ""}${p.error ? ` (phone: ${p.error})` : ""} |`;
  }),
  "",
  "| Check | Score | Detail |",
  "|---|---|---|",
  ...checks.map((c) => `| ${c.id} | ${(c.score * 10).toFixed(1)} | ${c.detail.replaceAll("|", "/")} |`),
  "",
].join("\n");
writeFileSync(join(OUT, "report.md"), md);
console.log(`\nUSABILITY ${summary.total.toFixed(2)} / 10  (tasks desktop ${summary.tasksDesktop}, phone ${summary.tasksPhone}, checks ${summary.checks})  ${join(OUT, "report.md")}`);

await browser.close();
await server.close();
