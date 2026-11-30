# PHOTO benchmark results

`bun tools/bench/photo.ts` on a production build (`vite build`, served by `vite preview`), BSCH-04.gcode.3mf with the default document (1600 x 1600 px, 32 samples, denoised, studio-dslr optics), WebGPU engine. Times are from the PHOTO press to the photo card's Done, in seconds. Cold is the first photo in a new browser with a new profile, 6 s after the part is ready. Warm is the next photos of the same scene in that tab. Every photo is compared pixel for pixel with the baseline's first photo.

Machine: RTX 3060 12 GB, 16 threads, Chromium with Vulkan in headless gamescope. Other GPU clients (an emulator and other Chromium instances) were running during every run, so treat differences under about 0.3 s as noise.

| Run | Cold median (min to max) | Warm median (min to max) | Pixels |
| --- | --- | --- | --- |
| baseline (1bddd43), 3 cold, 9 warm | 26.08 (19.69 to 27.52) | 12.25 (12.14 to 20.64) | identical |
| round 1, 2 cold, 4 warm | 10.44 (10.40 to 10.48) | 8.03 (7.93 to 8.10) | identical |

## Where the time goes

Stage medians from the app's `photo:<stage>` User Timing measures. The baseline build had none, so its split comes from the round-1 build with only the stage measures added (`r1a`, sampling loop not yet changed, warm).

| Stage | Before | Round 1 |
| --- | --- | --- |
| sampling (32 samples) | about 10.1 | 6.88 |
| final readback | 0.27 | 0.25 |
| denoise | 0.55 | 0.53 |
| tone map (AgX and optics) | 1.28 | 0.25 |
| PNG encode | 0.05 | 0.05 |
| cold only: BVH build | 4.0 | 4.5, done before the press by prepare |
| cold only: pack shading vertices | 2.24 | 0.37, overlapped with the BVH build |

## Round 1

- Sampling keeps two samples queued on the GPU instead of waiting for every 512 px tile, and the refining pass is read back while later samples run.
- Shading vertices are packed while the BVH builds in its workers, from one copy of the visible part, and `floatToHalf` no longer allocates per vertex.
- The tone map runs on a pool of workers by bands of rows over shared memory (`src/film-parallel.ts`). Same bytes as `toneMapFrame`.
- Once a part is ready and the scene has not changed for 1 s, `PhotoDesk.prepare` builds the BVH, shading vertices, studio and world, and loads the AgX tables, denoiser weights and tone-map workers. A photo taken then starts sampling at once.

Pressing PHOTO the moment the part is ready (`--settle-ms 0`) took 16.55 s in round 1, because the BVH cannot start before the part's hidden faces settle, about 3 s after ready.
