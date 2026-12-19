#!/bin/sh
# Repli JavaScript du cœur pour les navigateurs sans WebAssembly (TV Samsung 2018 : Tizen 4 = Chromium 56).
# Cœur compilé sans extensions post-MVP (pas d'externref), liaisons wasm-bindgen « bundler »,
# extensions restantes abaissées par wasm-opt, puis conversion en JavaScript par wasm2js (binaryen).
set -e
cd "$(dirname "$0")/.."
command -v wasm2js >/dev/null || { echo "wasm2js absent (binaryen) : version web sans repli pour les TV sans WebAssembly." >&2; exit 0; }
CARGO_TARGET_DIR=target-mvp RUSTFLAGS="-C target-cpu=mvp" \
  cargo build -q -p iptv-core --features wasm --target wasm32-unknown-unknown --release --manifest-path core/Cargo.toml
out=app/src/wasm-js
rm -rf "$out"
wasm-bindgen --target bundler --out-dir "$out" --out-name iptv_core target-mvp/wasm32-unknown-unknown/release/iptv_core.wasm
wasm-opt "$out/iptv_core_bg.wasm" --enable-bulk-memory --enable-sign-ext --enable-nontrapping-float-to-int \
  --enable-mutable-globals --signext-lowering --llvm-nontrapping-fptoint-lowering --llvm-memory-copy-fill-lowering \
  -O2 -o "$out/lowered.wasm"
wasm2js "$out/lowered.wasm" -O2 -o "$out/iptv_core_bg.wasm.js"
rm -f "$out/lowered.wasm" "$out/iptv_core_bg.wasm" "$out/iptv_core_bg.wasm.d.ts"
sed -i.bak 's#"./iptv_core_bg.wasm"#"./iptv_core_bg.wasm.js"#' "$out/iptv_core.js" && rm -f "$out/iptv_core.js.bak"
# wasm2js agrandit la mémoire en remplaçant son ArrayBuffer sans détacher l'ancien : les vues mises en cache
# par wasm-bindgen (testées sur byteLength === 0 / detached) restaient sur l'ancien tampon et les gros
# transferts (partage de configuration de plusieurs Mo) échouaient en « offset is out of bounds ».
sed -i.bak \
  -e 's/cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.byteLength === 0/cachedUint8ArrayMemory0 === null || cachedUint8ArrayMemory0.buffer !== wasm.memory.buffer/' \
  -e 's/cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer.detached === true || (cachedDataViewMemory0.buffer.detached === undefined \&\& cachedDataViewMemory0.buffer !== wasm.memory.buffer)/cachedDataViewMemory0 === null || cachedDataViewMemory0.buffer !== wasm.memory.buffer/' \
  "$out/iptv_core_bg.js" && rm -f "$out/iptv_core_bg.js.bak"
grep -q "cachedUint8ArrayMemory0.buffer !== wasm.memory.buffer" "$out/iptv_core_bg.js" || { echo "Correctif mémoire wasm2js non appliqué" >&2; exit 1; }
