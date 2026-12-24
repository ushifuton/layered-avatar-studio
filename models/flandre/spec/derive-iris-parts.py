"""Split the frontal eyes layer into sclera / iris / lash layers so the gaze can move the iris alone.

Deterministic (no generation). Reads parts/eyes.png, eyes_half.png and eyes_jito.png, never writes them; adds:
  parts/eyes_white.png      z 84  sclera, painted through under the iris
  parts/eyes_iris.png       z 86  iris + pupil, continued under the upper lash; clipped to eyes_white
  parts/eyes_highlight.png  z 87  the three white catch-lights of each eye (trio, 12/23); clipped to eyes_white
  parts/eyes_lash.png       z 88  everything that must not move: lashes, eye outline, lids, outer sclera
  parts/eyes_half_void.png, parts/eyes_jito_void.png   patches that cover the catch-lights of those images
Stacked with the iris at its drawn position they reproduce eyes.png (checked below; the script fails if
the difference is visible).

How: per eye a window W (the part of the eye opening the iris can reach) is given by the lower edge of
the upper lash and the lower lid. Inside W the iris is found by colour (dark or saturated against the
light sclera); its convex hull closes pupil and highlights, and the two white catch-lights that sit on
the iris outline are added as discs. The iris under a catch-light is filled in from the iris around it, and the
catch-light is what has to be laid over that to get the drawn pixels back.

Run from the repo root:
  uv run --no-project --with numpy --with pillow --with opencv-python-headless python models/flandre/spec/derive-iris-parts.py
"""
from pathlib import Path
import json
import cv2
import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SS = 8  # supersampling of the window outline

# canvas px of the 2496x1664 canvas (a taller canvas has its extra rows at the top). top: lower edge of the lash; bottom: upper edge of the lower lid.
EYES = {
    'L': {
        'top': [(1099, 448), (1105, 446), (1110, 446), (1113, 446.2), (1118, 444.8), (1138, 444.6), (1142, 445.4), (1148, 447), (1152, 450.5), (1160, 454), (1168, 458.8), (1172, 461.5), (1181, 469)],
        'bottom': [(1181, 471.5), (1178, 477), (1172, 484), (1166, 488.5), (1160, 491), (1150, 492.6), (1135, 493.2), (1128, 495), (1120, 496), (1110, 494), (1099, 488)],
        'catch': [(1120, 479, 4.5), (1167.5, 478.5, 4.5)],
        'span': (2, 1),   # first / last column that continues behind the lash, relative to the detected ones
    },
    'R': {
        'top': [(1297, 459.5), (1301, 455), (1306, 451), (1310, 447), (1316, 444), (1322, 441.5), (1329, 439.5), (1335, 437.5), (1339, 435), (1343, 433.3), (1350, 432.5), (1358, 432.4), (1362, 433.4), (1368, 433.2), (1372, 432.4), (1380, 433.5)],
        'bottom': [(1380, 478), (1372, 481.2), (1360, 481.8), (1345, 482), (1320, 482), (1311, 481), (1305, 477), (1299, 467)],
        'catch': [(1314.5, 469.5, 4.5), (1360, 468, 5.5)],
        'span': (-1, -2),
    },
}
TOP_IN = 1.4   # px the window starts below the lash edge, so the lash's anti-aliased rim stays static
# inner corner of the left eye, right of this column: no lid line there, so the edge of the sclera belongs to eyes_white,
# which the rig stretches a little when the eye looks that way (gaze 8 px as in the other directions)
CORNER = 1160
EXT_TOP = 10  # px the iris continues under the upper lash (its lower rim is drawn whole, above the lid)


def window(shape, e):
    m = np.zeros((shape[0] * SS, shape[1] * SS), np.uint8)
    poly = np.array([[(x + 0.5) * SS, (y + 0.5) * SS] for x, y in e['top'] + e['bottom']], np.int32)
    cv2.fillPoly(m, [poly], 255)
    return cv2.resize(m, (shape[1], shape[0]), interpolation=cv2.INTER_AREA).astype(np.float32) / 255


RIM = 2.6  # px, thickness of the drawn iris outline


def fill_in(rgb, hole, source):
    """The pixels of `hole` continued from those of `source` around them."""
    ys, xs = np.nonzero(hole)
    sl = (slice(max(0, ys.min() - 14), ys.max() + 15), slice(max(0, xs.min() - 14), xs.max() + 15))
    part, hol, src = rgb[sl], hole[sl], source[sl]
    got = cv2.inpaint(part.round().clip(0, 255).astype(np.uint8), (hol | ~src).astype(np.uint8), 3, cv2.INPAINT_TELEA).astype(np.float32)
    got = cv2.GaussianBlur(got, (0, 0), 0.6)
    out = rgb.copy(); keep = out[sl]; keep[hol] = got[hol]
    return out


def redraw_edge(rgb, body, spots, light):
    """
    The iris under a light that sits on its outline: a curve x(y) through the outline above and below the light gives the
    edge, the outline colour is taken from there. light = (x, y, r). Returns where, coverage of the iris, its colour.
    """
    cx, cy, r = light; h, w = body.shape; yy, xx = np.mgrid[0:h, 0:w]; far = np.hypot(xx - cx, yy - cy)
    where = far <= r + 1.5
    rows = np.nonzero(body.any(1))[0]; mid = np.nonzero(body)[1].mean(); right = cx > mid
    ys, xs = [], []
    for y in range(max(rows[0], int(cy - r - 8)), min(rows[-1] - 1, int(cy + r + 8)) + 1):  # not up to where the lash cuts it
        if abs(y - cy) <= r + 1 or not body[y].any():
            continue
        c = np.nonzero(body[y])[0]; edge = c[-1] + 0.5 if right else c[0] - 0.5
        if y > cy and ys and ys[-1] == y - 1 and abs(edge - xs[-1]) > 2.2:
            break  # from here on it is the lower lid that cuts the iris
        ys.append(y); xs.append(edge)
    ys, xs = np.array(ys, float), np.array(xs, float); use = np.ones(len(ys), bool)
    for _ in range(3):  # a row where the outline is broken does not count
        q = np.polyfit(ys[use] - cy, xs[use], 2); off = np.abs(np.polyval(q, ys - cy) - xs); use = off < max(1.2, 1.5 * np.median(off))
    slope = np.polyval(np.polyder(q), yy - cy)
    d = (np.polyval(q, yy - cy) - xx) * (1 if right else -1) / np.sqrt(1 + slope ** 2)  # depth below the edge
    lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
    dark = body & ~spots & (far < r + 9) & (d > 0.3) & (d < RIM) & (lum < 120)
    ink = np.median(rgb[dark], 0) if dark.sum() > 4 else np.array([70, 35, 40], np.float32)
    inner = fill_in(rgb, where, body & ~spots & (d > RIM))
    k = np.clip((RIM + 0.6 - d) / 1.2, 0, 1)[..., None]
    return where, np.clip(d + 0.5, 0, 1).astype(np.float32), (inner * (1 - k) + ink * k).astype(np.float32)


def bright(rgb):
    """White of a catch-light, also its anti-aliased rim on the iris."""
    return (rgb.min(-1) > 150) & (rgb.max(-1) - rgb.min(-1) < 70)


def grow(m, n):
    return cv2.dilate(m.astype(np.uint8), np.ones((n, n), np.uint8)) > 0


def void_patch(name):
    """eyes_half / eyes_jito are whole images: their catch-lights are covered, not taken out."""
    im = np.array(Image.open(ROOT / 'parts' / f'{name}.png').convert('RGBA')); T = im.shape[0] - 1664
    out = np.zeros_like(im)
    for x0, x1, y0, y1 in ((1100, 1184, 440, 505), (1294, 1376, 425, 492)):
        sl = (slice(y0 + T, y1 + T), slice(x0, x1)); c = im[sl][..., :3].astype(np.float32); solid = im[sl][..., 3] > 250
        yy, xx = np.mgrid[0:y1 - y0, 0:x1 - x0]
        lum = c @ np.array([0.299, 0.587, 0.114], np.float32)
        lights = [(x - x0, y - y0, r) for x, y, r in SIDE_LIGHTS[name] if x0 <= x < x1]
        disc = np.any([np.hypot(xx - x, yy - y) <= r + 1.5 for x, y, r in lights], 0)
        n, lab, st, _ = cv2.connectedComponentsWithStats((solid & (c[..., 0] > 150) & (c[..., 1] < 130)).astype(np.uint8), connectivity=8)
        rx, ry, rw, rh = st[1 + int(np.argmax(st[1:, 4])), :4]
        # iris: dark or red, from the top of the red on (above it is the lash); its hull closes the notches of the lights
        body = (solid & ~disc & (yy >= ry) & (xx > rx - 8) & (xx < rx + rw + 8) & (yy < ry + rh + 3) & ((lum < 130) | (c[..., 0] - c[..., 1:].min(-1) > 80))).astype(np.uint8)
        body = cv2.morphologyEx(body, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        m, lb, s2, _ = cv2.connectedComponentsWithStats(body, connectivity=8)
        hull = np.zeros_like(body); cv2.fillConvexPoly(hull, cv2.convexHull(cv2.findNonZero((lb == 1 + int(np.argmax(s2[1:, 4]))).astype(np.uint8))), 1); hull = hull > 0
        # over the pupil everything drawn is dark, so a lower limit catches the soft edge of the light too
        top = solid & (yy < ry + 0.45 * rh) & (yy > ry - 14) & (xx > rx + 0.2 * rw) & (xx < rx + 0.75 * rw) & (c.min(-1) > 105)
        n, lab, st, _ = cv2.connectedComponentsWithStats(top.astype(np.uint8), connectivity=8)
        top = grow(np.isin(lab, [i for i in range(1, n) if c.min(-1)[lab == i].max() > 150]), 3) & solid
        body = lb == 1 + int(np.argmax(s2[1:, 4]))
        got = fill_in(c, top, solid & ~disc); side = np.zeros_like(top)
        for light in lights:
            x, y, r = light; d = np.hypot(xx - x, yy - y)
            near = (d < r + 6) & ~disc & ~grow(hull, 5) & (c.min(-1) > 190)
            where, cov, ink = redraw_edge(c, body & (cv2.erode(grow(body, 5).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0), disc, light)
            where &= solid & (grow(bright(c), 3) | (cov > 0))
            sclera = np.where((d <= r + 1.5)[..., None] & (c.min(-1) > 150)[..., None], np.median(c[near], 0) if near.any() else c, c)
            got[where] = (sclera * (1 - cov[..., None]) + ink * cov[..., None])[where]; side |= where
        o = out[sl]; hole = top | side
        o[hole, :3] = got[hole].round().clip(0, 255); o[hole, 3] = 255
    Image.fromarray(out).save(ROOT / 'parts' / f'{name}_void.png')


# side catch-lights of the two whole images (1664 canvas): x, y, r
SIDE_LIGHTS = {
    'eyes_half': [(1118.5, 482.5, 4.5), (1168.5, 480, 4.5), (1312, 470.5, 4.5), (1361.5, 471, 5)],
    'eyes_jito': [(1119.5, 480, 4.5), (1168, 478, 4.5), (1313, 469.5, 4.5), (1360, 469, 5)],
}


def main():
    im = np.array(Image.open(ROOT / 'parts/eyes.png').convert('RGBA'))
    # work on a crop with local coordinates
    ox, oy, w, h = 1030, 405, 410, 115
    T = im.shape[0] - 1664; full_top = oy + T
    src = im[full_top:full_top + h, ox:ox + w].astype(np.float32)
    rgb, A = src[..., :3], src[..., 3] / 255
    white = np.zeros_like(src); iris = np.zeros_like(src); shine = np.zeros_like(src)
    lash_keep = np.ones((h, w), np.float32)
    info = {}
    for side, e0 in EYES.items():
        e0 = dict(e0); span = e0.pop('span')
        e = {k: [(p[0] - ox, p[1] - oy + (TOP_IN if k == 'top' else 0), *p[2:]) for p in v] for k, v in e0.items()}
        W = window((h, w), e)
        inside = W > 0.5
        lum = rgb @ np.array([0.299, 0.587, 0.114], np.float32)
        sat = rgb[..., 0] - rgb[..., 1:].min(-1)
        below = inside & np.roll(inside, 2, axis=0)  # not the first 2 rows: lash pixels there would widen the hull
        core = (below & ((lum < 150) | (sat > 70))).astype(np.uint8)
        n, lab, st, _ = cv2.connectedComponentsWithStats(core, connectivity=8)
        core = (lab == 1 + int(np.argmax(st[1:, 4]))).astype(np.uint8)
        core = cv2.morphologyEx(core, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
        pts = cv2.findNonZero(core)
        hull = np.zeros_like(core); cv2.fillConvexPoly(hull, cv2.convexHull(pts), 1)
        hull0 = cv2.dilate(hull, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))) > 0  # without the lights on its outline
        for cx, cy, r in e['catch']:
            cv2.circle(hull, (int(round(cx)), int(round(cy))), int(round(r)), 1, -1)
        hull = cv2.dilate(hull, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))  # keep the anti-aliased rim
        # columns the lash cuts: between the first and the last one the iris continues up behind it
        first = np.array([np.nonzero(inside[:, cx])[0][0] if inside[:, cx].any() else -1 for cx in range(w)])
        cut = [cx for cx in range(w) if first[cx] >= 0 and core[first[cx] + 2:first[cx] + 5, cx].any()]
        under_lash = np.zeros(w, bool); under_lash[min(cut) + span[0]:max(cut) + 1 + span[1]] = True
        for cx in range(w):
            if first[cx] < 0:
                continue
            f = first[cx]
            if under_lash[cx]:
                r = np.nonzero(hull[f:, cx])[0]
                hull[f:f + (r[0] if r.size else 0) + 1, cx] = 1
            else:
                hull[f:f + 2, cx] = 0
        x, y, bw, bh = cv2.boundingRect(hull * inside.astype(np.uint8))
        info[side] = {'iris': [x + ox, y + oy, bw, bh]}

        # --- sclera painted through: each row continues the nearest sclera colour from both sides
        free = inside & (cv2.dilate(hull, np.ones((5, 5), np.uint8)) == 0) & (lum > 150)
        fill = np.zeros_like(rgb); known = np.zeros(h, bool)
        for r in range(h):
            xs = np.nonzero(free[r])[0]
            if xs.size < 2:
                continue
            for c in range(3):
                fill[r, :, c] = np.interp(np.arange(w), xs, rgb[r, xs, c])
            known[r] = True
        rows = np.nonzero(known)[0]
        for r in range(h):
            if not known[r]:
                fill[r] = fill[rows[np.argmin(np.abs(rows - r))]]
        soft = cv2.GaussianBlur(fill, (0, 0), 1.2)
        keep = free[..., None].astype(np.float32)
        fill = rgb * keep + soft * (1 - keep)
        under = cv2.dilate(inside.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(np.float32) * (A > 0.98)
        sel = under > 0
        white[sel, :3] = fill[sel]; white[sel, 3] = 255

        if side == 'L':  # the edge of the sclera at the inner corner moves over to eyes_white, soft rim included
            xx = np.arange(w)[None] + ox; yy = np.arange(h)[:, None] + oy
            lid = np.interp(np.arange(w) + ox, [p[0] for p in EYES['L']['top']], [p[1] for p in EYES['L']['top']])[None]
            corner = (xx > CORNER) & (xx < 1190) & (yy > lid + 5) & (A > 0) & (lum > 170) & (yy < 500)
            edge = corner & (W < 1)
            white[edge, :3] = np.where((A[edge] > 0.98)[:, None], rgb[edge], fill[edge]); white[edge, 3] = A[edge] * 255
            lash_keep[edge] = 0

        # --- the lights: the iris is filled in below them, what is missing to the drawn pixels is the light
        spot = np.zeros((h, w), bool); yy, xx = np.mgrid[0:h, 0:w]
        for cx, cy, r in e['catch']:
            spot |= np.hypot(xx - cx, yy - cy) <= r + 1.5
        side_spot = spot.copy()
        body = (hull > 0) & ~side_spot  # the iris without its outline lights
        inner = body & (np.abs(xx - (x + bw / 2)) < 0.3 * bw) & (yy < y + 0.5 * bh)
        n, lab, st, _ = cv2.connectedComponentsWithStats((inner & (rgb.min(-1) > 105)).astype(np.uint8), connectivity=8)
        top = grow(np.isin(lab, [i for i in range(1, n) if rgb.min(-1)[lab == i].max() > 150]), 3)
        plain = fill_in(rgb, top & (hull > 0), body & inside & ~top)
        cover = np.zeros((h, w), np.float32)
        for light in e['catch']:
            where, cov, ink = redraw_edge(rgb, (hull0 & inside) & ~side_spot, side_spot, light)
            drawn = where & ~grow(bright(rgb), 3)  # beside the light the drawn iris stays as it is
            cov = np.where(drawn, (hull0 & inside).astype(np.float32), cov); ink[drawn] = rgb[drawn]
            plain[where] = ink[where]; cover[where] = cov[where]
        spot |= top
        # the light over the pupil touches the lash: its uppermost pixels leave the static layer with it
        lifted = grow(top, 3) & (W < 1) & (rgb.min(-1) > 70) & (yy < y + 0.4 * bh)
        lash_keep[lifted] = 0; spot |= lifted

        # --- iris: original pixels, soft rim (rim colour = sclera colour), continued under the lids
        around = np.any([np.hypot(xx - cx, yy - cy) <= r + 5 for cx, cy, r in e['catch']], 0)
        hull[around & ~side_spot & ~hull0] = 0  # sclera beside a light: it would go along with the gaze as a white fringe
        ia = cv2.GaussianBlur(hull.astype(np.float32), (0, 0), 0.6)
        ia[around & ~side_spot & ~hull0] = 0
        ia = np.where(side_spot, cover, np.maximum(ia, hull * 1.0))
        for cx in np.nonzero((first >= 0) & ~under_lash)[0]:
            ia[first[cx]:first[cx] + 2, cx] = 0  # beside the iris the first rows are lash rim, not iris
        layer = np.zeros((h, w, 4), np.float32)
        cols, tops = [], []
        for cx in range(w):
            col = np.nonzero(inside[:, cx] & (ia[:, cx] > 0.02))[0]
            if col.size == 0:
                continue
            t, b = col[0], col[-1]
            layer[t:b + 1, cx, :3] = plain[t:b + 1, cx]; layer[t:b + 1, cx, 3] = ia[t:b + 1, cx]
            if under_lash[cx] and hull[t, cx] and t == first[cx]:  # cut by the lash, not by the iris outline
                cols.append(cx); tops.append(t)
        # colour of the hidden part: the iris just below the lash, without the highlight, smoothed along it
        near = np.array([plain[t + 2:t + 4, cx].mean(0) for cx, t in zip(cols, tops)])
        dark = (near @ np.array([0.299, 0.587, 0.114])) < 130
        for c in range(3):
            near[:, c] = np.interp(np.arange(len(cols)), np.nonzero(dark)[0], near[dark, c])
        near = cv2.GaussianBlur(near.astype(np.float32)[None], (0, 0), 1.5)[0]
        for i, (cx, t) in enumerate(zip(cols, tops)):
            # also over a first row that still carries lash colour (but not over the highlight)
            u = t + 1 if rgb[t, cx].mean() < near[i].mean() - 8 else t
            layer[max(0, t - EXT_TOP):u, cx, :3] = near[i]; layer[max(0, t - EXT_TOP):u, cx, 3] = 1
        sel = layer[..., 3] > 0
        iris[sel, :3] = layer[sel, :3]; iris[sel, 3] = layer[sel, 3] * 255
        under = white[..., :3] * (1 - layer[..., 3:]) + layer[..., :3] * layer[..., 3:]
        lit = spot & (inside | lifted)
        need = ((rgb - under) / np.maximum(1, 255 - under)).max(-1).clip(0, 1) * lit
        darker = (rgb.min(-1) < under.min(-1) - 6) & lit & (rgb.min(-1) < 170)  # drawn outline beside a light: part of the iris
        deep = cv2.erode((hull0 & inside).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0  # inside the iris it is the contour of the light
        need[darker & deep] = 1; darker &= ~deep
        iris[darker, :3] = rgb[darker]; iris[darker, 3] = 255; need[darker] = 0
        need[need < 0.05] = 0
        # solid over the whole redrawn outline and a pixel beyond, or that shows through as a hairline when the image is scaled
        need[side_spot & inside & bright(rgb) & grow(cover > 0, 5) & (rgb.min(-1) > 185)] = 1
        on = need > 0
        shine[on, :3] = ((rgb[on] - under[on] * (1 - need[on][:, None])) / need[on][:, None]).clip(0, 255); shine[on, 3] = need[on] * 255
        # --- the static layer gives way inside the window (a hair inside it on the sclera sides: same colour)
        lash_keep *= 1 - W * (A > 0.98)  # the soft outer edge of the eye stays in the static layer
    lash = src.copy(); lash[..., 3] = src[..., 3] * lash_keep

    # --- check: the stack at rest against eyes.png, over skin and over dark
    worst = 0; report = {}
    q = [np.round(v).clip(0, 255) for v in (white, iris, shine, lash)]
    clip = (q[0][..., 3:] >= 128).astype(np.float32)  # as the renderer: iris only where eyes_white is
    for name, bg in (('skin', (250, 222, 214)), ('dark', (30, 30, 30))):
        ref = rgb * A[..., None] + np.array(bg, np.float32) * (1 - A[..., None])
        out = np.broadcast_to(np.array(bg, np.float32), ref.shape).copy()
        for i, v in enumerate(q):
            a = v[..., 3:] / 255 * (clip if i in (1, 2) else 1); out = v[..., :3] * a + out * (1 - a)
        d = np.abs(out - ref).max(-1)
        report[name] = {'mean_over_eye': round(float(d[A > 0].mean()), 3), 'px_gt_8': int((d > 8).sum()), 'px_gt_24': int((d > 24).sum()), 'max': round(float(d.max()), 1)}
        report[name]['worst_at'] = [[int(x) + ox, int(y) + oy, int(d[y, x])] for y, x in sorted(zip(*np.nonzero(d > 24)), key=lambda p: -d[p])[:12]]
        worst = max(worst, report[name]['px_gt_24'])
    for name, v in zip(('eyes_white', 'eyes_iris', 'eyes_highlight', 'eyes_lash'), q):
        full = np.zeros_like(im); full[full_top:full_top + h, ox:ox + w] = v.astype(np.uint8)
        full[full[..., 3] == 0] = 0
        Image.fromarray(full).save(ROOT / 'parts' / f'{name}.png')
    for name in SIDE_LIGHTS:
        void_patch(name)
    print(json.dumps({'eyes': info, 'rest_vs_eyes.png': report}))
    if worst > 40:
        raise SystemExit(f'rest composite differs visibly from eyes.png ({worst} px > 24/255)')


if __name__ == '__main__':
    main()
