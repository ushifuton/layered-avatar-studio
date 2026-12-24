"""Assemble Flandre hatless-base production parts (Stage 2, hatless-assembly).

Reads the pre-hatless originals from parts/backup/ (backing them up first if needed)
and the 1st-stage Nano Banana 3 fixes from parts/raw/hatless-fix/, then deterministically
generates the updated production parts in models/flandre/parts/:
  - bangs.png          (adopted from hatless-fix/bangs-fixed.png, haze cleared)
  - hair_side.png      (adopted from hatless-fix/hairside-fixed.png, haze cleared, optional top trim)
  - hair_side_L.png    (split left side lock)
  - hair_side_R.png    (split right side lock)
  - hair_ponytail.png  (split right ponytail + small red ribbon + leftward root underlay)
  - face_base.png      (chin-split head skin + upper temple slimming above y~350, preserving y=135 crown top)
  - neck.png           (chin-split neck with 34px upward under-chin extension)
  - hair_back.png      (upper crown outer perimeter inset to avoid double-crown contour on yaw)
  - hat_cap.png        (split mob cap + soft downward cast drop shadow along lower inner brim)
  - hat_ribbon.png     (split right red bow/ribbon with 22px underlay bleed)

No files are deleted. All outputs are 2496x1664 RGBA PNGs with alpha < 16 cleared
(except the intentional soft drop shadow on hat_cap.png, which stays >= 0 smoothly inside cap's bbox).
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw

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
    rgb = (fg[..., :3].astype(np.float32) * af + bg[..., :3].astype(np.float32) * ab * (1.0 - af)) / np.maximum(oa, 1e-6)
    out = np.concatenate([np.clip(np.round(rgb), 0, 255), np.clip(np.round(oa * 255.0), 0, 255)], axis=-1).astype(np.uint8)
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


# ---------------------------------------------------------------------------
# 1. Face / Neck separation (exact eval2 algorithm) + Temple slimming (B-plan)
# ---------------------------------------------------------------------------
def split_face_and_neck(face_full: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    h, w = face_full.shape[:2]
    data = face_full
    raw_y: dict[int, int] = {}
    for x in range(1155, 1341):
        col = data[595:653, x]
        valid = col[:, 3] >= 120
        if not np.any(valid):
            continue
        lum = 0.21 * col[:, 0] + 0.72 * col[:, 1] + 0.07 * col[:, 2]
        lum = np.where(valid, lum, 255.0)
        best_idx = int(np.argmin(lum))
        if lum[best_idx] < 165.0:
            raw_y[x] = 595 + best_idx

    chin_y = np.full(w, float(h), dtype=np.float64)
    for x in range(1145, 1351):
        dx = (x - 1246.0) / 76.0
        y_fit = 646.0 - 29.0 * dx * dx
        if x in raw_y:
            vals = sorted(raw_y[kx] for kx in range(x - 3, x + 4) if kx in raw_y)
            med = vals[len(vals) // 2]
            if abs(med - y_fit) < 7.0:
                y_fit = float(med)
        chin_y[x] = y_fit
    # Smooth chin_y across x=1150..1345 so vertical neck outlines never pull chin_y downward
    chin_smooth = chin_y.copy()
    for x in range(1152, 1344):
        chin_smooth[x] = float(np.mean(chin_y[x - 4 : x + 5]))
    chin_y[1152:1344] = chin_smooth[1152:1344]

    skin = np.zeros_like(data)
    neck = np.zeros_like(data)
    yy = np.arange(h, dtype=np.float64)[:, None]
    cut = chin_y[None, :]

    # Head skin: y <= cut + 2 with smooth 2.5px feather below cut
    mask_skin = (data[..., 3] > 0) & (yy <= cut + 2.0)
    f_skin = np.where(yy > cut, np.clip(1.0 - (yy - cut) / 2.5, 0.0, 1.0), 1.0)
    skin[..., :3] = np.where(mask_skin[..., None], data[..., :3], 0)
    skin[..., 3] = np.where(mask_skin, np.round(data[..., 3].astype(np.float64) * f_skin), 0).astype(np.uint8)

    # Neck: y >= cut - 1 in x=[1155..1340]
    xx = np.arange(w)[None, :]
    mask_neck = (data[..., 3] > 0) & (yy >= cut - 1.0) & (xx >= 1155) & (xx <= 1340)
    neck[mask_neck] = data[mask_neck]

    # Extend neck 34px upward under the chin so pitch-up / roll never opens a gap
    for x in range(1160, 1336):
        start_y = int(np.ceil(chin_y[x])) + 2
        if start_y >= h or neck[start_y, x, 3] < 128:
            continue
        src_rgb = neck[start_y, x, :3].copy()
        for dy in range(1, 35):
            y = start_y - dy
            if y < 0:
                break
            if neck[y, x, 3] < 200:
                neck[y, x, :3] = src_rgb
                neck[y, x, 3] = 255

    return clean_haze(skin), clean_haze(neck), chin_y


def slim_face_temples(face_skin: np.ndarray, max_inset: float = 56.0) -> tuple[np.ndarray, dict]:
    """Slim the upper-left and upper-right skull margins of face_base above y~355.

    - Preserves y_min (crown peak at y=135) so fitIllustrationHead().box.y is unchanged.
    - Preserves y >= 360 completely (brows, eyes, cheeks, ears, jaw -> box.x, box.width, box.height unchanged).
    - Keeps every row continuous with a smooth convex oval dome and wide margin around the visible forehead
      (x=1129..1321 for y=290..350), while pulling the side skull edges inward so they never poke out at X=±40°.
    """
    h, w = face_skin.shape[:2]
    out = face_skin.copy()
    al = out[..., 3]
    nz_rows = np.where((al >= 80).any(axis=1))[0]
    top_y = int(nz_rows.min())

    # Measure original left/right edges per row and compute smooth slimmed target edges
    removed_px = 0
    edge_samples = {}
    for y in range(top_y, 405):
        xs = np.where(al[y] >= 16)[0]
        if len(xs) < 2:
            continue
        xl, xr = float(xs.min()), float(xs.max())
        mid = 0.5 * (xl + xr)
        hw = 0.5 * (xr - xl)

        # Smooth egg-like vertical taper from y=400 (just above ears) up to top_y:
        # Keeps full width at ears/eyes (y>=400) and wide margin over brows (x=1066..1396 at y>=363)
        # while slimming upper temples (y=180..350) enough to prevent poke-out even at extreme yaw X=±40°.
        w_low = float(1.0 - smoothstep(265.0, 400.0, float(y)))
        w_top = float(smoothstep(float(top_y + 1), float(top_y + 55), float(y)))
        inset = max_inset * w_low * (0.08 + 0.92 * w_top)
        min_hw = 10.0 + 98.0 * float(smoothstep(float(top_y), 330.0, float(y)))
        target_hw = max(min(hw, min_hw), hw - inset)
        actual_inset = max(0.0, hw - target_hw)

        if actual_inset > 0.5:
            new_xl = mid - target_hw
            new_xr = mid + target_hw
            # Soft 5px feather at the slimmed outer edge so no harsh edge or dark skull line remains
            xs_all = np.arange(w, dtype=np.float64)
            f_left = smoothstep(new_xl - 2.0, new_xl + 4.0, xs_all)
            f_right = 1.0 - smoothstep(new_xr - 4.0, new_xr + 2.0, xs_all)
            mask = f_left * f_right
            old_a = out[y, :, 3].astype(np.float64)
            new_a = np.round(old_a * mask).astype(np.uint8)
            removed_px += int((old_a >= 16).sum() - (new_a >= 16).sum())
            out[y, :, 3] = new_a
            out[y, new_a < ALPHA_HAZE_THRESH] = 0

        if y in (140, 160, 200, 240, 280, 320, 350, 370, 400):
            nxs = np.where(out[y, :, 3] >= 80)[0]
            edge_samples[str(y)] = {
                "orig": [int(xl), int(xr)],
                "slim": [int(nxs.min()), int(nxs.max())] if len(nxs) else None,
                "insetPerSide": round(actual_inset, 1),
            }

    return clean_haze(out), {"removedPx": removed_px, "topY": top_y, "edgeSamples": edge_samples}


# ---------------------------------------------------------------------------
# 2. hair_back crown outer perimeter inset (P1)
# ---------------------------------------------------------------------------
def inset_hair_back_crown(hair_back: np.ndarray, crown_inset_px: float = 18.0) -> tuple[np.ndarray, dict]:
    """Inset the outer crown perimeter of hair_back (y < 340) inward so bangs owns the single crown silhouette."""
    h, w = hair_back.shape[:2]
    out = hair_back.copy()
    opaq = (hair_back[..., 3] >= ALPHA_HAZE_THRESH).astype(np.uint8)

    # Fill the inner face cavity horizontally per row so distanceTransform measures ONLY distance to OUTER edge
    filled = opaq.copy()
    for y in range(h):
        xs = np.where(opaq[y] > 0)[0]
        if len(xs) >= 2:
            filled[y, xs.min() : xs.max() + 1] = 1

    dist_outer = cv2.distanceTransform(filled, cv2.DIST_L2, 5)
    yy = np.arange(h, dtype=np.float32)[:, None]
    # Full inset above y=245, smoothly ramping to 0 by y=345 so lower back/side hair is untouched
    w_y = (1.0 - smoothstep(245.0, 345.0, yy)).astype(np.float32)
    req_dist = crown_inset_px * w_y

    # Soft 2.5px alpha transition along the new inset boundary
    keep = np.clip((dist_outer - req_dist + 1.25) / 2.5, 0.0, 1.0)
    # Below y=345 keep=1.0 strictly so nothing outside the crown changes
    keep[345:, :] = 1.0

    old_cnt = int((out[..., 3] >= ALPHA_HAZE_THRESH).sum())
    new_a = np.round(out[..., 3].astype(np.float32) * keep).astype(np.uint8)
    out[..., 3] = new_a
    out = clean_haze(out)
    new_cnt = int((out[..., 3] >= ALPHA_HAZE_THRESH).sum())

    orig_bb = bbox_stats(hair_back)
    new_bb = bbox_stats(out)
    return out, {
        "crownInsetPx": crown_inset_px,
        "removedPx": old_cnt - new_cnt,
        "origTopY": orig_bb["yMin"],
        "newTopY": new_bb["yMin"],
    }


# ---------------------------------------------------------------------------
# 3. hair_side split (hair_side_L / hair_side_R / hair_ponytail)
# ---------------------------------------------------------------------------
def pony_seam_x(y: np.ndarray) -> np.ndarray:
    """Piecewise-linear seam separating hair_side_R (left) from hair_ponytail + red ribbon (right)
    calibrated on hairside-fixed.png (hs_fix_right_grid.png).
    """
    knots_y = np.array([0, 190, 220, 235, 260, 290, 325, 365, 420, 465, 530, 590, 630, 1664], dtype=np.float64)
    knots_x = np.array([1480, 1480, 1486, 1480, 1488, 1497, 1508, 1516, 1521, 1534, 1534, 1518, 1508, 1508], dtype=np.float64)
    return np.interp(y, knots_y, knots_x)


def trim_hair_side_top(hs: np.ndarray, trim_y: int | None) -> tuple[np.ndarray, int]:
    """Optionally trim upper extension of hairside-fixed above trim_y with a soft feather."""
    if trim_y is None:
        return hs.copy(), 0
    h, w = hs.shape[:2]
    out = hs.copy()
    yy = np.arange(h, dtype=np.float32)[:, None]
    # Keep right ponytail completely untouched (x >= 1470); only trim upper side-lock crown extension
    xx = np.arange(w, dtype=np.float32)[None, :]
    in_pony = xx >= 1475
    fade = np.where(in_pony, 1.0, smoothstep(float(trim_y - 8), float(trim_y + 12), yy))
    old_cnt = int((out[..., 3] >= ALPHA_HAZE_THRESH).sum())
    out[..., 3] = np.round(out[..., 3].astype(np.float32) * fade).astype(np.uint8)
    out = clean_haze(out)
    new_cnt = int((out[..., 3] >= ALPHA_HAZE_THRESH).sum())
    return out, old_cnt - new_cnt


def split_hair_side(hs: np.ndarray, root_bleed_px: int = 44) -> tuple[np.ndarray, np.ndarray, np.ndarray, dict]:
    """Split hairside-fixed into hair_side_L, hair_side_R, and hair_ponytail (with leftward root underlay)."""
    h, w = hs.shape[:2]
    left = np.zeros_like(hs)
    right = np.zeros_like(hs)
    pony = np.zeros_like(hs)

    yy = np.arange(h, dtype=np.float64)
    seam = pony_seam_x(yy)

    # Left lock: x < 1246
    left[:, :1246] = hs[:, :1246]

    # Right lock vs ponytail along seam(y)
    # Give hair_side_R a tiny 1.5px overlap under the ribbon edge? Actually clean cut at seam,
    # and hair_ponytail goes BEHIND hair_side_R (or gets a leftward blonde root bleed hidden under hair_side_R & bangs).
    for y in range(h):
        cx = int(round(seam[y]))
        # Right side lock: 1246 .. cx (exclusive)
        right[y, 1246:cx] = hs[y, 1246:cx]
        # Ponytail + red ribbon: cx .. w
        pony[y, cx:] = hs[y, cx:]

    # Add leftward blonde hair-root underlay to hair_ponytail strictly inside the lower-rear head
    # contour (sloping downward as dx grows leftward: y >= 252 + 0.65 * dx) so that on left yaw
    # (X=-30/-40) the root stays connected to the head WITHOUT poking up above the crown silhouette.
    bleed_px_added = 0
    for y in range(252, 385):
        cx = int(round(seam[y]))
        for dx in range(1, root_bleed_px + 1):
            x = cx - dx
            if x < 1246:
                break
            y_top_limit = 252.0 + 0.65 * dx
            if y < y_top_limit:
                continue
            vy = float(smoothstep(y_top_limit, y_top_limit + 16.0, float(y)) * (1.0 - smoothstep(355.0, 384.0, float(y))))
            if vy <= 0.01:
                continue
            src_a = hs[y, x, 3]
            if src_a < 160:
                continue
            hx = float(1.0 - smoothstep(root_bleed_px - 10.0, float(root_bleed_px), float(dx)))
            a = int(round(src_a * vy * hx))
            if a >= ALPHA_HAZE_THRESH and pony[y, x, 3] < a:
                pony[y, x, :3] = hs[y, x, :3]
                pony[y, x, 3] = a
                bleed_px_added += 1

    left = clean_haze(left)
    right = clean_haze(right)
    pony = clean_haze(pony)

    # Sanity check: count warm-red ribbon pixels remaining in hair_side_R around the knot zone (y=220..440, x=1450..1560)
    sub = right[220:440, 1450:1560]
    red_leak = int(((sub[..., 3] > 100) & (sub[..., 0].astype(int) - sub[..., 2].astype(int) > 35) & (sub[..., 0].astype(int) - sub[..., 1].astype(int) > 25)).sum())

    return left, right, pony, {"bleedPxAdded": bleed_px_added, "ribbonRedLeakInRightLock": red_leak}


# ---------------------------------------------------------------------------
# 4. hat split (hat_cap + soft inner-lower drop shadow, hat_ribbon)
# ---------------------------------------------------------------------------
def split_hat_with_shadow(hat: np.ndarray, bangs: np.ndarray, hair_side: np.ndarray) -> tuple[np.ndarray, np.ndarray, dict]:
    """Split hat into hat_cap and hat_ribbon (exact eval2 algorithm), then add a soft
    semi-transparent drop shadow beneath hat_cap's inner lower brim onto the bangs area.
    """
    h, w = hat.shape[:2]
    cap = np.zeros_like(hat)
    rib = np.zeros_like(hat)

    # Exact eval2 splitHat pixel classifier (vectorized)
    a = hat[..., 3]
    r = hat[..., 0].astype(np.int32)
    g = hat[..., 1].astype(np.int32)
    b = hat[..., 2].astype(np.int32)
    yy, xx = np.indices((h, w))

    is_warm_red = ((r - b > 14) & (r - g > 8)) | ((r < 95) & (r - b > 6) & (yy < 310))
    in_upper_bow = (xx >= 1512) & (yy < 168) & ((r - b > 4) | (r < 80))
    in_lower_tail = (xx >= 1515) & (yy >= 335) & ((r - b > 6) | (r < 85))
    is_ribbon = (a > 0) & ((xx >= 1602) | ((xx >= 1478) & (is_warm_red | in_upper_bow | in_lower_tail)))
    # Exclude white frill patch inside ribbon box
    is_ribbon &= ~((xx >= 1520) & (xx <= 1550) & (yy >= 220) & (yy <= 250))

    rib[is_ribbon] = hat[is_ribbon]
    cap[(a > 0) & (~is_ribbon)] = hat[(a > 0) & (~is_ribbon)]

    # 22px underlay bleed for hat_ribbon behind white frill (using clean interior crimson color
    # instead of dark outline pixels so X=-30 yaw doesn't show horizontal dark stripes)
    ext_rib = rib.copy()
    for y in range(20, 320):
        xs = np.where(rib[y, 1475:1620, 3] > 180)[0]
        if len(xs) == 0:
            continue
        first_x = 1475 + int(xs[0])
        # Pick the median RGB of warm-red interior pixels within 4..14px right of first_x (avoids dark outline)
        sample_cols = rib[y, first_x + 3 : min(w, first_x + 15)]
        warm = (sample_cols[:, 3] > 200) & (sample_cols[:, 0].astype(int) > 90) & (sample_cols[:, 0].astype(int) - sample_cols[:, 2].astype(int) > 30)
        if np.any(warm):
            src_rgb = np.median(sample_cols[warm, :3], axis=0).astype(np.uint8)
        else:
            src_rgb = np.array([138, 22, 24], dtype=np.uint8)
        for dx in range(1, 23):
            nx = first_x - dx
            if nx < 1450 or cap[y, nx, 3] < 128:
                break
            if ext_rib[y, nx, 3] < 200:
                ext_rib[y, nx, :3] = src_rgb
                ext_rib[y, nx, 3] = 255

    # --- Soft downward cast drop shadow along hat_cap's inner lower edge ---
    # 1. Start from hat_cap opaque mask shifted downward by dy=15px and slightly inward,
    #    blurred softly to emulate a soft contact + cast shadow from the mob-cap frill.
    cap_mask = (cap[..., 3] > 127).astype(np.float32)

    # Two-component shadow: tight contact shadow (dy=7, sigma=6) + soft cast shadow (dy=18, sigma=16)
    def shift_y(m: np.ndarray, dy: int) -> np.ndarray:
        res = np.zeros_like(m)
        if dy > 0:
            res[dy:] = m[:-dy]
        elif dy < 0:
            res[:dy] = m[-dy:]
        else:
            res[:] = m
        return res

    s_contact = cv2.GaussianBlur(shift_y(cap_mask, 8), (0, 0), sigmaX=6.0, sigmaY=6.0)
    s_cast = cv2.GaussianBlur(shift_y(cap_mask, 21), (0, 0), sigmaX=16.0, sigmaY=15.0)
    shadow_raw = np.clip(0.42 * s_contact + 0.36 * s_cast, 0.0, 0.60)

    # 2. Restrict strictly to the lower inner brim region over the hair (never above the hat,
    #    never floating outside the bangs/hair silhouette into the background!).
    #    Build an eroded hair mask (bangs | hair_side) so the shadow stays safely on the hair
    #    even under head rotation (X=±30).
    hair_union = ((bangs[..., 3] > 127) | (hair_side[..., 3] > 127)).astype(np.uint8)
    kernel_erode = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17))
    hair_safe = cv2.erode(hair_union, kernel_erode).astype(np.float32)
    hair_safe = cv2.GaussianBlur(hair_safe, (0, 0), sigmaX=6.0, sigmaY=6.0)

    # Also mask out above the cap's lower-half curve (so shadow only casts downward, not upward above the crown)
    below_top = np.zeros((h, w), dtype=np.float32)
    for x in range(880, 1610):
        ys = np.where(cap[:, x, 3] > 127)[0]
        if len(ys) == 0:
            continue
        y_top, y_bot = int(ys.min()), int(ys.max())
        # Shadow only activates from ~55% down the cap and below y_bot (up to +48px below y_bot)
        y_start = int(y_top + 0.55 * (y_bot - y_top))
        y_end = min(h, y_bot + 52)
        if y_end > y_start:
            below_top[y_start:y_end, x] = 1.0
    below_top = cv2.GaussianBlur(below_top, (0, 0), sigmaX=8.0, sigmaY=8.0)

    # Fade out gracefully near the extreme left/right ear-flap ends (x < 970, x > 1510)
    x_fade = (smoothstep(935.0, 995.0, xx.astype(np.float32)) * (1.0 - smoothstep(1485.0, 1535.0, xx.astype(np.float32))))

    shadow_alpha = np.clip(shadow_raw * hair_safe * below_top * x_fade, 0.0, 0.58)
    # Zero tiny haze (< 6/255) so hat_cap's bounding box stays tight
    shadow_a_u8 = np.round(shadow_alpha * 255.0).astype(np.uint8)
    shadow_a_u8[shadow_a_u8 < 6] = 0

    # Warm dark taupe/brown shadow color that multiplies naturally over blonde hair
    shadow_layer = np.zeros_like(hat)
    shadow_layer[..., 0] = 68
    shadow_layer[..., 1] = 46
    shadow_layer[..., 2] = 32
    shadow_layer[..., 3] = shadow_a_u8

    # Composite crisp hat_cap OVER the soft drop shadow
    cap_with_shadow = alpha_over_u8(shadow_layer, cap)
    ext_rib = clean_haze(ext_rib)

    shadow_only_px = int(((shadow_a_u8 >= 6) & (cap[..., 3] < 128)).sum())
    shadow_max_a = int(shadow_a_u8[cap[..., 3] < 128].max()) if shadow_only_px > 0 else 0

    return cap_with_shadow, ext_rib, {
        "shadowOnlyPx": shadow_only_px,
        "shadowMaxAlpha": shadow_max_a,
        "capOrigBbox": bbox_stats(cap)["rect"],
        "capWithShadowBbox": bbox_stats(cap_with_shadow)["rect"],
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", default="models/flandre")
    parser.add_argument("--hair-side-trim-y", type=int, default=None, help="Optional y threshold to trim hairside-fixed top extension")
    parser.add_argument("--face-temple-inset", type=float, default=56.0)
    parser.add_argument("--hair-back-crown-inset", type=float, default=18.0)
    parser.add_argument("--pony-root-bleed", type=int, default=36)
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    parts_dir = model_dir / "parts"
    backup_dir = parts_dir / "backup"
    fix_dir = parts_dir / "raw" / "hatless-fix"
    backup_dir.mkdir(parents=True, exist_ok=True)

    # Step 1: Backup originals if not already backed up
    backup_targets = ["bangs.png", "hair_side.png", "face_base.png", "hair_back.png", "hat.png"]
    backed_up = []
    for name in backup_targets:
        src = parts_dir / name
        dst = backup_dir / name
        if not dst.exists():
            shutil.copy2(src, dst)
            backed_up.append(name)

    # Load immutable inputs
    bangs_fixed_raw = load_rgba(fix_dir / "bangs-fixed.png")
    hs_fixed_raw = load_rgba(fix_dir / "hairside-fixed.png")
    face_orig = load_rgba(backup_dir / "face_base.png")
    hair_back_orig = load_rgba(backup_dir / "hair_back.png")
    hat_orig = load_rgba(backup_dir / "hat.png")

    # 1. bangs
    bangs = clean_haze(bangs_fixed_raw)
    save_rgba(parts_dir / "bangs.png", bangs)

    # 2. hair_side + split into hair_side_L / hair_side_R / hair_ponytail
    hs_clean = clean_haze(hs_fixed_raw)
    hs_adopted, hs_trim_removed = trim_hair_side_top(hs_clean, args.hair_side_trim_y)
    save_rgba(parts_dir / "hair_side.png", hs_adopted)
    hs_L, hs_R, hs_pony, hs_split_info = split_hair_side(hs_adopted, root_bleed_px=args.pony_root_bleed)
    save_rgba(parts_dir / "hair_side_L.png", hs_L)
    save_rgba(parts_dir / "hair_side_R.png", hs_R)
    save_rgba(parts_dir / "hair_ponytail.png", hs_pony)

    # 3. face_base + neck separation + face_base temple slimming
    face_skin, neck, _ = split_face_and_neck(face_orig)
    face_slim, slim_info = slim_face_temples(face_skin, max_inset=args.face_temple_inset)
    save_rgba(parts_dir / "face_base.png", face_slim)
    save_rgba(parts_dir / "neck.png", neck)

    # 4. hair_back crown silhouette inset (P1)
    hair_back_new, hb_info = inset_hair_back_crown(hair_back_orig, crown_inset_px=args.hair_back_crown_inset)
    save_rgba(parts_dir / "hair_back.png", hair_back_new)

    # 5. hat split into hat_cap (with soft drop shadow) + hat_ribbon
    hat_cap, hat_ribbon, hat_info = split_hat_with_shadow(hat_orig, bangs, hs_adopted)
    save_rgba(parts_dir / "hat_cap.png", hat_cap)
    save_rgba(parts_dir / "hat_ribbon.png", hat_ribbon)

    summary = {
        "backedUpNow": backed_up,
        "params": {
            "hairSideTrimY": args.hair_side_trim_y,
            "faceTempleInset": args.face_temple_inset,
            "hairBackCrownInset": args.hair_back_crown_inset,
            "ponyRootBleed": args.pony_root_bleed,
        },
        "hairSideTrimRemovedPx": hs_trim_removed,
        "hairSideSplit": hs_split_info,
        "faceSlim": slim_info,
        "hairBackInset": hb_info,
        "hatShadow": hat_info,
        "partBboxes": {
            "bangs": bbox_stats(bangs),
            "hair_side": bbox_stats(hs_adopted),
            "hair_side_L": bbox_stats(hs_L),
            "hair_side_R": bbox_stats(hs_R),
            "hair_ponytail": bbox_stats(hs_pony),
            "face_base": bbox_stats(face_slim),
            "neck": bbox_stats(neck),
            "hair_back": bbox_stats(hair_back_new),
            "hat_cap": bbox_stats(hat_cap),
            "hat_ribbon": bbox_stats(hat_ribbon),
        },
    }
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
