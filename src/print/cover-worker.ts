/**
 * cover-worker.ts: one of coverFacesParallel's workers (cover-parallel.ts). Takes bands of heights
 * from the job until none are left, writes their points' cover bits into the shared array, and
 * says when it is done.
 */
import { runCoverJob, type CoverJob } from "./cover-parallel";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CoverJob>) => void) | null;
  postMessage: (message: { error?: string }) => void;
};

scope.onmessage = (event) => {
  try {
    runCoverJob(event.data);
    scope.postMessage({});
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
