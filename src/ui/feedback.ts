import { use, useEffect, useState } from "react";
import { SceneKeyContext } from "./hooks";

const FEEDBACK_MS = 5000;

export interface FeedbackOptions {
  /** An error about text still in the box: it stays until the text is fixed or abandoned. */
  readonly sticky?: boolean;
  /** The value the note is about. Once the value is something else (a slider, Undo, a reset), the note goes. */
  readonly about?: unknown;
}

export type SetFeedback = (text: string | null, options?: FeedbackOptions) => void;

/**
 * Why a typed value was refused or changed ("The most is 16384 px"), shown
 * under the field and announced. A note about a value that was taken fades
 * after a few seconds; a sticky error stays. Either goes as soon as the value
 * it was about has changed some other way, so a note never describes a value
 * that is no longer there. Null shows nothing. It belongs to its scene and to
 * its section as it was: another scene, or a section Reset, starts clean.
 */
export function useFeedback(current: unknown): [string | null, SetFeedback] {
  const scene = use(SceneKeyContext);
  const [state, setState] = useState<{ text: string; sticky: boolean; about: unknown; hasAbout: boolean; scene: string } | null>(null);
  useEffect(() => {
    if (state === null || state.sticky) return;
    const timer = setTimeout(() => { setState(null); }, FEEDBACK_MS);
    return () => { clearTimeout(timer); };
  }, [state]);
  const shown = state !== null && state.scene === scene && (!state.hasAbout || Object.is(state.about, current)) ? state.text : null;
  // A note whose value or scene has gone is dropped, not hidden: coming back to that value later starts clean.
  if (state !== null && shown === null) setState(null);
  return [shown, (text, options = {}) => {
    setState(text === null ? null : { text, sticky: options.sticky ?? false, about: options.about, hasAbout: "about" in options, scene });
  }];
}
