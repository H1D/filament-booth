# PHOTO benchmark results

`bun tools/bench/photo.ts` on a production build (`vite build`, served by `vite preview`), BSCH-04.gcode.3mf with the default document (1600 x 1600 px, 32 samples, denoised, studio-dslr optics), WebGPU engine. Times are from the PHOTO press to the photo card's Done, in seconds.

- **Cold**: the first photo in a new browser with a new profile and a new, empty NVIDIA shader cache, pressed 6 s after the part is ready.
- **Cold-now**: the same, pressed the moment the part is ready.
- **Warm**: the next photos of the same scene in that tab.

Every photo is compared pixel for pixel with the baseline's first photo (`tools/bench/out/reference.png`), and every run below was identical.

Machine: brick, RTX 3060 12 GB, 16 threads, Chromium with Vulkan in headless gamescope. The machine is shared: an emulator, other browsers and at times other GPU jobs run beside the bench. The bench now waits for a quiet machine before each part and each warm press, records the load average, and samples other processes' GPU use during every photo; shots with another process above 5 % of the GPU are marked not clean. Treat differences under about 0.3 s as noise.

## Headline

| Build | Cold | Cold-now | Warm | Longest main-thread task in a photo | Longest task while idle after ready |
| --- | --- | --- | --- | --- | --- |
| baseline 1bddd43 (`base-v2`, today's bench) | 21.94 | 23.33 | 12.20 | 2.4 s cold, 1.3 s warm | none |
| round 1 (cece42e, `r1c`, old bench: no fresh shader cache) | 10.44 | 16.55 | 8.03 | not measured | 0.7 to 2.7 s (judges' measurements) |
| round 2 (`r2c`, `r2d` clean shots) | 9.06 to 9.29 | 14.95 to 16.61 | 7.61 to 7.81 | 0.2 to 0.4 s | 0.13 to 0.17 s |
| round 3 (`r3c`, 2 cold, 2 cold-now, 6 warm, all clean) | 7.86 (7.72 to 8.00) | 15.08 (15.00 to 15.16) | 7.83 (7.75 to 7.89) | 0.2 s, 0.64 s cold-now | 0.07 s |
| round 4 (`r4b`, 2 cold, 2 cold-now, 6 warm, all clean) | 7.74 (7.73 to 7.75) | 12.28 (12.18 to 12.39) | 7.72 (7.64 to 7.83) | 0.2 s, 0.4 s cold-now | 0.07 s |
| round 5 (`r5b` and `r5c`, 3 cold, 3 cold-now, 9 warm, all clean) | 7.74 (7.69 to 7.80) | 12.21 (12.08 to 12.35) | 7.74 (7.68 to 7.87) | 0.2 s, 0.2 to 0.8 s cold-now | 0.06 s |
| round 6 (`r6b`, 2 cold, 2 cold-now, 6 warm, all clean) | 7.77 (7.75 to 7.80) | 12.25 (12.14 to 12.36) | 7.74 (7.67 to 7.85) | 0.2 s, 0.4 s cold-now | 0.07 s |

The first baseline run with the round-0 bench (`baseline`, 3 cold and 9 warm, no fresh shader cache) gave cold 26.08 (19.69 to 27.52) and warm 12.25 (12.14 to 20.64).

## Where the time goes (warm, round 2)

From the app's `photo:<stage>` User Timing measures. The baseline had none, so its split comes from the round-1 build with only the measures added.

| Stage | Before | Round 2 |
| --- | --- | --- |
| sampling, 32 samples | about 10.1 | 6.5 to 6.9 |
| final resolve and readback | 0.27 | 0.24 |
| denoise | 0.55 | 0.39 to 0.46 |
| tone map, AgX and optics | 1.28 | 0.34 to 0.40 |
| PNG encode | 0.05 | 0.05 |
| cold only: shader compile (fresh driver cache) | about 2.3, after the press | before the press, in the head start |
| cold only: BVH build | 4.0 to 4.4, after the press | 2.8 to 3.1, before the press |
| cold only: pack shading vertices | 2.24, after the press | 0.38, before the press, sliced |

In round 3 a cold press 6 s after ready is as fast as a warm one: the head start has built everything. A press the moment the part is ready (cold-now) waits about 6.5 s before sampling: the hidden faces now take about 1 s (cover test on workers), the BVH about 3 s beside them, but the device takes about 2.4 s and the path tracer's pipeline about 4.4 s more to compile with an empty driver cache while the page is starting the preview (`rt-device`, `rt-pipelines`). With a warm driver cache that compile is much shorter; a browser that has run the app before keeps it.

## Round 1

- Sampling keeps two samples queued on the GPU instead of waiting for every 512 px tile, and the refining pass is read back while later samples run.
- Shading vertices are packed while the BVH builds in its workers, and `floatToHalf` no longer allocates per vertex.
- The tone map runs on a pool of workers by bands of rows over shared memory. Same bytes as `toneMapFrame`.
- A head start (`PhotoDesk.prepare`) builds the BVH and the rest before the press.

## Round 2

- The council found the head start froze the page for up to 2.7 s. The BVH builder was rewritten (bounds kept next to each slot, one pass for the three axes' bins, the top levels' passes shared out to the workers, more workers for the passes); `tests/webgpu-bvh.test.ts` checks it byte for byte against the old builder in `tests/support/bvh-reference.ts`. The head start's page work (visible part, packing, copies, uploads, compaction) is cut into slices with a turn for the page between them, and stops slicing once a photo is waiting for it.
- The head start runs once per part, as soon as it is ready, and is aborted when the part changes or a reslice starts. It no longer loads the denoiser or starts workers; the press does that, while the engine samples.
- `src/develop.ts` owns developing: a fresh tone-map pool per photo, closed after; a worker that fails to load sends the tone map back to the page instead of hanging; tone maps run one at a time.
- One dispatch per sample up to 2048 px squares, and a cancel no longer waits for queued GPU work.
- Denoiser tiles are pipelined: the next tile is cropped while the GPU runs the current one. Frames live in shared memory, so developing copies nothing.
- Kernel experiments that did not help: 8x4 workgroups (no change), 16x8 (0.35 s slower), 16-byte vertex positions (0.2 s slower).

## Round 3

- The part's BVH starts on the CPU as soon as the hidden faces are in, from `fits` at the press or from the head start, while the device and pipeline come up. `fits` waits for the device and the hidden faces together.
- The hidden faces' cover test runs on workers in bands of heights (`src/print/cover-parallel.ts`), byte for byte the single pass (`tests/cover-parallel.test.ts`, BSCH-04 included); the visible extrusions are kept from the open instead of worked out again (1.3 s).
- Dispatch size adapts: 1024 px squares first, then the largest of 512, 1024, 2048 px that the measured pace keeps under 400 ms per dispatch, so a slow GPU never runs one long dispatch.
- The head start is asked again 1 s after edits; it does nothing while the buffers are built (and does not extend their 2 min), and rebuilds after eviction. A device only a head start used is released with the buffers. Work a cancelled render left running is evicted too.
- The develop pool starts only for films that use it and is closed when a photo ends without developing.
- Bench: a pixel difference fails the run; warm presses never wait past the engine's 2 min cache; clean means no other GPU process above 5 % and no CPU load at the press; head-start stages that began before the press are labelled `ahead:`.
- Tried and dropped: three samples queued (no gain); the develop pool on every thread and the denoiser's clamp on the pool (develop got slower on this shared machine).

## Round 4

- The engine is warmed (device and pipelines compiled) while a part loads, so a press at ready no longer waits for the compile: cold-now 15.1 to 12.3 s. A device no photo uses goes on the same 2 min clock as the buffers.
- The denoiser uploads the whole frames once and each tile's input pass reads and sanitises its region on the GPU (NaN to 0 and clamps, from the bits), instead of cropping on the page.
- `fits` starts the early BVH only when the adapter's limits say the scene fits, and stops it when WebGPU fails; head starts leave WebGPU alone for 60 s after a failed device.
- First dispatches are 512 px squares, the baseline's tile; larger ones only after the pace is measured.
- Cache entries carry their device; a lost device's event no longer clears a newer runtime; the early BVH survives a superseded head start for the same part and is let go on release.
- The develop pool times out after 30 s of silence and falls back to the page; the bench exits non-zero on a pixel difference.

## Round 5

- The engine's scene resources, early BVH, head start, job queue and eviction moved out of the engine closure into `src/photo/webgpu-scene-cache.ts` (`SceneCache`), with every costly step injected; `tests/webgpu-scene-cache.test.ts` drives its races with fakes (a render during a head start, a superseded head start, another part, a cancel behind a head start, a device change, the eviction clock and a hidden tab).
- The denoiser uploads whole frames only when they fit (under the binding limit and 256 MB for all three); bigger films upload each tile's region, sanitised by the same GPU pass. Forced onto that path the photo is identical too (`r5-tiles`).
- The develop pool's timeout is 30 s of silence, restarted by every band; a stalled pool is closed before the page takes over.
- The device is held through `fits` and a render's start; a head start cut short puts a device only it used on the clock; a failed pipeline's device is destroyed; every runtime gets a fresh adapter; the head start does its own fit check (no WebGPU, a failure in the last minute, adapter limits) instead of the full `fits`; the dispatch pace is the slower of the last two intervals.
- Tried and rejected: 16 and 32 SAH bins build a better tree (sampling about 0.15 s faster with 32) but change pixels (PSNR 76 dB, up to 10 levels on a channel), so they break the rule.

## Round 6

- The device's lifecycle moved out of the engine into `src/photo/webgpu-runtime.ts` (`GpuKeeper`): one runtime at a time from a fresh adapter, a failed build destroys its device and starts the 60 s back-off, a lost event clears only its own runtime, an unused device is dropped with the buffers unless a press holds it. `tests/webgpu-runtime.test.ts` drives it with fakes.
- The eviction clock waits while a press is between `fits` and its render, so a press never loses the BVH it is about to use. The early BVH counts as held, goes on the clock, and stops when the head start's device fails.
- A tab that was hidden while the part loaded asks for the head start again when it is shown. `warm` and `prepare` respect `?no-webgpu`.
- The denoiser retries tile by tile when the whole frames cannot be allocated; `tools/denoise/run.ts` checks that the tile path gives the same bits as the whole-frame path.
- The hidden faces' cover test starts while the mesh is swept, before the lite mesh. The press's wait for the hidden faces went from 0.92 to 0.80 s, but cold-now did not move (12.25 against 12.21): the BVH (3.2 s after the press: top levels 0.9, subtrees 1.8) is what the press waits for.
- The dispatch size grows only after two pace readings; `beginRender` sits next to its `try`.
- Speed is unchanged, as expected: this round fixed the round-5 council's findings.

## Apple M4 Pro (macOS)

Run on a MacBook with an M4 Pro (10 performance and 4 efficiency cores, 48 GB), macOS 27.0.1, Google Chrome 158 headful (adapter `apple metal-3`), on AC power. The machine was busy (load average 9 to 25, iOS simulators running), so the bench ran with `--quiet-load 40`; treat differences under about 0.1 s as noise. Code: round 2 (fed619d), the round that was current when the Mac run started; rounds 3 to 5 have not been run on the Mac. Every one of 64 photos matched that Mac's own reference (Metal's output differs from the RTX 3060's in the last bits, so each machine has its own reference).

| Build | Cold | Cold-now | Warm | Longest task in a photo |
| --- | --- | --- | --- | --- |
| baseline 1bddd43 | 12.52 (n=2) | 13.76 (n=1) | 7.96 (n=6) | 1.99 s |
| round 2 (fed619d) | 5.54 (n=2) | 9.14 to 9.31 (n=4) | 5.49 (5.46 to 5.60, n=6) | 0.14 s, 0.44 s cold-now |

Warm stages: sampling 4.81 (about 150 ms per sample), readback 0.06, denoise 0.33, tone map 0.19, encode 0.04. Cold-now adds 1.9 to 2.2 s of resources, mostly the BVH (1.6 to 1.9 s).

Apple-specific settings tried, each with 1 cold and 2 warm photos, all identical: dispatch tiles of 512 or 1024 px (slower: 5.93 and 5.58), one or three samples in flight (5.62 and 5.45), path-trace workgroups 8x4, 16x16, 32x1, 16x8 and 32x2 (5.52 to 5.67), one or three denoise tiles in flight (one is slower: develop 0.62 s against 0.49), denoiser conv workgroups 32x2, 8x8, 64x1 and 32x4 (5.45 to 5.62), develop pools of 4, 10 and 13 workers (4 is slower), refining passes every 900 ms or only the first (5.53 both), BVH pools of 6, 9 and 13 workers (6 is slower). The best pair (three samples in flight with 32x2 conv workgroups) was run again against the current code, alternating, 8 warm photos each: 5.58 against 5.53. Nothing beat the current values, so there is no Apple-specific path. Sampling is bound by the GPU, workgroup shape does not matter on Apple's 32-wide SIMD, and readbacks are cheap on unified memory.

On macOS a second `chromium.launch` in the same Bun process can lose its DevTools pipe and hang the next `page.evaluate`; run one bench process per browser (`--cold 1` or `--cold-now 1`) there. Chrome's Metal shader cache is not cleared between cold runs, so a Mac's cold numbers may include compiled shaders.

## Known behaviour differences

- Finish now and the time limit can end with one more sample than before, because two samples are queued on the GPU.
- After a part is ready, the WebGPU device, the BVH and the part's buffers exist before any photo; the buffers (and the device, if no photo used it) are released 2 min later like a render's.
