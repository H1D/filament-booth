#!/usr/bin/env bash
# Builds public/bvh/bvh-simd.wasm from bvh/bvh.rs (requires rustc with wasm32-unknown-unknown).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/.." && pwd)"
out="$root/public/bvh/bvh-simd.wasm"
mkdir -p "$(dirname "$out")"

rustc --edition=2024 --crate-type=cdylib --target=wasm32-unknown-unknown \
  -C opt-level=3 -C lto=fat -C codegen-units=1 -C strip=symbols \
  -C target-feature=+atomics,+bulk-memory,+mutable-globals,+simd128 \
  -C link-arg=--import-memory -C link-arg=--shared-memory -C link-arg=--max-memory=2147483648 \
  -C link-arg=--no-stack-first -C link-arg=-zstack-size=65536 \
  -C link-arg=--export=__stack_pointer -C link-arg=--export=__heap_base \
  -o "$out" "$here/bvh.rs"

ls -lh "$out"
