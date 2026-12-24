"""Canvas 2496x1664 -> 2496x1872 (12/23, owner's request): 208 px added at the top, with the out-painted top of the hat.

Input: handoff/outpaint-strip.png (2496x1872, rows 0-231; the last 24 lie over the old canvas). No generation here.
Every part keeps its pixels and moves down by 208 rows; only the new rows get content:
  hat, hat_tL, hat_tR   dome + ribbon tip      hat_cap   dome      hat_ribbon   ribbon tip      background   the rest
Rows below the seam are never changed. The strip is matched in colour to the old picture at the seam, fading upwards.
Also writes source/base-1872.png (source/base.png stays as it is).

Measured coordinates (measure.json, turn-measure.json) and the older scripts here stay in the 1664 canvas; gen-parts.mjs
adds the 208. A script that writes 2496x1664 parts can therefore still be used: run this one afterwards.

  python models/flandre/spec/extend-canvas.py
"""
import json
import shutil
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as nd

ROOT = Path(__file__).resolve().parents[1]
PARTS, MASTERS = ROOT / 'parts', ROOT / 'parts/backup/pre-outpaint-20261223'
W, H, TOP, LAP = 2496, 1664, 208, 24
DOME, RIBBON = (1060, 1430, 160), (1552, 1656, 170)  # where the two pieces of the hat may be: x from, x to, y from
GETS = {'hat': 'dr', 'hat_tL': 'dr', 'hat_tR': 'dr', 'hat_cap': 'd', 'hat_ribbon': 'r'}


def load(p):
    return np.array(Image.open(p).convert('RGBA')).astype(np.float32)


def save(p, a):
    a = np.round(a).clip(0, 255).astype(np.uint8)
    a[a[..., 3] == 0] = 0
    Image.fromarray(a).save(p)


def blur_known(v, known, sigma):
    """Smooth field through the known pixels only."""
    if isinstance(sigma, (list, tuple)):  # finest first; coarser ones fill what the finer cannot reach, without a step
        out = blur_known(v, known, sigma[-1])
        for g in sigma[-2::-1]:
            w = nd.gaussian_filter(known.astype(np.float32), g)[..., None]
            out = out + (blur_known(v, known, g) - out) * (w / 0.25).clip(0, 1)
        return out
    k = nd.gaussian_filter(known.astype(np.float32), sigma) + 1e-6
    return np.stack([nd.gaussian_filter(v[..., c] * known, sigma) / k for c in range(3)], -1)


def main():
    strip = load(ROOT / 'handoff/outpaint-strip.png')[:TOP + LAP, :, :3]
    base = load(ROOT / 'source/base.png')
    back = load(MASTERS / 'background.png')
    free = np.ones(strip.shape[:2], bool)
    for x0, x1, y0 in (DOME, RIBBON):
        free[y0:, x0:x1] = False
    # plain background behind the hat
    plain = blur_known(strip, free, (12, 40, 110))

    # --- the two pieces of the hat with a soft edge
    diff = np.abs(strip - plain).max(-1)
    pieces, info = {}, {}
    for key, (x0, x1, y0) in (('d', DOME), ('r', RIBBON)):
        roi = np.zeros_like(free); roi[y0:, x0:x1] = True
        on = (diff > (12 if key == 'd' else 75)) & roi  # the white dome is close to the background, the red ribbon has a blurred rim
        m = nd.binary_fill_holes(nd.binary_closing(on, iterations=2, border_value=0) | on)
        lab, _ = nd.label(m)
        inside = np.bincount(lab[TOP - 2:TOP + LAP].ravel()); inside[0] = 0
        m = lab == inside.argmax()
        # outline colour = the pixel 2 px further in; share of it in the edge pixel = its alpha
        depth = nd.distance_transform_edt(m)
        core = depth > 2.2
        near = nd.distance_transform_edt(~core, return_distances=False, return_indices=True)
        ink = strip[near[0], near[1]]
        a = (np.abs(strip - plain).sum(-1) / np.maximum(12, np.abs(ink - plain).sum(-1))).clip(0, 1)
        a = np.where(core, 1, np.where(nd.binary_dilation(m), a, 0)); a[a < 0.06] = 0
        edge = (depth > 0) & ~core                                    # even out the edge along the outline
        soft = nd.gaussian_filter(m.astype(np.float32), 0.8)
        a = np.where(core, 1, np.where(edge | (a > 0), np.maximum(0, np.minimum(1, soft * 1.25 - 0.12)), 0))
        # edge pixels take the outline colour (darkest pixel close by inside), so no light background is left in them
        dark = nd.minimum_filter(np.where(m, strip.sum(-1), 999), 5)
        rim = np.stack([nd.minimum_filter(np.where(m, strip[..., c], 255), 3) for c in range(3)], -1)
        rgb = np.where((depth > 1.5)[..., None] | (dark > 998)[..., None], strip, rim).clip(0, 255)
        # colour match at the seam
        d = (base[:LAP, :, :3] - strip[TOP:]).mean(0) ; w = m[TOP:].mean(0) > 0.9
        d = np.stack([nd.gaussian_filter1d(d[:, c] * w, 8) / (nd.gaussian_filter1d(w.astype(np.float32), 8) + 1e-6) for c in range(3)], -1) * (nd.gaussian_filter1d(w.astype(np.float32), 8) > 0.01)[:, None]
        rgb += d[None] * np.exp(-(TOP - np.arange(TOP + LAP)) / 14.0).clip(0, 1)[:, None, None]
        pieces[key] = np.dstack([rgb, a * 255])[:TOP]
        ys, xs = np.nonzero(a[:TOP] > 0.5)
        info['dome' if key == 'd' else 'ribbon'] = {'top_y': int(ys.min()), 'x_at_seam': [int(xs[ys == TOP - 1].min()), int(xs[ys == TOP - 1].max())], 'seam_offset': d[w].mean(0).round(1).tolist()}

    # --- background: the strip without the hat, matched to background.png
    # The generator changed tone right at the seam, so the rows above it are compared with the first old rows.
    near_seam = np.repeat((back[:12, :, :3].mean(0) - strip[TOP - 12:TOP].mean(0))[None], 3, 0)
    d = blur_known(near_seam, np.repeat(free[TOP - 1:TOP], 3, 0), (14, 40, 110)).mean(0)
    fade = np.exp(-(TOP - np.arange(TOP)) / 70.0)[:, None, None]
    grain = (strip - plain)[:, np.roll(np.arange(W), 600)]            # the same rows 600 px to the left: no hat there
    hidden = nd.gaussian_filter((~free).astype(np.float32), 3).clip(0, 1); hidden[~free] = 1
    bg = (strip * (1 - hidden[..., None]) + (plain + grain) * hidden[..., None])[:TOP] + d[None] * fade

    def extend(old, new_rows):
        return np.concatenate([new_rows, old], 0)

    empty = np.zeros((TOP, W, 4), np.float32)
    done = []
    for f in sorted(PARTS.glob('*.png')):
        name = f.stem
        if name in GETS or name == 'background':
            old = load(MASTERS / f.name)
            if name == 'background':
                rows = np.dstack([bg, np.full((TOP, W), 255.0)])
            else:
                rows = empty.copy()
                for k in GETS[name]:
                    rows = np.where(pieces[k][..., 3:] > 0, pieces[k], rows)
        else:
            with Image.open(f) as im:
                size = im.size
            if size == (W, H + TOP):
                continue
            if size != (W, H):
                raise SystemExit(f'{f.name}: unexpected size {size}')
            if not (MASTERS / f.name).exists():
                shutil.copy2(f, MASTERS / f.name)
            old, rows = load(f), empty
        raw = np.array(Image.open((MASTERS / f.name) if name in GETS or name == 'background' else f).convert('RGBA'))
        out = extend(old, rows); save(f, out)
        # the old rows are written back byte for byte
        got = np.array(Image.open(f)); vis = raw[..., 3] > 0
        if not (got[TOP:][vis] == raw[vis]).all() or not (got[TOP:][..., 3] == raw[..., 3]).all():
            raise SystemExit(f'{f.name}: old pixels changed')
        done.append(name)
    top = bg.copy()
    for k in 'dr':
        a = pieces[k][..., 3:] / 255; top = pieces[k][..., :3] * a + top * (1 - a)
    save(ROOT / 'source/base-1872.png', extend(base, np.dstack([top, np.full((TOP, W), 255.0)])))
    print(json.dumps({'extended': len(done), 'background_seam_offset': d.mean(0).round(2).tolist(), **info}))


if __name__ == '__main__':
    main()
