#!/usr/bin/env bash
# Build the static site into web/dist: the page (Vite), the Lichtblick shim,
# Lichtblick itself, the project's presets and the guest image.
#
#   scripts/web/build-site.sh
#
# Steps it skips when their output exists (delete it to redo):
#   web/app/public/lichtblick        scripts/web/fetch-lichtblick.sh
#   web/build/images/rosweb.erofs    scripts/web/build-image.sh (long)
# The image is hard-linked into web/dist (it is large), not copied.
# Host the result on any static host that can send these headers:
#   Cross-Origin-Opener-Policy: same-origin
#   Cross-Origin-Embedder-Policy: require-corp
# (scripts/web/serve.mjs does, locally.)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
APP="$ROOT/web/app"
export PATH="${NODE24:-/opt/node24}/bin:$PATH"
node -e 'const [a,b]=process.versions.node.split(".").map(Number); if (a<24||(a===24&&b<20)) { console.error("build-site: unkernel needs Node >= 24.20, have "+process.version); process.exit(1) }'

[ -d "$APP/public/lichtblick" ] || "$ROOT/scripts/web/fetch-lichtblick.sh"
[ -f "$ROOT/web/build/images/rosweb.erofs" ] || "$ROOT/scripts/web/build-image.sh"
cp "$ROOT/web/project.json" "$APP/public/project.json"

cd "$APP"
[ -d node_modules ] || npm ci --no-audit --no-fund
npx tsc -p .
npm run shim
npx vite build --outDir "$ROOT/web/dist" --emptyOutDir
cp -al "$ROOT/web/build/images" "$ROOT/web/dist/images" 2>/dev/null || cp -a "$ROOT/web/build/images" "$ROOT/web/dist/images"
echo "build-site: $ROOT/web/dist ($(du -sh "$ROOT/web/dist" | cut -f1)). Serve: node scripts/web/serve.mjs"
