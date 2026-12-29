#!/usr/bin/env bash
# Builds the engine for the browser into web/src/wasm.
# Usage: build-wasm.sh [output folder] [extra cargo arguments]
set -euo pipefail
cd "$(dirname "$0")/.."

out="${1:-web/src/wasm}"
shift || true

wanted=$(awk '/^name = "wasm-bindgen"\r?$/ { getline; gsub(/[^0-9.]/, ""); print; exit }' Cargo.lock)
found=$(wasm-bindgen --version 2>/dev/null | awk '{ print $2 }' | tr -d '\r' || true)
if [ "$wanted" != "$found" ]; then
  echo "error: Cargo.lock uses wasm-bindgen $wanted, but the wasm-bindgen tool is '${found:-not installed}'." >&2
  echo "Run: cargo install wasm-bindgen-cli --version $wanted --locked" >&2
  exit 1
fi

# Panic messages contain source paths. Remove the parts that name this computer and user.
native() { if command -v cygpath >/dev/null; then cygpath -w "$1"; else echo "$1"; fi; }
cargo_home=$(native "${CARGO_HOME:-$HOME/.cargo}")
export RUSTFLAGS="-C target-feature=+simd128 --remap-path-prefix=$cargo_home=cargo --remap-path-prefix=$(native "$PWD")=."
# Its own folder, so this never waits for a native build to release the lock.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-target}/wasm"
cargo build --release --target wasm32-unknown-unknown -p engine-wasm "$@"

wasm-bindgen --target web --out-dir "$out" "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/engine_wasm.wasm"

wasm="$out/engine_wasm_bg.wasm"
wasm_opt="web/node_modules/.bin/wasm-opt"
[ -x "$wasm_opt" ] || wasm_opt=$(command -v wasm-opt || true)
if [ -n "$wasm_opt" ]; then
  "$wasm_opt" -O3 --enable-simd --enable-bulk-memory --enable-bulk-memory-opt --enable-sign-ext \
    --enable-mutable-globals --enable-nontrapping-float-to-int --enable-reference-types --enable-multivalue \
    "$wasm" -o "$wasm.tmp"
  mv "$wasm.tmp" "$wasm"
else
  echo "note: wasm-opt not found, skipping that step" >&2
fi

echo "$wasm: $(wc -c < "$wasm") bytes, $(gzip -9 -c "$wasm" | wc -c) bytes gzipped"
