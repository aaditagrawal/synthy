#!/usr/bin/env -S uv run --no-project python
"""Report actual APK bytes by payload and ABI, without modifying or extracting the APK."""
import argparse
import json
import zipfile
from collections import defaultdict
from pathlib import Path


def inspect(apk: Path) -> dict:
    groups = defaultdict(lambda: {"raw_bytes": 0, "apk_bytes": 0, "entries": 0})
    with zipfile.ZipFile(apk) as archive:
        entries = archive.infolist()
        for entry in entries:
            parts = entry.filename.split("/")
            group = "/".join(parts[:2]) if parts[0] == "lib" else parts[0]
            size = groups[group]
            size["raw_bytes"] += entry.file_size
            size["apk_bytes"] += entry.compress_size
            size["entries"] += 1
        libs = [entry for entry in entries if entry.filename.startswith("lib/") and entry.filename.endswith(".so")]
        bundle = archive.getinfo("assets/index.android.bundle")
        return {
            "apk": str(apk),
            "apk_bytes": apk.stat().st_size,
            "groups": dict(sorted(groups.items(), key=lambda item: -item[1]["apk_bytes"])),
            "abis": sorted({entry.filename.split("/")[1] for entry in libs}),
            "native_compressed": all(entry.compress_type != zipfile.ZIP_STORED for entry in libs),
            "bundle_compressed": bundle.compress_type != zipfile.ZIP_STORED,
            "largest_entries": [
                {"name": entry.filename, "raw_bytes": entry.file_size, "apk_bytes": entry.compress_size}
                for entry in sorted(entries, key=lambda entry: -entry.compress_size)[:15]
            ],
        }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apk", type=Path)
    args = parser.parse_args()
    print(json.dumps(inspect(args.apk), indent=2))
