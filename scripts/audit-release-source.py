#!/usr/bin/env -S uv run --no-project python
"""Compare packaged Hermes bytes and Metro's embedded app sources with this checkout."""
import hashlib
import json
import os
import sys
import zipfile
from pathlib import Path

root = Path(__file__).resolve().parent.parent
apk = Path(sys.argv[1]).resolve()
release = Path(os.environ.get('BEATLY_RELEASE_BUILD_DIR', root / 'artifacts/android-release')) / 'app'
source_map = release / 'intermediates/sourcemaps/react/release/index.android.bundle.packager.map'
local_bundle = release / 'generated/assets/react/release/index.android.bundle'


def maps(node):
    if 'sections' in node:
        for section in node['sections']:
            yield from maps(section['map'])
    else:
        yield node


checked = set()
mismatches = []
for node in maps(json.loads(source_map.read_text())):
    for name, content in zip(node.get('sources', []), node.get('sourcesContent', [])):
        # Metro's generated router context is virtual; its actual route modules are audited below.
        if not name.startswith('/src/') or name.startswith('/src/app?ctx='):
            continue
        path = root / name.lstrip('/')
        if not path.is_file() or path.read_text() != content:
            mismatches.append(name)
        checked.add(name)
assert checked and not mismatches, f'App source mismatch: {mismatches}'
with zipfile.ZipFile(apk) as archive:
    packed = archive.read('assets/index.android.bundle')
assert packed == local_bundle.read_bytes(), 'Packaged Hermes differs from audited build output'
result = {'appModules': len(checked), 'mismatches': mismatches,
          'apkSha256': hashlib.sha256(apk.read_bytes()).hexdigest(),
          'bundleSha256': hashlib.sha256(packed).hexdigest(),
          'audioPatchSha256': hashlib.sha256((root/'patches/expo-audio@58.0.10.patch').read_bytes()).hexdigest()}
Path(str(apk)+'.source-audit.json').write_text(json.dumps(result, indent=2)+'\n')
print(json.dumps(result))
