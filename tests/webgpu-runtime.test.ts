import { afterEach, describe, expect, test, vi } from "vitest";
import { GpuKeeper, type AdapterLike, type DeviceLike } from "../src/photo/webgpu-runtime";

interface FakeAdapter extends AdapterLike { readonly id: number }
interface FakeDevice extends DeviceLike { readonly id: number; destroyed: boolean; lose(): void }
interface FakeRuntime { readonly device: FakeDevice }

const tick = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

function setup(options: { failBuild?: () => boolean; deviceWait?: () => Promise<void>; adapterWait?: (n: number) => Promise<void>; buildGate?: () => Promise<void> } = {}) {
  let clock = 1_000;
  let adapters = 0, devices = 0;
  const made: FakeDevice[] = [];
  const lost: number[] = [];
  const keeper = new GpuKeeper<FakeAdapter, FakeDevice, FakeRuntime>({
    requestAdapter: async () => {
      const id = ++adapters;
      await options.adapterWait?.(id);
      return { id, limits: { maxStorageBufferBindingSize: 1 << 30, maxBufferSize: 1 << 30 } };
    },
    requestDevice: async () => {
      let lose: () => void = () => {};
      const lostPromise = new Promise<void>((resolve) => { lose = resolve; });
      // As a real device does, a destroyed one reports lost.
      const d: FakeDevice = { id: ++devices, destroyed: false, lost: lostPromise, destroy() { d.destroyed = true; lose(); }, lose };
      made.push(d);
      if (options.deviceWait) await options.deviceWait();
      return d;
    },
    build: async (device) => {
      await options.buildGate?.();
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
  afterEach(() => { vi.useRealTimers(); });

  test("a stalled pipeline frees the device and the next press gets a fresh runtime", async () => {
    vi.useFakeTimers();
    let stuck = true;
    const { keeper, made } = setup({ buildGate: () => stuck ? new Promise(() => {}) : Promise.resolve() });
    const check = expect(keeper.runtime()).rejects.toThrow(/pipeline compilation timed out/);
    await vi.advanceTimersByTimeAsync(30_000);
    await check;
    expect(made[0].destroyed).toBe(true);
    expect(keeper.started).toBe(false);
    stuck = false;
    expect((await keeper.runtime()).device).toBe(made[1]);
    expect(vi.getTimerCount()).toBe(0);
  });

  test("a device arriving after timeout is destroyed without losing its replacement", async () => {
    vi.useFakeTimers();
    let release = () => {};
    const late = new Promise<void>((resolve) => { release = resolve; });
    let requests = 0;
    const { keeper, made } = setup({ deviceWait: () => ++requests === 1 ? late : Promise.resolve() });
    const check = expect(keeper.runtime()).rejects.toThrow(/device request timed out/);
    await vi.advanceTimersByTimeAsync(30_000);
    await check;
    const replacement = await keeper.runtime();
    release();
    await tick();
    expect(made[0].destroyed).toBe(true);
    expect(replacement.device.destroyed).toBe(false);
    expect(await keeper.runtime()).toBe(replacement);
  });

  test("an adapter that never answered is forgotten on timeout", async () => {
    vi.useFakeTimers();
    const { keeper } = setup({ adapterWait: (n) => n === 1 ? new Promise(() => {}) : Promise.resolve() });
    const check = expect(keeper.adapter()).rejects.toThrow(/adapter request timed out/);
    await vi.advanceTimersByTimeAsync(30_000);
    await check;
    expect((await keeper.adapter()).id).toBe(2);
  });

  test("one runtime at a time, each from a fresh adapter", async () => {
    const { keeper, made, adapterCount } = setup();
    await keeper.adapter();
    expect(adapterCount()).toBe(1);
    const [a, b] = await Promise.all([keeper.runtime(), keeper.runtime()]);
    expect(a).toBe(b);
    expect(made.length).toBe(1);
    // The adapter asked for before the runtime is not the one the runtime used.
    expect((await keeper.adapter()).id).toBe(2);
    expect(adapterCount()).toBe(2);
  });

  test("a runtime lets go of its own adapter, not the next runtime's", async () => {
    const gates = new Map<number, () => void>();
    const gate = (n: number) => new Promise<void>((resolve) => { gates.set(n, resolve); });
    const { keeper, adapterCount } = setup({ adapterWait: (n) => (n <= 2 ? gate(n) : Promise.resolve()) });
    const first = keeper.runtime();
    keeper.dropUnused(false);
    const second = keeper.runtime();
    await tick();
    // The dropped first runtime gets its adapter while the second's is still on its way.
    gates.get(1)!();
    await first;
    const asked = keeper.adapter();
    expect(adapterCount()).toBe(2);
    gates.get(2)!();
    await second;
    expect((await asked).id).toBe(2);
  });

  test("a device lost while its pipelines compile starts the back-off", async () => {
    let failNow: (() => void) | null = null;
    const { keeper, made } = setup({ failBuild: () => false, buildGate: () => new Promise<void>((_, reject) => { failNow = () => { reject(new Error("device lost")); }; }) });
    const attempt = keeper.runtime();
    await tick();
    // The device goes while the pipelines compile; the compile then fails.
    made[0].lose();
    await tick();
    failNow!();
    await expect(attempt).rejects.toThrow("device lost");
    expect(keeper.failedRecently).toBe(true);
  });

  test("a dropped runtime that then fails does not hold head starts back", async () => {
    let fail = true;
    const { keeper } = setup({ failBuild: () => fail });
    const first = keeper.runtime();
    keeper.dropUnused(false);
    await expect(first).rejects.toThrow("WGSL error");
    expect(keeper.failedRecently).toBe(false);
    fail = false;
    await keeper.runtime();
    expect(keeper.failedRecently).toBe(false);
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

  test("a runtime dropped while it is being made does not take the device of the next one", async () => {
    // The second runtime's adapter comes late, so the dropped first one gets its device first.
    let letSecondGo = () => {};
    const secondAdapter = new Promise<void>((resolve) => { letSecondGo = resolve; });
    const { keeper, made, lost } = setup({ adapterWait: (n) => (n === 2 ? secondAdapter : Promise.resolve()) });
    const first = keeper.runtime();
    keeper.dropUnused(false);
    const second = keeper.runtime();
    await first;
    await tick();
    letSecondGo();
    const rt = await second;
    await tick();
    // The first device was destroyed with its runtime; that loss is not the second's.
    expect(made[0].destroyed).toBe(true);
    expect(lost).toEqual([]);
    expect(await keeper.runtime()).toBe(rt);
    expect(keeper.started).toBe(true);
  });

  test("an adapter request that fails does not clear a newer one", async () => {
    let failFirst: () => void = () => {};
    const firstFails = new Promise<void>((_, reject) => { failFirst = () => { reject(new Error("adapter gone")); }; });
    let letSecondGo: () => void = () => {};
    const second = new Promise<void>((resolve) => { letSecondGo = resolve; });
    const { keeper, adapterCount } = setup({ adapterWait: (n) => (n === 1 ? firstFails : n === 2 ? second : Promise.resolve()) });
    const old = keeper.adapter();
    old.catch(() => {});
    const rt = keeper.runtime();
    await tick();
    failFirst();
    await expect(old).rejects.toThrow("adapter gone");
    // The runtime's own request is still the one asked for.
    void keeper.adapter();
    expect(adapterCount()).toBe(2);
    letSecondGo();
    await rt;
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
