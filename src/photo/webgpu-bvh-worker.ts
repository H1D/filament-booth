/**
 * webgpu-bvh-worker.ts: one of buildBvhParallel's workers. Runs one task at a time over the
 * shared arrays (either via WebAssembly SIMD128 in shared memory or the identical JS fallback)
 * and posts its result.
 */
import { runBvhTask, type BvhTask } from "./webgpu-bvh-parallel";
import { createWasmBvhRunner, type BvhWasmInit, type BvhWasmTask, type WasmTaskResult } from "./webgpu-bvh-wasm";

type WorkerMessage = BvhTask | BvhWasmInit | BvhWasmTask;

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null;
  postMessage: (message: unknown, transfer?: Transferable[]) => void;
};

let runWasm: ((task: BvhWasmTask) => WasmTaskResult) | null = null;
let wasmInitError: string | null = null;

workerScope.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const msg = event.data;
  if (msg.type === "wasm-init") {
    try {
      runWasm = createWasmBvhRunner(msg);
      wasmInitError = null;
    } catch (error) {
      runWasm = null;
      wasmInitError = error instanceof Error ? error.message : String(error);
      workerScope.postMessage({ initError: wasmInitError });
    }
    return;
  }
  try {
    if (msg.type.startsWith("wasm-")) {
      if (runWasm === null) {
        // Tagged so the pool drops this uninitialized worker and re-queues the task onto a healthy one.
        workerScope.postMessage({ initError: wasmInitError ?? "BVH WASM worker was not initialized" });
        return;
      }
      const { result, transfer } = runWasm(msg as BvhWasmTask);
      if (transfer !== undefined) workerScope.postMessage({ result }, transfer);
      else workerScope.postMessage({ result });
      return;
    }
    workerScope.postMessage({ result: runBvhTask(msg as BvhTask) });
  } catch (error) {
    workerScope.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
