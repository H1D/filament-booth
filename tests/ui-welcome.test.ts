import { describe, expect, it } from "vitest";
import { WELCOME_KEY, markWelcomed, shouldWelcome } from "../src/ui/welcome-state";

function memory(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear: () => { map.clear(); },
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => { map.delete(k); },
    setItem: (k, v) => { map.set(k, v); },
  };
}

describe("welcome splash", () => {
  it("shows on a new device and never after it closes", () => {
    const storage = memory();
    expect(shouldWelcome({ storage, search: "", automated: false })).toBe(true);
    markWelcomed(storage);
    expect(storage.getItem(WELCOME_KEY)).toBe("1");
    expect(shouldWelcome({ storage, search: "", automated: false })).toBe(false);
  });

  it("shows again with ?welcome, even after it closed or under automation", () => {
    const storage = memory();
    markWelcomed(storage);
    expect(shouldWelcome({ storage, search: "?welcome", automated: false })).toBe(true);
    expect(shouldWelcome({ storage, search: "?x=1&welcome", automated: true })).toBe(true);
  });

  it("stays out of the way of automated browsers", () => {
    expect(shouldWelcome({ storage: memory(), search: "", automated: true })).toBe(false);
  });

  it("does not show when storage cannot remember the dismissal", () => {
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(shouldWelcome({ storage: throwing, search: "", automated: false })).toBe(false);
    expect(() => { markWelcomed(throwing); }).not.toThrow();
    expect(shouldWelcome({ storage: null, search: "", automated: false })).toBe(false);
  });
});
