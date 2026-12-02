import { describe, expect, test } from "vitest";
import { howMade } from "../src/ui/how-made";

describe("how a photo was made", () => {
  test("a path-traced photo names its renderer in plain words", () => {
    expect(howMade("webgpu")).toEqual({ words: "path traced on the graphics card", quick: false });
    expect(howMade("cycles")).toEqual({ words: "path traced in Blender Cycles", quick: false });
  });

  test("a quick render says it is one, and why its light is simpler", () => {
    const made = howMade("raster");
    expect(made.quick).toBe(true);
    expect(made.words).toMatch(/^a quick render: the full renderer could not run here/);
  });
});
