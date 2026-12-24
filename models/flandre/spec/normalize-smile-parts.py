"""Normalize the smile variant (decomp-vsmile) onto the 2496x1664 flandre canvas.

Same transform as the other head variants (normalize-parts.py, Canvas B): the 2048x2048 head ROI is
scaled to 1100x1100 (LANCZOS), placed at (700, 0), alpha < 16 cleared. Only adds new files:
  parts/eyes_smile.png  <- layer_p03    parts/mouth_smile.png <- layer_p05
  parts/brows_smile.png <- layer_p04    (spare: see handoff/smile-cc-report.md)

Run from the repo root:  uv run --no-project --with numpy --with pillow python models/flandre/spec/normalize-smile-parts.py
"""
from pathlib import Path
import json
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ROI, POS, HAZE = 1100, (700, 0), 16
LAYERS = {'eyes_smile': ('layer_p03.png', 'eyes'), 'brows_smile': ('layer_p04.png', 'brows'), 'mouth_smile': ('layer_p05.png', 'mouth')}


def stats(arr):
    a = arr[..., 3].astype(float) * (arr[..., 3] > 128)
    ys, xs = np.nonzero(arr[..., 3])
    yy, xx = np.nonzero(a)
    w = a[yy, xx]
    return {'bbox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())], 'centroid': [round(float((xx * w).sum() / w.sum()), 1), round(float((yy * w).sum() / w.sum()), 1)]}


for name, (file, base) in LAYERS.items():
    im = Image.open(ROOT / 'parts/raw/decomp-vsmile' / file).convert('RGBA')
    if im.size != (2048, 2048):
        raise ValueError(f'{file}: expected 2048x2048, got {im.size}')
    arr = np.zeros((1664, 2496, 4), np.uint8)
    arr[POS[1]:POS[1] + ROI, POS[0]:POS[0] + ROI] = np.array(im.resize((ROI, ROI), Image.Resampling.LANCZOS), np.uint8)
    arr[arr[..., 3] < HAZE] = 0
    Image.fromarray(arr).save(ROOT / 'parts' / f'{name}.png')
    print(name, json.dumps(stats(arr)), base, json.dumps(stats(np.array(Image.open(ROOT / 'parts' / f'{base}.png').convert('RGBA')))))
