#!/bin/sh
# Builds the two programs as static files and puts them with install.sh in dist/, ready to copy to a server.
set -eu
cd -- "$(dirname -- "$0")"
target=${CARGO_TARGET_DIR:-target}
# Static, so the server's C library version doesn't matter.
RUSTFLAGS="-C target-feature=+crt-static" cargo build --release --bins --target "$(rustc -vV | sed -n 's/^host: //p')"
out="$target/$(rustc -vV | sed -n 's/^host: //p')/release"
mkdir -p dist
cp "$out/notiq-sudod" "$out/notiq-run" install.sh dist/
(cd dist && sha256sum notiq-sudod notiq-run install.sh >SHA256SUMS)
echo "Ready in $(pwd)/dist"
