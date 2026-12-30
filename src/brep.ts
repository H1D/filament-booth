import type { Booth } from "./booth";
import { MAX_TOTAL_BYTES, partCacheKey, sha256Hex, type PartCache } from "./part-cache";
import { documentFromPatch } from "./share";

export const BREP_KEY = "booth.brepdesk/1";

export async function receivePart(data: unknown, cache: PartCache): Promise<string> {
  if (typeof data !== "object" || data === null || !("file" in data) || !(data.file instanceof File) ||
      !data.file.name.toLowerCase().endsWith(".stl") || !("camera" in data) || !("aspect" in data) ||
      !("mode" in data) || (data.mode !== "current" && data.mode !== "fit")) {
    throw new Error("BrepDesk did not send a model and view. Rebuild the model and try again.");
  }
  if (data.file.size === 0) throw new Error("The STL is empty. Rebuild the model in BrepDesk and try again.");
  if (data.file.size > MAX_TOTAL_BYTES) throw new Error(`The STL exceeds the ${MAX_TOTAL_BYTES / 1024 / 1024} MiB browser cache limit.`);
  const { camera, output } = documentFromPatch({ camera: data.camera, output: { aspect: data.aspect } });
  const bytes = await data.file.arrayBuffer();
  const hash = await sha256Hex(bytes);
  await cache.put(partCacheKey(hash), data.file.name, bytes);
  return JSON.stringify({ hash, mode: data.mode, camera, aspect: output.aspect });
}

export async function openPart(booth: Booth, cache: PartCache, raw: string | null): Promise<void> {
  const { hash, mode, camera, aspect } = JSON.parse(raw ?? "{}");
  const file = hash && await cache.get(partCacheKey(hash));
  if (!file) throw new Error("The STL was not saved. Check browser storage and reopen the model from BrepDesk.");
  const view = documentFromPatch({ camera, output: { aspect } });
  booth.update(draft => {
    draft.camera = { ...view.camera, fStop: draft.camera.fStop };
    draft.pose = view.pose;
    draft.output.aspect = view.output.aspect;
  });
  await booth.open(file, { keepCamera: mode === "current" });
}
