"""A small synthetic cel-shaded "character" with known layers, masks and spec.

Canvas 512x768 (2:3) on the #808080 fallback gray. Every layer is drawn complete (including the
parts that later get hidden), so tests know the ground truth that 🍌3 is supposed to return.
"""
from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
import pytest

W, H = 512, 768
GRAY = (128, 128, 128)
OUTLINE = (30, 24, 40)


def _layer() -> np.ndarray:
    return np.zeros((H, W, 4), np.uint8)


def _ellipse(img, center, axes, color, outline=True, angle=0):
    cv2.ellipse(img, center, axes, angle, 0, 360, (*color, 255), -1, cv2.LINE_AA)
    if outline:
        cv2.ellipse(img, center, axes, angle, 0, 360, (*OUTLINE, 255), 2, cv2.LINE_AA)


def build_layers() -> dict[str, np.ndarray]:
    L = {}
    hair = _layer()
    _ellipse(hair, (256, 300), (150, 260), (40, 110, 210))
    for x in range(140, 380, 28):
        cv2.line(hair, (x, 150), (x + 10, 540), (*(25, 80, 170), 255), 2, cv2.LINE_AA)
    L["hair_back"] = hair

    body = _layer()
    cv2.rectangle(body, (150, 330), (362, 690), (*(238, 238, 242), 255), -1)
    cv2.rectangle(body, (150, 330), (362, 690), (*OUTLINE, 255), 2)
    for y in range(380, 680, 45):
        cv2.line(body, (175, y), (337, y + 12), (*(200, 200, 214), 255), 3, cv2.LINE_AA)
    cv2.circle(body, (256, 420), 14, (*(210, 40, 50), 255), -1, cv2.LINE_AA)
    L["body"] = body

    head = _layer()
    _ellipse(head, (256, 230), (95, 115), (250, 222, 205))
    cv2.ellipse(head, (256, 290), (22, 6), 0, 0, 180, (*(190, 90, 90), 255), 2, cv2.LINE_AA)
    L["head_base"] = head

    for side, cx in (("L", 218), ("R", 294)):
        eye = _layer()
        _ellipse(eye, (cx, 228), (20, 14), (255, 255, 255))
        cv2.circle(eye, (cx, 228), 9, (*(190, 30, 40), 255), -1, cv2.LINE_AA)
        cv2.circle(eye, (cx - 3, 224), 3, (255, 255, 255, 255), -1, cv2.LINE_AA)
        L[f"eye_{side}"] = eye
        brow = _layer()
        cv2.ellipse(brow, (cx, 205), (24, 10), 0, 200, 340, (*(40, 70, 150), 255), 4, cv2.LINE_AA)
        L[f"brow_{side}"] = brow

    bangs = _layer()
    pts = np.array([[160, 120], [352, 120], [352, 175], [300, 160], [256, 198], [212, 160], [160, 175]], np.int32)
    cv2.fillPoly(bangs, [pts], (*(50, 125, 225), 255), cv2.LINE_AA)
    cv2.polylines(bangs, [pts], True, (*OUTLINE, 255), 2, cv2.LINE_AA)
    L["bangs"] = bangs
    return L


Z = {"hair_back": 10, "body": 70, "head_base": 110, "eye_L": 120, "eye_R": 120,
     "brow_L": 130, "brow_R": 130, "bangs": 150}


def composite(layers: dict[str, np.ndarray], bg=GRAY) -> np.ndarray:
    out = np.zeros((H, W, 3), np.float32)
    out[:] = bg
    for name in sorted(layers, key=lambda n: Z[n]):
        a = layers[name][..., 3:4].astype(np.float32) / 255.0
        out = layers[name][..., :3] * a + out * (1 - a)
    rgba = np.dstack([out.round().astype(np.uint8), np.full((H, W), 255, np.uint8)])
    return rgba


def visible_masks(layers: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    out = {}
    for name in layers:
        m = layers[name][..., 3] > 127
        for other in layers:
            if Z[other] > Z[name]:
                m &= ~(layers[other][..., 3] > 127)
        out[name] = m
    return out


ROIS = {"head": [150, 100, 212, 260], "face": [170, 180, 172, 140], "eyes": [190, 205, 132, 46],
        "eye_L": [196, 212, 44, 32], "eye_R": [272, 212, 44, 32], "mouth": [226, 278, 60, 24]}


def part(id_, z, method, owner, roi="full", align="ecc", group=None, desc=None, max_gen=1.0,
         allow=None, default_visible=True, cc_min=None, review=False):
    return {"id": id_, "zIndex": z, "parentId": None, "role": "x", "clipTo": None, "defaultVisible": default_visible,
            "extract": {"method": method, "owner": owner, "extractGroup": group, "roi": roi, "desc": desc,
                        "hidden": [], "marginPx": 0, "marginUnder": [], "maxGenRatio": max_gen, "align": align,
                        "ccMin": cc_min, "review": review, "dependsOn": [], "variantOf": None, "allowRoi": allow},
            "rigHints": {}}


def spec() -> dict:
    return {
        "schemaVersion": 3,
        "canvas": {"aspect": "2:3", "recommended": [W, H], "max": [4096, 6144], "source": "source/base.png",
                   "fallbackBackground": "#808080", "rois": ROIS,
                   "genAspects": ["1:1", "2:3", "3:2", "3:4", "4:3", "9:16", "16:9"]},
        "align": {"ccMin": {"ecc": 0.9, "ecc_edge": 0.85, "variant_anchor": 0.9}, "maxScaleDeviation": 0.03, "maxAttempts": 2},
        "anchors": {"head_center": "x"},
        "extractGroups": {
            "brows": {"owner": "agy", "members": ["brow_L", "brow_R"], "roi": "face", "method": "generate_hidden",
                      "desc": "Both eyebrows ONLY", "hidden": [], "align": "ecc_edge", "maxGenRatio": 0.7,
                      "split": "left_right", "ccMin": 0.75, "review": True, "cut": None},
            "face_eye_closed": {"owner": "agy", "members": ["eye_closed_L", "eye_closed_R"], "roi": "face",
                                "method": "generate_variant", "desc": "Same face with eyes closed", "hidden": [],
                                "align": "variant_anchor", "maxGenRatio": 1, "split": "left_right", "ccMin": None,
                                "review": False, "cut": "lash_only"},
        },
        "parts": [
            part("hair_back", 10, "generate_hidden", "agy", desc="Back hair ONLY", max_gen=0.6),
            part("body", 70, "generate_hidden", "agy", desc="White body ONLY", max_gen=0.5),
            part("head_base", 110, "generate_hidden", "agy", roi="head", desc="Head skin ONLY", max_gen=0.6),
            part("eye_L", 120, "crop_mask", "claude", roi="eyes", align="none"),
            part("eye_R", 120, "crop_mask", "claude", roi="eyes", align="none"),
            part("brow_L", 130, "generate_hidden", "agy", group="brows"),
            part("brow_R", 130, "generate_hidden", "agy", group="brows"),
            part("bangs", 150, "generate_hidden", "agy", roi="head", desc="Bangs ONLY", max_gen=0.3),
            part("eye_closed_L", 129, "generate_variant", "agy", group="face_eye_closed", allow="eye_L", default_visible=False),
            part("eye_closed_R", 129, "generate_variant", "agy", group="face_eye_closed", allow="eye_R", default_visible=False),
        ],
    }


def write_model(root: Path, base: np.ndarray, masks: dict[str, np.ndarray] | None = None, spec_doc: dict | None = None) -> Path:
    from layered_toolkit.canvas import write_png

    (root / "spec").mkdir(parents=True, exist_ok=True)
    (root / "spec" / "parts.json").write_text(json.dumps(spec_doc or spec()), encoding="utf-8")
    write_png(root / "source" / "base.png", base)
    for name, m in (masks or {}).items():
        write_png(root / "spec" / "masks" / "visible" / f"{name}.png", m)
    return root


@pytest.fixture
def layers():
    return build_layers()


@pytest.fixture
def model_dir(tmp_path, layers):
    return write_model(tmp_path / "model", composite(layers), visible_masks(layers))


def simulate_generation(full_layer: np.ndarray, rect: list[int], aspect_size: tuple[int, int],
                        dx: float, dy: float, scale: float, opaque_bg=None, noise=2.0, seed=0) -> np.ndarray:
    """What 🍌3 might return: the ROI crop of the complete layer, slightly shifted/scaled,
    resampled to a generator size, with mild color noise."""
    x, y, w, h = rect
    canvas = np.zeros((h, w, 4), np.uint8)
    sx0, sy0, sx1, sy1 = max(x, 0), max(y, 0), min(x + w, W), min(y + h, H)
    canvas[sy0 - y:sy1 - y, sx0 - x:sx1 - x] = full_layer[sy0:sy1, sx0:sx1]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), 0.0, scale)
    m[0, 2] += dx
    m[1, 2] += dy
    f = canvas.astype(np.float32)
    f[..., :3] *= f[..., 3:4] / 255.0
    f = cv2.warpAffine(f, m, (w, h), flags=cv2.INTER_CUBIC, borderValue=(0, 0, 0, 0))
    f = cv2.resize(f, aspect_size, interpolation=cv2.INTER_AREA if aspect_size[0] < w else cv2.INTER_CUBIC)
    a = np.clip(f[..., 3:4], 0, 255)
    rgb = np.where(a > 0.5, f[..., :3] * 255.0 / np.maximum(a, 1e-6), 0)
    rng = np.random.default_rng(seed)
    rgb = rgb + rng.normal(0, noise, rgb.shape)
    out = np.dstack([np.clip(rgb, 0, 255), a]).round().astype(np.uint8)
    if opaque_bg is not None:
        af = out[..., 3:4].astype(np.float32) / 255.0
        out[..., :3] = (out[..., :3] * af + np.array(opaque_bg) * (1 - af)).round().astype(np.uint8)
        out[..., 3] = 255
    return out
