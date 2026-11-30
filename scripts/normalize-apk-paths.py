#!/usr/bin/env python3
"""Normalize ZIP entry separators in an APK from '\\' to '/'.

aapt2 on Windows emits entry names like 'assets/www\\index.html' in BOTH
the local headers and the central directory. Android's AssetManager only
understands '/', so the WebView bundle would fail to load. Python's
zipfile module hides this by normalizing names, so detection must scan
the raw filename fields.

This rewrites the archive with forward-slash entry names. It is a no-op
when no backslash separators are present (Linux/macOS builds).

Usage: python3 normalize-apk-paths.py <apk-file>
"""
import os
import struct
import sys
import zipfile


def local_names_use_backslash(data: bytes) -> bool:
    """Scan PK\\x03\\x04 local file header filename fields for '\\'."""
    pos = 0
    while True:
        i = data.find(b"PK\x03\x04", pos)
        if i < 0:
            return False
        nlen = struct.unpack("<H", data[i + 26 : i + 28])[0]
        name = data[i + 30 : i + 30 + nlen]
        if b"\\" in name:
            return True
        # Advance past this entry's data (compressed size may be 0 with a
        # data descriptor; fall back to scanning the next signature).
        pos = i + 4


def main() -> int:
    if len(sys.argv) != 2:
        print("usage: normalize-apk-paths.py <apk-file>", file=sys.stderr)
        return 2

    apk = sys.argv[1]
    raw = open(apk, "rb").read()

    if not local_names_use_backslash(raw):
        print("APK entry names already use '/'; nothing to do.")
        return 0

    with zipfile.ZipFile(apk, "r") as src:
        entries = []
        for info in src.infolist():
            data = src.read(info.filename)
            # zipfile already normalizes '\\' -> '/', but be explicit anyway.
            new_name = info.filename.replace("\\", "/")
            entries.append((new_name, data, info.compress_type))

    tmp = apk + ".normalized"
    with zipfile.ZipFile(tmp, "w") as dst:
        for name, data, compress_type in entries:
            dst.writestr(name, data, compress_type=compress_type)

    os.replace(tmp, apk)
    print(f"Normalized {len(entries)} APK entry names to '/'")
    return 0


if __name__ == "__main__":
    sys.exit(main())
