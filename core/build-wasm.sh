#!/bin/sh
# Builds the JavaScript package of the core into core/contrail-wasm/pkg.
#
# wasm-bindgen and wasm-opt are fetched once, checked and kept in the target
# folder, because the versions that distributions ship make broken modules.
set -eu

BINDGEN=0.2.130
BINARYEN=133

command -v cargo >/dev/null || { echo 'This needs Rust: https://rustup.rs' >&2; exit 1; }
if command -v rustup >/dev/null && ! rustup target list --installed | grep -qx wasm32-unknown-unknown; then
  echo 'A target is missing. Run: rustup target add wasm32-unknown-unknown' >&2
  exit 1
fi

root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-$root/target}
tools=$target/wasm-tools
out=$root/core/contrail-wasm/pkg
mkdir -p "$tools"

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)
    bindgen_name=wasm-bindgen-$BINDGEN-x86_64-unknown-linux-musl
    bindgen_sum=9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f
    binaryen_name=binaryen-version_$BINARYEN-x86_64-linux
    binaryen_sum=2dc9c7813f5375db93d96ead4b78222fcc3e2677bbb832297af4797782a37489
    ;;
  *) bindgen_name='' ;;
esac

fetch() { # url, checksum, folder
  archive=$tools/$(basename "$1")
  curl -fsSL --retry 3 -o "$archive" "$1"
  echo "$2  $archive" | sha256sum -c - >/dev/null || { echo "$1 is not what it should be" >&2; rm -f "$archive"; exit 1; }
  tar -xzf "$archive" -C "$tools"
  rm -f "$archive"
}

if [ -n "$bindgen_name" ]; then
  bindgen=$tools/$bindgen_name/wasm-bindgen
  optimise=$tools/binaryen-version_$BINARYEN/bin/wasm-opt
  [ -x "$bindgen" ] || fetch "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/$BINDGEN/$bindgen_name.tar.gz" "$bindgen_sum"
  [ -x "$optimise" ] || fetch "https://github.com/WebAssembly/binaryen/releases/download/version_$BINARYEN/$binaryen_name.tar.gz" "$binaryen_sum"
else
  # Other machines build wasm-bindgen themselves and may go without wasm-opt.
  bindgen=$tools/bin/wasm-bindgen
  [ -x "$bindgen" ] || cargo install --root "$tools" --locked --version "$BINDGEN" wasm-bindgen-cli
  optimise=$(command -v wasm-opt || true)
fi

cd "$root"
core/without-paths.sh cargo build --locked -p contrail-wasm --target wasm32-unknown-unknown --profile wasm
rm -rf "$out"
"$bindgen" --target web --out-dir "$out" "$target/wasm32-unknown-unknown/wasm/contrail_wasm.wasm"
if [ -n "$optimise" ]; then
  "$optimise" -Oz --strip-debug --strip-producers -o "$out/contrail_wasm.opt" "$out/contrail_wasm_bg.wasm"
  mv "$out/contrail_wasm.opt" "$out/contrail_wasm_bg.wasm"
fi
core/without-paths.sh --check "$out/contrail_wasm_bg.wasm"
core/notices.sh contrail-wasm wasm32-unknown-unknown > "$out/NOTICES.txt"
cat > "$out/package.json" <<JSON
{
  "name": "@contrail/core",
  "version": "0.1.0",
  "private": true,
  "license": "Apache-2.0",
  "type": "module",
  "main": "contrail_wasm.js",
  "types": "contrail_wasm.d.ts",
  "sideEffects": false
}
JSON
echo "core/contrail-wasm/pkg: $(wc -c < "$out/contrail_wasm_bg.wasm") bytes, $(gzip -9c "$out/contrail_wasm_bg.wasm" | wc -c) compressed"
