#!/usr/bin/env bash
# Put the Lichtblick web build (the open-source Foxglove Studio fork, MPL-2.0)
# into web/app/public/lichtblick, with rosweb's WebSocket shim loaded before
# Lichtblick's own code and the project's default layout filled in.
#
# Source: the official container image, pinned by digest (it serves the static
# build from /src). Source maps are dropped (they are ~130 MB).
#
#   scripts/web/fetch-lichtblick.sh [layout.json]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
IMAGE="${LICHTBLICK_IMAGE:-ghcr.io/lichtblick-suite/lichtblick@sha256:4c0e8813689caec80f8e6abdffff5e06598e3bd9cd01609dbfbc278487eefb73}"
LAYOUT="${1:-$ROOT/web/layouts/default.json}"
OUT="$ROOT/web/app/public/lichtblick"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
docker pull -q "$IMAGE" >/dev/null
cid="$(docker create "$IMAGE")"
docker cp "$cid:/src" "$tmp/src" >/dev/null
docker rm "$cid" >/dev/null

rm -rf "$OUT"; mkdir -p "$OUT"
( cd "$tmp/src" && find . -type f ! -name '*.map' -print0 | cpio -0pdm --quiet "$OUT" )

python3 - "$OUT/index.html" "$LAYOUT" <<'PY'
import json, sys
index, layout = sys.argv[1], sys.argv[2]
html = open(index, encoding="utf-8").read()
shim = '<script src="../rosweb-shim.js"></script>'
if shim not in html:
    # A classic script in <head> runs before Lichtblick's deferred main bundle.
    html = html.replace('<script defer="defer" src="main.', shim + '<script defer="defer" src="main.', 1)
    assert shim in html, "Lichtblick's index.html changed: main bundle tag not found"
try:
    data = json.dumps(json.load(open(layout, encoding="utf-8")), separators=(",", ":"))
except FileNotFoundError:
    data = ""
ph = "/*LICHTBLICK_SUITE_DEFAULT_LAYOUT_PLACEHOLDER*/"
if data:
    assert ph in html, "Lichtblick's index.html changed: layout placeholder not found"
    html = html.replace(ph, data, 1)
open(index, "w", encoding="utf-8").write(html)
PY
echo "Lichtblick -> $OUT ($(du -sh "$OUT" | cut -f1))"
