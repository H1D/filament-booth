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
| round 7 (`r7d`, 1 cold, 3 cold-now, 2 warm, all clean) | 7.79 | 11.50 (11.35 to 11.57) | 7.76 (7.71 to 7.81) | 0.2 s, 0.43 s cold-now | 0.07 s |
| round 8 (`r8a` and `r8b`: 3 cold, 5 clean cold-now of 6, 8 warm) | 7.72 (7.72 to 7.88) | 11.37 (11.06 to 11.47) | 7.72 (7.66 to 7.86) | 0.2 s, 0.42 s cold-now | 0.07 s |
| final, after the round-8 council (`final`, 6444917: 2 cold, 3 cold-now, 6 warm, all clean) | 7.71 (7.71, 7.71) | 11.45 (10.98 to 11.70) | 7.78 (7.67 to 7.82) | 0.2 s, 0.42 s cold-now | 0.07 s |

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

## Round 7

Cold-now from 12.25 to 11.50 s; cold and warm unchanged. Each step was benched on its own, all photos identical:

| Run | What it adds | Cold-now (n=3) | Waiting for the hidden faces | BVH |
| --- | --- | --- | --- | --- |
| `r7a` | subtrees started when their job is final, built in pieces | 12.12 | 0.78 | 3.09 |
| `r7b` | hidden flags from the faces the sweep recorded; cover workers take their own bands | 11.77 | 0.23 | 3.12 |
| `r7c` | 4 workers kept free for the BVH's top levels | 11.65 | 0.22 | 3.15 |
| `r7d` | the page gets a turn every 24 ms of sliced work, not every slice; each hole stitched as one block | 11.50 | 0.20 | 3.01 |

- The hidden flags needed a second full sweep of the 8.66 M triangles after the cover test. The first sweep now records, per triangle, its point and ring quad and whether it is a first ring or a round end (one byte), and the flags are one pass over that (`sweepWithFaces`, `hiddenFaces`); tests/cover.test.ts compares them with a second sweep for real and random cover bits, and tests/cover-parallel.test.ts on BSCH-04.
- The cover workers are sent the whole job once and take bands from a shared counter, so the print worker, busy sweeping, no longer hands them out one reply at a time: the cover test now ends with the sweep.
- A BVH subtree starts as soon as the top levels can no longer split its job (at least as many larger splittable jobs as splits left), and is built in pieces: its first levels, then its smaller ranges on whichever workers are free, put back in the one-thread numbering (`buildSubtreeFrom`, `stitchSubtree`). tests/webgpu-bvh.test.ts builds every subtree the moment the rule allows, in pieces, and compares the bytes with the reference builder on the cube, sphere, bead and soup fixtures and on 12 random meshes at 4 worker counts. The parallel build moved to `src/photo/webgpu-bvh-parallel.ts`.
- The BVH gained less than hoped (3.22 to about 3.0 s): its work is mostly CPU throughput, and overlapping the top levels with subtrees mostly fills idle threads. Its first pass takes 0.5 s instead of 0.07 s in about one cold-now shot in three, in every run since round 7 began.
- Fixes from the round-6 council: the denoiser's out-of-memory retry now fires (a failed allocation also raises a validation error, which used to suppress it); a press cancelled before its render puts what its `fits` started on the eviction clock (only when the desk still calls the render; a cancel during `fits` never does, so this was not fixed until round 8); a hidden tab no longer releases what a press is about to use; coming back to a tab re-arms the head start only within 2 min of the last ask (as a visible tab would still hold it); a runtime dropped while being made no longer takes the next one's device or adapter. The retry rule, the hidden tab, the re-arm and both runtime races have tests (the hidden-tab and runtime ones fail without their fix); the cancel before the render has none, as the engine's render path has no unit tests.
- Tried and dropped: a faster tone map. Its time is 13 `pow` and `log2` calls per pixel; the exact changes left (reusing the grain noise) are worth about 0.01 s.

## Round 8

- The BVH's workers are created before the mesh is copied into shared memory, so they load while it copies. Cold-now 11.50 to 11.37 s (median of 5 clean shots over two runs, 11.06 to 11.47); the BVH 3.0 to 2.75 to 2.95 s, and its first pass took 0.05 to 0.07 s in all 6 shots (the 0.5 s first passes of round 7 look like the workers starting).
- An early BVH nobody took over goes on the eviction clock when it is built. The round-7 fix for a press cancelled before its render sat in the render, which the desk never calls when the cancel comes during `fits`; now the BVH, its mesh copy and an unused device are let go 2 min later whoever started it (tests/webgpu-scene-cache.test.ts).
- A runtime attempt that was dropped and then fails no longer starts the 60 s back-off for head starts (tests/webgpu-runtime.test.ts).
- `fits` puts what it started on the eviction clock when it ends (the render's start stops the clock), which covers a device made with no early BVH too.
- A tab shown again rebuilds only what a visible tab would still hold. Round 7 timed that from the last head-start request in the UI wiring, but a photo restarts the clock too; the cache now records, when a hidden tab makes it let go, when its own clock would have run out, and a returning head start builds only before then (tests/webgpu-scene-cache.test.ts).
- The BVH build fails instead of waiting for ever when every worker has died (as the baseline would too).

## After the round-8 council

The council's last scores were 9.4, 9.3 and 9.2; none reached 9.5 within the eight rounds. Its round-8 cold-now shots (five across the judges) have a median of 11.68 s (11.02 to 12.01), so round 8's gain over round 7 is about 0.1 s, inside the noise. These fixes came after it and were not judged:

- A BVH worker that fails to load its script before its first task (round 8 creates them before the copy) fails the build with that error instead of hanging it; tests/webgpu-bvh.test.ts drives it with stand-in workers.
- A hidden tab records what a visible one would still hold only when something was held, so a clock that held only a device gives a returning tab nothing to rebuild.
- A rebuild for a tab shown again is held only until the clock it replaces would have run out, so switching tabs every minute or two no longer rebuilds the BVH on every return.
- Any runtime failure but a dropped attempt's starts the back-off again, a device lost while its pipelines compile included (round 8 had dropped that case).

Each has a test that fails without it.

## Apple M4 Pro (macOS)

Run on a MacBook with an M4 Pro (10 performance and 4 efficiency cores, 48 GB), macOS 27.0.1, Google Chrome 158 headful (adapter `apple metal-3`), on AC power. The machine was busy (load average 9 to 25, iOS simulators running), so the bench ran with `--quiet-load 40`; treat differences under about 0.1 s as noise. The first run was on round 2 (fed619d); round 7 was run later on the same Mac, which was much busier then (iOS simulators, on-device inference). Round 7 cut cold-now by 1.4 s there; its cold and warm came out 0.2 to 0.3 s slower than round 2's, which this run cannot separate from the load. Chrome's Metal shader cache is not cleared between cold runs, and the bench cannot see other processes' GPU use on macOS. Every one of 64 photos matched that Mac's own reference (Metal's output differs from the RTX 3060's in the last bits, so each machine has its own reference).

| Build | Cold | Cold-now | Warm | Longest task in a photo |
| --- | --- | --- | --- | --- |
| baseline 1bddd43 | 12.52 (n=2) | 13.76 (n=1) | 7.96 (n=6) | 1.99 s |
| round 2 (fed619d) | 5.54 (n=2) | 9.14 to 9.31 (n=4) | 5.49 (5.46 to 5.60, n=6) | 0.14 s, 0.44 s cold-now |
| round 7 (bbd0926), a busier Mac (load 23 to 44 at the presses) | 5.81 (5.69 to 5.87, n=3) | 7.82 (7.73 to 7.86, n=3) | 5.67 (5.64 to 5.78, n=9) | 0.22 s, 0.21 s cold-now |

Warm stages: sampling 4.81 (about 150 ms per sample), readback 0.06, denoise 0.33, tone map 0.19, encode 0.04. Cold-now adds 1.9 to 2.2 s of resources, mostly the BVH (1.6 to 1.9 s).

Apple-specific settings tried, each with 1 cold and 2 warm photos, all identical: dispatch tiles of 512 or 1024 px (slower: 5.93 and 5.58), one or three samples in flight (5.62 and 5.45), path-trace workgroups 8x4, 16x16, 32x1, 16x8 and 32x2 (5.52 to 5.67), one or three denoise tiles in flight (one is slower: develop 0.62 s against 0.49), denoiser conv workgroups 32x2, 8x8, 64x1 and 32x4 (5.45 to 5.62), develop pools of 4, 10 and 13 workers (4 is slower), refining passes every 900 ms or only the first (5.53 both), BVH pools of 6, 9 and 13 workers (6 is slower). The best pair (three samples in flight with 32x2 conv workgroups) was run again against the current code, alternating, 8 warm photos each: 5.58 against 5.53. Nothing beat the current values, so there is no Apple-specific path. Sampling is bound by the GPU, workgroup shape does not matter on Apple's 32-wide SIMD, and readbacks are cheap on unified memory.

On macOS a second `chromium.launch` in the same Bun process can lose its DevTools pipe and hang the next `page.evaluate`; run one bench process per browser (`--cold 1` or `--cold-now 1`) there. Chrome's Metal shader cache is not cleared between cold runs, so a Mac's cold numbers may include compiled shaders.

## Known behaviour differences

- Finish now and the time limit can end with one more sample than before, because two samples are queued on the GPU.
- After a part is ready, the WebGPU device, the BVH and the part's buffers exist before any photo; the buffers (and the device, if no photo used it) are released 2 min later like a render's.
