import { describe, expect, test } from "vitest";
import { GpuKeeper, type AdapterLike, type DeviceLike } from "../src/photo/webgpu-runtime";

interface FakeAdapter extends AdapterLike { readonly id: number }
interface FakeDevice extends DeviceLike { readonly id: number; destroyed: boolean; lose(): void }
interface FakeRuntime { readonly device: FakeDevice }

const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function setup(options: { failBuild?: () => boolean } = {}) {
  let clock = 1_000;
  let adapters = 0, devices = 0;
  const made: FakeDevice[] = [];
  const lost: number[] = [];
  const keeper = new GpuKeeper<FakeAdapter, FakeDevice, FakeRuntime>({
    requestAdapter: async () => ({ id: ++adapters, limits: { maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 30 } }),
    requestDevice: async () => {
      let lose: () => void = () => {};
      const lostPromise = new Promise<void>((resolve) => { lose = resolve; });
      const d: FakeDevice = { id: ++devices, destroyed: false, lost: lostPromise, destroy() { d.destroyed = true; }, lose };
      made.push(d);
      return d;
    },
    build: async (device) => {
      if (options.failBuild?.()) throw new Error("WGSL error");
      return { device };
    },
    onLost: () => { lost.push(devices); },
    now: () => clock,
    retryMs: 60_000,
  });
  return { keeper, made, lost, adapterCount: () => adapters, advance: (ms: number) => { clock += ms; } };
}

describe("GpuKeeper", () => {
  test("one runtime at a time, each from a fresh adapter", async () => {
    const { keeper, made, adapterCount } = setup();
    await keeper.adapter();
    expect(adapterCount()).toBe(1);
    const [a, b] = await Promise.all([keeper.runtime(), keeper.runtime()]);
    expect(a).toBe(b);
    expect(made.length).toBe(1);
    // The adapter asked for before the runtime is not the one the runtime used.
    expect(adapterCount()).toBe(2);
  });

  test("a failed build destroys its device, is remembered for head starts, and a press tries again", async () => {
    let fail = true;
    const { keeper, made, advance } = setup({ failBuild: () => fail });
    await expect(keeper.runtime()).rejects.toThrow("WGSL error");
    expect(made[0].destroyed).toBe(true);
    expect(keeper.started).toBe(false);
    expect(keeper.failedRecently).toBe(true);
    advance(61_000);
    expect(keeper.failedRecently).toBe(false);
    fail = false;
    const rt = await keeper.runtime();
    expect(rt.device).toBe(made[1]);
  });

  test("a lost device clears its own runtime only", async () => {
    const { keeper, made, lost } = setup();
    await keeper.runtime();
    keeper.dropUnused(false);
    const second = await keeper.runtime();
    // The dropped first device reports lost late: the second runtime stays.
    made[0].lose();
    await tick();
    expect(lost).toEqual([]);
    expect(await keeper.runtime()).toBe(second);
    made[1].lose();
    await tick();
    expect(lost.length).toBe(1);
    expect(keeper.started).toBe(false);
  });

  test("an unused device is dropped with the buffers, unless held or busy; a used one stays", async () => {
    const { keeper, made } = setup();
    await keeper.runtime();
    const hold = keeper.take();
    keeper.dropUnused(false);
    expect(keeper.started).toBe(true);
    hold.release();
    keeper.dropUnused(true);
    expect(keeper.started).toBe(true);
    keeper.dropUnused(false);
    expect(keeper.started).toBe(false);
    await tick();
    expect(made[0].destroyed).toBe(true);
    await keeper.runtime();
    keeper.markUsed();
    keeper.dropUnused(false);
    expect(keeper.started).toBe(true);
    expect(made[1].destroyed).toBe(false);
  });

  test("hold keeps the device through async work and gives it back after a throw", async () => {
    const { keeper } = setup();
    await keeper.runtime();
    await expect(keeper.hold(async () => {
      expect(keeper.holding).toBe(true);
      keeper.dropUnused(false);
      expect(keeper.started).toBe(true);
      throw new Error("boom");
    })).rejects.toThrow("boom");
    expect(keeper.holding).toBe(false);
  });
});
