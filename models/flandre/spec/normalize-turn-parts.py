"""Normalize the head-turn keyform material (turnL / turnR) onto the 2496x1664 flandre canvas.

Same transform as the frontal head parts (normalize-parts.py, Canvas B): the 2048x2048 head ROI
is scaled to 1100x1100 (LANCZOS) and placed at (700, 0); alpha < 16 is cleared (SPEC §5.4).

Sources (parts/raw/):
  decomp-turnL/face_p02..p05  face_base / eyes / brows / mouth   (turnL face decomposition)
  decomp-turnL/hair_p02..p04  hair_back / hair_side / bangs       (turnL hair decomposition)
  decomp-turnL-hatfix/hair_p05  hat  (re-decomposed; decomp-turnL/hair_p05 is the defective one)
  decomp-turnR/face_p02..p05, hair_p02..p05  (all ten layers usable)
p01 of each call is the background and is not used.

Outputs: parts/<layer>_t{L,R}.png, plus review/rig2/turn-material-composites.png
(frontal / turnL / turnR head composites side by side, for checking).

Run from the repo root:  uv run --no-project --with numpy --with pillow python models/flandre/spec/normalize-turn-parts.py
"""
from pathlib import Path
import json
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]  # models/flandre
CANVAS_W, CANVAS_H, ROI, POS, HAZE = 2496, 1664, 1100, (700, 0), 16

LAYERS = [  # (part suffix, face/hair call, file)
    ('face_base', 'face', 'face_p02.png'),
    ('eyes', 'face', 'face_p03.png'),
    ('brows', 'face', 'face_p04.png'),
    ('mouth', 'face', 'face_p05.png'),
    ('hair_back', 'hair', 'hair_p02.png'),
    ('hair_side', 'hair', 'hair_p03.png'),
    ('bangs', 'hair', 'hair_p04.png'),
    ('hat', 'hair', 'hair_p05.png'),
]


def source(direction: str, layer: str, file: str) -> Path:
    if direction == 'L' and layer == 'hat':
        return ROOT / 'parts/raw/decomp-turnL-hatfix' / file
    return ROOT / f'parts/raw/decomp-turn{direction}' / file


def place(path: Path) -> np.ndarray:
    im = Image.open(path).convert('RGBA')
    if im.size != (2048, 2048):
        raise ValueError(f'{path}: expected 2048x2048, got {im.size}')
    arr = np.zeros((CANVAS_H, CANVAS_W, 4), np.uint8)
    arr[POS[1]:POS[1] + ROI, POS[0]:POS[0] + ROI] = np.array(im.resize((ROI, ROI), Image.Resampling.LANCZOS), np.uint8)
    arr[arr[..., 3] < HAZE] = 0
    return arr


def over(bg: np.ndarray, fg: np.ndarray) -> np.ndarray:
    a = fg[..., 3:4] / 255.0
    out = bg.astype(np.float32)
    out[..., :3] = fg[..., :3] * a + out[..., :3] * (1 - a)
    out[..., 3:4] = 255 * (a + out[..., 3:4] / 255.0 * (1 - a))
    return out.astype(np.uint8)


def main() -> None:
    stats = {}
    head_order = ['hair_back', 'face_base', 'hair_side', 'eyes', 'brows', 'mouth', 'bangs', 'hat']
    comps = {}
    for d in ('L', 'R'):
        layers = {}
        for name, _call, file in LAYERS:
            arr = place(source(d, name, file))
            out = ROOT / 'parts' / f'{name}_t{d}.png'
            Image.fromarray(arr).save(out)
            layers[name] = arr
            ys, xs = np.nonzero(arr[..., 3] > 0)
            stats[f'{name}_t{d}'] = {'opaque_px': int((arr[..., 3] > 0).sum()), 'bbox': [int(xs.min()), int(ys.min()), int(xs.max()), int(ys.max())]}
        comp = np.zeros((CANVAS_H, CANVAS_W, 4), np.uint8); comp[..., :3] = 60; comp[..., 3] = 255
        for n in head_order:
            comp = over(comp, layers[n])
        comps[d] = comp
    # frontal composite of the same layers for comparison
    front = np.zeros((CANVAS_H, CANVAS_W, 4), np.uint8); front[..., :3] = 60; front[..., 3] = 255
    for n in head_order:
        front = over(front, np.array(Image.open(ROOT / 'parts' / f'{n}.png').convert('RGBA')))
    # eye centroid per version: tells which way each one turns (+x = towards the viewer's right)
    for tag, path in (('front', ROOT / 'parts/eyes.png'), ('L', ROOT / 'parts/eyes_tL.png'), ('R', ROOT / 'parts/eyes_tR.png')):
        a = np.array(Image.open(path))[..., 3] > 128
        ys, xs = np.nonzero(a)
        stats[f'eyes_centroid_{tag}'] = [round(float(xs.mean()), 1), round(float(ys.mean()), 1)]
    # Per-layer displacement of each turned drawing against its frontal layer (alpha-weighted
    # centroid, alpha > 128). The rig turns the frontal layer by the angle this corresponds to, so the
    # frontal and the turned drawing meet half way during the cross-fade (spec/turn-measure.json →
    # parts.json `turnKeyforms`, via gen-parts.mjs).
    def centroid(arr: np.ndarray) -> tuple[float, float]:
        ys, xs = np.nonzero(arr[..., 3] > 128)
        return float(xs.mean()), float(ys.mean())
    measure = {}
    for d in ('L', 'R'):
        measure[d] = {}
        for name, _call, _file in LAYERS:
            f = centroid(np.array(Image.open(ROOT / 'parts' / f'{name}.png').convert('RGBA')))
            t = centroid(np.array(Image.open(ROOT / 'parts' / f'{name}_t{d}.png').convert('RGBA')))
            measure[d][name] = {'front': [round(f[0], 1), round(f[1], 1)], 'dx': round(t[0] - f[0], 1), 'dy': round(t[1] - f[1], 1)}
    (ROOT / 'spec/turn-measure.json').write_text(json.dumps({
        '_note': 'Written by spec/normalize-turn-parts.py: alpha-weighted centroid (alpha > 128) of each frontal head layer and the displacement of its turned counterpart, canvas px. gen-parts.mjs copies it into parts.json as turnKeyforms.',
        **measure}, indent=1), encoding='utf-8')
    crop = (slice(0, 900), slice(800, 1700))
    sheet = np.concatenate([front[crop], comps['L'][crop], comps['R'][crop]], axis=1)
    rev = ROOT / 'review/rig2'; rev.mkdir(parents=True, exist_ok=True)
    Image.fromarray(sheet[..., :3]).save(rev / 'turn-material-composites.png')
    (rev / 'turn-material-stats.json').write_text(json.dumps(stats, indent=1), encoding='utf-8')
    print(json.dumps({k: v for k, v in stats.items() if k.startswith('eyes_centroid')}))


if __name__ == '__main__':
    main()
