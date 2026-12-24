"""Crease lines above the eyes (12/23, owner's request): parts/eyelid_lines.png from handoff/eyelid_lines.png.

The hand-off layer holds pixels copied 1:1 from source/base.png. Nothing is generated or repainted here: pieces that are
not the crease are dropped (hair outline and shadow between the strands, edge of the bangs' shadow), the hard one-bit
edge gets a soft alpha, and the two ends cut off at the hair fade out. No existing part is written.

  python models/flandre/spec/derive-eyelid-lines.py
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage as nd

ROOT = Path(__file__).resolve().parents[1]
FADE = 9        # px over which an end cut off at the hair fades out
SOFT = 0.55     # sigma of the edge, px
THICK = 5       # the crease is at most this thick; what lies above it is the edge of the bangs' shadow


def main():
    src = np.array(Image.open(ROOT / 'handoff/eyelid_lines.png').convert('RGBA'))
    base = np.array(Image.open(ROOT / 'source/base.png').convert('RGBA'))
    given = src[..., 3] > 0
    if not (src[given][:, :3] == base[given][:, :3]).all():
        raise SystemExit('eyelid_lines.png is not a 1:1 copy of base.png')
    lab, _ = nd.label(given, np.ones((3, 3)))
    # the two creases are the two largest pieces, one on each side of the nose
    sizes = np.bincount(lab.ravel()); sizes[0] = 0
    ids = sorted(np.argsort(sizes)[-2:], key=lambda i: np.nonzero(lab == i)[1].mean())
    keep = np.zeros_like(given); ramp = np.ones(given.shape[1], np.float32); info = {}
    for side, i in zip('LR', ids):
        m = lab == i
        xs = np.unique(np.nonzero(m)[1]); x0, x1 = int(xs[0]), int(xs[-1])
        if side == 'L':  # the first columns are the outline of a strand
            while m[:, x0].sum() > 3 or m[:, x0 + 1].sum() > 3:
                m[:, x0] = False; x0 += 1
        for x in range(x0, x1 + 1):  # lowest run of each column
            ys = np.nonzero(m[:, x])[0]
            if side == 'R' and len(ys) and x < 1315:
                run = ys[-1]
                while run - 1 in ys and ys[-1] - run + 1 < THICK:
                    run -= 1
                m[:run, x] = False
        keep |= m
        col = np.arange(given.shape[1])
        if side == 'L':
            ramp[x0:x1 + 1] = np.clip((col[x0:x1 + 1] - x0 + 1) / FADE, 0, 1)
        else:
            ramp[x0:x1 + 1] = np.clip((x1 - col[x0:x1 + 1] + 1) / FADE, 0, 1)
        info[side] = {'x': [x0, x1], 'px': int(m.sum())}
    # soft edge: full in the middle of the line, about half on its rim, colour of the nearest line pixel outside
    a = np.clip(nd.gaussian_filter(keep.astype(np.float32), SOFT) * 1.15, 0, 1) * (nd.distance_transform_edt(~keep) <= 1.5)
    near = nd.distance_transform_edt(~keep, return_distances=False, return_indices=True)
    out = np.zeros_like(src)
    alpha = np.round(a * nd.gaussian_filter1d(ramp, 1.5) * 255).astype(np.uint8); alpha[alpha < 16] = 0
    out[..., :3] = base[near[0], near[1]][..., :3]; out[..., 3] = alpha
    out[alpha == 0] = 0
    Image.fromarray(out).save(ROOT / 'parts/eyelid_lines.png')
    print(json.dumps({'given_px': int(given.sum()), 'kept_px': int(keep.sum()), 'dropped_px': int((given & ~keep).sum()), 'lines': info}))


if __name__ == '__main__':
    main()
