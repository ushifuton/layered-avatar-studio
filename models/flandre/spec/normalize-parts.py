"""Normalize Flandre raw layer decomposition outputs onto a single 2496x1664 RGBA canvas.

Usage (from repository root):
    uv run --no-project --with pillow --with numpy python models/flandre/spec/normalize-parts.py

Inputs (read-only):
    models/flandre/source/base.png (or base.original.png once normalized)
    models/flandre/parts/raw/decomp-f1/layer_p01..p04.png  (Canvas A: 2496x1664)
    models/flandre/parts/raw/decomp-f2/layer_p02..p05.png  (Canvas B: 2048x2048 -> 1100x1100 @ 700, 0)
    models/flandre/parts/raw/decomp-f3/layer_p02..p05.png  (Canvas B: 2048x2048 -> 1100x1100 @ 700, 0)
    models/flandre/parts/raw/decomp-f6/layer_p02..p04.png  (Canvas C: 2048x2048 -> 1100x1100 @ 725, 564)
    models/flandre/parts/raw/decomp-vclosed/layer_p03..p04.png  (Canvas B)
    models/flandre/parts/raw/decomp-vhalf/layer_p03..p04.png    (Canvas B)
    models/flandre/parts/raw/decomp-vopen/layer_p04..p05.png    (Canvas B)

Outputs:
    models/flandre/parts/<id>.png  (20 RGBA PNGs at 2496x1664)
    models/flandre/source/base.original.png + base.png (2496x1664 F1 canvas) + normalize.json
    models/flandre/review/assembly/*  (composite, diff maps, expression sheet, contact sheet, anchor sheet, metrics.json)
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

CANVAS_W = 2496
CANVAS_H = 1664
ROI_SIZE = 1100
HEAD_POS = (700, 0)     # Canvas B placement in Canvas A
TORSO_POS = (725, 564)  # Canvas C placement in Canvas A
ALPHA_HAZE_THRESH = 16  # SPEC §5.4: clear low-alpha haze (< 16) so pack-model crops tightly

# Production stack order (back-to-front, matches f-parts-memo.md)
PRODUCTION_PARTS = [
    ("background", "parts/raw/decomp-f1/layer_p01.png", "A"),
    ("wing_left",  "parts/raw/decomp-f1/layer_p02.png", "A"),
    ("wing_right", "parts/raw/decomp-f1/layer_p03.png", "A"),
    ("torso",      "parts/raw/decomp-f6/layer_p02.png", "C"),
    ("skirt",      "parts/raw/decomp-f6/layer_p03.png", "C"),
    ("necktie",    "parts/raw/decomp-f6/layer_p04.png", "C"),
    ("hair_back",  "parts/raw/decomp-f3/layer_p02.png", "B"),
    ("face_base",  "parts/raw/decomp-f2/layer_p02.png", "B"),
    ("hair_side",  "parts/raw/decomp-f3/layer_p03.png", "B"),
    ("eyes",       "parts/raw/decomp-f2/layer_p03.png", "B"),
    ("brows",      "parts/raw/decomp-f2/layer_p04.png", "B"),
    ("mouth",      "parts/raw/decomp-f2/layer_p05.png", "B"),
    ("bangs",      "parts/raw/decomp-f3/layer_p04.png", "B"),
    ("hat",        "parts/raw/decomp-f3/layer_p05.png", "B"),
]

# Expression variants (all on Canvas B)
VARIANT_PARTS = [
    ("eyes_closed",  "parts/raw/decomp-vclosed/layer_p03.png", "B"),
    ("eyes_half",    "parts/raw/decomp-vhalf/layer_p03.png",   "B"),
    ("mouth_open",   "parts/raw/decomp-vopen/layer_p05.png",   "B"),
    ("brows_closed", "parts/raw/decomp-vclosed/layer_p04.png", "B"),
    ("brows_half",   "parts/raw/decomp-vhalf/layer_p04.png",   "B"),
    ("brows_open",   "parts/raw/decomp-vopen/layer_p04.png",   "B"),
]


def load_rgba(path: Path) -> Image.Image:
    return Image.open(path).convert("RGBA")


def clean_haze(arr: np.ndarray, thresh: int = ALPHA_HAZE_THRESH) -> np.ndarray:
    """Zero out stray low-alpha pixels (< thresh) while keeping RGB clean."""
    out = arr.copy()
    low = out[..., 3] < thresh
    out[low] = 0
    return out


def alpha_over_f(bg: np.ndarray, fg: np.ndarray) -> np.ndarray:
    """Porter-Duff source-over for float32 RGBA arrays in [0, 1]."""
    a_f = fg[..., 3:4]
    a_b = bg[..., 3:4]
    out_a = a_f + a_b * (1.0 - a_f)
    out_rgb = (fg[..., :3] * a_f + bg[..., :3] * a_b * (1.0 - a_f)) / np.maximum(out_a, 1e-6)
    return np.concatenate([out_rgb, out_a], axis=-1)


def to_f32(arr: np.ndarray) -> np.ndarray:
    return arr.astype(np.float32) / 255.0


def to_u8(arr: np.ndarray) -> np.ndarray:
    return np.clip(np.round(arr * 255.0), 0, 255).astype(np.uint8)


def shift_y_u8(arr: np.ndarray, dy: int) -> np.ndarray:
    if dy == 0:
        return arr.copy()
    out = np.zeros_like(arr)
    if dy < 0:
        out[: arr.shape[0] + dy] = arr[-dy:]
    else:
        out[dy:] = arr[: arr.shape[0] - dy]
    return out


def place_on_canvas(path: Path, canvas_kind: str, keep_full_alpha: bool = False) -> np.ndarray:
    """Scale and place a raw layer onto the 2496x1664 RGBA canvas."""
    im = load_rgba(path)
    if canvas_kind == "A":
        if im.size != (CANVAS_W, CANVAS_H):
            raise ValueError(f"{path}: expected {CANVAS_W}x{CANVAS_H}, got {im.size}")
        arr = np.array(im, dtype=np.uint8)
    elif canvas_kind in ("B", "C"):
        if im.size != (2048, 2048):
            raise ValueError(f"{path}: expected 2048x2048, got {im.size}")
        scaled = im.resize((ROI_SIZE, ROI_SIZE), Image.Resampling.LANCZOS)
        ox, oy = HEAD_POS if canvas_kind == "B" else TORSO_POS
        arr = np.zeros((CANVAS_H, CANVAS_W, 4), dtype=np.uint8)
        arr[oy : oy + ROI_SIZE, ox : ox + ROI_SIZE] = np.array(scaled, dtype=np.uint8)
    else:
        raise ValueError(f"unknown canvas kind: {canvas_kind}")

    if keep_full_alpha:
        arr[..., 3] = 255
        return arr
    return clean_haze(arr)


def mask_torso_wings(torso: np.ndarray, f1_char: np.ndarray) -> tuple[np.ndarray, int]:
    """Remove left/right crystal wing stubs captured by Canvas C (roi-torso.png).

    decomp-f1/layer_p04.png contains the entire character silhouette with zero wing pixels.
    Dilating f1_char's opaque mask by 2px preserves sleeve anti-aliasing while cleanly
    removing external wing stubs that would otherwise double-draw over wing_left/wing_right.
    """
    char_bin = ((f1_char[..., 3] >= ALPHA_HAZE_THRESH) * 255).astype(np.uint8)
    char_dil = np.array(Image.fromarray(char_bin).filter(ImageFilter.MaxFilter(5))) > 127
    # Soft feather 1px at the boundary to avoid harsh cutoff if anything touches the edge
    char_soft = (
        np.array(
            Image.fromarray((char_dil * 255).astype(np.uint8)).filter(ImageFilter.GaussianBlur(radius=1.0)),
            dtype=np.float32,
        )
        / 255.0
    )
    out = torso.copy()
    removed = int(((out[..., 3] >= ALPHA_HAZE_THRESH) & (~char_dil)).sum())
    new_a = np.round(out[..., 3].astype(np.float32) * char_soft).astype(np.uint8)
    out[..., 3] = new_a
    return clean_haze(out), removed


def fix_bangs_crown(
    bangs: np.ndarray,
    hair_back: np.ndarray,
    hat: np.ndarray,
    f1_char: np.ndarray,
    dy: int = 0,
) -> np.ndarray:
    """Apply vertical nudge (dy) and extend bangs root upward under the hat brim.

    decomp-f3 placed the upper hair crown (y=82..235) into hair_back while decomp-f2
    completed face_base's bald skull up to y=135. Because face_base renders in front of
    hair_back, a 24-51px forehead band appeared between bangs top (y=178..239) and the
    hat brim (y=139..196). Extending bangs strictly above its own upper contour using
    hair_back (under the hat) and f1_char's shadowed crown (in the exposed brim band,
    where hat alpha < 0.02 so zero white hat pixels leak in) closes the forehead gap
    cleanly while keeping the hair root continuous if the hat sways.
    """
    b = to_f32(shift_y_u8(bangs, dy))
    hb = to_f32(hair_back)
    ht = to_f32(hat)
    fc = to_f32(f1_char)

    # Crown mask: strictly above bangs' top contour across bangs' horizontal span
    crown_mask = np.zeros((CANVAS_H, CANVAS_W), dtype=np.float32)
    b_opaq = b[..., 3] > 0.5
    for x in range(950, 1520):
        ys = np.where(b_opaq[:420, x])[0]
        if len(ys) > 0:
            yt = int(ys.min())
            # Overlap 14px behind bangs so the seam is completely invisible
            crown_mask[70 : yt + 14, x] = 1.0
    crown_mask = (
        np.array(
            Image.fromarray(to_u8(crown_mask)).filter(ImageFilter.GaussianBlur(radius=2.0)),
            dtype=np.float32,
        )
        / 255.0
    )

    # Color of crown:
    # - Strictly outside hat (hat alpha < 0.02): use f1_char (exact shadowed hair under brim)
    # - Along hat AA edge (0.02 <= hat alpha < 0.95): darken hair_back to ~0.62x (no white hat leak, no bright rim)
    # - Deep under hat (hat alpha >= 0.95): smoothly transition to clean hair_back for hat-sway margin
    strictly_outside_hat = (ht[..., 3] < 0.02).astype(np.float32)
    hat_deep = (
        np.array(
            Image.fromarray(((ht[..., 3] > 0.95) * 255).astype(np.uint8))
            .filter(ImageFilter.MinFilter(7))
            .filter(ImageFilter.GaussianBlur(radius=3.0)),
            dtype=np.float32,
        )
        / 255.0
    )
    # Estimate smooth darkened hair_back color under the brim edge
    hb_shaded = hb[..., :3] * np.array([0.62, 0.57, 0.52], dtype=np.float32)
    under_hat_rgb = hb[..., :3] * hat_deep[..., None] + hb_shaded * (1.0 - hat_deep[..., None])

    # Feather strictly_outside_hat inward slightly only from outside
    crown_rgb = (
        fc[..., :3] * strictly_outside_hat[..., None]
        + under_hat_rgb * (1.0 - strictly_outside_hat[..., None])
    )
    crown = np.concatenate([crown_rgb, (hb[..., 3] * crown_mask)[..., None]], axis=-1)
    combined = alpha_over_f(crown, b)
    return clean_haze(to_u8(combined))


def normalize_source_base(model_dir: Path, f1_comp_rgb: np.ndarray) -> dict:
    """Follow tenshi's normalize convention so pack-model and PreviewApp match 2496x1664."""
    src_dir = model_dir / "source"
    base_png = src_dir / "base.png"
    orig_png = src_dir / "base.original.png"
    norm_json = src_dir / "normalize.json"

    if not orig_png.exists():
        shutil.copy2(base_png, orig_png)

    orig_im = Image.open(orig_png)
    ow, oh = orig_im.size
    orig_sha = hashlib.sha256(orig_png.read_bytes()).hexdigest()

    Image.fromarray(f1_comp_rgb).save(base_png)
    info = {
        "original": "source/base.original.png",
        "originalSize": [ow, oh],
        "originalSha256": orig_sha,
        "canvas": [CANVAS_W, CANVAS_H],
        "method": "F1 Layer Decomposition full-canvas composite (decomp-f1 layer_p01..p04)",
        "roiPlacements": {
            "CanvasA": {"size": [CANVAS_W, CANVAS_H], "offset": [0, 0], "scale": 1.0},
            "CanvasB_head": {"rawSize": [2048, 2048], "placedSize": [ROI_SIZE, ROI_SIZE], "offset": list(HEAD_POS), "scale": ROI_SIZE / 2048.0},
            "CanvasC_torso": {"rawSize": [2048, 2048], "placedSize": [ROI_SIZE, ROI_SIZE], "offset": list(TORSO_POS), "scale": ROI_SIZE / 2048.0},
        },
        "note": "Original Neo asset (2900x2015) is preserved untouched at source/base.original.png. source/base.png holds the 2496x1664 F1 reference composite so pack-model and PreviewApp align 1:1 with normalized parts.",
    }
    norm_json.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    return info


def bbox_info(arr: np.ndarray) -> dict:
    nz = np.argwhere(arr[..., 3] > 0)
    if len(nz) == 0:
        return {"rect": [0, 0, 0, 0], "opaquePx": 0}
    x0, y0 = int(nz[:, 1].min()), int(nz[:, 0].min())
    x1, y1 = int(nz[:, 1].max()), int(nz[:, 0].max())
    return {
        "rect": [x0, y0, x1 - x0 + 1, y1 - y0 + 1],
        "opaquePx": int((arr[..., 3] > 127).sum()),
        "nonZeroPx": int(len(nz)),
    }


def make_contact_sheet(parts_map: dict[str, np.ndarray], order: list[str], out_path: Path, cols: int = 5) -> None:
    """Create a labeled contact sheet showing every normalized part on a checkerboard."""
    tw, th = 420, 300
    rows = (len(order) + cols - 1) // cols
    sheet = Image.new("RGB", (cols * tw, rows * th), (30, 32, 36))
    draw = ImageDraw.Draw(sheet)

    # Checkerboard tile
    ck = np.zeros((th - 28, tw - 8, 3), dtype=np.uint8)
    yy, xx = np.indices((th - 28, tw - 8))
    ck[((xx // 12 + yy // 12) % 2) == 0] = (195, 198, 204)
    ck[((xx // 12 + yy // 12) % 2) == 1] = (160, 164, 172)

    for idx, pid in enumerate(order):
        gx = (idx % cols) * tw + 4
        gy = (idx // cols) * th + 4
        arr = parts_map[pid]
        # Thumbnail full canvas preserving aspect (3:2 -> 412x272)
        im = Image.fromarray(arr).resize((tw - 8, th - 28), Image.Resampling.LANCZOS)
        im_arr = np.array(im, dtype=np.float32) / 255.0
        a = im_arr[..., 3:4]
        comp = im_arr[..., :3] * a + (ck.astype(np.float32) / 255.0) * (1.0 - a)
        sheet.paste(Image.fromarray(to_u8(comp)), (gx, gy + 24))
        draw.rectangle([gx, gy, gx + tw - 8, gy + 24], fill=(20, 22, 26))
        bb = bbox_info(arr)["rect"]
        draw.text((gx + 6, gy + 6), f"{idx + 1:02d} {pid} [{bb[2]}x{bb[3]}]", fill=(240, 240, 240))

    sheet.save(out_path)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model-dir", default="models/flandre")
    parser.add_argument("--bangs-dy", type=int, default=0, help="Vertical nudge for bangs in final canvas px (negative = up)")
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    parts_dir = model_dir / "parts"
    review_dir = model_dir / "review" / "assembly"
    parts_dir.mkdir(parents=True, exist_ok=True)
    review_dir.mkdir(parents=True, exist_ok=True)

    # Load F1 character layer (for torso wing-stub masking, crown shadow, and F1 composite baseline)
    f1_char = place_on_canvas(model_dir / "parts/raw/decomp-f1/layer_p04.png", "A")

    parts_map: dict[str, np.ndarray] = {}
    for pid, rel, kind in PRODUCTION_PARTS:
        parts_map[pid] = place_on_canvas(model_dir / rel, kind, keep_full_alpha=(pid == "background"))
    for pid, rel, kind in VARIANT_PARTS:
        parts_map[pid] = place_on_canvas(model_dir / rel, kind)

    # Clean torso external wing stubs
    torso_clean, wing_stub_px = mask_torso_wings(parts_map["torso"], f1_char)
    parts_map["torso"] = torso_clean

    # Save raw-bangs composite before crown fix for comparison metrics
    raw_bangs = parts_map["bangs"].copy()
    parts_map["bangs"] = fix_bangs_crown(
        raw_bangs, parts_map["hair_back"], parts_map["hat"], f1_char, dy=args.bangs_dy
    )

    # Write all 20 normalized PNGs to models/flandre/parts/<id>.png
    all_order = [p[0] for p in PRODUCTION_PARTS] + [p[0] for p in VARIANT_PARTS]
    part_stats = {}
    for pid in all_order:
        out_file = parts_dir / f"{pid}.png"
        Image.fromarray(parts_map[pid]).save(out_file)
        part_stats[pid] = bbox_info(parts_map[pid])

    # Build F1 composite (ground-truth 2496x1664 baseline)
    f1_comp = to_f32(parts_map["background"])
    for lay in (parts_map["wing_left"], parts_map["wing_right"], f1_char):
        f1_comp = alpha_over_f(f1_comp, to_f32(lay))
    f1_rgb = to_u8(f1_comp[..., :3])

    # Normalize source/base.png (preserving base.original.png)
    norm_info = normalize_source_base(model_dir, f1_rgb)

    # Build normalized 14-layer full composite
    norm_comp = to_f32(parts_map["background"])
    for pid, _, _ in PRODUCTION_PARTS[1:]:
        norm_comp = alpha_over_f(norm_comp, to_f32(parts_map[pid]))
    norm_rgb = to_u8(norm_comp[..., :3])

    # Also build raw-bangs (dy=0, no crown fix) composite for before/after metric
    raw_comp = to_f32(parts_map["background"])
    for pid, _, _ in PRODUCTION_PARTS[1:]:
        lay = raw_bangs if pid == "bangs" else parts_map[pid]
        raw_comp = alpha_over_f(raw_comp, to_f32(lay))
    raw_rgb = to_u8(raw_comp[..., :3])

    # Load original artwork resized to 2496x1664 for comparison
    orig_resized = np.array(
        Image.open(model_dir / "source/base.original.png").convert("RGB").resize((CANVAS_W, CANVAS_H), Image.Resampling.LANCZOS),
        dtype=np.uint8,
    )

    # Compute numerical metrics
    def calc_metrics(a: np.ndarray, b: np.ndarray, mask: np.ndarray | None = None) -> dict:
        diff = np.abs(a.astype(np.float32) - b.astype(np.float32))
        if mask is not None:
            diff = diff[mask]
        mae = float(diff.mean())
        rmse = float(np.sqrt((diff ** 2).mean()))
        p95 = float(np.percentile(diff, 95))
        p99 = float(np.percentile(diff, 99))
        mx = float(diff.max())
        return {"mae": round(mae, 4), "rmse": round(rmse, 4), "p95": round(p95, 2), "p99": round(p99, 2), "max": round(mx, 2)}

    char_mask = f1_char[..., 3] > 127
    head_mask = np.zeros((CANVAS_H, CANVAS_W), dtype=bool)
    head_mask[0:900, 820:1720] = True
    head_char_mask = head_mask & char_mask
    torso_mask = np.zeros((CANVAS_H, CANVAS_W), dtype=bool)
    torso_mask[600:1664, 820:1720] = True
    torso_char_mask = torso_mask & char_mask

    metrics = {
        "canvas": [CANVAS_W, CANVAS_H],
        "bangsDy": args.bangs_dy,
        "bangsCrownFixed": True,
        "torsoWingStubPxRemoved": wing_stub_px,
        "alphaHazeThreshold": ALPHA_HAZE_THRESH,
        "vsF1Composite": {
            "fullCanvas": calc_metrics(norm_rgb, f1_rgb),
            "characterOnly": calc_metrics(norm_rgb, f1_rgb, char_mask),
            "headRegion": calc_metrics(norm_rgb, f1_rgb, head_char_mask),
            "torsoRegion": calc_metrics(norm_rgb, f1_rgb, torso_char_mask),
            "beforeCrownFix_fullCanvas": calc_metrics(raw_rgb, f1_rgb),
            "beforeCrownFix_headRegion": calc_metrics(raw_rgb, f1_rgb, head_char_mask),
        },
        "vsOriginalResized": {
            "fullCanvas": calc_metrics(norm_rgb, orig_resized),
            "f1CompositeVsOriginal": calc_metrics(f1_rgb, orig_resized),
        },
        "parts": part_stats,
    }

    # Save verification images to models/flandre/review/assembly/
    Image.fromarray(norm_rgb).save(review_dir / "composite-normalized.png")
    Image.fromarray(f1_rgb).save(review_dir / "composite-f1-ref.png")

    # Side-by-side comparison + 5x amplified diff heatmap
    diff_abs = np.abs(norm_rgb.astype(np.float32) - f1_rgb.astype(np.float32))
    diff_amp = np.clip(diff_abs * 5.0, 0, 255).astype(np.uint8)
    sbs_w, sbs_h = 832, 555  # 1/3 scale
    sbs = Image.new("RGB", (sbs_w * 3, sbs_h + 32), (20, 22, 26))
    draw = ImageDraw.Draw(sbs)
    for i, (lbl, arr) in enumerate([
        ("F1 Composite (Ref)", f1_rgb),
        (f"Normalized 14-Layer (MAE={metrics['vsF1Composite']['fullCanvas']['mae']:.2f})", norm_rgb),
        ("Abs Diff x5", diff_amp),
    ]):
        sbs.paste(Image.fromarray(arr).resize((sbs_w, sbs_h), Image.Resampling.LANCZOS), (i * sbs_w, 32))
        draw.text((i * sbs_w + 10, 8), lbl, fill=(255, 255, 0))
    sbs.save(review_dir / "compare-vs-f1.png")

    # Head zoom comparison (F1 vs raw-bangs vs normalized)
    x0, y0, x1, y1 = 920, 60, 1620, 660
    hw, hh = x1 - x0, y1 - y0
    hcmp = Image.new("RGB", (hw * 3, hh + 32), (20, 22, 26))
    hdraw = ImageDraw.Draw(hcmp)
    for i, (lbl, arr) in enumerate([
        ("F1 Ref (Head)", f1_rgb[y0:y1, x0:x1]),
        (f"Raw Bangs (Head MAE={metrics['vsF1Composite']['beforeCrownFix_headRegion']['mae']:.2f})", raw_rgb[y0:y1, x0:x1]),
        (f"Fixed Bangs dy={args.bangs_dy} (Head MAE={metrics['vsF1Composite']['headRegion']['mae']:.2f})", norm_rgb[y0:y1, x0:x1]),
    ]):
        hcmp.paste(Image.fromarray(arr), (i * hw, 32))
        hdraw.text((i * hw + 10, 8), lbl, fill=(255, 255, 0))
    hcmp.save(review_dir / "compare-head-zoom.png")

    # Expression variant sheet (neutral, eyes_closed, eyes_half, mouth_open)
    def render_expr(eye_id: str, brow_id: str, mouth_id: str) -> np.ndarray:
        c = to_f32(parts_map["background"])
        for pid, _, _ in PRODUCTION_PARTS[1:]:
            if pid == "eyes":
                lay = parts_map[eye_id]
            elif pid == "brows":
                lay = parts_map[brow_id]
            elif pid == "mouth":
                lay = parts_map[mouth_id]
            else:
                lay = parts_map[pid]
            c = alpha_over_f(c, to_f32(lay))
        return to_u8(c[..., :3])

    ex0, ey0, ex1, ey1 = 960, 220, 1560, 720
    ew, eh = ex1 - ex0, ey1 - ey0
    esheet = Image.new("RGB", (ew * 4, eh + 32), (20, 22, 26))
    edraw = ImageDraw.Draw(esheet)
    expr_specs = [
        ("neutral", "eyes", "brows", "mouth"),
        ("eyes_closed", "eyes_closed", "brows", "mouth"),
        ("eyes_half", "eyes_half", "brows", "mouth"),
        ("mouth_open", "eyes", "brows", "mouth_open"),
    ]
    for i, (lbl, eid, bid, mid) in enumerate(expr_specs):
        img = render_expr(eid, bid, mid)[ey0:ey1, ex0:ex1]
        esheet.paste(Image.fromarray(img), (i * ew, 32))
        edraw.text((i * ew + 10, 8), lbl, fill=(255, 255, 0))
    esheet.save(review_dir / "expressions-check.png")

    # Contact sheet of all 20 normalized parts
    make_contact_sheet(parts_map, all_order, review_dir / "contact-sheet.png", cols=5)

    # Save metrics JSON
    (review_dir / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(metrics["vsF1Composite"], indent=2))
    print(json.dumps(metrics["vsOriginalResized"], indent=2))
    print(f"Wrote {len(all_order)} normalized parts to {parts_dir}")
    print(f"Wrote review artifacts to {review_dir}")
    print(f"Normalized source/base.png: {norm_info['canvas']} (original preserved at {norm_info['original']})")


if __name__ == "__main__":
    main()
