"""Normalize the closed-mouth variants and the angry brows (trio, 2026-12-23) onto the 2496x1872 flandre canvas.

Same transform as normalize-expr2-parts.py (2048x2048 head ROI -> 1100x1100 LANCZOS, alpha < 16 cleared), but written
straight to the canvas with the 208 extra rows at the top, so extend-canvas.py is not needed. Only adds new files:
  parts/mouth_flat.png  <- decomp-vmouth/flat/layer_p05    parts/brows_angry.png <- decomp-vmouth/flat/layer_p04
  parts/mouth_smirk.png <- decomp-vmouth/smirk/layer_p05

Run from the repo root:  uv run --no-project --with numpy --with pillow python models/flandre/spec/normalize-trio-parts.py
Prints, for the morph tables of the rig, the middle line of each layer: [canvas x, y] every 6 / 12 px.
"""
from pathlib import Path
import json
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ROI, POS, HAZE, W, H = 1100, (700, 208), 16, 2496, 1872
LAYERS = {
    'mouth_flat': 'decomp-vmouth/flat/layer_p05.png',
    'mouth_smirk': 'decomp-vmouth/smirk/layer_p05.png',
    'brows_angry': 'decomp-vmouth/flat/layer_p04.png',
}


def tone(rgb):
    """brows_angry has a black outline, all the other brows a brown one: the dark pixels go most of the way there."""
    lum = rgb @ np.array([0.299, 0.587, 0.114]); k = (0.75 * np.clip(1 - lum / 140, 0, 1))[..., None]
    return rgb * (1 - k) + np.array([128, 88, 52]) * k


def middle(arr, step):
    a = arr[..., 3].astype(float); a[a < 128] = 0
    ys = np.arange(H)[:, None]; w = a.sum(0); xs = np.nonzero(w > 200)[0]
    y = (a * ys).sum(0)[xs] / w[xs]
    return [[int(x), round(float(y[(xs >= x - step / 2) & (xs <= x + step / 2)].mean()), 1)] for x in range(int(xs.min()), int(xs.max()) + 1, step) if ((xs >= x - step / 2) & (xs <= x + step / 2)).any()]


if __name__ == '__main__':
    for name, file in LAYERS.items():
        im = Image.open(ROOT / 'parts/raw' / file).convert('RGBA')
        if im.size != (2048, 2048):
            raise ValueError(f'{file}: expected 2048x2048, got {im.size}')
        arr = np.zeros((H, W, 4), np.uint8)
        arr[POS[1]:POS[1] + ROI, POS[0]:POS[0] + ROI] = np.array(im.resize((ROI, ROI), Image.Resampling.LANCZOS), np.uint8)
        arr[arr[..., 3] < HAZE] = 0
        if name == 'brows_angry':
            arr[..., :3] = tone(arr[..., :3].astype(float)).round()
        Image.fromarray(arr).save(ROOT / 'parts' / f'{name}.png')
    for name in ('mouth', 'mouth_flat', 'mouth_smirk', 'brows', 'brows_smile', 'brows_angry'):
        arr = np.array(Image.open(ROOT / 'parts' / f'{name}.png').convert('RGBA'))
        ys, xs = np.nonzero(arr[..., 3])
        print(name, [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())], json.dumps(middle(arr, 6 if name.startswith('mouth') else 12)))
