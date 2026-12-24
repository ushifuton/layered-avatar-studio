"""Stage 3 edge post-processing of finished parts (`polish`). Runs after finalize / extend-margins.

Problems it fixes (found in the stage-4 preview on dark backgrounds):

  1. bg-slivers   Opaque pixels coloured like the source background where base.png itself shows the
                  background (e.g. thin strips between hair locks baked into hair_back_C/R). Invisible
                  over the source background, white lines over anything else. Removed when they are
                  exposed at rest (nothing in front) and connected to the part's transparent outside.
  2. defringe     Outer-rim pixels that are a blend of the part's colour and the background colour
                  (G1-3 halo) get their coverage moved into alpha (stage3.decontaminate_edges).
                  Off by default: restore already does this once, and a second pass over pixels that
                  sit on other parts (not on the background) raised the G1-2 error from 535 to 1,500 px.
  3. rest-exposed Generated pixels that are exposed at rest but outside the part's visible mask and
                  differ from base.png (e.g. the bang-tip outlines in eyelid_upper peeking past the
                  bangs). Their colour is set back to base.png, so the rest pose matches the drawing.
  4. face-skin    head_base under the eyes, brows and mouth line is generated skin with a stair-stepped
                  seam to the restored skin; it shows when the eyes close or features move. That area
                  (hidden at rest) is repainted from the surrounding head_base skin (cv2.inpaint).

Originals are kept once in parts/raw/polish-backup/<id>.png, so `polish --restore-backup` undoes it.
"""
from __future__ import annotations

import shutil

import cv2
import numpy as np

from .canvas import read_mask, read_rgba, write_png
from .spec import Model
from .stage3 import decontaminate_edges

SKIN_ROLES = ("leg", "head_base", "neck", "arm_upper", "arm_lower", "hand")
FACE_FEATURES = ("eye_white", "iris", "eye_highlight", "eyelid_upper", "eyelid_lower", "brow", "mouth_line")


def _kernel(r: int) -> np.ndarray:
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))


def _dilate(m: np.ndarray, r: int) -> np.ndarray:
    return cv2.dilate(m.astype(np.uint8), _kernel(r)).astype(bool)


def _drawable(model: Model) -> list[dict]:
    return sorted([p for p in model.spec["parts"]
                   if p.get("zIndex") is not None and p["role"] not in ("group", "reference")],
                  key=lambda p: p["zIndex"])


STEPS = ("sliver", "defringe", "rest", "face", "bgexposed")


def polish(model: Model, ids: list[str] | None = None, dry_run: bool = False,
           bg_tol: int = 14, mismatch: int = 40, skip: tuple[str, ...] = ("defringe",)) -> list[dict]:
    base = model.load_base()
    h, w = base.shape[:2]
    pdir = model.root / "parts"
    bdir = model.raw_dir / "polish-backup"
    parts = _drawable(model)
    imgs = {p["id"]: read_rgba(pdir / f"{p['id']}.png") for p in parts if (pdir / f"{p['id']}.png").is_file()}
    vis = {p["id"]: read_mask(model.visible_mask_path(p["id"])) for p in parts
           if model.visible_mask_path(p["id"]).is_file()}
    rest = [p for p in parts if p["id"] in imgs and p.get("defaultVisible", True)]
    B = np.array(model.fill_color, np.float32)
    base_rgb = base[..., :3].astype(np.float32)
    # base.png shows the background here. Tighter than the part test: removing a pixel where base.png
    # is more than 8/255 off the background would break the G1-2 recomposite tolerance.
    base_bg = np.abs(base_rgb - B).max(axis=2) <= 8

    # Coverage of everything in front of each part at rest (1 - prod(1 - a) over higher zIndex).
    # Parts not delivered yet still cover their visible region at rest (e.g. hair_side_L): what lies
    # under them is not "exposed", and base.png there shows the missing part, not this one.
    front: dict[str, np.ndarray] = {}
    acc = np.zeros((h, w), np.float32)
    for p in reversed(parts):
        if p["id"] in imgs and p.get("defaultVisible", True):
            front[p["id"]] = acc.copy()
            acc = 1 - (1 - acc) * (1 - imgs[p["id"]][..., 3].astype(np.float32) / 255.0)
        elif p["id"] not in imgs and p.get("defaultVisible", True) and not p.get("addon") and p["id"] in vis:
            acc = np.maximum(acc, vis[p["id"]].astype(np.float32))

    report: list[dict] = []
    out_imgs: dict[str, np.ndarray] = {}
    cores: dict[str, np.ndarray] = {}
    for p in parts:
        k = p["id"]
        if k not in imgs or (ids and k not in ids):
            continue
        img = imgs[k].copy()
        a = img[..., 3]
        solid = a > 0
        exposed = solid & (front[k] < 0.5) if k in front else np.zeros((h, w), bool)
        f = img[..., :3].astype(np.float32)
        info: dict = {"id": k}

        # Inside the part's own visible mask (eroded) the pixel belongs to the part even when it is as
        # light as the background (white frills, highlights): never treat it as background there.
        # Only for light parts (white blouse, frills, apron): in dark parts such as the hair a
        # background-coloured pixel inside the drawn mask is a gap between locks, not the part.
        core = cv2.erode(vis[k].astype(np.uint8), _kernel(2)).astype(bool) if k in vis else np.zeros((h, w), bool)
        if core.any() and float(np.median(f[core].mean(axis=1))) < 170:
            core[:] = False
        info["lightPart"] = bool(core.any())

        # 1. background-coloured slivers
        part_bg = np.abs(f - B).max(axis=2) < bg_tol
        cand = solid & exposed & part_bg & base_bg & ~core & ("sliver" not in skip)
        outside = _dilate(~solid, 1)
        n, lab = cv2.connectedComponents(cand.astype(np.uint8), connectivity=8)
        touching = np.unique(lab[cand & outside])
        sliver = np.isin(lab, touching[touching > 0]) & cand
        img[sliver] = 0
        info["bgSliverPx"] = int(sliver.sum())

        # 2. defringe the rim against the background (only where base.png shows the background)
        solid = img[..., 3] > 0
        own = solid & exposed & ~core
        bgzone = ~solid & _dilate(base_bg, 1) & ~core
        img, nfix = decontaminate_edges(img, own, bgzone, model.fill_color, width=2) if "defringe" not in skip else (img, 0)
        info["defringedPx"] = nfix

        # 3. generated pixels exposed at rest that disagree with the drawing
        # Not for the face parts restored from their super-resolved generated images (restore gates them):
        # stamping base.png into head_base where bang strands part burned the bangs' painted shadows
        # into the forehead (p0-agy-review #2).
        gated_roles = ("head_base", "eyelid_upper", "eye_white", "iris", "hair_front", "hair_side",
                       "arm_upper", "arm_lower", "hand")
        if k in vis and p["role"] not in ("variant", "fx") + gated_roles and "rest" not in skip:
            solid = img[..., 3] > 0
            # only next to the part's own region: exposure far from it means a hole in a front layer, and
            # stamping base.png there burned the face line art into hair_back_C (p0-agy-review #3)
            ex = solid & exposed & ~_dilate(vis[k], 1) & _dilate(vis[k], 6) & ~base_bg
            # what this pixel contributes at rest vs what base.png shows
            d = np.abs(img[..., :3].astype(np.float32) - base_rgb).max(axis=2)
            bad = ex & (d > mismatch) & (img[..., 3] > 128)
            img[bad, :3] = base[bad, :3]
            info["restExposedFixedPx"] = int(bad.sum())

        # 4. head_base skin under the face features
        if p["role"] == "head_base" and "face" not in skip:
            region = np.zeros((h, w), bool)
            for q in parts:
                if q["role"] in FACE_FEATURES and q["id"] in vis:
                    region |= vis[q["id"]]
                if q["id"].startswith("eye_closed_") and q["id"] in imgs:
                    region |= imgs[q["id"]][..., 3] > 0
            region = _dilate(region, 4) & (img[..., 3] > 128) & ~exposed
            if region.any():
                ys, xs = np.nonzero(region)
                y0, y1 = max(0, ys.min() - 48), min(h, ys.max() + 49)
                x0, x1 = max(0, xs.min() - 48), min(w, xs.max() + 49)
                sub = img[y0:y1, x0:x1, :3].astype(np.float32)
                r = region[y0:y1, x0:x1].copy()
                hidden = (img[y0:y1, x0:x1, 3] > 128) & ~exposed[y0:y1, x0:x1]
                # Sources: skin only. Lashes, hair-line remnants and shading lines around the eyes
                # would otherwise smear into the patch.
                own = (img[y0:y1, x0:x1, 3] > 200) & ~r
                skin_ref = np.median(sub[own & (sub.min(axis=2) > 150)], axis=0) if (own & (sub.min(axis=2) > 150)).any() else sub[own].mean(axis=0)
                skinlike = np.abs(sub - skin_ref).max(axis=2) < 32
                # Stair-stepped seams and line fragments just outside the feature masks: hidden at
                # rest and not skin-coloured -> repaint them as well.
                near = _dilate(r, 12) & hidden & ~skinlike
                r |= near
                own &= ~near
                src = own & skinlike
                # Normalised convolution, widening until every region pixel has support: a smooth
                # skin field that keeps the local shading gradient.
                fill = np.zeros_like(sub)
                done = np.zeros(r.shape, bool)
                for sigma in (6, 12, 24, 48):
                    num = cv2.GaussianBlur(sub * src[..., None], (0, 0), sigma)
                    den = cv2.GaussianBlur(src.astype(np.float32), (0, 0), sigma)
                    ok = (den > 0.05) & ~done
                    fill[ok] = num[ok] / den[ok][:, None]
                    done |= ok
                fill[~done] = skin_ref
                # feather 2 px into the region edge so the patch has no hard border
                dist = cv2.distanceTransform(r.astype(np.uint8), cv2.DIST_L2, 3)
                t = np.clip(dist / 2.0, 0, 1)[..., None]
                out = sub * (1 - t) + fill * t
                sub[r] = out[r]
                img[y0:y1, x0:x1, :3] = sub.round().clip(0, 255).astype(np.uint8)
                region[y0:y1, x0:x1] = r
            info["faceSkinRepaintedPx"] = int(region.sum())
            # Also seal any tiny enclosed transparent pinholes in head_base (e.g. under eye_smile_L or on ears).
            hb_a = img[..., 3] > 128
            n_ph, lab_ph, st_ph, _ = cv2.connectedComponentsWithStats((~hb_a).astype(np.uint8), connectivity=4)
            pinhole = np.zeros((h, w), bool)
            for i in range(1, n_ph):
                px_, py_, pbw_, pbh_, parea_ = st_ph[i]
                if px_ > 0 and py_ > 0 and px_ + pbw_ < w and py_ + pbh_ < h and parea_ < 100:
                    pinhole |= lab_ph == i
            if pinhole.any():
                ys_p, xs_p = np.nonzero(pinhole)
                y0p, y1p = max(0, ys_p.min() - 12), min(h, ys_p.max() + 13)
                x0p, x1p = max(0, xs_p.min() - 12), min(w, xs_p.max() + 13)
                sub_p = np.ascontiguousarray(img[y0p:y1p, x0p:x1p, :3][..., ::-1])
                hm_p = (pinhole[y0p:y1p, x0p:x1p] | ~hb_a[y0p:y1p, x0p:x1p]).astype(np.uint8) * 255
                painted_p = cv2.inpaint(sub_p, hm_p, 4, cv2.INPAINT_TELEA)[..., ::-1]
                rp = pinhole[y0p:y1p, x0p:x1p]
                img[y0p:y1p, x0p:x1p][rp, :3] = painted_p[rp]
                img[y0p:y1p, x0p:x1p][rp, 3] = 255
            info["headPinholesFilledPx"] = int(pinhole.sum())

        # 6. Upper lids: keep only what the drawing shows (lash line and the lid skin next to it). The
        #    generated skin and bang-tip outlines above it stretch into view while the lid closes;
        #    head_base (repainted in step 4) is the skin behind it.
        if p["role"] == "eyelid_upper" and k in vis and "lidtrim" not in skip:
            keep = _dilate(vis[k], 3)
            # Also drop bright (skin / bang-edge) pixels that sit under the bangs, even partly:
            # restored from base.png they carry the bangs' antialiased edge, which then moves with the
            # lid. Keep the dark lash line and warm double-eyelid crease (lum <= 195).
            lum = img[..., :3].astype(np.float32).mean(axis=2)
            under = (front[k] > 0.02) & (lum > 195)
            cut = (img[..., 3] > 0) & (~keep | under)
            img[cut] = 0
            info["lidTrimmedPx"] = int(cut.sum())

        # 8. Thin stray lines in skin hidden at rest: the skirt hem drawn into the top margin of the legs,
        #    bang strands left on the forehead of head_base. They show once the skirt or the bangs move.
        #    A morphological closing (dark lines) / opening (light lines) with a 9 px disk fills them
        #    with the surrounding skin, so painted shading (the skirt shadow on the thighs) is kept.
        if p["role"] in SKIN_ROLES and k in front and "lines" not in skip:
            hidden = (img[..., 3] > 128) & (front[k] >= 0.5)
            if hidden.any():
                rgb = img[..., :3]
                disk = _kernel(4)
                closed = cv2.morphologyEx(rgb, cv2.MORPH_CLOSE, disk)
                opened = cv2.morphologyEx(rgb, cv2.MORPH_OPEN, disk)
                lum = lambda x: x.astype(np.float32).mean(axis=2)
                dark = (lum(closed) - lum(rgb)) > 25
                light = (lum(rgb) - lum(opened)) > 25
                # only inside the part (the outline of the limb itself must stay)
                inner = cv2.erode((img[..., 3] > 128).astype(np.uint8), _kernel(5)).astype(bool)
                fix_d = hidden & inner & dark
                fix_l = hidden & inner & light & ~fix_d
                img[fix_d, :3] = closed[fix_d]
                img[fix_l, :3] = opened[fix_l]
                info["hiddenLinesPx"] = int(fix_d.sum() + fix_l.sum())

        # 9. Expression variants and the open mouth (diff cuts of whole-face generations): no hair-blue
        #    pixels or crumbs; holes inside the wide-open eye filled from the eye around them; skin that
        #    matches head_base under the open mouth removed (it would show as a pale patch on the chin).
        if (p["role"] == "variant" or p["role"] == "mouth_inner") and "variants" not in skip:
            rgb = img[..., :3].astype(np.int16)
            hairb = (rgb[..., 2] > rgb[..., 0] + 25) & (rgb[..., 2] > 90)
            img[hairb] = 0
            if p["role"] == "mouth_inner" and "head_base" in imgs:
                hb = imgs["head_base"][..., :3].astype(np.int16)
                same = (np.abs(rgb - hb).max(axis=2) < 30) & (imgs["head_base"][..., 3] > 128)
                img[same] = 0
            if p["id"].startswith("eye_wide_"):
                # Wide-open eyes are diff-cut from a whole-face generation where bangs still overlap the
                # upper eye (p0r2-agy-review #5): strip cool bang-outline spikes adjacent to hair blue,
                # keep only the main eye component (drops floating skin flecks), and bridge the narrow
                # V-notches where bangs crossed the upper eyelid / lashes / iris top.
                grp = p.get("extract", {}).get("extractGroup")
                raw_path = model.raw_dir / f"{grp}.png" if grp else None
                raw_rgba = read_rgba(raw_path) if (raw_path and raw_path.is_file()) else None
                if raw_rgba is not None:
                    raw_rgb = raw_rgba[..., :3].astype(np.int16)
                    raw_hb = (raw_rgb[..., 2] > raw_rgb[..., 0] + 25) & (raw_rgb[..., 2] > 90)
                else:
                    raw_hb = hairb
                raw_hz = _dilate(raw_hb, 3)
                ys0, xs0 = np.nonzero(img[..., 3] > 0)
                if len(ys0):
                    cy_eye = int(np.median(ys0))
                    yy = np.arange(h)[:, None]
                    # Drop bang-outline fringe (cool/desaturated pixels right next to hair blue) above midline
                    bang_fringe = _dilate(raw_hb, 2) & (rgb[..., 0] <= rgb[..., 2] + 18) & (yy < cy_eye)
                    img[bang_fringe] = 0
                a = img[..., 3] > 0
                n_c, lab_c, st_c, _ = cv2.connectedComponentsWithStats(a.astype(np.uint8), connectivity=8)
                if n_c > 1:
                    main_id = 1 + int(np.argmax(st_c[1:, cv2.CC_STAT_AREA]))
                    img[lab_c != main_id] = 0
                a = img[..., 3] > 128
                if a.any():
                    ys, xs = np.nonzero(a)
                    y0, y1 = max(0, ys.min() - 4), min(h, ys.max() + 5)
                    x0, x1 = max(0, xs.min() - 4), min(w, xs.max() + 5)
                    sa = a[y0:y1, x0:x1]
                    sh, sw = sa.shape
                    # Remove thin vertical bang-outline spurs (width <= 9) protruding above the eyelid arch
                    h_open = cv2.morphologyEx(sa.astype(np.uint8), cv2.MORPH_OPEN, np.ones((1, 10), np.uint8)) > 0
                    hz_sub = _dilate(raw_hz[y0:y1, x0:x1], 2)
                    spur = sa & ~h_open & hz_sub & (np.arange(sh)[:, None] < int(sh * 0.40))
                    img[y0:y1, x0:x1][spur] = 0
                    sa = img[y0:y1, x0:x1, 3] > 128
                    allow_name = p.get("extract", {}).get("allowRoi")
                    if allow_name:
                        from .canvas import rect_mask
                        allow_sub = rect_mask(model.roi_rect(allow_name, (w, h)), (w, h))[y0:y1, x0:x1]
                    else:
                        allow_sub = np.ones_like(sa)
                    # 1) Enclosed holes (typically sclera pixels where face_eye_wide matched base.png so diff==0):
                    #    copy real non-hair pixels straight from raw face_eye_wide.png instead of horizontally
                    #    interpolating across the sclera (which smeared dark lash/iris gray streaks across white sclera,
                    #    5-0-agy-review §1 #3).
                    n_h, lab_h, st_h, _ = cv2.connectedComponentsWithStats((~sa).astype(np.uint8), connectivity=4)
                    hole = np.zeros_like(sa)
                    for i in range(1, n_h):
                        hx, hy, hbw, hbh, harea = st_h[i]
                        if hx > 0 and hy > 0 and hx + hbw < sw and hy + hbh < sh and harea < 4000:
                            hole |= lab_h == i
                    hole &= allow_sub
                    filled_hole_px = 0
                    if hole.any():
                        if raw_rgba is not None:
                            raw_sub = raw_rgba[y0:y1, x0:x1]
                            raw_ok = hole & ~raw_hb[y0:y1, x0:x1] & (raw_sub[..., 3] > 128)
                            img[y0:y1, x0:x1][raw_ok, :3] = raw_sub[raw_ok, :3]
                            img[y0:y1, x0:x1][raw_ok, 3] = 255
                            filled_hole_px += int(raw_ok.sum())
                            hole_rem = hole & ~raw_ok
                        else:
                            hole_rem = hole
                        if hole_rem.any():
                            sa_now = img[y0:y1, x0:x1, 3] > 128
                            telea_h = cv2.inpaint(np.ascontiguousarray(img[y0:y1, x0:x1, :3][..., ::-1]),
                                                  (hole_rem | ~sa_now).astype(np.uint8) * 255, 5, cv2.INPAINT_TELEA)[..., ::-1]
                            img[y0:y1, x0:x1][hole_rem, :3] = telea_h[hole_rem]
                            img[y0:y1, x0:x1][hole_rem, 3] = 255
                            filled_hole_px += int(hole_rem.sum())
                    sa = img[y0:y1, x0:x1, 3] > 128
                    # 2) Bridge narrow V-notches in the upper eye where bang strands overlapped.
                    #    Stay strictly inside allowRoi (G1-6) and within the lash/lid band (avoid bridging
                    #    the forehead gap above the upper crease, 5-0-agy-review §1 #3).
                    closed_h = cv2.morphologyEx(sa.astype(np.uint8), cv2.MORPH_CLOSE,
                                                cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (33, 9))).astype(bool)
                    yy_sub = np.arange(sh)[:, None]
                    upper = (yy_sub >= int(sh * 0.14)) & (yy_sub < int(sh * 0.52))
                    notch = closed_h & ~sa & upper & _dilate(raw_hz[y0:y1, x0:x1], 4) & allow_sub
                    if notch.any():
                        sub_rgb = img[y0:y1, x0:x1, :3].astype(np.float32)
                        telea = cv2.inpaint(np.ascontiguousarray(img[y0:y1, x0:x1, :3][..., ::-1]),
                                            (notch | ~sa).astype(np.uint8) * 255, 5, cv2.INPAINT_TELEA)[..., ::-1].astype(np.float32)
                        filled = sub_rgb.copy()
                        for r in range(sh):
                            cols = np.nonzero(notch[r])[0]
                            if not len(cols):
                                continue
                            breaks = np.where(np.diff(cols) > 1)[0] + 1
                            for run in np.split(cols, breaks):
                                c0, c1 = int(run[0]), int(run[-1])
                                l_idx = c0 - 1
                                while l_idx >= 0 and not sa[r, l_idx]:
                                    l_idx -= 1
                                r_idx = c1 + 1
                                while r_idx < sw and not sa[r, r_idx]:
                                    r_idx += 1
                                if l_idx >= 0 and r_idx < sw and (r_idx - l_idx) <= 40:
                                    lc = sub_rgb[r, max(0, l_idx - 1):l_idx + 1][sa[r, max(0, l_idx - 1):l_idx + 1]].mean(axis=0)
                                    rc = sub_rgb[r, r_idx:min(sw, r_idx + 2)][sa[r, r_idx:min(sw, r_idx + 2)]].mean(axis=0)
                                    ts = np.linspace(0.0, 1.0, len(run) + 2)[1:-1, None]
                                    filled[r, run] = 0.85 * (lc * (1.0 - ts) + rc * ts) + 0.15 * telea[r, run]
                                else:
                                    filled[r, run] = telea[r, run]
                        blurred = cv2.GaussianBlur(filled, (0, 0), 0.7)
                        img[y0:y1, x0:x1][notch, :3] = blurred[notch].round().clip(0, 255).astype(np.uint8)
                        img[y0:y1, x0:x1][notch, 3] = 255
                    info["variantHolesFilledPx"] = int(notch.sum()) + filled_hole_px
            else:
                a = img[..., 3] > 0
                n_c, lab_c, st_c, _ = cv2.connectedComponentsWithStats(a.astype(np.uint8), connectivity=8)
                small = np.zeros(n_c, bool)
                small[1:] = st_c[1:, cv2.CC_STAT_AREA] < 30
                img[small[lab_c]] = 0
                if p["role"] == "mouth_inner":
                    a = img[..., 3] > 128
                    n_h, lab_h, st_h, _ = cv2.connectedComponentsWithStats((~a).astype(np.uint8), connectivity=4)
                    hole = np.zeros((h, w), bool)
                    for i in range(1, n_h):
                        x, y, bw, bh, area = st_h[i]
                        if x > 0 and y > 0 and x + bw < w and y + bh < h and area < 4000:
                            hole |= lab_h == i
                    if hole.any():
                        ys, xs = np.nonzero(hole)
                        y0, y1, x0, x1 = max(0, ys.min() - 12), ys.max() + 13, max(0, xs.min() - 12), xs.max() + 13
                        sub = np.ascontiguousarray(img[y0:y1, x0:x1, :3][..., ::-1])
                        hm = (hole[y0:y1, x0:x1] | (img[y0:y1, x0:x1, 3] < 128)).astype(np.uint8) * 255
                        painted = cv2.inpaint(sub, hm, 4, cv2.INPAINT_TELEA)[..., ::-1]
                        r = hole[y0:y1, x0:x1]
                        img[y0:y1, x0:x1][r, :3] = painted[r]
                        img[y0:y1, x0:x1][r, 3] = 255
                    info["variantHolesFilledPx"] = int(hole.sum())
            info["variantCleanedPx"] = int(hairb.sum())

        # 9b. Brows: bridge narrow bang-crossing breaks, pinched waists, and small internal holes into one
        #     continuous stroke so browGhost (0.35 over bangs) reads cleanly (5-0-agy-review §4 P1 #3).
        if p["role"] == "brow" and "variants" not in skip:
            sa = img[..., 3] > 128
            col_cnt = sa.sum(axis=0)
            xs_occ = np.nonzero(col_cnt > 0)[0]
            bridged_px = 0
            if len(xs_occ) >= 5:
                x_min, x_max = int(xs_occ[0]), int(xs_occ[-1])
                top_y = np.full(w, -1.0, np.float32)
                bot_y = np.full(w, -1.0, np.float32)
                for x in xs_occ:
                    ys_col = np.nonzero(sa[:, x])[0]
                    top_y[x] = float(ys_col[0])
                    bot_y[x] = float(ys_col[-1])
                    if len(ys_col) < (ys_col[-1] - ys_col[0] + 1) and (ys_col[-1] - ys_col[0]) <= 12:
                        col_rgb = np.median(img[ys_col, x, :3], axis=0).round().astype(np.uint8)
                        for y_fill in range(int(ys_col[0]), int(ys_col[-1]) + 1):
                            if not sa[y_fill, x]:
                                img[y_fill, x, :3] = col_rgb
                                img[y_fill, x, 3] = 255
                                sa[y_fill, x] = True
                                bridged_px += 1
                # Treat internal pinched columns (< 3 px tall, where a bang strand clipped almost the whole brow)
                # between two thick (>= 3 px) brow segments as gaps to smoothly bridge.
                thick = col_cnt >= 3
                xs_th = np.nonzero(thick)[0]
                if len(xs_th) >= 4:
                    tx0, tx1 = int(xs_th[0]), int(xs_th[-1])
                    x = tx0
                    while x <= tx1:
                        if thick[x]:
                            x += 1
                            continue
                        g0 = x
                        while x <= tx1 and not thick[x]:
                            x += 1
                        g1 = x - 1
                        if g0 > tx0 and g1 < tx1 and (g1 - g0 + 1) <= 24:
                            l_cols = [c for c in range(max(tx0, g0 - 3), g0) if thick[c]]
                            r_cols = [c for c in range(g1 + 1, min(tx1 + 1, g1 + 4)) if thick[c]]
                            if l_cols and r_cols:
                                lc = np.median(np.vstack([img[sa[:, c], c, :3] for c in l_cols]), axis=0).astype(np.float32)
                                rc = np.median(np.vstack([img[sa[:, c], c, :3] for c in r_cols]), axis=0).astype(np.float32)
                                l_x, r_x = g0 - 1, g1 + 1
                                lt, lb = float(top_y[l_x]), float(bot_y[l_x])
                                rt, rb = float(top_y[r_x]), float(bot_y[r_x])
                                for gx in range(g0, g1 + 1):
                                    t = (gx - l_x) / float(r_x - l_x)
                                    ty = lt * (1.0 - t) + rt * t
                                    by = lb * (1.0 - t) + rb * t
                                    col_c = (lc * (1.0 - t) + rc * t).round().clip(0, 255).astype(np.uint8)
                                    for gy in range(max(0, int(np.floor(ty))), min(h, int(np.ceil(by + 1.0)))):
                                        cov = min(gy + 1.0, by + 1.0) - max(float(gy), ty)
                                        if cov > 0.05 and not sa[gy, gx]:
                                            img[gy, gx, :3] = col_c
                                            img[gy, gx, 3] = int(round(min(1.0, cov) * 255))
                                            bridged_px += 1
            info["browBridgedPx"] = bridged_px

        out_imgs[k] = img
        cores[k] = core
        report.append(info)

    # 5. Where base.png shows the plain background, nothing may show at rest. Removing a sliver in a
    #    front part uncovers generated pixels of the parts behind it (skirt_back under the frill gaps,
    #    hair layers between locks): walk from the front to the back and clear those too.
    pure_bg = np.abs(base_rgb - B).max(axis=2) < 5
    acc = np.zeros((h, w), np.float32)
    by_id = {r["id"]: r for r in report}
    for p in reversed(parts):
        k = p["id"]
        cur = out_imgs.get(k, imgs.get(k))
        if cur is None:
            if p.get("defaultVisible", True) and not p.get("addon") and k in vis:
                acc = np.maximum(acc, vis[k].astype(np.float32))
            continue
        if not p.get("defaultVisible", True):
            continue
        if k in out_imgs and "bgexposed" not in skip:
            clear = (cur[..., 3] > 0) & (acc < 0.5) & pure_bg & ~cores[k]
            if clear.any():
                cur = cur.copy()
                cur[clear] = 0
                out_imgs[k] = cur
            by_id[k]["bgExposedClearedPx"] = int(clear.sum())
        acc = 1 - (1 - acc) * (1 - cur[..., 3].astype(np.float32) / 255.0)

    # 7. Unmix exposed outer rims against what lies under them at rest. restore keeps base.png's
    #    antialiased edge pixels, so a lock's edge over the eyelid carries the eyelid's colour; once the
    #    eyelid (or the lock) moves, that colour is left behind as a light or dark fringe. With U the
    #    rest composite of everything below, each rim pixel P = a*F + (1-a)*U is split into coverage a
    #    (stored as alpha) and the part's own colour F. The rest pose is unchanged by construction.
    if "unmix" not in skip:
        under = np.zeros((h, w, 3), np.float32)
        under[:] = B
        under_a = np.zeros((h, w), np.float32)    # coverage by parts (edges over the background: restore did those)
        for p in parts:
            k = p["id"]
            cur = out_imgs.get(k, imgs.get(k))
            if cur is None or not p.get("defaultVisible", True):
                continue
            if k in out_imgs and k in front:
                cur, n = _unmix_rim(cur, under, (front[k] < 0.5) & (under_a > 0.9), bg=B)
                out_imgs[k] = cur
                by_id[k]["unmixedRimPx"] = n
            a = cur[..., 3:4].astype(np.float32) / 255.0
            clip = p.get("clipTo")
            if clip and clip in imgs:
                a = a * (out_imgs.get(clip, imgs[clip])[..., 3:4].astype(np.float32) / 255.0)
            under = cur[..., :3].astype(np.float32) * a + under * (1 - a)
            under_a = a[..., 0] + under_a * (1 - a[..., 0])

    for k, img in out_imgs.items():
        changed = int((img != imgs[k]).any(axis=2).sum())
        by_id[k]["changedPx"] = changed
        if changed and not dry_run:
            bdir.mkdir(parents=True, exist_ok=True)
            if not (bdir / f"{k}.png").is_file():
                shutil.copy2(pdir / f"{k}.png", bdir / f"{k}.png")
            write_png(pdir / f"{k}.png", img)
    return report


def _unmix_rim(img: np.ndarray, under: np.ndarray, exposed: np.ndarray, width: int = 2,
               bg: np.ndarray | None = None) -> tuple[np.ndarray, int]:
    a0 = img[..., 3].astype(np.float32) / 255.0
    solid = a0 > 0
    rim = solid & exposed & _dilate(~solid, width) & (a0 > 0.5)
    if not rim.any():
        return img, 0
    ys, xs = np.nonzero(rim)
    y0, y1 = max(0, ys.min() - 8), ys.max() + 9
    x0, x1 = max(0, xs.min() - 8), xs.max() + 9
    f = img[y0:y1, x0:x1, :3].astype(np.float32)
    U = under[y0:y1, x0:x1]
    s = solid[y0:y1, x0:x1]
    r = rim[y0:y1, x0:x1]
    # F: nearby part colour farthest from what is underneath (the line art / body colour), as in
    # stage3.decontaminate_edges.
    dist = np.sqrt(((f - U) ** 2).sum(axis=2))
    wgt = np.where(s, (dist / 255.0) ** 4, 0).astype(np.float32)
    F = cv2.blur(f * wgt[..., None], (7, 7)) / np.maximum(cv2.blur(wgt, (7, 7)), 1e-6)[..., None]
    FU, PU = F - U, f - U
    den = (FU * FU).sum(axis=2)
    a = np.clip((PU * FU).sum(axis=2) / np.maximum(den, 1e-3), 0, 1)
    off = np.sqrt(((PU - a[..., None] * FU) ** 2).sum(axis=2))
    al = a0[y0:y1, x0:x1]
    with np.errstate(divide="ignore", invalid="ignore"):
        col = U + PU / np.maximum(a[..., None], 1e-3)
    ok = r & (den > 30 * 30) & (off < 18) & (a > 0.08) & (a < 0.95) & (col >= 0).all(axis=2) & (col <= 255).all(axis=2)
    if bg is not None:
        # white fabric: a semi-transparent background-coloured edge would read as halo (G1-3); and a
        # white edge left over a moved underlay is barely visible anyway.
        ok &= np.abs(col - bg).max(axis=2) >= 16
    # Rim pixels that are almost pure underlay colour (a <= 0.08) are left alone: dropping them
    # changes the rest pose by up to 8 % of the contrast and pushed G1-2 from 471 to 760 px.
    out = img.copy()
    sub = out[y0:y1, x0:x1]
    sub[ok, :3] = col[ok].round().astype(np.uint8)
    sub[ok, 3] = (al[ok] * a[ok] * 255).round().astype(np.uint8)
    return out, int(ok.sum())


def restore_backup(model: Model, ids: list[str] | None = None) -> list[str]:
    bdir = model.raw_dir / "polish-backup"
    done = []
    for f in sorted(bdir.glob("*.png")) if bdir.is_dir() else []:
        if ids and f.stem not in ids:
            continue
        shutil.copy2(f, model.root / "parts" / f.name)
        done.append(f.stem)
    return done
