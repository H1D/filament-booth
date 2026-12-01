/**
 * cover-worker.ts: one band of heights of coverFacesParallel (cover-parallel.ts). Writes its
 * points' cover bits into the shared array and says when it is done.
 */
import { runCoverBand, type CoverBand } from "./cover-parallel";

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<CoverBand>) => void) | null;
  postMessage: (message: { error?: string }) => void;
};

scope.onmessage = (event) => {
  try {
    runCoverBand(event.data);
    scope.postMessage({});
  } catch (error) {
    scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
