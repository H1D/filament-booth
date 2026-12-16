import { setTimer } from "../schedule";

// Applies only to startup. Sampling a large scene can legitimately take much longer.
export const SETUP_TIMEOUT_MS = 30_000;

export class SetupTimeout extends Error {}

/**
 * Stop waiting even when a browser request or a shared worker never answers.
 * Signal cooperative work and dispose of resources that arrive after timeout.
 */
export function duringSetup<T>(
  stage: string, start: (signal: AbortSignal) => Promise<T>, parent?: AbortSignal, disposeLate?: (value: T) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    parent?.throwIfAborted();
    const check = new AbortController();
    const cancel = () => interrupt(parent?.reason);
    const stop = setTimer(() => interrupt(new SetupTimeout(`${stage} timed out after ${SETUP_TIMEOUT_MS / 1000} seconds`)), SETUP_TIMEOUT_MS);
    const clear = () => {
      stop();
      parent?.removeEventListener("abort", cancel);
    };
    function interrupt(reason: unknown) {
      clear();
      check.abort(reason);
      reject(reason);
    }
    parent?.addEventListener("abort", cancel);
    try {
      start(check.signal).then((value) => {
        clear();
        if (check.signal.aborted) disposeLate?.(value);
        else resolve(value);
      }, (error: unknown) => {
        clear();
        reject(error);
      });
    } catch (error) {
      clear();
      reject(error);
    }
  });
}
