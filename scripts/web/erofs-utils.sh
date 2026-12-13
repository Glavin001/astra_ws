#!/usr/bin/env bash
# mkfs.erofs/fsck.erofs for packing the guest image: erofs-utils 1.9.4, the
# release unkernel's own distro images are built with (its pins), from the
# release tag pinned by commit, built against the system's lz4 and zstd.
# Distribution erofs-utils 1.7.x writes compressed tar-mode images that
# fail fsck. Prints the bin directory; builds once into web/build/tools.
#   needs: gcc make autoconf automake libtool pkg-config liblz4-dev libzstd-dev uuid-dev
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
VERSION=1.9.4
REPO=https://github.com/erofs/erofs-utils.git
COMMIT=f36cadb5c563995ab3aa8572a60ed6b721b9557d   # tag v1.9.4
dest="$ROOT/web/build/tools/erofs-utils-$VERSION"
if [ -x "$dest/bin/mkfs.erofs" ]; then echo "$dest/bin"; exit 0; fi

missing=()
for p in libtool liblz4-dev libzstd-dev uuid-dev; do dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p"); done
if [ ${#missing[@]} -gt 0 ] && command -v apt-get >/dev/null; then
  echo "erofs-utils: installing ${missing[*]}" >&2
  apt-get install -y -qq "${missing[@]}" >&2
fi

work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
git -c advice.detachedHead=false clone -q --depth 1 --branch "v$VERSION" "$REPO" "$work/src" >&2
[ "$(git -C "$work/src" rev-parse HEAD)" = "$COMMIT" ] || { echo "erofs-utils: v$VERSION is not $COMMIT" >&2; exit 1; }
cd "$work/src"
./autogen.sh >&2
./configure --prefix="$dest" --enable-lz4 --enable-zstd --disable-fuse --without-selinux --without-libdeflate --without-zlib --without-xxhash >&2
make -j"$(nproc)" >&2
make install >&2
echo "$dest/bin"
