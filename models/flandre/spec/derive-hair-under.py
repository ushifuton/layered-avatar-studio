"""Continue the inner back hair behind the collar and the jaw (hair-fix, 2026-12-23). No generation.

In the drawing the brown hair beside the neck disappears behind the collar, and in hair_back.png it is cut there, with
the collar's own dark outline along the cut. As soon as the head moves, the cut and the background behind it show
between jaw and collar. This script
  1. gives the last STRIP px of the cut hair, with that outline, back to the collar: hair_back.png -> torso.png (the same
     pixels, so nothing changes at rest; brown on brown when she moves);
  2. writes hair_under.png: the brown hair going on behind collar, neck and face, its strands continued outwards from
     where they come from. It has pixels only where the still picture is covered already, so at rest it cannot be seen.
hair_side.png is not touched.

Reads the untouched originals in parts/backup/pre-hair-fix-20261223. Run from the repo root:
  uv run --no-project --with numpy --with pillow --with opencv-python-headless python models/flandre/spec/derive-hair-under.py
"""
from pathlib import Path
import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OLD, PARTS = ROOT / 'parts/backup/pre-hair-fix-20261223', ROOT / 'parts'
load = lambda p: np.array(Image.open(p).convert('RGBA'))
# per side: where the strands come from, angles (degrees, 0 = down, + = towards the neck) of the brown hair, box of the new hair
SIDES = {
    'left': dict(apex=(1070, 745), dir=1, span=(4, 44), box=(1062, 700, 1240, 935), rim=(1074, 780, 1150, 842)),
    'right': dict(apex=(1384, 742), dir=-1, span=(6, 42), box=(1240, 700, 1392, 935), rim=(1324, 780, 1392, 852)),
}
STRIP, KEEP, FADE, BIG = 9, 12, 34, 60  # px (BIG: px²): strip given to the collar; hair left alone round the real gaps; length over which the drawn strands run out; gaps that count for KEEP


def over(*layers):
    c, a = np.zeros(layers[0].shape[:2] + (3,)), np.zeros(layers[0].shape[:2])
    for im in layers:
        k = im[..., 3] / 255
        c = im[..., :3] * k[..., None] + c * (1 - k[..., None]); a = k + a * (1 - k)
    return c, a


if __name__ == '__main__':
    back, torso, side, face = load(OLD / 'hair_back.png'), load(OLD / 'torso.png'), load(OLD / 'hair_side.png'), load(PARTS / 'face_base.png')
    H, W = back.shape[:2]; yy, xx = np.mgrid[:H, :W]
    _, rest = over(torso, back, face, side)
    lum = back[..., :3] @ np.array([0.299, 0.587, 0.114])
    # the real gaps in the hair stay open; hairline seams between two layers are closed
    n, lab, st, _ = cv2.connectedComponentsWithStats((rest < 0.3).astype(np.uint8), connectivity=8)
    gaps = np.isin(lab, np.nonzero(st[1:, 4] >= 6)[0] + 1)
    n, lab, st, cen = cv2.connectedComponentsWithStats(gaps.astype(np.uint8), connectivity=8)
    print('gaps beside the neck (area, x, y):', [(int(a), int(x), int(y)) for a, (x, y) in zip(st[1:, 4], cen[1:]) if 1060 < x < 1395 and 740 < y < 860])
    big = np.isin(lab, np.nonzero(st[1:, 4] >= BIG)[0] + 1)
    off_face = cv2.distanceTransform((face[..., 3] < 20).astype(np.uint8), cv2.DIST_L2, 5) > 7  # clear of the jaw's outline
    near = cv2.distanceTransform((~big).astype(np.uint8), cv2.DIST_L2, 5) <= KEEP  # the fine hairs round a gap stay whole
    new_back, new_torso, under = back.copy(), torso.copy(), np.zeros_like(back)
    out = cv2.distanceTransform((torso[..., 3] < 128).astype(np.uint8), cv2.DIST_L2, 5)  # px outside the torso
    n, lab, st, _ = cv2.connectedComponentsWithStats(((lum > 120) & (back[..., 3] > 60)).astype(np.uint8))
    locks = cv2.dilate(np.isin(lab, np.nonzero(st[1:, 4] > 200)[0] + 1).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0  # the light locks stay
    for name, s in SIDES.items():
        # 1. the end of the brown hair along the collar, outside the locks of hair_side
        x0, y0, x1, y1 = s['rim']; box = np.zeros((H, W), bool); box[y0:y1, x0:x1] = True
        rim = box & ~near & (out <= STRIP) & (back[..., 3] > 0) & ~locks & (side[..., 3] < 128)
        n, lab, st, _ = cv2.connectedComponentsWithStats(rim.astype(np.uint8), connectivity=8)
        rim = np.isin(lab, np.nonzero(st[1:, 4] >= 25)[0] + 1)
        c, a = over(torso, back)
        new_torso[rim, :3] = np.clip(c[rim] / np.maximum(a[rim], 1e-3)[:, None], 0, 255).round(); new_torso[rim, 3] = (a[rim] * 255).round()
        new_back[rim, 3] = 0
        # 2. colour of the brown hair along each strand
        ax, ay = s['apex']; dx, dy = (xx - ax) * s['dir'], yy - ay
        ang, r = np.degrees(np.arctan2(dx, dy)), np.hypot(dx, dy)
        lo, hi = s['span']; bins = np.arange(lo, hi + 0.25, 0.5)
        brown = (new_back[..., 3] > 250) & (side[..., 3] < 20) & box | ((new_back[..., 3] > 250) & (side[..., 3] < 20) & (face[..., 3] < 20) & (r > 15) & (r < 80))
        table = []
        for b in bins:
            m = brown & (np.abs(ang - b) < 0.7) & (r > 18) & (r < 110) & (new_back[..., 0].astype(int) > new_back[..., 2].astype(int) + 25) & (lum > 68)
            far = np.sort(r[m])[-14:] if m.sum() else []
            m &= r >= (far[0] if len(far) else 1e9)
            table.append(np.median(new_back[m][:, :3], 0) if m.sum() >= 4 else [np.nan] * 3)
        table = np.array(table, float); ok = ~np.isnan(table[:, 0]); print(name, 'strip px', int(rim.sum()), '| strands with colour', int(ok.sum()), 'of', len(bins), '| mean', table[ok].mean(0).round())
        for k in range(3): table[:, k] = np.interp(bins, bins[ok], table[ok, k])
        table = cv2.GaussianBlur(table.reshape(-1, 1, 3), (1, 9), 1.6, borderType=cv2.BORDER_REPLICATE).reshape(-1, 3)
        # beyond the last strands the pattern goes on mirrored
        q = np.abs(np.mod(ang - lo, 2 * (hi - lo))); q = np.where(q > hi - lo, 2 * (hi - lo) - q, q) + lo
        x0, y0, x1, y1 = s['box']; b = np.zeros((H, W), bool); b[y0:y1, x0:x1] = True
        shade, calm = 1 - 0.2 * np.clip((r - 60) / 90, 0, 1), np.clip(r / 45, 0, 1)  # the strands are fine where they begin
        # the last drawn pixel on each strand: its colour runs on and fades into the plain brown, so no line stops dead
        fine = np.arange(lo, hi, 0.2); rr = np.arange(15, 130, 0.5); end, last = np.zeros(len(fine)), np.zeros((len(fine), 3), np.float32)
        for i, t in enumerate(np.radians(fine)):
            X, Y = np.round(ax + s['dir'] * np.sin(t) * rr).astype(int), np.round(ay + np.cos(t) * rr).astype(int)
            on = (new_back[Y, X, 3] > 250) & (side[Y, X, 3] < 20) & (torso[Y, X, 3] < 20) & off_face[Y, X] & (new_back[Y, X, 0].astype(int) > new_back[Y, X, 2].astype(int) + 12)
            j = np.nonzero(on)[0]
            if len(j): end[i] = rr[j[-1]]; last[i] = new_back[Y[j[-4:]], X[j[-4:]], :3].mean(0)
            else: end[i] = np.nan
        g = ~np.isnan(end)
        end = np.interp(fine, fine[g], end[g]); last = np.stack([np.interp(fine, fine[g], last[g, k]) for k in range(3)], 1)
        soft = lambda v, k: cv2.GaussianBlur(v.astype(np.float32).reshape(len(fine), 1, -1), (1, 31), k, borderType=cv2.BORDER_REPLICATE).reshape(len(fine), -1)
        end, last = soft(end, 5)[:, 0], soft(last, 1.8)
        last = np.clip(last - cv2.GaussianBlur(last.astype(np.float32).reshape(-1, 1, 3), (1, 61), 10, borderType=cv2.BORDER_REPLICATE).reshape(-1, 3), -45, 25)  # the fine lines only
        inside = b & (ang >= lo) & (ang < hi); w = np.zeros((H, W)); w[inside] = np.clip(1 - (r[inside] - np.interp(ang[inside], fine, end)) / FADE, 0, 1) ** 1.5
        w[inside] *= np.clip(np.minimum(ang[inside] - lo, hi - ang[inside]) / 3, 0, 1) * np.clip((r[inside] - 38) / 25, 0, 1)
        for k in range(3): under[..., k][b] = np.clip((table[:, k].mean() + (np.interp(q[b], bins, table[:, k]) - table[:, k].mean()) * calm[b]) * shade[b], 0, 255)
        for k in range(3): under[..., k][inside] = np.clip(under[..., k][inside].astype(float) + np.interp(ang[inside], fine, last[:, k]) * w[inside], 0, 255)
        under[..., 3][b] = 255
    wide = cv2.GaussianBlur((cv2.dilate(gaps.astype(np.uint8), np.ones((3, 3), np.uint8)) * 255).astype(np.uint8), (3, 3), 0.8)
    under[..., 3] = np.where(gaps, 0, np.minimum(under[..., 3], 255 - np.where(rest > 0.995, wide // 2, wide)))
    under[under[..., 3] == 0] = 0
    for n, im in (('hair_back', new_back), ('torso', new_torso), ('hair_under', under)): Image.fromarray(im).save(PARTS / f'{n}.png')
    names = lambda b, t: over(t, b, face, side)
    c0, a0 = names(back, torso); c1, a1 = over(under, new_torso, new_back, face, side)
    d = np.abs(c0 - c1).max(2); print('still picture, old layers against new: max', d.max().round(2), 'px over 8/255:', int((d > 8).sum()), '| max opacity change', np.abs(a0 - a1).max().round(3))
    src = load(ROOT / 'source/base-1872.png')[..., :3].astype(float); bg = load(PARTS / 'background.png'); more = [load(PARTS / f'{n}.png') for n in ('wing_left', 'wing_right')]
    z = (slice(740, 860), slice(1055, 1400))
    for n, ls in (('before', (bg, *more, torso, back, face, side)), ('after', (bg, *more, under, new_torso, new_back, face, side))):
        e = np.abs(over(*ls)[0] - src).max(2)[z]; print(f'beside the neck against the drawing, {n}: mean {e.mean():.3f}, px over 24/255: {int((e > 24).sum())}')
    ys, xs = np.nonzero(under[..., 3]); print('hair_under', xs.min(), ys.min(), xs.max(), ys.max())
