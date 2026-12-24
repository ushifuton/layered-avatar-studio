"""Deterministic fix for Flandre hair_ponytail.png and split of ponytail_ribbon.png.

Addresses review regression (models/flandre/handoff/hatless-review-agy.md §1-1 / §3-1):
  1. Backs up current parts/hair_ponytail.png to parts/backup/hair_ponytail-before-ponytail-fix.png
     (only if not already backed up; never overwrites or deletes backups).
  2. Deterministically extracts the big red ribbon into parts/ponytail_ribbon.png
     (single connected red satin core + tight dark-burgundy ink outline, zero hair whiskers).
  3. Rebuilds parts/hair_ponytail.png without generative AI:
     - Removes the upper-left isolated curved blonde strand (x=1373..1508, y=195..393)
       that caused the white crescent background hole on left yaw (X=-20..-40 deg).
     - Preserves the ponytail body seamlessly behind ponytail_ribbon using the aligned
       pre-bigribbon hair base (parts/backup/hair_ponytail-before-bigribbon.png) so toggling
       ponytail_ribbon OFF leaves a complete, hole-free ponytail.
     - Reconstructs a solid leftward hair-root underlay behind the ribbon knot & root,
       strictly inside the head hair contour (y >= y_top + slope * dx), sampled from
       parts/hair_side.png so X=-20/-30/-40 deg and Y=-30 deg have zero white background holes
       without poking above the crown silhouette.
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

ALPHA_HAZE_THRESH = 16


def load_rgba(path: Path) -> np.ndarray:
    return np.array(Image.open(path).convert("RGBA"), dtype=np.uint8)


def save_rgba(path: Path, arr: np.ndarray) -> None:
    Image.fromarray(arr, mode="RGBA").save(path)


def clean_haze(arr: np.ndarray, thresh: int = ALPHA_HAZE_THRESH) -> np.ndarray:
    out = arr.copy()
    out[out[..., 3] < thresh] = 0
    return out


def smoothstep(edge0: float, edge1: float, x: np.ndarray | float) -> np.ndarray | float:
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def alpha_over_u8(bg: np.ndarray, fg: np.ndarray) -> np.ndarray:
    af = fg[..., 3:4].astype(np.float32) / 255.0
    ab = bg[..., 3:4].astype(np.float32) / 255.0
    oa = af + ab * (1.0 - af)
    rgb = (
        fg[..., :3].astype(np.float32) * af
        + bg[..., :3].astype(np.float32) * ab * (1.0 - af)
    ) / np.maximum(oa, 1e-6)
    out = np.concatenate(
        [np.clip(np.round(rgb), 0, 255), np.clip(np.round(oa * 255.0), 0, 255)],
        axis=-1,
    ).astype(np.uint8)
    out[out[..., 3] == 0] = 0
    return out


def bbox_stats(arr: np.ndarray) -> dict:
    al = arr[..., 3]
    nz = np.argwhere(al > 0)
    if len(nz) == 0:
        return {"rect": [0, 0, 0, 0], "opaquePx": 0, "nonZeroPx": 0}
    x0, y0 = int(nz[:, 1].min()), int(nz[:, 0].min())
    x1, y1 = int(nz[:, 1].max()), int(nz[:, 0].max())
    return {
        "rect": [x0, y0, x1 - x0 + 1, y1 - y0 + 1],
        "xMin": x0, "yMin": y0, "xMax": x1, "yMax": y1,
        "opaquePx": int((al > 127).sum()),
        "nonZeroPx": int(len(nz)),
    }


def pony_seam_x(y: np.ndarray) -> np.ndarray:
    """Exact piecewise-linear seam from assemble-hatless-parts.py separating hair_side_R and hair_ponytail."""
    knots_y = np.array([0, 190, 220, 235, 260, 290, 325, 365, 420, 465, 530, 590, 630, 1664], dtype=np.float64)
    knots_x = np.array([1480, 1480, 1486, 1480, 1488, 1497, 1508, 1516, 1521, 1534, 1534, 1518, 1508, 1508], dtype=np.float64)
    return np.interp(y, knots_y, knots_x)


def extract_big_ribbon(pony_big: np.ndarray) -> tuple[np.ndarray, np.ndarray, dict]:
    """Deterministically extract the big red ribbon from the big-ribbon hair_ponytail.png.

    Returns:
      - ribbon_full: 2496x1664 RGBA PNG containing ONLY the big red ribbon + its clean dark outline.
      - ribbon_mask_full: boolean mask (H, W) of extracted ribbon pixels.
      - info: extraction diagnostics.
    """
    h, w = pony_big.shape[:2]
    x0, y0, x1, y1 = 1380, 120, 1660, 490
    sub = pony_big[y0:y1, x0:x1]
    a = sub[..., 3]
    rgb = sub[..., :3].astype(np.float32)
    g, b = rgb[..., 1], rgb[..., 2]
    hsv = cv2.cvtColor(sub[..., :3], cv2.COLOR_RGB2HSV)
    H, S, V = hsv[..., 0].astype(np.int32), hsv[..., 1].astype(np.int32), hsv[..., 2].astype(np.int32)

    # 1. Strict core crimson/red satin interior (excludes dark warm-brown hair shadows and hair outlines)
    is_core_red = (a >= 16) & (((H <= 7) | (H >= 168)) & (S >= 95) & (V >= 48))
    n, lab, st, _ = cv2.connectedComponentsWithStats(is_core_red.astype(np.uint8), 8)
    main_cc = 1 + int(np.argmax(st[1:, 4]))
    roi_core = (lab == main_cc).astype(np.uint8)

    # Close tiny interior folds/highlights and flood-fill enclosed interior holes
    roi_closed = cv2.morphologyEx(
        roi_core, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    )
    ff = roi_closed.copy()
    h_r, w_r = ff.shape
    cv2.floodFill(ff, np.zeros((h_r + 2, w_r + 2), np.uint8), (0, 0), 2)
    roi_filled = (np.where(ff == 2, 0, 1).astype(np.uint8)) & (a >= 16).astype(np.uint8)

    # 2. Tight dark burgundy ink outline around roi_filled (2.2px max, 3.0px on pure transparent air edge)
    dist_core = cv2.distanceTransform((1 - roi_filled).astype(np.uint8), cv2.DIST_L2, 5)
    is_blonde = (a >= 16) & (H >= 12) & (H <= 35) & (V >= 98) & ((g - b) >= 13)
    is_dark_or_red = ((H <= 11) | (H >= 160)) | (V < 95) | (a < 210)
    near_trans = cv2.dilate((a < 16).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0

    yy_r, xx_r = np.indices((h_r, w_r))
    # Prevent picking up the dark upper-edge hairline of the unwanted curved blonde strand to the left of the top loop
    in_left_arc_line = (xx_r + x0 < 1418) & (yy_r + y0 >= 188)

    outline_raw = (
        (a >= 16)
        & (~is_blonde)
        & (~in_left_arc_line)
        & (
            ((dist_core <= 2.3) & is_dark_or_red)
            | ((dist_core <= 3.1) & near_trans & is_dark_or_red)
        )
    )
    cand = ((roi_filled > 0) | outline_raw).astype(np.uint8)
    # Morphological opening strips thin 1-2px protruding hair shadow spikes while preserving ribbon silhouette;
    # union back with roi_filled + tight 1.6px core rim so sharp ribbon corners/tips stay razor-crisp.
    opened = cv2.morphologyEx(cand, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)))
    rib_union = ((opened > 0) | (roi_filled > 0) | ((dist_core <= 1.6) & outline_raw)).astype(np.uint8)
    nc, lc, sc, _ = cv2.connectedComponentsWithStats(rib_union, 8)
    best_c = max(range(1, nc), key=lambda i: int(((lc == i) & (roi_filled > 0)).sum()))
    rib_mask = lc == best_c

    # Drop any bright yellowish 1px AA border touching blonde hair
    non_rib_opaque = (~rib_mask) & (a >= 16)
    border_to_hair = rib_mask & (cv2.dilate(non_rib_opaque.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)
    yellow_fringe = border_to_hair & (H >= 11) & (H <= 38) & (V > 82) & ((g - b) > 10)
    rib_mask &= ~yellow_fringe

    ribbon_full = np.zeros_like(pony_big)
    ribbon_full[y0:y1, x0:x1][rib_mask] = sub[rib_mask]
    ribbon_full = clean_haze(ribbon_full)

    rib_mask_full = np.zeros((h, w), dtype=bool)
    rib_mask_full[y0:y1, x0:x1] = rib_mask

    # Count isolated non-ribbon components in pony_big (for audit log)
    non_rib_big = (pony_big[..., 3] >= ALPHA_HAZE_THRESH) & (~cv2.dilate(rib_mask_full.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool))
    n_nr, lab_nr, st_nr, _ = cv2.connectedComponentsWithStats(non_rib_big.astype(np.uint8), 8)
    removed_arc_ccs = []
    for i in range(1, n_nr):
        cx0, cy0, cw, ch, area = st_nr[i].tolist()
        if area >= 20 and cx0 + cw <= 1520:
            removed_arc_ccs.append({"bbox": [cx0, cy0, cw, ch], "area": area})

    return ribbon_full, rib_mask_full, {
        "ribbonBbox": bbox_stats(ribbon_full),
        "yellowFringeTrimmedPx": int(yellow_fringe.sum()),
        "removedIsolatedArcComponents": removed_arc_ccs,
    }


def rebuild_hair_ponytail(
    pony_big: np.ndarray,
    pony_old: np.ndarray,
    hair_side: np.ndarray,
    bangs: np.ndarray,
    rib_mask_full: np.ndarray,
    root_bleed_px: int = 112,
    underlay_bot_y: float = 465.0,
) -> tuple[np.ndarray, dict]:
    """Rebuild hair_ponytail.png without the isolated upper-left curved strand and with a solid
    leftward hair-root underlay behind the ribbon knot and ponytail base.

    - Starts from the pixel-aligned pre-bigribbon ponytail (pony_old) so the hair behind
      ponytail_ribbon is 100% intact (no hole when ponytail_ribbon is toggled OFF).
    - Outside the ribbon + isolated-arc zone, blends seamlessly with pony_big (which is 99.62%
      identical to pony_old) so rest appearance matches the big-ribbon ponytail exactly.
    - Reconstructs a continuous, gap-free leftward hair-root underlay behind the ribbon knot
      and upper-left ribbon loop:
        * Under the upper-left ribbon loop (x = rib_left..seam), top edge tucks 3px behind the
          lower edge of the ribbon loop (strictly 16..65px inside bangs_top at rest, and locked
          behind the ribbon under StandRig deformation so it never pokes above the ribbon).
        * Left of the ribbon loop tip (x < rib_left), top edge slopes downward inside the head
          contour (y >= y_tip + 0.85 * (rib_left - x)) so it stays deep inside bangs/hair_side_R.
        * Samples continuous blonde hair texture from parts/hair_side.png (falling back to
          parts/bangs.png where hair_side.png has no coverage near the seam).
    """
    h, w = pony_old.shape[:2]

    # 1. Start from pony_old (clean ponytail body without the upper-left isolated curved strand)
    pony = pony_old.copy()

    # 2. Preserve any non-ribbon ponytail hair pixels from pony_big strictly to the right of the ribbon
    rib_buf = cv2.dilate(
        rib_mask_full.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    ) > 0
    xx = np.arange(w)[None, :]
    keep_big_hair = (pony_big[..., 3] >= ALPHA_HAZE_THRESH) & (~rib_buf) & (xx >= 1512)
    pony[keep_big_hair] = pony_big[keep_big_hair]

    # 3. Compute the upper-left ribbon loop bottom contour y_rib_bot(x) for x in [rib_left..1505]
    #    where the upper-left loop bridges from its left tip (x~1410..1416) into the knot (x~1495).
    rib_ys, rib_xs = np.where(rib_mask_full)
    rib_left_x = int(rib_xs.min())
    # Measure bottom-most ribbon pixel for each column x in the upper-left loop (y < 290)
    upper_loop = rib_mask_full.copy()
    upper_loop[290:, :] = False
    loop_bot_by_x: dict[int, int] = {}
    for x in range(rib_left_x, 1506):
        ys = np.where(upper_loop[:, x])[0]
        if len(ys) > 0:
            loop_bot_by_x[x] = int(ys.max())
    # Smoothly anchor the left tip (first x with >= 6px vertical ribbon thickness so a 1px tip doesn't skew)
    anchor_left_x = rib_left_x
    for x in range(rib_left_x, 1440):
        ys = np.where(upper_loop[:, x])[0]
        if len(ys) >= 6:
            anchor_left_x = x
            break
    anchor_left_y = float(loop_bot_by_x.get(anchor_left_x, 199))

    # Build smooth y_top_for_x(x) across x = 1300..1535:
    # - For x >= anchor_left_x: follow loop_bot(x) - 3px (tucked behind the ribbon loop lower outline),
    #   monotonically non-decreasing into the knot at x~1498 (y~250), capped at <= 255.
    # - For x < anchor_left_x: slope smoothly downward inside the head contour (+0.85 px per px left).
    y_top_for_x = np.full(w, 9999.0, dtype=np.float64)
    running_y = anchor_left_y - 3.0
    for x in range(anchor_left_x, 1536):
        if x in loop_bot_by_x and x <= 1498:
            target = float(loop_bot_by_x[x]) - 3.0
            running_y = max(running_y, min(252.0, target))
        y_top_for_x[x] = running_y
    for x in range(anchor_left_x - 1, 1260, -1):
        y_top_for_x[x] = (anchor_left_y - 2.0) + 0.85 * (anchor_left_x - x)

    # Also ensure underlay stays strictly >= 12px below bangs_top(x) everywhere so at rest (and ribbon OFF)
    # it never reaches the crown silhouette.
    for x in range(1260, 1505):
        bys = np.where(bangs[:, x, 3] >= 128)[0]
        if len(bys) > 0:
            y_top_for_x[x] = max(y_top_for_x[x], float(bys.min()) + 12.0)

    # Smooth y_top_for_x lightly (5px moving average) to avoid staircase steps
    y_top_smooth = y_top_for_x.copy()
    for x in range(1270, 1525):
        y_top_smooth[x] = float(np.mean(y_top_for_x[x - 2 : x + 3]))

    # 4. Fill solid leftward hair-root underlay from seam(y) leftward by root_bleed_px
    yy = np.arange(h, dtype=np.float64)
    seam = pony_seam_x(yy)

    # Precompute composite texture source: hair_side preferred, bangs fallback where hair_side alpha < 160
    bleed_px_added = 0
    y_start_int = max(194, int(np.floor(anchor_left_y)) - 4)
    y_end_int = int(np.ceil(underlay_bot_y)) + 20

    for y in range(y_start_int, min(h, y_end_int)):
        cx = int(round(seam[y]))
        # Extend 4px right of seam too so there is zero hairline crack between underlay and pony_old
        for dx in range(-4, root_bleed_px + 1):
            x = cx - dx
            if x < 1260 or x >= w:
                break
            y_top_limit = y_top_smooth[x]
            if y < y_top_limit:
                continue
            # Tight 3px top feather when tucked behind the ribbon loop, 8px when left of the loop tip
            top_feather = 3.0 if x >= anchor_left_x else 8.0
            vy_top = float(smoothstep(y_top_limit, y_top_limit + top_feather, float(y)))
            vy_bot = float(1.0 - smoothstep(underlay_bot_y - 24.0, underlay_bot_y + 12.0, float(y)))
            vy = vy_top * vy_bot
            if vy <= 0.01:
                continue
            # Sample clean hair texture: prefer hair_side.png, fall back to bangs.png
            hs_a = int(hair_side[y, x, 3])
            bg_a = int(bangs[y, x, 3])
            if hs_a >= 180:
                src_rgb = hair_side[y, x, :3]
                src_a = hs_a
            elif bg_a >= 180:
                src_rgb = bangs[y, x, :3]
                src_a = bg_a
            else:
                continue
            hx = 1.0 if dx <= 0 else float(1.0 - smoothstep(root_bleed_px - 14.0, float(root_bleed_px), float(dx)))
            a = int(round(src_a * vy * hx))
            if a >= ALPHA_HAZE_THRESH and pony[y, x, 3] < a:
                if pony[y, x, 3] == 0:
                    pony[y, x, :3] = src_rgb
                    pony[y, x, 3] = a
                else:
                    fg = pony[y, x].astype(np.float32)
                    bg = np.array([src_rgb[0], src_rgb[1], src_rgb[2], a], dtype=np.float32)
                    af = fg[3] / 255.0
                    ab = bg[3] / 255.0
                    oa = af + ab * (1.0 - af)
                    rgb_out = (fg[:3] * af + bg[:3] * ab * (1.0 - af)) / max(oa, 1e-6)
                    pony[y, x, :3] = np.clip(np.round(rgb_out), 0, 255).astype(np.uint8)
                    pony[y, x, 3] = int(np.clip(round(oa * 255.0), 0, 255))
                bleed_px_added += 1

    pony = clean_haze(pony)
    return pony, {
        "ponyBbox": bbox_stats(pony),
        "bleedPxAdded": bleed_px_added,
        "anchorLeftTip": [anchor_left_x, anchor_left_y],
        "params": {
            "rootBleedPx": root_bleed_px,
            "underlayBotY": underlay_bot_y,
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", default="models/flandre")
    parser.add_argument("--root-bleed-px", type=int, default=112)
    parser.add_argument("--underlay-bot-y", type=float, default=465.0)
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    parts_dir = model_dir / "parts"
    backup_dir = parts_dir / "backup"
    backup_dir.mkdir(parents=True, exist_ok=True)

    # 1. Backup current big-ribbon hair_ponytail.png (never overwrite existing backup)
    src_pony = parts_dir / "hair_ponytail.png"
    bak_big = backup_dir / "hair_ponytail-before-ponytail-fix.png"
    backed_up_now = False
    if not bak_big.exists():
        shutil.copy2(src_pony, bak_big)
        backed_up_now = True

    bak_old = backup_dir / "hair_ponytail-before-bigribbon.png"
    if not bak_old.exists():
        raise FileNotFoundError(f"Missing pre-bigribbon backup: {bak_old}")

    pony_big = load_rgba(bak_big)
    pony_old = load_rgba(bak_old)
    hair_side = load_rgba(parts_dir / "hair_side.png")
    hs_R = load_rgba(parts_dir / "hair_side_R.png")
    bangs = load_rgba(parts_dir / "bangs.png")

    # 2. Extract ponytail_ribbon.png
    ribbon_full, rib_mask_full, rib_info = extract_big_ribbon(pony_big)
    save_rgba(parts_dir / "ponytail_ribbon.png", ribbon_full)

    # 3. Rebuild hair_ponytail.png (isolated arc removed + leftward underlay rebuilt)
    pony_fixed, pony_info = rebuild_hair_ponytail(
        pony_big,
        pony_old,
        hair_side,
        bangs,
        rib_mask_full,
        root_bleed_px=args.root_bleed_px,
        underlay_bot_y=args.underlay_bot_y,
    )
    save_rgba(parts_dir / "hair_ponytail.png", pony_fixed)

    # 4. Static composite verification (rest pose)
    #    Before: pony_big (78) < hair_side_R (82) < bangs (120)
    #    After:  pony_fixed (78) < hair_side_R (82) < ponytail_ribbon (84) < bangs (120)
    comp_before = alpha_over_u8(alpha_over_u8(pony_big, hs_R), bangs)
    comp_after = alpha_over_u8(alpha_over_u8(alpha_over_u8(pony_fixed, hs_R), ribbon_full), bangs)
    roi_b = comp_before[120:765, 1350:1715].astype(np.float32)
    roi_a = comp_after[120:765, 1350:1715].astype(np.float32)
    abs_d = np.abs(roi_b - roi_a)
    # Exclude the small lower-left tip of ribbon intentionally raised above hair_side_R (x=1505..1535, y=380..475)
    mask_excl = np.ones((765 - 120, 1715 - 1350), dtype=bool)
    mask_excl[380 - 120 : 475 - 120, 1505 - 1350 : 1535 - 1350] = False

    summary = {
        "backedUpNow": backed_up_now,
        "backupPath": str(bak_big),
        "ribbon": rib_info,
        "ponytail": pony_info,
        "staticCompositeCheck": {
            "roiMaeRgba": round(float(abs_d.mean()), 4),
            "roiMaeRgbaExclRibbonTipAboveHsR": round(float(abs_d[mask_excl].mean()), 4),
            "pxDiffGt16Total": int((abs_d.max(axis=-1) > 16).sum()),
            "pxDiffGt16ExclRibbonTipAboveHsR": int(((abs_d.max(axis=-1) > 16) & mask_excl).sum()),
        },
    }
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
