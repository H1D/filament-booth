import type { Photo } from "../photo/photo";

/**
 * How the photo was made, in the card's words. A path-traced photo says so in
 * passing; a quick render says why its light is simpler, since it is not the
 * photo the settings describe.
 */
export function howMade(engine: Photo["engine"]): { words: string; quick: boolean } {
  switch (engine) {
    case "webgpu": return { words: "path traced on the graphics card", quick: false };
    case "cycles": return { words: "path traced in Blender Cycles", quick: false };
    case "raster": return { words: "a quick render: the full renderer could not run here, so light, shadows and reflections are simpler", quick: true };
  }
}
