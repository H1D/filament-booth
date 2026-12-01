/**
 * webgpu-bvh-worker.ts: one of buildBvhParallel's workers. Runs one task at a time over the
 * shared arrays (filling bounds, a split's passes, subtrees, reordering) and posts its result.
 */
import { runBvhTask, type BvhTask } from "./webgpu-bvh-parallel";

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<BvhTask>) => void) | null;
  postMessage: (message: unknown) => void;
};

workerScope.onmessage = (event: MessageEvent<BvhTask>) => {
  try {
    workerScope.postMessage({ result: runBvhTask(event.data) });
  } catch (error) {
    workerScope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
