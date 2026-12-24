"""Stage 3: seam colour matching, splitting extract groups into parts, and the G1 checks.

    harmonize  colour-match the generated (hidden) pixels to base.png at the seam (used by restore)
    finalize   restored target -> parts/<id>.png (groups are split per their `split` rule)
    qc         G1-1..6 checks -> qc/report.md, qc/rework.json, qc/contact-sheet.png
"""
from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np

from . import masks as masks_mod
from .canvas import read_mask, read_rgba, rect_mask, write_png
from .spec import Model, SpecError

# --------------------------------------------------------------------------- seam colour matching


def harmonize(part: np.ndarray, base: np.ndarray, visible: np.ndarray, sigma: float = 12.0,
              falloff_px: float = 30.0) -> tuple[np.ndarray, dict]:
    """Match the generated region's colours to base.png.

    1. Global: a per-channel gain/offset fitted on pixels both images share (visible region where the
       generated part is opaque) is applied to the generated region.
    2. Local: the remaining difference along the seam is spread a short distance into the generated
       region (normalised Gaussian), fading out with the distance from the seam.
    `part` is the aligned part before the visible pixels are overwritten.
    """
    out = part.copy()
    present = part[..., 3] > 8
    gen = present & ~visible
    shared = visible & (part[..., 3] > 128)
    info = {"genPx": int(gen.sum()), "sharedPx": int(shared.sum())}
    if gen.sum() < 50 or shared.sum() < 200:
        info["skipped"] = True
        return out, info
    src = part[..., :3].astype(np.float32)
    dst = base[..., :3].astype(np.float32)
    gains, offsets = [], []
    for c in range(3):
        s, d = src[..., c][shared], dst[..., c][shared]
        keep = np.ones(len(s), bool)
        for _ in range(2):  # fit, drop outliers (line art misregistration), refit
            a, b = np.polyfit(s[keep], d[keep], 1) if keep.sum() > 10 else (1.0, 0.0)
            res = d - (a * s + b)
            keep = np.abs(res) < 3 * max(res[keep].std(), 1.0)
        a = float(np.clip(a, 0.7, 1.3))
        b = float(np.median(d[keep] - a * s[keep]))
        gains.append(a)
        offsets.append(b)
    corrected = src * np.array(gains) + np.array(offsets)

    # Seam band: visible pixels within 4 px of the generated region.
    near_gen = cv2.dilate(gen.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
    band = near_gen & shared
    before = _seam_step(src, dst, gen, visible)
    if band.sum() > 20:
        resid_all = dst - corrected
        # Line art that does not line up exactly across the seam gives huge residuals: leave those out.
        ok = band & (np.abs(resid_all).max(axis=2) < 40)
        resid = np.where(ok[..., None], resid_all, 0).astype(np.float32)
        w = ok.astype(np.float32)
        num = cv2.GaussianBlur(resid, (0, 0), sigma)
        den = cv2.GaussianBlur(w, (0, 0), sigma)[..., None]
        field = num / np.maximum(den, 1e-3)
        dist = cv2.distanceTransform((~visible).astype(np.uint8), cv2.DIST_L2, 5)
        fade = np.exp(-dist / falloff_px)[..., None]
        corrected = corrected + np.clip(field, -30, 30) * fade * (den > 1e-3)
    out[gen, :3] = np.clip(corrected[gen], 0, 255).round().astype(np.uint8)
    info.update(gain=[round(g, 3) for g in gains], offset=[round(o, 1) for o in offsets],
                seamStepBefore=round(before, 2), seamStepAfter=round(_seam_step(out[..., :3].astype(np.float32), dst, gen, visible), 2))
    return out, info


def _seam_step(img: np.ndarray, base: np.ndarray, gen: np.ndarray, visible: np.ndarray, band_px: int = 6) -> float:
    """Colour step across the seam: per-channel median of the generated band next to the visible
    region vs. the median of base.png's visible band next to the generated region. Medians keep
    line art crossing the seam from dominating."""
    k = np.ones((2 * band_px + 1, 2 * band_px + 1), np.uint8)
    gband = gen & cv2.dilate(visible.astype(np.uint8), k).astype(bool)
    vband = visible & cv2.dilate(gen.astype(np.uint8), k).astype(bool)
    if gband.sum() < 10 or vband.sum() < 10:
        return 0.0
    return float(np.abs(np.median(img[gband], axis=0) - np.median(base[vband], axis=0)).mean())


def decontaminate_edges(img: np.ndarray, visible: np.ndarray, background: np.ndarray,
                        bg_color: tuple[int, int, int], width: int = 3) -> tuple[np.ndarray, int]:
    """Silhouette pixels restored from base.png carry the background colour in their antialiasing.
    Where the part's visible region borders the plain background, estimate each edge pixel's
    coverage a from P = a*F + (1-a)*B (F: nearby interior colour, B: background colour) and store
    a as alpha with the background removed from the colour."""
    k = np.ones((2 * width + 1, 2 * width + 1), np.uint8)
    edge = visible & cv2.dilate(background.astype(np.uint8), k).astype(bool)
    if not edge.any():
        return img, 0
    f = img[..., :3].astype(np.float32)
    B = np.array(bg_color, np.float32)
    # F: the nearby colour farthest from the background (usually the outline), found by weighting
    # visible neighbours with their distance from the background to the 4th power.
    dist_bg = np.sqrt(((f - B) ** 2).sum(axis=2))
    wgt = np.where(visible, (dist_bg / 255.0) ** 4, 0).astype(np.float32)
    F = cv2.blur(f * wgt[..., None], (7, 7)) / np.maximum(cv2.blur(wgt, (7, 7)), 1e-6)[..., None]
    FB = F - B
    PB = f - B
    den = (FB * FB).sum(axis=2)
    a = np.clip((PB * FB).sum(axis=2) / np.maximum(den, 1e-3), 0, 1)
    # Only pixels that really are a mix of F and the background (close to the segment B..F).
    off_line = np.sqrt(((PB - a[..., None] * FB) ** 2).sum(axis=2))
    usable = edge & (den > 20 * 20) & (off_line < 20)
    out = img.copy()
    alpha = out[..., 3].astype(np.float32) / 255.0
    new_a = np.minimum(alpha, a)
    # Colour from the same coverage that is stored, so compositing over the background gives the
    # original pixel back: new_a * col + (1 - new_a) * B == P.
    with np.errstate(divide="ignore", invalid="ignore"):
        col = B + PB / np.maximum(new_a[..., None], 1e-3)
    exact = (col >= 0).all(axis=2) & (col <= 255).all(axis=2)
    sel = usable & (new_a < 0.98) & exact
    faint = usable & (new_a < 0.06)               # practically background: drop
    out[sel, :3] = col[sel].round().astype(np.uint8)
    out[sel, 3] = (new_a[sel] * 255).round().astype(np.uint8)
    out[faint] = 0
    return out, int(sel.sum() + faint.sum())


# --------------------------------------------------------------------------- splitting


def _nearest_member(region: np.ndarray, seeds: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """Partition `region` by the nearest member seed (members' visible masks)."""
    names = [n for n, m in seeds.items() if m.any()]
    if not names:
        raise SpecError("no member has a visible mask to split by")
    lab = np.zeros(region.shape, np.int32)
    for i, n in enumerate(names, 1):
        lab[seeds[n]] = i
    seed_any = lab > 0
    _, near = cv2.distanceTransformWithLabels((~seed_any).astype(np.uint8), cv2.DIST_L2, 5,
                                              labelType=cv2.DIST_LABEL_PIXEL)
    owner = lab[np.nonzero(seed_any)]
    full = owner[near - 1]
    return {n: region & (full == i) for i, n in enumerate(names, 1)} | {n: np.zeros_like(region) for n in seeds if n not in names}


def _seg_dist(xs, ys, a, b):
    ax, ay = a
    bx, by = b
    vx, vy = bx - ax, by - ay
    t = np.clip(((xs - ax) * vx + (ys - ay) * vy) / float(vx * vx + vy * vy), 0, 1)
    return np.hypot(xs - (ax + t * vx), ys - (ay + t * vy))


def _skin(rgb: np.ndarray) -> np.ndarray:
    hsv = cv2.cvtColor(np.ascontiguousarray(rgb), cv2.COLOR_RGB2HSV)
    h, s, v = hsv[..., 0], hsv[..., 1], hsv[..., 2]
    return ((h < 25) | (h > 165)) & (s > 15) & (s < 150) & (v > 120)


def split(model: Model, name: str, img: np.ndarray) -> dict[str, np.ndarray]:
    """Member alpha masks (bool) for a group image, before margins."""
    t = model.target(name)
    g = model.groups[name]
    rule = g.get("split", "mask")
    region = img[..., 3] > 0
    h, w = region.shape
    vis = {m: (read_mask(model.visible_mask_path(m)) if model.visible_mask_path(m).is_file() else np.zeros((h, w), bool))
           for m in t.members}
    A = model.spec.get("anchorPoints", {})
    if t.method == "generate_variant":
        return _split_variant(model, name, img, rule, g.get("cut"))
    if rule == "joint":
        side = "L" if t.members[0].endswith("_L") or "_L_" in t.members[0] else "R"
        sh, el, wr = A[f"shoulder_{side}"], A[f"elbow_{side}"], A[f"wrist_{side}"]
        tip = (wr[0] + (wr[0] - el[0]), wr[1] + (wr[1] - el[1]))
        ys, xs = np.nonzero(region)
        d = np.stack([_seg_dist(xs, ys, sh, el), _seg_dist(xs, ys, el, wr), _seg_dist(xs, ys, wr, tip)])
        which = d.argmin(axis=0)
        out = {}
        for i, m in enumerate(t.members):  # members are ordered upper, lower, hand
            mm = np.zeros((h, w), bool)
            mm[ys[which == i], xs[which == i]] = True
            out[m] = mm
        return out
    if rule == "left_right":
        cx = A.get("head_center", [w // 2])[0]
        xx = np.arange(w)[None, :]
        left = [m for m in t.members if m.endswith("_L")]
        right = [m for m in t.members if m.endswith("_R")]
        return {left[0]: region & (xx < cx), right[0]: region & (xx >= cx)}
    if rule == "hue+mask":
        near = _nearest_member(region, vis)
        skin = _skin(img[..., :3])
        neck, torso = t.members[0], t.members[1]  # torso_neck: ["neck", "torso"]
        hidden = region & ~(vis[neck] | vis[torso])
        out = {neck: (region & vis[neck]) | (hidden & skin & near[neck]),
               torso: (region & vis[torso]) | (hidden & ~(skin & near[neck]))}
        split_mask = model.masks_dir / "split" / f"{name}.png"
        if split_mask.is_file():  # white = neck side of the collar line
            sm = read_mask(split_mask)
            out[neck] = (out[neck] | (hidden & sm)) & ~(hidden & ~sm)
            out[torso] = region & ~out[neck]
        return out
    # "mask": a drawn split mask per member (spec/masks/split/<name>/<member>.png) or the nearest visible member.
    custom = model.masks_dir / "split" / name
    if custom.is_dir():
        seeds = {m: read_mask(custom / f"{m}.png") if (custom / f"{m}.png").is_file() else vis[m] for m in t.members}
    else:
        seeds = vis
    return _nearest_member(region, seeds)


def _split_variant(model: Model, name: str, img: np.ndarray, rule: str, cut: str | None) -> dict[str, np.ndarray]:
    t = model.target(name)
    h, w = img.shape[:2]
    diff_path = model.raw_dir / f"{name}.diff.png"
    diff = read_mask(diff_path) if diff_path.is_file() else np.zeros((h, w), bool)
    hsv = cv2.cvtColor(np.ascontiguousarray(img[..., :3]), cv2.COLOR_RGB2HSV)
    out = {}
    for m in t.members:
        allow = model.parts[m]["extract"].get("allowRoi")
        roi = rect_mask(model.roi_rect(allow, (w, h)), (w, h)) if allow else np.ones((h, w), bool)
        if model.parts[m]["role"] == "reference":
            out[m] = (img[..., 3] > 0) & roi
            continue
        sel = diff & roi
        if model.parts[m]["role"] == "brow":
            # Diff misses the brow's own interior where it was already visible on bare forehead skin
            # in base.png (leaving a hollow band between thin edges once head_base is clean skin,
            # p0r2-agy-review #1). Keep dark brow pixels in the generated image near the diff stroke,
            # excluding bright hair blue (V > 95) and bright skin.
            hairish_b = (hsv[..., 0] >= 88) & (hsv[..., 0] <= 125) & (hsv[..., 1] > 60) & (hsv[..., 2] > 95)
            bright_skin = _skin(img[..., :3]) & (hsv[..., 2] > 155)
            sel &= ~hairish_b & ~bright_skin
            # Drop tiny detached specks before expanding to recover the brow interior.
            n0, cc0, st0, _ = cv2.connectedComponentsWithStats(sel.astype(np.uint8), connectivity=8)
            seed = np.zeros_like(sel)
            if n0 > 1:
                areas0 = st0[1:, cv2.CC_STAT_AREA]
                keep0 = areas0 >= max(15, int(areas0.max() * 0.12))
                for idx in np.nonzero(keep0)[0] + 1:
                    seed |= cc0 == idx
            # Close between the top and bottom diff rims (without dilating outward onto vertical bang
            # outlines) to recover the solid brow interior that matched base.png.
            closed_b = cv2.morphologyEx(seed.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)).astype(bool)
            brow_px = roi & (hsv[..., 2] < 150) & ~hairish_b & ~bright_skin
            sel = seed | (brow_px & closed_b)
        elif model.parts[m]["role"] == "variant":
            # The generator also redraws a few bang strands near the eyes/brows: blue hair is never
            # part of a brow or an eye shape.
            hairish = (hsv[..., 0] >= 88) & (hsv[..., 0] <= 125) & (hsv[..., 1] > 60) & (hsv[..., 2] > 70)
            sel &= ~hairish
        if cut == "lash_only":
            sel &= (hsv[..., 2] < 150) & ~_skin(img[..., :3])
        if model.parts[m]["role"] == "mouth_line":
            cy = model.spec["anchorPoints"].get("mouth_center", [0, h // 2])[1]
            sel &= (hsv[..., 2] < 90) & (np.arange(h)[:, None] >= cy)
        elif model.parts[m]["role"] == "mouth_inner":
            cy = model.spec["anchorPoints"].get("mouth_center", [0, h // 2])[1]
            sel &= ~((hsv[..., 2] < 90) & (np.arange(h)[:, None] >= cy))
        elif m == "hat_peaches":
            sel &= (hsv[..., 1] > 70) & (hsv[..., 2] > 60)
        elif m == "hat_base":
            sel &= ~((hsv[..., 1] > 70) & (hsv[..., 2] > 60))
        sel = cv2.morphologyEx(sel.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
        n, cc, st, _ = cv2.connectedComponentsWithStats(sel, connectivity=8)
        keep = np.zeros(n, bool)
        keep[1:] = st[1:, 4] >= 15        # isolated specks of the difference are noise, not shape
        out[m] = keep[cc]
    return out


def add_margins(model: Model, name: str, region: np.ndarray, parts: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    """Overlap between members of a group: each member reaches marginPx under the members drawn in
    front of it (or around its joint), taking pixels from the group image."""
    A = model.spec.get("anchorPoints", {})
    out = {k: v.copy() for k, v in parts.items()}
    for m, mm in parts.items():
        ex = model.parts[m]["extract"]
        px = int(ex.get("marginPx", 0))
        if px <= 0:
            continue
        grown = cv2.dilate(mm.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * px + 1, 2 * px + 1))).astype(bool) & region
        for u in ex.get("marginUnder", []):
            if u.startswith("joint:"):
                ax, ay = A[u[6:]]
                r = 3 * px + 20
                yy, xx = np.ogrid[:region.shape[0], :region.shape[1]]
                out[m] |= grown & ((xx - ax) ** 2 + (yy - ay) ** 2 <= r * r)
            elif u in parts:
                out[m] |= grown & parts[u]
    return out


def _paint_from(img: np.ndarray, source: np.ndarray, target: np.ndarray, pad: int = 24) -> np.ndarray:
    """Fill `target` pixels by inpainting from `source` pixels only (inside the bounding box)."""
    ys, xs = np.nonzero(target | source)
    y0, y1 = max(ys.min() - pad, 0), min(ys.max() + pad + 1, img.shape[0])
    x0, x1 = max(xs.min() - pad, 0), min(xs.max() + pad + 1, img.shape[1])
    crop = np.ascontiguousarray(img[y0:y1, x0:x1, :3])
    unknown = (~source[y0:y1, x0:x1]).astype(np.uint8) * 255
    painted = cv2.inpaint(crop, unknown, 6, cv2.INPAINT_TELEA)
    out = img.copy()
    tgt = target[y0:y1, x0:x1]
    region = out[y0:y1, x0:x1]
    region[tgt, :3] = painted[tgt]
    region[tgt, 3] = 255
    return out


def _fill_nearest(img: np.ndarray, source: np.ndarray, target: np.ndarray) -> np.ndarray:
    """Fill `target` with the colour of the nearest `source` pixel (then a light blur inside the
    filled area): extends the part's fill colour straight out under the occluder without pulling in
    colours from further away, which inpainting does along long thin bands."""
    _, near = cv2.distanceTransformWithLabels((~source).astype(np.uint8), cv2.DIST_L2, 5,
                                              labelType=cv2.DIST_LABEL_PIXEL)
    ys, xs = np.nonzero(source)
    idx = near[target] - 1
    out = img.copy()
    out[target, :3] = img[ys[idx], xs[idx], :3]
    out[target, 3] = 255
    blurred = cv2.GaussianBlur(out[..., :3], (0, 0), 1.5)
    out[target, :3] = blurred[target]
    return out


def finalize(model: Model, name: str) -> dict:
    """Write parts/<id>.png for a target from its restored (or, for variants, aligned) image."""
    t = model.target(name)
    src = model.raw_dir / (f"{name}.png" if t.method == "generate_variant" else f"{name}.restored.png")
    if not src.is_file():
        raise SpecError(f"{src} not found ({'align' if t.method == 'generate_variant' else 'restore'} first)")
    img = read_rgba(src)
    outdir = model.root / "parts"
    written = {}
    if t.kind == "part":
        write_png(outdir / f"{name}.png", img)
        written[name] = int((img[..., 3] > 0).sum())
        return {"name": name, "parts": written}
    members = split(model, name, img)
    split_only = {k: v.copy() for k, v in members.items()}
    if t.method != "generate_variant":
        members = add_margins(model, name, img[..., 3] > 0, members)
    member_img = {m: img for m in members}
    if model.groups[name].get("split") == "hue+mask":
        # The group image shows the *other* member over the margin (the collar over the neck), so the
        # margin of a colour-split member is painted outward from its own pixels instead (in that
        # member's copy only).
        for m, mm in members.items():
            extra = mm & ~split_only[m]
            if extra.any():
                member_img[m] = _paint_from(img, split_only[m], extra)
    for m, mm in members.items():
        part = member_img[m].copy()
        part[..., 3] = np.where(mm, img[..., 3], 0) if t.method != "generate_variant" else np.where(mm, 255, 0)
        part[~mm] = 0
        write_png(outdir / f"{m}.png", part)
        written[m] = int(mm.sum())
    return {"name": name, "parts": written}


# --------------------------------------------------------------------------- G1 checks


def margin_zone(model: Model, p: dict, vis: dict, imgs: dict, drawable: list[dict]) -> np.ndarray:
    """Pixels where part p must continue under the parts in front of it (its marginUnder list):
    a band of marginPx behind the line where p meets each occluder (or around its joint)."""
    k = p["id"]
    ex = p["extract"]
    px = int(ex.get("marginPx", 0))
    h, w = vis[k].shape
    A = model.spec.get("anchorPoints", {})
    disk = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * px + 1, 2 * px + 1))
    zone = np.zeros((h, w), bool)
    for u in ex.get("marginUnder", []):
        if u.startswith("joint:") and A.get(u[6:]):
            ax, ay = A[u[6:]]
            yy, xx = np.ogrid[:h, :w]
            circle = (xx - ax) ** 2 + (yy - ay) ** 2 <= (3 * px + 20) ** 2
            sib = [q["id"] for q in drawable if q["extract"].get("extractGroup") == ex.get("extractGroup") and q["id"] != k]
            other = np.zeros((h, w), bool)
            for q in sib:
                if q in imgs:
                    other |= imgs[q][..., 3] > 128
            contact = vis[k] & circle & cv2.dilate(other.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
            zone |= cv2.dilate(contact.astype(np.uint8), disk).astype(bool) & other & ~vis[k]
        elif u in vis:
            contact = vis[k] & cv2.dilate(vis[u].astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
            zone |= cv2.dilate(contact.astype(np.uint8), disk).astype(bool) & vis[u] & ~vis[k]
    return zone


def extend_margins(model: Model, ids: list[str] | None = None, min_ratio: float = 0.95) -> list[dict]:
    """Where a finished part does not reach far enough under the parts in front of it (G1-4),
    paint the missing margin outward from the part's own pixels (same method as the neck)."""
    pdir = model.root / "parts"
    drawable = [p for p in model.spec["parts"] if p["role"] != "group"]
    imgs = {p["id"]: read_rgba(pdir / f"{p['id']}.png") for p in drawable if (pdir / f"{p['id']}.png").is_file()}
    vis = {p["id"]: read_mask(model.visible_mask_path(p["id"])) for p in drawable if model.visible_mask_path(p["id"]).is_file()}
    out = []
    for p in drawable:
        k = p["id"]
        if (ids and k not in ids) or k not in imgs or k not in vis or int(p["extract"].get("marginPx", 0)) <= 0:
            continue
        if p["role"] in ("head_base", "eyelid_upper"):
            # head_base is generated with ears, forehead and temples already; stretching its rim
            # dragged the jaw line and neck shadow 24 px outwards (the red band, 2c §3 P0-3).
            # The upper lids are the lash line only (2c §3 P0-1): stretching the lash colour under the
            # bangs paints dark blocks that show between the strands.
            continue
        zone = margin_zone(model, p, vis, imgs, drawable)
        if zone.sum() < 30:
            continue
        have = imgs[k][..., 3] > 128
        ratio = float(have[zone].mean())
        if ratio >= min_ratio:
            continue
        missing = zone & ~have
        # Paint from the part's interior only: its outer rim mixes in whatever was next to it in base.png.
        interior = cv2.erode(have.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
        painted = _fill_nearest(imgs[k], interior if interior.sum() > 200 else have, missing)
        write_png(pdir / f"{k}.png", painted)
        imgs[k] = painted
        out.append({"id": k, "before": round(ratio, 3), "after": round(float((painted[..., 3] > 128)[zone].mean()), 3),
                    "paintedPx": int(missing.sum())})
    return out


def qc(model: Model, interim: str | None = None) -> dict:
    base = model.load_base()
    h, w = base.shape[:2]
    pdir = model.root / "parts"
    parts = model.spec["parts"]
    drawable = [p for p in parts if p["role"] != "group"]
    required = [p for p in drawable if not p.get("optional") and not p.get("addon")]
    have = {p["id"]: pdir / f"{p['id']}.png" for p in drawable if (pdir / f"{p['id']}.png").is_file()}
    imgs = {k: read_rgba(v) for k, v in have.items()}
    rows: list[dict] = []
    rework: list[dict] = []
    vis = {p["id"]: read_mask(model.visible_mask_path(p["id"])) for p in drawable if model.visible_mask_path(p["id"]).is_file()}

    # G1-1 presence and canvas
    missing = [p["id"] for p in required if p["id"] not in have]
    bad_size = [k for k, v in imgs.items() if v.shape[:2] != (h, w)]
    rows.append({"check": "G1-1", "ok": not missing and not bad_size,
                 "detail": f"{len(required) - len(missing)}/{len(required)} required parts present"
                           + (f"; missing: {', '.join(missing)}" if missing else "")
                           + (f"; wrong size: {', '.join(bad_size)}" if bad_size else "")})

    # G1-2 recomposite vs base, compared only where the owning (visible) part exists
    order = sorted([p for p in drawable if p.get("defaultVisible", True) and p.get("zIndex") is not None and p["id"] in imgs],
                   key=lambda p: p["zIndex"])
    comp = np.zeros((h, w, 3), np.float32)
    comp[:] = model.fill_color
    for p in order:
        im = imgs[p["id"]].astype(np.float32)
        a = im[..., 3:4] / 255.0
        clip = p.get("clipTo")
        if clip and clip in imgs:
            a = a * (imgs[clip][..., 3:4].astype(np.float32) / 255.0)
        comp = im[..., :3] * a + comp * (1 - a)
    # Each part's visible region minus its 1 px antialiased rim (internal boundaries included).
    core = np.zeros((h, w), bool)
    for k, m in vis.items():
        if k in imgs:
            core |= cv2.erode(m.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    diff = np.abs(comp - base[..., :3].astype(np.float32)).max(axis=2)[core] if core.any() else np.zeros(1)
    mean_d, max_d, p999 = float(diff.mean()), float(diff.max()), float(np.percentile(diff, 99.9))
    rows.append({"check": "G1-2", "ok": mean_d <= 0.5 and max_d <= 8,
                 "detail": f"mean {mean_d:.2f}/255, max {max_d:.0f}/255 (99.9% {p999:.1f}); {int((diff > 8).sum())} px > 8/255 "
                           f"of {int(core.sum())} px owned by present parts"})

    # G1-3 halo: semi-transparent outer-rim pixels coloured like the background
    bg = np.array(model.fill_color, np.float32)
    halo_bad, halo_all, halo_parts = 0, 0, []
    for k, im in imgs.items():
        a = im[..., 3]
        solid = a > 0
        ring = cv2.dilate(solid.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool) & ~cv2.erode(solid.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
        semi = ring & (a > 0) & (a < 255)
        # Only judge where the part's own nearby colour differs from the background; for white
        # fabric next to the light background a colour test cannot tell fringe from fabric.
        f = im[..., :3].astype(np.float32)
        wgt = np.where(solid, (np.sqrt(((f - bg) ** 2).sum(axis=2)) / 255.0) ** 4, 0).astype(np.float32)
        F = cv2.blur(f * wgt[..., None], (7, 7)) / np.maximum(cv2.blur(wgt, (7, 7)), 1e-6)[..., None]
        judgeable = np.sqrt(((F - bg) ** 2).sum(axis=2)) > 40
        bgish = semi & judgeable & (np.abs(f - bg).max(axis=2) < 12)
        n_ring = int((ring & solid).sum())
        halo_bad += int(bgish.sum())
        halo_all += n_ring
        if n_ring and bgish.sum() / n_ring > 0.001:
            halo_parts.append(f"{k} {bgish.sum() / n_ring:.2%}")
    rows.append({"check": "G1-3", "ok": not halo_parts,
                 "detail": f"halo pixels {halo_bad}/{halo_all} rim px" + (f"; over 0.1%: {', '.join(halo_parts)}" if halo_parts else "")})

    # G1-4 margins in the marginUnder directions
    A = model.spec.get("anchorPoints", {})
    mfail = []
    for p in drawable:
        k = p["id"]
        ex = p["extract"]
        px = int(ex.get("marginPx", 0))
        if k not in imgs or px <= 0 or not ex.get("marginUnder") or k not in vis:
            continue
        zone = margin_zone(model, p, vis, imgs, drawable)
        if zone.sum() < 30:
            continue
        ratio = float((imgs[k][..., 3][zone] > 128).mean())
        if ratio < 0.95:
            mfail.append(f"{k} {ratio:.0%}")
    rows.append({"check": "G1-4", "ok": not mfail, "detail": "margin bands >= 95% opaque" + (f"; short: {', '.join(mfail)}" if mfail else "")})

    # G1-5 generated share per part
    over = []
    for p in drawable:
        k = p["id"]
        if k not in imgs or k not in vis or p["extract"].get("method") != "generate_hidden":
            continue
        a = imgs[k][..., 3] > 8
        n = int(a.sum())
        ratio = float((a & ~vis[k]).sum()) / n if n else 0.0
        if ratio > float(p["extract"].get("maxGenRatio", 1.0)) + 1e-6:
            over.append(f"{k} {ratio:.2f}>{p['extract']['maxGenRatio']}")
    rows.append({"check": "G1-5", "ok": True, "review": bool(over),
                 "detail": "generated share within maxGenRatio" if not over else "check visually: " + ", ".join(over)})

    # G1-6 variants / fx inside allowRoi
    vfail = []
    for p in drawable:
        k = p["id"]
        allow = p["extract"].get("allowRoi")
        if k not in imgs or p["role"] not in ("variant", "fx") or not allow:
            continue
        roi = rect_mask(model.roi_rect(allow, (w, h)), (w, h))
        n = int(((imgs[k][..., 3] > 8) & ~roi).sum())
        if n:
            vfail.append(f"{k} {n}px")
    rows.append({"check": "G1-6", "ok": not vfail, "detail": "variants inside allowRoi" + (f"; outside: {', '.join(vfail)}" if vfail else "")})

    for p in required:
        if p["id"] not in have:
            rework.append({"part": p["id"], "reason": "missing", "owner": p["extract"].get("owner"),
                           "group": p["extract"].get("extractGroup")})
    for item in mfail:
        rework.append({"part": item.split()[0], "reason": f"margin short ({item.split()[1]})", "owner": "claude"})

    model.qc_dir.mkdir(parents=True, exist_ok=True)
    _contact_sheet(model, imgs, comp, base)
    report = {"rows": rows, "rework": rework, "present": sorted(have), "missing": missing, "interim": interim}
    (model.qc_dir / "rework.json").write_text(json.dumps(rework, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    _write_report(model.qc_dir / "report.md", report)
    return report


def _contact_sheet(model: Model, imgs: dict[str, np.ndarray], comp: np.ndarray, base: np.ndarray, tile: int = 220) -> None:
    tiles = []
    for k in sorted(imgs):
        im = imgs[k].astype(np.float32)
        ys, xs = np.nonzero(im[..., 3] > 0)
        if not len(xs):
            continue
        c = im[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
        chk = np.full(c.shape[:2] + (3,), 205.0)
        chk[(np.indices(c.shape[:2]).sum(0) // 10) % 2 == 0] = 165
        a = c[..., 3:4] / 255.0
        t = (c[..., :3] * a + chk * (1 - a)).astype(np.uint8)
        s = (tile - 18) / max(t.shape[:2])
        t = cv2.resize(t, (max(1, int(t.shape[1] * s)), max(1, int(t.shape[0] * s))), interpolation=cv2.INTER_AREA)
        cell = np.full((tile, tile, 3), 255, np.uint8)
        cell[16:16 + t.shape[0], :t.shape[1]] = t
        cv2.putText(cell, k, (2, 12), cv2.FONT_HERSHEY_SIMPLEX, 0.38, (180, 0, 0), 1)
        tiles.append(cell)
    cols = 8
    while len(tiles) % cols:
        tiles.append(np.full((tile, tile, 3), 255, np.uint8))
    grid = np.vstack([np.hstack(tiles[i:i + cols]) for i in range(0, len(tiles), cols)]) if tiles else np.full((tile, tile * cols, 3), 255, np.uint8)
    h, w = base.shape[:2]
    side_h = grid.shape[0]
    pair = np.hstack([base[..., :3], comp.round().astype(np.uint8)])
    pair = cv2.resize(pair, (int(pair.shape[1] * side_h / h), side_h), interpolation=cv2.INTER_AREA)
    write_png(model.qc_dir / "contact-sheet.png", np.hstack([grid, pair]))


def _write_report(path: Path, report: dict) -> None:
    mark = lambda r: "OK" if r["ok"] and not r.get("review") else ("要確認" if r["ok"] else "NG")
    lines = ["# G1 検収レポート（`layered-toolkit qc`）", "",
             *([f"> **中間判定（確定ではない）**: {report['interim']}", ""] if report.get("interim") else []),
             "| 項目 | 結果 | 内容 |", "|---|---|---|",
             *[f"| {r['check']} | {mark(r)} | {r['detail']} |" for r in report["rows"]], "",
             f"- 揃っているパーツ: {len(report['present'])}",
             f"- 足りない必須パーツ: {len(report['missing'])}" + (f"（{', '.join(report['missing'])}）" if report["missing"] else ""),
             "- 一覧画像: `qc/contact-sheet.png`（左: 全パーツ、右: 元絵と重ね直した画像）",
             "- 差し戻し: `qc/rework.json`",
             "- G1-7（天子の絵としての一貫性）は Muse が一覧画像で確認する", ""]
    path.write_text("\n".join(lines), encoding="utf-8")
