#!/bin/sh
# Pack the plugin into dist/background-shells-<version>.zip with manifest.json at the ZIP root.
set -eu
cd "$(dirname "$0")/.."
VERSION=$(node -p "require('./manifest.json').version")
mkdir -p dist
OUT="$PWD/dist/background-shells-$VERSION.zip"
rm -f "$OUT"
zip -qrX "$OUT" manifest.json README.md CHANGELOG.md LICENSE assets backend page shared web widget -x '*.DS_Store'
echo "$OUT ($(wc -c < "$OUT" | tr -d ' ') bytes)"
