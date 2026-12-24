"""Stage 2b: parts made in code (`method: programmatic`).

    blush        soft pink cheek gradient with fine diagonal hatching (overlay driven by `blush`)
    skirt_back   inner back of the skirt: skirt_front's silhouette, slightly inset and darkened
    fx_sweat / fx_anger   small vector marks (optional)

Positions come from the measured anchors and ROIs, so the code is model-independent as long as
the anchors exist.
"""
from __future__ import annotations

import cv2
import numpy as np

from .canvas import read_rgba, rect_mask, write_png
from .spec import Model, SpecError


def _canvas(model: Model) -> tuple[int, int]:
    base = model.load_base()
    return base.shape[1], base.shape[0]


def blush(model: Model) -> np.ndarray:
    w, h = _canvas(model)
    A = model.spec["anchorPoints"]
    out = np.zeros((h, w, 4), np.float32)
    eye_dist = abs(A["eye_center_R"][0] - A["eye_center_L"][0])
    rx, ry = int(eye_dist * 0.26), int(eye_dist * 0.14)
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    for side in ("L", "R"):
        ex, ey = A[f"eye_center_{side}"]
        cx, cy = ex - (8 if side == "L" else -8), ey + int(eye_dist * 0.27)
        d = ((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2
        soft = np.clip(1 - d, 0, 1) ** 1.5 * 0.55                         # radial gradient
        hatch = ((xx + yy) % 7 < 1.6) & (d < 0.55)                         # fine diagonal strokes
        a = np.maximum(soft, np.where(hatch, 0.75 * np.clip(1 - d / 0.55, 0, 1), 0))
        col = np.where(hatch[..., None], np.array([225, 95, 110], np.float32), np.array([245, 140, 150], np.float32))
        take = a > out[..., 3]
        out[take, :3] = col[take]
        out[..., 3] = np.maximum(out[..., 3], a)
    face = rect_mask(model.roi_rect("face", (w, h)), (w, h))
    out[~face] = 0
    res = np.zeros((h, w, 4), np.uint8)
    res[..., :3] = out[..., :3].round().astype(np.uint8)
    res[..., 3] = (out[..., 3] * 255).round().astype(np.uint8)
    return res


def skirt_back(model: Model, inset: int = 10, darken: float = 0.55) -> np.ndarray:
    src = model.root / "parts" / "skirt_front.png"
    if not src.is_file():
        raise SpecError("skirt_back depends on parts/skirt_front.png (finalize skirt_front first)")
    front = read_rgba(src)
    solid = front[..., 3] > 128
    # fill holes (trimmed spots inside the skirt)
    ff = solid.astype(np.uint8).copy()
    cv2.floodFill(ff, np.zeros((ff.shape[0] + 2, ff.shape[1] + 2), np.uint8), (0, 0), 2)
    solid = solid | (ff == 0)
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * inset + 1, 2 * inset + 1))
    inner = cv2.erode(solid.astype(np.uint8), k).astype(bool)
    # Flat inner colour: the skirt's median blue, darkened, with a gentle top-to-bottom gradient.
    blue = np.median(front[solid & (front[..., 2] > front[..., 0])][:, :3], axis=0) if solid.any() else np.array([40, 100, 170])
    ys = np.nonzero(inner)[0]
    out = np.zeros_like(front)
    if not len(ys):
        return out
    t = np.clip((np.arange(front.shape[0]) - ys.min()) / max(1, ys.max() - ys.min()), 0, 1)[:, None]
    shade = (darken * (0.85 + 0.15 * t))[..., None]
    col = np.broadcast_to(blue[None, None, :] * shade, front.shape[:2] + (3,))
    out[inner, :3] = np.clip(col[inner], 0, 255).round().astype(np.uint8)
    out[inner, 3] = 255
    return out


def fx_sweat(model: Model) -> np.ndarray:
    w, h = _canvas(model)
    x, y, rw, rh = model.roi_rect("head", (w, h))
    out = np.zeros((h, w, 4), np.uint8)
    cx, cy = x + int(rw * 0.86), y + int(rh * 0.42)
    pts = np.array([[cx, cy - 26], [cx + 13, cy + 4], [cx, cy + 16], [cx - 13, cy + 4]], np.int32)
    cv2.fillPoly(out, [pts], (170, 220, 250, 255), cv2.LINE_AA)
    cv2.circle(out, (cx, cy + 4), 13, (170, 220, 250, 255), -1, cv2.LINE_AA)
    cv2.polylines(out, [pts], True, (60, 110, 160, 255), 2, cv2.LINE_AA)
    cv2.circle(out, (cx - 4, cy + 2), 3, (255, 255, 255, 255), -1, cv2.LINE_AA)
    return out


def fx_anger(model: Model) -> np.ndarray:
    w, h = _canvas(model)
    x, y, rw, rh = model.roi_rect("head", (w, h))
    out = np.zeros((h, w, 4), np.uint8)
    cx, cy, r = x + int(rw * 0.80), y + int(rh * 0.22), 16
    for dx, dy in ((-1, -1), (1, -1), (-1, 1), (1, 1)):
        p0 = (cx + dx * 4, cy + dy * r)
        p1 = (cx + dx * r, cy + dy * 4)
        cv2.line(out, p0, (cx + dx * 4, cy + dy * 4), (220, 40, 50, 255), 5, cv2.LINE_AA)
        cv2.line(out, p1, (cx + dx * 4, cy + dy * 4), (220, 40, 50, 255), 5, cv2.LINE_AA)
    return out


MAKERS = {"blush": blush, "skirt_back": skirt_back, "fx_sweat": fx_sweat, "fx_anger": fx_anger}


def make(model: Model, part_id: str) -> dict:
    p = model.parts.get(part_id)
    if p is None or p["extract"].get("method") != "programmatic":
        raise SpecError(f"'{part_id}' is not a programmatic part")
    if part_id not in MAKERS:
        raise SpecError(f"no maker for '{part_id}'")
    img = MAKERS[part_id](model)
    write_png(model.root / "parts" / f"{part_id}.png", img)
    return {"id": part_id, "px": int((img[..., 3] > 0).sum())}


def targets(model: Model) -> list[str]:
    return [p["id"] for p in model.spec["parts"] if p.get("extract", {}).get("method") == "programmatic"]
