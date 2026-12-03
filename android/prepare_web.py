#!/usr/bin/env python3
"""Bundle the shared app and its exact audio catalog for Android's offline host."""
from pathlib import Path
import json, shutil, subprocess
root = Path(__file__).resolve().parent.parent
out = root / 'android/app/src/main/assets'
subprocess.run(['python3', str(root/'ios/prepare_web.py'), str(out)], check=True)
html = (out/'index.html').read_text().replace('<html lang="en">', '<html lang="en" class="android-host">').replace('<script src="touchline.js"></script>', '<script src="android-host.js"></script><script src="touchline.js"></script>')
(out/'index.html').write_text(html)
# The native parent already excludes system bars/cutouts, so do not apply them twice.
with (out/'styles.css').open('a') as css:
    css.write('\n:root.android-host{--safe-top:0px;--safe-right:0px;--safe-bottom:0px;--safe-left:0px}\n:root.android-host:has(#board.clock-view:not([hidden])){background:#183b30}\n.android-host #board.clock-view{inset:0;padding-top:max(12px,var(--safe-top));padding-bottom:max(20px,var(--safe-bottom))}\n')
(out/'android-host.js').write_text((root/'android/host.js').read_text())
# Derive this map from the same module as the web and iPad players.
source = subprocess.check_output(['node', '--input-type=module', '-e',
    "import {AUDIO_FILES,AUDIO_START_OFFSETS} from './sounds.mjs'; console.log(JSON.stringify({files:AUDIO_FILES,offsets:AUDIO_START_OFFSETS}))"], cwd=root, text=True)
catalog = json.loads(source)
files = catalog['files']
# SoundPool has no seek function and limits each decoded sample to 1 MB.
# Use pre-trimmed voice samples and the smaller stereo crowd recording.
variants = {**catalog['offsets'], 'crowd': 0}
shutil.copytree(root/'android/audio', out/'audio/android', dirs_exist_ok=True)
samples = {name: {'file': f'audio/android/{name}.wav' if name in variants else f'audio/{file}',
                  'offset': variants.get(name, 0)} for name, file in files.items()}
for sample in samples.values():
    if not (out/sample['file']).is_file():
        raise FileNotFoundError(sample['file'])
(out/'audio-catalog.json').write_text(json.dumps(samples, indent=2)+'\n')
print(f'Prepared Android app with {len(files)} audio clips.')
