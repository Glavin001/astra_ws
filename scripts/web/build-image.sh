#!/usr/bin/env bash
# Build the guest image the web page boots: the workspace and its ROS 2
# dependencies for linux/arm64 (web/image/Dockerfile), packed as a read-only
# erofs file system labelled kwroot, the format unkernel boots as a distro.
#
#   scripts/web/build-image.sh            -> web/build/images/rosweb.erofs
#
# Runs on an arm64 host natively, or on x86_64 through binfmt/qemu (slow:
# apt and colcon run emulated). Needs docker and erofs-utils (mkfs.erofs).
#   ROSWEB_TAG       docker tag (default rosweb:humble)
#   ROSWEB_COMPRESS  mkfs.erofs -z algorithm (default lz4hc; unkernel also reads lzma, zstd)
#   ROSWEB_NO_BUILD  1: skip docker build, pack the existing tag
#   ROSWEB_CA_BUNDLE an extra CA bundle for pip (a TLS-intercepting proxy);
#                    a build secret, not stored in the image
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TAG="${ROSWEB_TAG:-rosweb:humble}"
OUT="${1:-$ROOT/web/build/images/rosweb.erofs}"
COMPRESS="${ROSWEB_COMPRESS:-lz4hc}"

if [ "$(uname -m)" != aarch64 ] && [ ! -e /proc/sys/fs/binfmt_misc/qemu-aarch64 ]; then
  echo "build-image: no arm64 emulation; installing binfmt handlers (docker run --privileged tonistiigi/binfmt)" >&2
  [ -e /proc/sys/fs/binfmt_misc/register ] || mount -t binfmt_misc binfmt_misc /proc/sys/fs/binfmt_misc
  docker run --privileged --rm tonistiigi/binfmt --install arm64 >/dev/null
fi

# The image builds from the repository's submodules (the robot description,
# controller and the Python IK libraries).
git -C "$ROOT" submodule update --init --depth 1 \
  src/astra_description src/astra_controller src/astra_controller_interfaces src/simple_cap \
  non_ros_src/ModernRobotics non_ros_src/mr_urdf_loader non_ros_src/urchin >&2 || true

if [ "${ROSWEB_NO_BUILD:-0}" != 1 ]; then
  # Host networking: the build reaches apt and PyPI the way the host does.
  secret=()
  ca="${ROSWEB_CA_BUNDLE:-}"
  [ -z "$ca" ] && [ -s /root/.ccr/ca-bundle.crt ] && ca=/root/.ccr/ca-bundle.crt
  [ -n "$ca" ] && secret=(--secret "id=ca,src=$ca")
  docker build "${secret[@]}" --network host --platform linux/arm64 -f "$ROOT/web/image/Dockerfile" -t "$TAG" "$ROOT"
fi

stage="$(mktemp -d)"; trap 'rm -rf "$stage"' EXIT
cid="$(docker create --platform linux/arm64 "$TAG")"
docker export "$cid" | tar -C "$stage" -xf - --numeric-owner
docker rm "$cid" >/dev/null
# Docker leaves these as bind-mount placeholders.
: > "$stage/etc/hostname"; printf '127.0.0.1 localhost\n::1 localhost\n' > "$stage/etc/hosts"; rm -f "$stage/.dockerenv"
# Byte code the guest would otherwise write on first import (read-only lower layer).
docker run --rm --platform linux/arm64 -v "$stage:/r" "$TAG" sh -c \
  'python3 -m compileall -q -j0 /r/opt/ros/humble/lib/python3.10 /r/opt/ws/install/lib/python3.10 /r/usr/local/lib/python3.10 >/dev/null 2>&1 || true'

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
mkfs.erofs -L kwroot -z"$COMPRESS" -C65536 "$OUT" "$stage" >&2
echo "build-image: $OUT ($(du -h "$OUT" | cut -f1); $(du -sh "$stage" | cut -f1) unpacked)"
