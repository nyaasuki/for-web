#!/usr/bin/env bash
# Build the DeepFilterNet3 WebAssembly module and copy it, with the model,
# into components/rtc/deepfilter/assets.
#
# Requirements: git, rustup (wasm32-unknown-unknown target), wasm-pack,
# and wasm-opt (binaryen) on PATH, or WASM_OPT pointing at it.
#
# The built files are committed, so this only needs to run when upgrading
# DeepFilterNet.
set -euo pipefail

# Upstream: https://github.com/Rikorose/DeepFilterNet (MIT OR Apache-2.0)
DF_REPO="${DF_REPO:-https://github.com/Rikorose/DeepFilterNet}"
DF_COMMIT="${DF_COMMIT:-7b14b89}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="$HERE/../components/rtc/deepfilter/assets"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

git clone --quiet --filter=blob:none "$DF_REPO" "$WORK/df"
git -C "$WORK/df" checkout --quiet "$DF_COMMIT"

cd "$WORK/df/libDF"

# The upstream `wasm` feature embeds the default model into the binary
# (~8 MB), even though df_create() takes the model bytes as an argument.
# Drop it so the model ships once, as a separate cacheable file.
python3 - <<'PY'
import re, pathlib
p = pathlib.Path("Cargo.toml")
s = p.read_text()
s = re.sub(r'(wasm = \[[^\]]*?)\n\s*"default-model",', r'\1', s, count=1, flags=re.S)
p.write_text(s)

# The wasm bindings create the model with RuntimeParams::default_with_ch(),
# whose local SNR thresholds (-10 / 30 / 20 dB) are stricter than the ones
# the reference `deep-filter` CLI uses (-15 / 35 / 35 dB). With -10 dB,
# frames where speech sits under loud noise are treated as pure noise and
# muted, which cut SI-SDR on the 0 dB test sample from 19.5 to 6.9 dB.
# Use the CLI's thresholds.
p = pathlib.Path("src/wasm.rs")
s = p.read_text()
old = "RuntimeParams::default_with_ch(channels).with_atten_lim(atten_lim)"
assert old in s, "wasm.rs changed upstream; revisit the threshold patch"
s = s.replace(old, old + ".with_thresholds(-15., 35., 35.)")
p.write_text(s)
PY

RUSTFLAGS="${RUSTFLAGS:-} -C target-feature=+simd128" \
  wasm-pack build --release --target web --no-opt --out-dir pkg \
  -- --no-default-features --features wasm

"${WASM_OPT:-wasm-opt}" -O3 --enable-bulk-memory --enable-nontrapping-float-to-int \
  --enable-sign-ext --enable-mutable-globals --enable-simd \
  pkg/df_bg.wasm -o pkg/df_bg.opt.wasm

mkdir -p "$OUT"
cp pkg/df_bg.opt.wasm "$OUT/df_bg.wasm"
cp pkg/df.js "$OUT/df.js"
cp pkg/df.d.ts "$OUT/df.d.ts"
# The model is a .tar.gz, but servers such as sirv (used by the Docker image)
# treat a .gz file as a pre-compressed copy and send it with
# Content-Encoding: gzip, so the browser would hand us the decompressed tar.
# A neutral extension keeps the bytes as they are.
cp "$WORK/df/models/DeepFilterNet3_onnx.tar.gz" "$OUT/DeepFilterNet3_onnx.model"
cp "$WORK/df/LICENSE-MIT" "$OUT/LICENSE-MIT"
cp "$WORK/df/LICENSE-APACHE" "$OUT/LICENSE-APACHE"
echo "$DF_REPO@$(git -C "$WORK/df" rev-parse HEAD)" > "$OUT/VERSION"

ls -la "$OUT"
