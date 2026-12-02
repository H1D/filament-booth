import { describe, expect, test } from "vitest";
import { TURN_STEP, turnedBy } from "../src/ui/stage-actions";

describe("the turn buttons", () => {
  test("two steps right from the front turn the part a quarter turn", () => {
    expect(turnedBy(turnedBy(0, TURN_STEP), TURN_STEP)).toBe(90);
  });

  test("the angle stays within a half turn either way", () => {
    expect(turnedBy(180, TURN_STEP)).toBe(-135);
    expect(turnedBy(-180, -TURN_STEP)).toBe(135);
    expect(turnedBy(-45, TURN_STEP)).toBe(0);
  });
});
