/**
 * controls.tsx: the few controls every panel is made of.
 *
 * Native inputs throughout, so the keyboard, the screen reader and the
 * browser's own behaviour come with them. A Slider is a range input plus a
 * number field that accepts typed values, with the unit beside it. Double
 * click, Delete or its reset button puts a slider back to its default.
 *
 * A control's name for assistive technology is its visible label, prefixed by
 * the scope it sits in (a light's name), so five lights do not all announce
 * "Elevation".
 *
 * A hint is a line of text under the control, never a hover tooltip: a touch
 * screen has no hover and a keyboard user never sees one. It is the control's
 * accessible description too.
 */
import { createContext, use, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { HostContext, SceneKeyContext } from "./hooks";
import { Icon } from "./icons";
import { colourHex } from "./color";
import { useFeedback, type SetFeedback } from "./feedback";
import { clamp, formatValue, parseTyped, type Mapping } from "./mappings";

// ---- scope ---------------------------------------------------------------------

const ScopeContext = createContext<string | null>(null);

/** Prefixes the accessible name of every control inside it. */
export function Scope({ name, children }: { name: string; children: ReactNode }) {
  return <ScopeContext value={name}>{children}</ScopeContext>;
}

function useName(label: string): string {
  const scope = use(ScopeContext);
  return scope === null ? label : `${scope}: ${label}`;
}

// ---- undo grouping ------------------------------------------------------------

/** Runs a change from a drag (a range thumb, a colour picker) as one undo step with the rest of the drag. */
function useContinuous(): (run: () => void) => void {
  const host = use(HostContext);
  return host === null ? (run) => { run(); } : (run) => { host.booth.continuous(run); };
}

// ---- hint ---------------------------------------------------------------------

/** The hint under a control, or nothing. Its id goes on the control's aria-describedby. */
function Hint({ id, text }: { id: string; text: string | undefined }) {
  return text === undefined ? null : <p className="hint" id={id}>{text}</p>;
}

/** An alert is announced when it appears, so it is rendered only while there is something to say. */
export function Feedback({ id, text }: { id: string; text: string | null }) {
  return text === null ? null : <p className="field-feedback" id={id} role="alert">{text}</p>;
}

// ---- number field ---------------------------------------------------------------

/**
 * A typed number with its unit: Enter or leaving the field applies it, Escape
 * drops it, the arrow keys nudge (Shift for bigger steps). What it could not
 * take as typed it says through `onFeedback`: not a number, past the limits,
 * or past the slider's range (taken, but worth knowing).
 */
export function NumberField({ name, value, onChange, mapping, unit, prefix, disabled, describedBy, onFeedback, className }: {
  name: string; value: number; onChange: (value: number) => void; mapping: Mapping; unit?: string; prefix?: string;
  disabled?: boolean; describedBy?: string; onFeedback: SetFeedback; className?: string;
}) {
  // Typing in progress, with the value it was typed against: if the value changes another way, the typing is dropped.
  // The base is the value and the scene: typing never carries over to another scene that happens to share the value.
  const scene = use(SceneKeyContext);
  const [typed, setTyped] = useState<{ text: string; base: number; scene: string; invalid: boolean } | null>(null);
  const live = typed !== null && Object.is(typed.base, value) && typed.scene === scene ? typed : null;
  // Dropped, not hidden: the value coming back (Undo, a chip) must not bring the old typing back with it.
  if (typed !== null && live === null) setTyped(null);
  const draft = live?.text ?? null;
  const invalid = live?.invalid ?? false;
  const setDraft = (text: string | null) => { setTyped(text === null ? null : { text, base: value, scene, invalid: false }); };
  const setInvalid = (bad: boolean) => { setTyped((t) => (t === null ? t : { ...t, invalid: bad })); };
  const { range, limits } = mapping;
  // The slider's ends as values (a log or stepped slider's range is in positions, not values).
  const sliderLow = Math.min(mapping.fromRange(range.min), mapping.fromRange(range.max));
  const sliderHigh = Math.max(mapping.fromRange(range.min), mapping.fromRange(range.max));
  const withUnit = (n: number) => `${prefix ?? ""}${formatValue(n, mapping.digits)}${unit === undefined ? "" : ` ${unit}`}`;

  const commit = () => {
    if (draft === null) return;
    if (draft.trim() === "") { setDraft(null); onFeedback(null); return; }
    const parsed = parseTyped(draft, { prefix, unit, int: mapping.int });
    if (!Number.isFinite(parsed)) {
      // The text stays in the box, marked, until it is fixed or Escape drops it.
      setInvalid(true);
      onFeedback(`"${draft.trim()}" is not a number. Type one like ${withUnit(value)}, or press Escape.`, { sticky: true, about: value });
      return;
    }
    setDraft(null);
    const next = clamp(mapping.int ? Math.round(parsed) : parsed, limits.min, limits.max);
    if (parsed > limits.max) onFeedback(`The most is ${withUnit(limits.max)}, so it is set to that.`, { about: next });
    else if (parsed < limits.min) onFeedback(`The least is ${withUnit(limits.min)}, so it is set to that.`, { about: next });
    else if (next > sliderHigh || next < sliderLow) onFeedback(`Set to ${withUnit(next)}. The slider only goes from ${withUnit(sliderLow)} to ${withUnit(sliderHigh)}.`, { about: next });
    else onFeedback(null);
    if (next !== value) onChange(next);
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      commit();
    } else if (e.key === "Escape") {
      // The Escape drops the typing; nothing further out (the photo card) should also take it.
      if (draft !== null) e.preventDefault();
      setDraft(null);
      onFeedback(null);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      setDraft(null);
      onFeedback(null);
      const next = mapping.nudge(value, e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
      if (next !== value) onChange(next);
    }
  };

  return (
    <span className={className === undefined ? "num" : `num ${className}`}>
      {prefix === undefined ? null : <span className="num-affix" aria-hidden="true">{prefix}</span>}
      <input
        type="text" inputMode="decimal" autoComplete="off" spellCheck={false} disabled={disabled}
        aria-label={`${name}${unit === undefined ? "" : `, ${unit}`}`} aria-describedby={describedBy}
        aria-keyshortcuts="ArrowUp ArrowDown" aria-invalid={invalid}
        data-editing={draft === null ? undefined : ""} data-app-undo=""
        value={draft ?? formatValue(value, mapping.digits)}
        onFocus={(e) => { e.currentTarget.select(); }}
        onChange={(e) => { setDraft(e.target.value); }}
        onBlur={commit} onKeyDown={onKey}
      />
      {unit === undefined ? null : <span className="num-affix" aria-hidden="true">{unit}</span>}
    </span>
  );
}

// ---- slider -------------------------------------------------------------------

export interface SliderProps {
  label: string;
  value: number;
  onChange: (value: number) => void;
  mapping: Mapping;
  unit?: string;
  /** Shown before the number, as in "f/". */
  prefix?: string;
  /** The value a double click restores. Without it the slider has no reset. */
  defaultValue?: number;
  hint?: string;
  disabled?: boolean;
  /** A CSS background for the track, replacing the filled bar. */
  track?: string;
}

export function Slider({ label, value, onChange, mapping, unit, prefix, defaultValue, hint, disabled, track }: SliderProps) {
  const id = useId();
  const hintId = `${id}-hint`;
  const name = useName(label);
  const continuous = useContinuous();
  const { range } = mapping;
  const changed = defaultValue !== undefined && Math.abs(value - defaultValue) > 1e-9;
  const [feedback, setFeedback] = useFeedback(value);
  const feedbackId = `${id}-feedback`;
  const described = [hint === undefined ? null : hintId, feedback === null ? null : feedbackId].filter(Boolean).join(" ") || undefined;
  const withUnit = (n: number) => `${formatValue(n, mapping.digits)}${unit === undefined ? "" : ` ${unit}`}`;
  const pos = mapping.toRange(value);
  const percent = ((pos - range.min) / (range.max - range.min)) * 100;
  const text = formatValue(value, mapping.digits);
  const spoken = `${prefix ?? ""}${text}${unit === undefined ? "" : ` ${unit}`}`;

  const restore = () => {
    if (defaultValue !== undefined && !disabled) onChange(defaultValue);
  };

  return (
    <div className="slider" data-changed={changed || undefined}>
      <label className="slider-label" htmlFor={id}>{label}</label>
      <input
        id={id} type="range" className="range" aria-label={name} aria-valuetext={spoken} aria-describedby={described} disabled={disabled}
        min={range.min} max={range.max} step={range.step} value={pos}
        ref={(el) => {
          el?.style.setProperty("--pos", `${percent}%`);
          if (track !== undefined) el?.style.setProperty("--track", track);
        }}
        data-track={track === undefined ? undefined : "custom"}
        onChange={(e) => { continuous(() => { onChange(mapping.fromRange(Number(e.target.value))); }); }}
        onDoubleClick={restore}
        aria-keyshortcuts={defaultValue === undefined ? undefined : "Delete"}
        onKeyDown={(e) => {
          if (e.key === "Delete") { e.preventDefault(); restore(); return; }
          // Arrow keys step the value, not the slider's position: on a log or stepped scale one position
          // can round back to the same value, and the thumb would never move.
          const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (dir === 0 || disabled) return;
          e.preventDefault();
          const next = mapping.nudge(value, dir, e.shiftKey);
          if (next !== value) continuous(() => { onChange(next); });
        }}
      />
      <NumberField name={`${name} value`} value={value} onChange={onChange} mapping={mapping} unit={unit} prefix={prefix}
        disabled={disabled} describedBy={described} onFeedback={setFeedback} />
      {changed && !disabled ? (
        <button type="button" className="icon-btn slider-reset" aria-label={`Reset ${name} to ${prefix ?? ""}${withUnit(defaultValue)}`}
          onClick={restore}>
          <Icon name="reset" />
        </button>
      ) : <span className="slider-reset" aria-hidden="true" />}
      <Hint id={hintId} text={hint} />
      <Feedback id={feedbackId} text={feedback} />
    </div>
  );
}

// ---- switch, select, segmented ---------------------------------------------------

export function Switch({ label, checked, onChange, hint, disabled, bare, states }: {
  label: string; checked: boolean; onChange: (on: boolean) => void; hint?: string; disabled?: boolean;
  /** Hides the visible label. The name stays for assistive technology. */
  bare?: boolean;
  /** Visible words for the state, such as On and Off, shown instead of the label. The name is the label and
   *  the word on show ("Top softbox: Off"), so a voice command for what is seen finds it, and it never names a state it is not in. */
  states?: readonly [string, string];
}) {
  const name = useName(label);
  const hintId = `${useId()}-hint`;
  const control = (
    <label className="switch" data-bare={bare || undefined}>
      <input type="checkbox" role="switch" aria-label={states === undefined ? name : `${name}: ${checked ? states[0] : states[1]}`} checked={checked} disabled={disabled}
        aria-describedby={hint === undefined ? undefined : hintId}
        onChange={(e) => { onChange(e.target.checked); }} />
      <span className="switch-track" aria-hidden="true" />
      {bare ? null : <span className="switch-label" aria-hidden={states === undefined ? undefined : true}>{states === undefined ? label : checked ? states[0] : states[1]}</span>}
    </label>
  );
  return hint === undefined ? control : <div className="switch-row">{control}<Hint id={hintId} text={hint} /></div>;
}

/** A choice: its value, its words, and optionally what a chip shows for it (a swatch and the words). */
export interface Option<T extends string> { readonly value: T; readonly label: string; readonly content?: ReactNode }

export function Select<T extends string>({ label, value, options, onChange, hint, disabled }: {
  label: string; value: T | ""; options: readonly Option<T>[]; onChange: (value: T) => void; hint?: string; disabled?: boolean;
}) {
  const id = useId();
  const name = useName(label);
  return (
    <div className="row">
      <label className="row-label" htmlFor={id}>{label}</label>
      <select id={id} aria-label={name} value={value} disabled={disabled} aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        onChange={(e) => {
          const picked = options.find((o) => o.value === e.target.value);
          if (picked !== undefined) onChange(picked.value);
        }}>
        {value === "" ? <option value="" disabled>Custom</option> : null}
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <Hint id={`${id}-hint`} text={hint} />
    </div>
  );
}

/** Radio buttons drawn as a row of chips. The arrow keys move between them, as the browser gives for free. */
export function Segmented<T extends string>({ label, value, options, onChange, marked, hint, hideLabel }: {
  label: string; value: T | null; options: readonly Option<T>[]; onChange: (value: T) => void;
  /** The option to flag as edited. */
  marked?: T | null; hint?: string; hideLabel?: boolean;
}) {
  const group = useId();
  const name = useName(label);
  return (
    <fieldset className="segmented" aria-label={name} aria-describedby={hint === undefined ? undefined : `${group}-hint`}>
      <legend className={hideLabel ? "sr-only" : "row-label"}>{label}</legend>
      <div className="chips">
        {options.map((o) => (
          <label key={o.value} className="chip" data-marked={marked === o.value || undefined}>
            <input type="radio" name={group} value={o.value} checked={value === o.value} onChange={() => { onChange(o.value); }} />
            <span>{o.content ?? o.label}</span>
          </label>
        ))}
      </div>
      <Hint id={`${group}-hint`} text={hint} />
    </fieldset>
  );
}

// ---- colour ---------------------------------------------------------------------



/** A colour picker with its hex beside it, editable for a value copied from elsewhere. */
export function ColorField({ label, value, onChange, hint }: {
  label: string; value: string; onChange: (hex: string) => void; hint?: string;
}) {
  const id = useId();
  const name = useName(label);
  const continuous = useContinuous();
  // Typing, with the colour it was typed against: a colour set another way (the swatch, a material, Undo) drops it.
  const scene = use(SceneKeyContext);
  const [typed, setTyped] = useState<{ text: string; base: string; scene: string } | null>(null);
  const draft = typed !== null && typed.base === value && typed.scene === scene ? typed.text : null;
  if (typed !== null && draft === null) setTyped(null);
  const setDraft = (text: string | null) => { setTyped(text === null ? null : { text, base: value, scene }); };
  const [feedback, setFeedback] = useFeedback(value);
  const commit = () => {
    if (draft === null) return;
    const hex = colourHex(draft);
    if (hex === null) {
      // The words stay in the box, marked, with what would work.
      if (draft.trim() !== "") setFeedback(`"${draft.trim()}" is not a colour. Use a hex like #d32f2f, or a name like red.`, { sticky: true, about: value });
      else { setDraft(null); setFeedback(null); }
      return;
    }
    setDraft(null);
    setFeedback(null);
    if (hex !== value) onChange(hex);
  };
  const described = [hint === undefined ? null : `${id}-hint`, feedback === null ? null : `${id}-feedback`].filter(Boolean).join(" ") || undefined;
  return (
    <div className="row">
      <label className="row-label" htmlFor={id}>{label}</label>
      <span className="color">
        <input id={id} type="color" aria-label={name} aria-describedby={described} value={value}
          onChange={(e) => {
            // A colour picked here replaces any refused text in the box beside it.
            const hex = e.target.value;
            setDraft(null);
            setFeedback(null);
            continuous(() => { onChange(hex); });
          }} />
        <input type="text" className="hex" spellCheck={false} autoComplete="off" aria-label={`${name} hex`} aria-describedby={described}
          data-editing={draft === null ? undefined : ""} data-app-undo="" aria-invalid={feedback !== null && draft !== null}
          value={draft ?? value}
          onFocus={(e) => { e.currentTarget.select(); }}
          onChange={(e) => { setDraft(e.target.value); }}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            else if (e.key === "Escape") { if (draft !== null) e.preventDefault(); setDraft(null); setFeedback(null); }
          }} />
      </span>
      <Hint id={`${id}-hint`} text={hint} />
      <Feedback id={`${id}-feedback`} text={feedback} />
    </div>
  );
}

// ---- layout ---------------------------------------------------------------------

/** A group of related controls under a small heading. */
export function Group({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="group" role="group" aria-label={title}>
      {title === undefined ? null : <h3 className="subhead">{title}</h3>}
      {children}
    </div>
  );
}

/** Controls that are rarely touched, folded by default. */
export function Fold({ title, children, open }: { title: string; children: ReactNode; open?: boolean }) {
  return (
    <details className="fold" open={open}>
      <summary><Icon name="chevron" />{title}</summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

export function Note({ children, tone }: { children: ReactNode; tone?: "warn" }) {
  return <p className="note" data-tone={tone}>{children}</p>;
}
