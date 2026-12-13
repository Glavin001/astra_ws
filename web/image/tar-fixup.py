#!/usr/bin/env python3
"""Filter a `docker export` tar stream (stdin -> stdout) into the guest root.

`docker export` leaves Docker's bind-mount placeholders behind (empty
/etc/hosts, /etc/hostname, /etc/resolv.conf, /.dockerenv) and has no entry
for the root directory itself. This writes a root entry (0755, root), real
hosts/hostname files, and drops the placeholders. Everything else passes
through unchanged, symlinks, hard links, owners and modes included.
"""
import io
import sys
import tarfile

REPLACE = {
    "etc/hosts": b"127.0.0.1\tlocalhost\n127.0.1.1\trosweb\n::1\tlocalhost ip6-localhost ip6-loopback\n",
    "etc/hostname": b"rosweb\n",
    # unkernel's network setup writes resolv.conf at boot when there is a network.
    "etc/resolv.conf": b"",
}
DROP = {".dockerenv"}


def main():
    src = tarfile.open(fileobj=sys.stdin.buffer, mode="r|")
    dst = tarfile.open(fileobj=sys.stdout.buffer, mode="w|", format=tarfile.PAX_FORMAT)
    root = tarfile.TarInfo("./")
    root.type, root.mode, root.mtime = tarfile.DIRTYPE, 0o755, 0
    dst.addfile(root)
    for m in src:
        name = m.name.removeprefix("./").rstrip("/") if m.name not in (".", "./") else ""
        if not name or name in DROP:
            continue
        if name in REPLACE and m.isfile():
            data = REPLACE[name]
            m.size = len(data)
            dst.addfile(m, io.BytesIO(data))
        elif m.isfile():
            dst.addfile(m, src.extractfile(m))
        else:
            dst.addfile(m)
    dst.close()


if __name__ == "__main__":
    main()
