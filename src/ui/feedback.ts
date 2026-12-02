import { useEffect, useState } from "react";

const FEEDBACK_MS = 5000;

/**
 * Why a typed value was refused or changed ("The most is 16384 px"), shown
 * under the field and announced. A note about a value that was taken fades
 * after a few seconds; an error about text still in the box (`sticky`) stays
 * until the text is fixed or abandoned. Null shows nothing.
 */
export function useFeedback(): [string | null, (text: string | null, sticky?: boolean) => void] {
  const [state, setState] = useState<{ text: string; sticky: boolean } | null>(null);
  useEffect(() => {
    if (state === null || state.sticky) return;
    const timer = setTimeout(() => { setState(null); }, FEEDBACK_MS);
    return () => { clearTimeout(timer); };
  }, [state]);
  return [state?.text ?? null, (text, sticky = false) => { setState(text === null ? null : { text, sticky }); }];
}

