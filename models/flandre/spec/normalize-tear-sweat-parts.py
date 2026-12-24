"""Normalize the teary eyes and the two sweat overlays (tear-sweat, 2026-12-23) onto the 2496x1872 flandre canvas.

Same transform as normalize-trio-parts.py (2048x2048 head ROI -> 1100x1100 LANCZOS at (700, 208), alpha < 16 cleared).
Only adds new files:
  parts/eyes_teary.png  <- decomp-vtear/tear/layer_p03
  parts/sweat_big.png   <- decomp-vsweat/sweat-big/layer_p06
  parts/sweat_small.png <- decomp-vsweat/sweat-small/layer_p06

Run from the repo root:  uv run --no-project --with numpy --with pillow python models/flandre/spec/normalize-tear-sweat-parts.py
Prints the box of each layer.
"""
from pathlib import Path
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ROI, POS, HAZE, W, H = 1100, (700, 208), 16, 2496, 1872
LAYERS = {
    'eyes_teary': 'decomp-vtear/tear/layer_p03.png',
    'sweat_big': 'decomp-vsweat/sweat-big/layer_p06.png',
    'sweat_small': 'decomp-vsweat/sweat-small/layer_p06.png',
}

if __name__ == '__main__':
    for name, file in LAYERS.items():
        im = Image.open(ROOT / 'parts/raw' / file).convert('RGBA')
        if im.size != (2048, 2048):
            raise ValueError(f'{file}: expected 2048x2048, got {im.size}')
        arr = np.zeros((H, W, 4), np.uint8)
        arr[POS[1]:POS[1] + ROI, POS[0]:POS[0] + ROI] = np.array(im.resize((ROI, ROI), Image.Resampling.LANCZOS), np.uint8)
        arr[arr[..., 3] < HAZE] = 0
        Image.fromarray(arr).save(ROOT / 'parts' / f'{name}.png')
        ys, xs = np.nonzero(arr[..., 3])
        print(name, [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())])
