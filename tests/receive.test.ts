// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  document.body.replaceChildren();
});

test("offers a retry if the previous worker lost its opener and no controller change arrives", async () => {
  vi.useFakeTimers();
  document.body.innerHTML = '<p id="status"></p>';
  const update = vi.fn().mockResolvedValue(undefined);
  const serviceWorker = Object.assign(new EventTarget(), {
    controller: {}, getRegistration: async () => ({ update }),
  });
  vi.stubGlobal("navigator", { serviceWorker });
  vi.stubGlobal("crossOriginIsolated", true);
  await import("../src/receive");
  await vi.advanceTimersByTimeAsync(10000);
  expect(update).toHaveBeenCalledOnce();
  expect(document.body.textContent).toContain("try again from BrepDesk");
});
