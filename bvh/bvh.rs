//! bvh.rs: WebAssembly SIMD128 SAH-BVH2 kernels matching `src/photo/webgpu-bvh.ts` byte for byte.
//!
//! Compiled as `#![no_std]` cdylib for `wasm32-unknown-unknown` with shared linear memory
//! (`+atomics,+bulk-memory,+mutable-globals,+simd128`). Each worker instantiates the same module
//! against one shared `WebAssembly.Memory` and sets its own `__stack_pointer` global to a private
//! 64 KiB stack slot so workers never collide.
//!
//! Bit-for-bit identity rules (checked against `tests/support/bvh-reference.ts`):
//! - Centroids and SAH plane costs use IEEE-754 `f64` (`f64x2` SIMD where vectorized), preserving
//!   slot-order tie-breaking on signed zeros (`-0.0` vs `+0.0`).
//! - Triangle AABB and bin AABB reductions use `f32x4_pmin`/`f32x4_pmax`, whose Wasm semantics
//!   (`pmin(a, b) = b < a ? b : a`, `pmax(a, b) = a < b ? b : a`) match JS `<`/`>` on finite,
//!   signed-zero, infinite, and NaN inputs.
//! - Right-side partition bounds use `v128_bitselect(v, acc, f32x4_le/ge(v, acc))`, matching JS
//!   `<=`/`>=` on signed-zero ties while ignoring NaN.
//! - Callers pad `positions` and `sorted` by at least 16 bytes so `v128_load` at `o + 3` is always
//!   in bounds without tail branches.

#![no_std]
#![allow(clippy::too_many_arguments, unsafe_op_in_unsafe_fn)]

#[cfg(not(target_feature = "simd128"))]
compile_error!("bvh.rs must be compiled with -C target-feature=+simd128");

use core::arch::wasm32::*;

#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    unreachable()
}

const BVH_NODE_WORDS: usize = 16;
const BVH_EMPTY_CHILD: u32 = 0xffff_ffff;
const MAX_BVH_DEPTH: usize = 60;
const SAH_BINS: usize = 8;
const INF: f64 = 1e30;
const INF32: f32 = 1e30;

#[inline(always)]
unsafe fn write_child(
    nodes: *mut u32,
    node_index: usize,
    side: usize,
    min_x: f64,
    min_y: f64,
    min_z: f64,
    max_x: f64,
    max_y: f64,
    max_z: f64,
    index_or_start: u32,
    count: u32,
) {
    let base = node_index * BVH_NODE_WORDS + side * 8;
    *nodes.add(base) = (min_x as f32).to_bits();
    *nodes.add(base + 1) = (min_y as f32).to_bits();
    *nodes.add(base + 2) = (min_z as f32).to_bits();
    *nodes.add(base + 3) = index_or_start;
    *nodes.add(base + 4) = (max_x as f32).to_bits();
    *nodes.add(base + 5) = (max_y as f32).to_bits();
    *nodes.add(base + 6) = (max_z as f32).to_bits();
    *nodes.add(base + 7) = count;
}

#[inline(always)]
fn surface_area(min_x: f64, min_y: f64, min_z: f64, max_x: f64, max_y: f64, max_z: f64) -> f64 {
    let rx = max_x - min_x;
    let ry = max_y - min_y;
    let rz = max_z - min_z;
    // Matches JS Math.max(0, d): preserves NaN, clamps negative differences to 0.
    let dx = if rx < 0.0 { 0.0 } else { rx };
    let dy = if ry < 0.0 { 0.0 } else { ry };
    let dz = if rz < 0.0 { 0.0 } else { rz };
    2.0 * (dx * dy + dy * dz + dz * dx)
}

/// Sets `order[t] = t` and writes `[minX, minY, minZ, maxX, maxY, maxZ]` of triangle `t`
/// at `sorted[t*6..+6]`, for `t in [tri_start, tri_end)`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn fill_tri_bounds_range(
    positions: *const f32,
    indices: *const u32,
    sorted: *mut f32,
    order: *mut u32,
    tri_start: u32,
    tri_end: u32,
) {
    let start = tri_start as usize;
    let end = tri_end as usize;
    if start >= end {
        return;
    }
    for t in start..end {
        *order.add(t) = t as u32;
        let ti = t * 3;
        let i0 = (*indices.add(ti) as usize) * 3;
        let i1 = (*indices.add(ti + 1) as usize) * 3;
        let i2 = (*indices.add(ti + 2) as usize) * 3;
        let v0 = v128_load(positions.add(i0) as *const v128);
        let v1 = v128_load(positions.add(i1) as *const v128);
        let v2 = v128_load(positions.add(i2) as *const v128);
        // Exact match for: x0 < x1 ? (x0 < x2 ? x0 : x2) : (x1 < x2 ? x1 : x2)
        let mn = f32x4_pmin(v2, f32x4_pmin(v1, v0));
        let mx = f32x4_pmax(v2, f32x4_pmax(v1, v0));
        let dst = sorted.add(t * 6);
        v128_store(dst as *mut v128, mn);
        *dst.add(3) = f32x4_extract_lane::<0>(mx);
        *dst.add(4) = f32x4_extract_lane::<1>(mx);
        *dst.add(5) = f32x4_extract_lane::<2>(mx);
    }
}

#[inline(always)]
unsafe fn bounds_range_inner(sorted: *const f32, start: usize, end: usize) -> [f64; 6] {
    if start >= end {
        return [INF, INF, INF, -INF, -INF, -INF];
    }
    let mut vmin = f32x4_splat(INF32);
    let mut vmax = f32x4_splat(-INF32);
    let mut p = sorted.add(start * 6);
    let end_p = sorted.add(end * 6);
    while p < end_p {
        let tmin = v128_load(p as *const v128);
        let tmax = v128_load(p.add(3) as *const v128);
        vmin = f32x4_pmin(vmin, tmin);
        vmax = f32x4_pmax(vmax, tmax);
        p = p.add(6);
    }
    let mut r = [
        f32x4_extract_lane::<0>(vmin) as f64,
        f32x4_extract_lane::<1>(vmin) as f64,
        f32x4_extract_lane::<2>(vmin) as f64,
        f32x4_extract_lane::<0>(vmax) as f64,
        f32x4_extract_lane::<1>(vmax) as f64,
        f32x4_extract_lane::<2>(vmax) as f64,
    ];
    for k in 0..3 {
        if r[k] >= INF {
            r[k] = INF;
        }
    }
    for k in 3..6 {
        if r[k] <= -INF {
            r[k] = -INF;
        }
    }
    r
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn bounds_range(
    sorted: *const f32,
    start: u32,
    end: u32,
    out_f64: *mut f64,
) {
    let r = bounds_range_inner(sorted, start as usize, end as usize);
    for k in 0..6 {
        *out_f64.add(k) = r[k];
    }
}

#[inline(always)]
unsafe fn centroid_range_inner(sorted: *const f32, start: usize, end: usize) -> [f64; 6] {
    if start >= end {
        return [INF, INF, INF, -INF, -INF, -INF];
    }
    let half = f64x2_splat(0.5);
    let mut cmin_xy = f64x2_splat(INF);
    let mut cmax_xy = f64x2_splat(-INF);
    let mut c_min_z = INF;
    let mut c_max_z = -INF;

    let mut p = sorted.add(start * 6);
    let end_p = sorted.add(end * 6);
    let end2_p = if end >= start + 2 {
        sorted.add((end - 1) * 6)
    } else {
        p
    };
    while p < end2_p {
        let min0 = v128_load(p as *const v128);
        let max0 = v128_load(p.add(3) as *const v128);
        let min1 = v128_load(p.add(6) as *const v128);
        let max1 = v128_load(p.add(9) as *const v128);

        let c0_xy = f64x2_mul(
            half,
            f64x2_add(f64x2_promote_low_f32x4(min0), f64x2_promote_low_f32x4(max0)),
        );
        let c1_xy = f64x2_mul(
            half,
            f64x2_add(f64x2_promote_low_f32x4(min1), f64x2_promote_low_f32x4(max1)),
        );
        cmin_xy = f64x2_pmin(f64x2_pmin(cmin_xy, c0_xy), c1_xy);
        cmax_xy = f64x2_pmax(f64x2_pmax(cmax_xy, c0_xy), c1_xy);

        let min_z01 = i32x4_shuffle::<2, 6, 0, 0>(min0, min1);
        let max_z01 = i32x4_shuffle::<2, 6, 0, 0>(max0, max1);
        let cz01 = f64x2_mul(
            half,
            f64x2_add(f64x2_promote_low_f32x4(min_z01), f64x2_promote_low_f32x4(max_z01)),
        );
        // Merge Z in exact slot order (0 then 1) so signed-zero ties match JS bit-for-bit.
        let cz0 = f64x2_extract_lane::<0>(cz01);
        let cz1 = f64x2_extract_lane::<1>(cz01);
        if cz0 < c_min_z { c_min_z = cz0; }
        if cz1 < c_min_z { c_min_z = cz1; }
        if cz0 > c_max_z { c_max_z = cz0; }
        if cz1 > c_max_z { c_max_z = cz1; }
        p = p.add(12);
    }

    let mut c_min_x = f64x2_extract_lane::<0>(cmin_xy);
    let mut c_min_y = f64x2_extract_lane::<1>(cmin_xy);
    let mut c_max_x = f64x2_extract_lane::<0>(cmax_xy);
    let mut c_max_y = f64x2_extract_lane::<1>(cmax_xy);

    while p < end_p {
        let cx = 0.5 * (*p as f64 + *p.add(3) as f64);
        let cy = 0.5 * (*p.add(1) as f64 + *p.add(4) as f64);
        let cz = 0.5 * (*p.add(2) as f64 + *p.add(5) as f64);
        if cx < c_min_x { c_min_x = cx; }
        if cy < c_min_y { c_min_y = cy; }
        if cz < c_min_z { c_min_z = cz; }
        if cx > c_max_x { c_max_x = cx; }
        if cy > c_max_y { c_max_y = cy; }
        if cz > c_max_z { c_max_z = cz; }
        p = p.add(6);
    }
    [c_min_x, c_min_y, c_min_z, c_max_x, c_max_y, c_max_z]
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn centroid_range(
    sorted: *const f32,
    start: u32,
    end: u32,
    out_f64: *mut f64,
) {
    let c = centroid_range_inner(sorted, start as usize, end as usize);
    for k in 0..6 {
        *out_f64.add(k) = c[k];
    }
}

#[inline(always)]
unsafe fn bin_range_inner(
    sorted: *const f32,
    start: usize,
    end: usize,
    active_mask: u32,
    cmin: [f64; 3],
    inv_span: [f64; 3],
    counts: &mut [i32; 3 * SAH_BINS],
    bmin: &mut [v128; 3 * SAH_BINS],
    bmax: &mut [v128; 3 * SAH_BINS],
) {
    if start >= end {
        return;
    }
    let end_p = sorted.add(end * 6);
    if active_mask == 7 {
        let half = f64x2_splat(0.5);
        let cmin_xy = f64x2(cmin[0], cmin[1]);
        let inv_xy = f64x2(inv_span[0], inv_span[1]);
        let cmin_z = cmin[2];
        let inv_z = inv_span[2];
        let zero = i32x4_splat(0);
        let seven = i32x4_splat((SAH_BINS - 1) as i32);

        let mut p = sorted.add(start * 6);
        while p < end_p {
            let t_min = v128_load(p as *const v128);
            let t_max = v128_load(p.add(3) as *const v128);
            let c_xy = f64x2_mul(
                half,
                f64x2_add(f64x2_promote_low_f32x4(t_min), f64x2_promote_low_f32x4(t_max)),
            );
            let b_xy = i32x4_trunc_sat_f64x2_zero(f64x2_mul(f64x2_sub(c_xy, cmin_xy), inv_xy));
            let b_xy = i32x4_min(i32x4_max(b_xy, zero), seven);
            let sx = i32x4_extract_lane::<0>(b_xy) as usize;
            let sy = SAH_BINS + (i32x4_extract_lane::<1>(b_xy) as usize);

            let cz = 0.5 * (f32x4_extract_lane::<2>(t_min) as f64 + f32x4_extract_lane::<2>(t_max) as f64);
            let mut bz = ((cz - cmin_z) * inv_z) as i32;
            if bz < 0 {
                bz = 0;
            } else if bz >= SAH_BINS as i32 {
                bz = (SAH_BINS - 1) as i32;
            }
            let sz = 2 * SAH_BINS + (bz as usize);

            *counts.get_unchecked_mut(sx) += 1;
            *bmin.get_unchecked_mut(sx) = f32x4_pmin(*bmin.get_unchecked(sx), t_min);
            *bmax.get_unchecked_mut(sx) = f32x4_pmax(*bmax.get_unchecked(sx), t_max);

            *counts.get_unchecked_mut(sy) += 1;
            *bmin.get_unchecked_mut(sy) = f32x4_pmin(*bmin.get_unchecked(sy), t_min);
            *bmax.get_unchecked_mut(sy) = f32x4_pmax(*bmax.get_unchecked(sy), t_max);

            *counts.get_unchecked_mut(sz) += 1;
            *bmin.get_unchecked_mut(sz) = f32x4_pmin(*bmin.get_unchecked(sz), t_min);
            *bmax.get_unchecked_mut(sz) = f32x4_pmax(*bmax.get_unchecked(sz), t_max);

            p = p.add(6);
        }
    } else {
        for axis in 0..3 {
            if (active_mask & (1 << axis)) == 0 {
                continue;
            }
            let c_min = cmin[axis];
            let inv = inv_span[axis];
            let base = axis * SAH_BINS;
            let mut p = sorted.add(start * 6);
            while p < end_p {
                let cen = 0.5 * (*p.add(axis) as f64 + *p.add(3 + axis) as f64);
                let mut b = ((cen - c_min) * inv) as i32;
                if b < 0 {
                    b = 0;
                } else if b >= SAH_BINS as i32 {
                    b = (SAH_BINS - 1) as i32;
                }
                let slot = base + (b as usize);
                let t_min = v128_load(p as *const v128);
                let t_max = v128_load(p.add(3) as *const v128);
                *counts.get_unchecked_mut(slot) += 1;
                *bmin.get_unchecked_mut(slot) = f32x4_pmin(*bmin.get_unchecked(slot), t_min);
                *bmax.get_unchecked_mut(slot) = f32x4_pmax(*bmax.get_unchecked(slot), t_max);
                p = p.add(6);
            }
        }
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn bin_range(
    sorted: *const f32,
    start: u32,
    end: u32,
    active_mask: u32,
    cmin0: f64,
    cmin1: f64,
    cmin2: f64,
    inv0: f64,
    inv1: f64,
    inv2: f64,
    out_counts: *mut i32,
    out_bounds: *mut f32,
) {
    let mut counts = [0i32; 3 * SAH_BINS];
    let mut bmin = [f32x4_splat(INF32); 3 * SAH_BINS];
    let mut bmax = [f32x4_splat(-INF32); 3 * SAH_BINS];
    bin_range_inner(
        sorted,
        start as usize,
        end as usize,
        active_mask,
        [cmin0, cmin1, cmin2],
        [inv0, inv1, inv2],
        &mut counts,
        &mut bmin,
        &mut bmax,
    );
    for s in 0..(3 * SAH_BINS) {
        *out_counts.add(s) = counts[s];
        let q = s * 6;
        *out_bounds.add(q) = f32x4_extract_lane::<0>(bmin[s]);
        *out_bounds.add(q + 1) = f32x4_extract_lane::<1>(bmin[s]);
        *out_bounds.add(q + 2) = f32x4_extract_lane::<2>(bmin[s]);
        *out_bounds.add(q + 3) = f32x4_extract_lane::<0>(bmax[s]);
        *out_bounds.add(q + 4) = f32x4_extract_lane::<1>(bmax[s]);
        *out_bounds.add(q + 5) = f32x4_extract_lane::<2>(bmax[s]);
    }
}

#[inline(always)]
unsafe fn partition_range_inner(
    order: *mut u32,
    sorted: *mut f32,
    start: usize,
    end: usize,
    ax: usize,
    split: f64,
) -> (usize, [f64; 12]) {
    if start >= end {
        return (start, [INF, INF, INF, -INF, -INF, -INF, INF, INF, INF, -INF, -INF, -INF]);
    }
    let mut l_min = f32x4_splat(INF32);
    let mut l_max = f32x4_splat(-INF32);
    let mut r_min = f32x4_splat(INF32);
    let mut r_max = f32x4_splat(-INF32);
    let mut lo = start;
    let mut hi = end - 1;
    let mut po = sorted.add(lo * 6);
    let mut ph = sorted.add(hi * 6);
    let split2 = split * 2.0;

    loop {
        // Exact for all finite f32 inputs: 0.5 * (a + b) < split <=> (a + b) < 2 * split in f64.
        let sum = (*po.add(ax) as f64) + (*po.add(3 + ax) as f64);
        if sum < split2 {
            let t_min = v128_load(po as *const v128);
            let t_max = v128_load(po.add(3) as *const v128);
            l_min = f32x4_pmin(l_min, t_min);
            l_max = f32x4_pmax(l_max, t_max);
            lo += 1;
            po = po.add(6);
        } else {
            let tmp = *order.add(lo);
            *order.add(lo) = *order.add(hi);
            *order.add(hi) = tmp;

            let o_lo16 = v128_load(po as *const v128);
            let o_hi8 = v128_load64_zero(po.add(4) as *const u64);
            let h_lo16 = v128_load(ph as *const v128);
            let h_hi8 = v128_load64_zero(ph.add(4) as *const u64);
            v128_store(po as *mut v128, h_lo16);
            v128_store64_lane::<0>(h_hi8, po.add(4) as *mut u64);
            v128_store(ph as *mut v128, o_lo16);
            v128_store64_lane::<0>(o_hi8, ph.add(4) as *mut u64);

            let t_max = i32x4_shuffle::<3, 4, 5, 5>(o_lo16, o_hi8);
            // Exact JS `<=` / `>=`: keeps lowest slot's value on signed-zero ties AND ignores NaN.
            r_min = v128_bitselect(o_lo16, r_min, f32x4_le(o_lo16, r_min));
            r_max = v128_bitselect(t_max, r_max, f32x4_ge(t_max, r_max));
            if hi == 0 {
                break;
            }
            hi -= 1;
            ph = ph.sub(6);
        }
        if lo > hi {
            break;
        }
    }

    let mut b = [
        f32x4_extract_lane::<0>(l_min) as f64,
        f32x4_extract_lane::<1>(l_min) as f64,
        f32x4_extract_lane::<2>(l_min) as f64,
        f32x4_extract_lane::<0>(l_max) as f64,
        f32x4_extract_lane::<1>(l_max) as f64,
        f32x4_extract_lane::<2>(l_max) as f64,
        f32x4_extract_lane::<0>(r_min) as f64,
        f32x4_extract_lane::<1>(r_min) as f64,
        f32x4_extract_lane::<2>(r_min) as f64,
        f32x4_extract_lane::<0>(r_max) as f64,
        f32x4_extract_lane::<1>(r_max) as f64,
        f32x4_extract_lane::<2>(r_max) as f64,
    ];
    // Clamp INF32 (which rounds above 1e30 in f64) back to exact f64 INF/-INF to match JS.
    for k in [0, 1, 2, 6, 7, 8] {
        if b[k] >= INF {
            b[k] = INF;
        }
    }
    for k in [3, 4, 5, 9, 10, 11] {
        if b[k] <= -INF {
            b[k] = -INF;
        }
    }
    if lo == start {
        b[0] = INF; b[1] = INF; b[2] = INF; b[3] = -INF; b[4] = -INF; b[5] = -INF;
    }
    if lo == end {
        b[6] = INF; b[7] = INF; b[8] = INF; b[9] = -INF; b[10] = -INF; b[11] = -INF;
    }
    (lo, b)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn partition_range(
    order: *mut u32,
    sorted: *mut f32,
    start: u32,
    end: u32,
    axis: u32,
    split: f64,
    out_bounds_f64: *mut f64,
) -> u32 {
    let (mid, b) = partition_range_inner(order, sorted, start as usize, end as usize, axis as usize, split);
    for k in 0..12 {
        *out_bounds_f64.add(k) = b[k];
    }
    mid as u32
}

#[inline(always)]
unsafe fn split_range_inner(
    order: *mut u32,
    sorted: *mut f32,
    start: usize,
    end: usize,
) -> (usize, [f64; 12]) {
    let c = centroid_range_inner(sorted, start, end);
    let span0 = c[3] - c[0];
    let span1 = c[4] - c[1];
    let span2 = c[5] - c[2];
    let mut active_mask = 0u32;
    let mut inv_span = [0.0f64; 3];
    if span0 > 1e-12 { active_mask |= 1; inv_span[0] = (SAH_BINS as f64) / span0; }
    if span1 > 1e-12 { active_mask |= 2; inv_span[1] = (SAH_BINS as f64) / span1; }
    if span2 > 1e-12 { active_mask |= 4; inv_span[2] = (SAH_BINS as f64) / span2; }

    let mut counts = [0i32; 3 * SAH_BINS];
    let mut bmin = [f32x4_splat(INF32); 3 * SAH_BINS];
    let mut bmax = [f32x4_splat(-INF32); 3 * SAH_BINS];
    bin_range_inner(sorted, start, end, active_mask, [c[0], c[1], c[2]], inv_span, &mut counts, &mut bmin, &mut bmax);

    let mut left_area = [0.0f32; SAH_BINS - 1];
    let mut left_count = [0i32; SAH_BINS - 1];
    let mut best_axis: i32 = -1;
    let mut best_split: f64 = 0.0;
    let mut best_cost: f64 = INF;

    for axis in 0..3 {
        let span = c[3 + axis] - c[axis];
        if !(span > 1e-12) {
            continue;
        }
        let c_min = c[axis];
        let base = axis * SAH_BINS;

        let mut min_x = INF; let mut min_y = INF; let mut min_z = INF;
        let mut max_x = -INF; let mut max_y = -INF; let mut max_z = -INF;
        let mut acc = 0i32;
        for b in 0..(SAH_BINS - 1) {
            let s = base + b;
            acc += *counts.get_unchecked(s);
            let mn = *bmin.get_unchecked(s);
            let mx = *bmax.get_unchecked(s);
            let b0 = f32x4_extract_lane::<0>(mn) as f64;
            let b1 = f32x4_extract_lane::<1>(mn) as f64;
            let b2 = f32x4_extract_lane::<2>(mn) as f64;
            let b3 = f32x4_extract_lane::<0>(mx) as f64;
            let b4 = f32x4_extract_lane::<1>(mx) as f64;
            let b5 = f32x4_extract_lane::<2>(mx) as f64;
            if b0 < min_x { min_x = b0; }
            if b1 < min_y { min_y = b1; }
            if b2 < min_z { min_z = b2; }
            if b3 > max_x { max_x = b3; }
            if b4 > max_y { max_y = b4; }
            if b5 > max_z { max_z = b5; }
            left_count[b] = acc;
            left_area[b] = if acc > 0 {
                surface_area(min_x, min_y, min_z, max_x, max_y, max_z) as f32
            } else {
                0.0
            };
        }

        min_x = INF; min_y = INF; min_z = INF;
        max_x = -INF; max_y = -INF; max_z = -INF;
        acc = 0;
        let mut b = SAH_BINS - 1;
        while b >= 1 {
            let s = base + b;
            acc += *counts.get_unchecked(s);
            let mn = *bmin.get_unchecked(s);
            let mx = *bmax.get_unchecked(s);
            let b0 = f32x4_extract_lane::<0>(mn) as f64;
            let b1 = f32x4_extract_lane::<1>(mn) as f64;
            let b2 = f32x4_extract_lane::<2>(mn) as f64;
            let b3 = f32x4_extract_lane::<0>(mx) as f64;
            let b4 = f32x4_extract_lane::<1>(mx) as f64;
            let b5 = f32x4_extract_lane::<2>(mx) as f64;
            if b0 < min_x { min_x = b0; }
            if b1 < min_y { min_y = b1; }
            if b2 < min_z { min_z = b2; }
            if b3 > max_x { max_x = b3; }
            if b4 > max_y { max_y = b4; }
            if b5 > max_z { max_z = b5; }
            let lc = left_count[b - 1];
            if lc > 0 && acc > 0 {
                let ra = surface_area(min_x, min_y, min_z, max_x, max_y, max_z);
                let cost = (lc as f64) * (left_area[b - 1] as f64) + (acc as f64) * ra;
                if cost < best_cost {
                    best_cost = cost;
                    best_axis = axis as i32;
                    best_split = c_min + ((b as f64) / (SAH_BINS as f64)) * span;
                }
            }
            b -= 1;
        }
    }

    if best_axis >= 0 {
        let (mid, b) = partition_range_inner(order, sorted, start, end, best_axis as usize, best_split);
        if mid > start && mid < end {
            return (mid, b);
        }
    }

    let mid = (start + end) >> 1;
    let lb = bounds_range_inner(sorted, start, mid);
    let rb = bounds_range_inner(sorted, mid, end);
    (mid, [lb[0], lb[1], lb[2], lb[3], lb[4], lb[5], rb[0], rb[1], rb[2], rb[3], rb[4], rb[5]])
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn split_range(
    order: *mut u32,
    sorted: *mut f32,
    start: u32,
    end: u32,
    out_bounds_f64: *mut f64,
) -> u32 {
    let (mid, b) = split_range_inner(order, sorted, start as usize, end as usize);
    for k in 0..12 {
        *out_bounds_f64.add(k) = b[k];
    }
    mid as u32
}

/// Builds a subtree piece (matching `buildSubtreeFrom` / `buildSubtree` in `webgpu-bvh.ts`).
///
/// Writes completed nodes into `nodes_out` (up to `nodes_cap` nodes, 16 u32s per node) and holes
/// as 4 u32s each `[id, start, end, depth]` into `holes_out` (up to `holes_cap` holes).
/// Writes `[node_count, hole_count, rem_stack_len]` into `out_counts` (3 u32s).
///
/// Capacity is checked *before* splitting each node: if `nodes_cap` (status 1) or `holes_cap`
/// (status 2) would be exceeded, the unsplit DFS stack `[node_idx, start, end, depth]` is flushed
/// to `stack_out` (at most 128 x 4 u32s = 2048 bytes) with zero partial mutation of any pending
/// range, so the JS caller resumes seamlessly and produces byte-identical output.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn build_subtree_from(
    sorted: *mut f32,
    order: *mut u32,
    tri_start: u32,
    tri_end: u32,
    max_leaf: u32,
    depth: u32,
    hole_below: u32,
    nodes_out: *mut u32,
    nodes_cap: u32,
    holes_out: *mut u32,
    holes_cap: u32,
    stack_out: *mut u32,
    out_counts: *mut u32,
) -> u32 {
    let start = tri_start as usize;
    let end = tri_end as usize;
    let ml = max_leaf as usize;
    let hb = hole_below as usize;
    let ncap = nodes_cap as usize;
    let hcap = holes_cap as usize;

    if end.saturating_sub(start) <= ml {
        if ncap < 1 {
            *out_counts.add(0) = 0;
            *out_counts.add(1) = 0;
            *out_counts.add(2) = 0;
            return 1;
        }
        let rb = bounds_range_inner(sorted, start, end);
        let cnt = if end > start { (end - start) as u32 } else { 1 };
        write_child(nodes_out, 0, 0, rb[0], rb[1], rb[2], rb[3], rb[4], rb[5], tri_start, cnt);
        write_child(nodes_out, 0, 1, INF, INF, INF, -INF, -INF, -INF, BVH_EMPTY_CHILD, 0);
        *out_counts.add(0) = 1;
        *out_counts.add(1) = 0;
        *out_counts.add(2) = 0;
        return 0;
    }

    // Pre-check before root split: a split can allocate up to 2 child nodes and 2 holes.
    if ncap < 3 {
        *out_counts.add(0) = 0;
        *out_counts.add(1) = 0;
        *out_counts.add(2) = 0;
        return 1;
    }
    if hb > 0 && hcap < 2 {
        *out_counts.add(0) = 0;
        *out_counts.add(1) = 0;
        *out_counts.add(2) = 0;
        return 2;
    }

    let mut next_node = 1usize;
    let mut hole_count = 0usize;
    // DFS stack holds at most MAX_BVH_DEPTH + 4 entries (pushes at most 2 per pop, capped at depth 60).
    let mut stack = [(0usize, 0usize, 0usize, 0usize); 128];
    let mut sp = 0usize;

    macro_rules! push_side {
        ($parent:expr, $side:expr, $s:expr, $e:expr, $d:expr, $b:expr, $k:expr) => {{
            let c = $e - $s;
            if c <= ml || $d >= MAX_BVH_DEPTH {
                write_child(
                    nodes_out, $parent, $side,
                    $b[$k], $b[$k + 1], $b[$k + 2], $b[$k + 3], $b[$k + 4], $b[$k + 5],
                    $s as u32, c as u32,
                );
            } else {
                let child = next_node;
                next_node += 1;
                write_child(
                    nodes_out, $parent, $side,
                    $b[$k], $b[$k + 1], $b[$k + 2], $b[$k + 3], $b[$k + 4], $b[$k + 5],
                    child as u32, 0,
                );
                if c < hb {
                    let ho = hole_count * 4;
                    *holes_out.add(ho) = child as u32;
                    *holes_out.add(ho + 1) = $s as u32;
                    *holes_out.add(ho + 2) = $e as u32;
                    *holes_out.add(ho + 3) = ($d + 1) as u32;
                    hole_count += 1;
                } else {
                    *stack.get_unchecked_mut(sp) = (child, $s, $e, $d + 1);
                    sp += 1;
                }
            }
        }};
    }

    let (mid, b) = split_range_inner(order, sorted, start, end);
    push_side!(0, 0, start, mid, depth as usize, b, 0);
    push_side!(0, 1, mid, end, depth as usize, b, 6);

    while sp > 0 {
        // Pre-check before popping/splitting: guarantees every remaining stack entry is untouched.
        let need_nodes = next_node + 2 > ncap;
        let need_holes = hb > 0 && hole_count + 2 > hcap;
        if need_nodes || need_holes {
            for i in 0..sp {
                let (ni, s, e, d) = *stack.get_unchecked(i);
                let so = i * 4;
                *stack_out.add(so) = ni as u32;
                *stack_out.add(so + 1) = s as u32;
                *stack_out.add(so + 2) = e as u32;
                *stack_out.add(so + 3) = d as u32;
            }
            *out_counts.add(0) = next_node as u32;
            *out_counts.add(1) = hole_count as u32;
            *out_counts.add(2) = sp as u32;
            return if need_nodes { 1 } else { 2 };
        }
        sp -= 1;
        let (node_idx, s, e, d) = *stack.get_unchecked(sp);
        let (mid, b) = split_range_inner(order, sorted, s, e);
        push_side!(node_idx, 0, s, mid, d, b, 0);
        push_side!(node_idx, 1, mid, e, d, b, 6);
    }

    *out_counts.add(0) = next_node as u32;
    *out_counts.add(1) = hole_count as u32;
    *out_counts.add(2) = 0;
    0
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn reorder_slice(
    indices: *const u32,
    out: *mut u32,
    order: *const u32,
    start: u32,
    end: u32,
) {
    let s = start as usize;
    let e = end as usize;
    if s >= e {
        return;
    }
    for i in s..e {
        let src = (*order.add(i) as usize) * 3;
        let dst = i * 3;
        *out.add(dst) = *indices.add(src);
        *out.add(dst + 1) = *indices.add(src + 1);
        *out.add(dst + 2) = *indices.add(src + 2);
    }
}
