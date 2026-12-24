"""Stage 1: acceptance checks for source/base.png (SPEC §3) and a measuring grid."""
from __future__ import annotations

import json
from dataclasses import asdict, dataclass, field
from pathlib import Path

import cv2
import numpy as np

from .canvas import write_png
from .spec import Model

MANUAL_CHECKS = [
    "正面向きの全身（頭頂から靴まで）。足は肩幅くらいに開き、脚の間に隙間がある",
    "目は普通に開いている、黒目は正面、口は閉じて自然、眉は普通",
    "腕は体の横に下ろし、胴体・スカートと隙間がある。手は体に重なっていない。後ろ手ではない",
    "襟とリボンの上に首が少し見えている",
    "前髪が目と眉を隠しすぎていない（まつ毛の上の線が見える）。横髪は肩の前",
    "衣装: 桃の帽子・白ブラウスと赤リボン・青スカート・虹色の飾りのエプロン・腰の後ろの大リボン。剣は無い",
    "白いブラウスと白いエプロンの境目に線か影がある",
    "パーツの境目をまたぐ強い影が無い。影・床・エフェクト・文字・サインが無い",
    "帽子の後ろのつばが頭の後ろに見えるか（見えるなら hat_back を必須にする）",
]


@dataclass
class Check:
    id: str
    ok: bool
    severity: str  # "fail" or "warn"
    detail: str


@dataclass
class IntakeReport:
    size: list[int]
    background: str
    foreground_bbox: list[int]
    checks: list[Check] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return all(c.ok or c.severity != "fail" for c in self.checks)


def analyze(rgba: np.ndarray, spec: dict) -> tuple[IntakeReport, np.ndarray]:
    h, w = rgba.shape[:2]
    canvas = spec["canvas"]
    rec_w, rec_h = canvas.get("recommended", [2048, 3072])
    max_w, max_h = canvas.get("max", [4096, 6144])
    checks: list[Check] = []

    checks.append(Check("aspect", w * 3 == h * 2, "fail", f"{w}x{h}（2:3 ちょうどが必要）"))
    checks.append(Check("min_size", w >= rec_w and h >= rec_h, "warn", f"推奨 {rec_w}x{rec_h} 以上"))
    checks.append(Check("max_size", w <= max_w and h <= max_h, "fail", f"上限 {max_w}x{max_h}"))

    a = rgba[..., 3]
    b = max(2, int(round(min(h, w) * 0.01)))
    border = np.concatenate([rgba[:b].reshape(-1, 4), rgba[-b:].reshape(-1, 4),
                             rgba[:, :b].reshape(-1, 4), rgba[:, -b:].reshape(-1, 4)])
    if (a < 255).mean() > 0.01:
        background = "transparent"
        fg = a > 16
        checks.append(Check("background", float((border[:, 3] < 16).mean()) > 0.98, "fail",
                            "背景は透明（ふちの 98% 以上が透明であること）"))
    else:
        color = np.median(border[:, :3], axis=0)
        spread = float(np.median(np.abs(border[:, :3].astype(int) - color).max(axis=1)))
        hexc = "#%02x%02x%02x" % tuple(int(v) for v in color)
        background = f"opaque {hexc}"
        fg = np.abs(rgba[..., :3].astype(int) - color).max(axis=2) > 24
        fg = cv2.morphologyEx(fg.astype(np.uint8), cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)).astype(bool)
        is_white = bool((color > 235).all())
        is_gray = bool((np.abs(color - 128) <= 24).all())
        checks.append(Check("background_uniform", spread <= 6, "fail", f"背景の色のばらつき {spread:.0f}（6 以下）"))
        checks.append(Check("background_not_white", not is_white, "fail", f"背景 {hexc}: 白は不可（白い衣装と区別できない）"))
        checks.append(Check("background_gray", is_gray or is_white, "warn", f"背景 {hexc}: 中間グレー #808080 を推奨"))

    ys, xs = np.nonzero(fg)
    if len(xs) == 0:
        checks.append(Check("foreground", False, "fail", "前景が見つからない"))
        return IntakeReport([w, h], background, [0, 0, 0, 0], checks), fg
    x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    margins = {"left": x0 / w, "right": (w - x1) / w, "top": y0 / h, "bottom": (h - y1) / h}
    low = {k: v for k, v in margins.items() if v < 0.04}
    checks.append(Check("margin", not low, "fail",
                        "余白 " + ", ".join(f"{k} {v:.1%}" for k, v in margins.items()) + "（各 4% 以上）"))
    return IntakeReport([w, h], background, [x0, y0, x1 - x0, y1 - y0], checks), fg


def grid_image(rgba: np.ndarray, step: int = 64) -> np.ndarray:
    """base composited on the fallback gray, with a labelled pixel grid for measuring ROIs and anchors."""
    h, w = rgba.shape[:2]
    a = rgba[..., 3:4].astype(np.float32) / 255.0
    img = (rgba[..., :3] * a + 128 * (1 - a)).astype(np.uint8).copy()
    for x in range(0, w, step):
        major = x % (step * 4) == 0
        img[:, x] = (255, 0, 255) if major else (200, 120, 200)
        if major:
            cv2.putText(img, str(x), (x + 3, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (255, 0, 255), 1, cv2.LINE_AA)
    for y in range(0, h, step):
        major = y % (step * 4) == 0
        img[y, :] = (0, 160, 255) if major else (120, 170, 220)
        if major:
            cv2.putText(img, str(y), (3, y - 4), cv2.FONT_HERSHEY_SIMPLEX, 0.5, (0, 160, 255), 1, cv2.LINE_AA)
    return img


def run(model: Model) -> IntakeReport:
    rgba = model.load_base()
    report, _ = analyze(rgba, model.spec)
    model.qc_dir.mkdir(parents=True, exist_ok=True)
    write_png(model.qc_dir / "intake-grid.png", grid_image(rgba))
    measure = model.root / "spec" / "measure.json"
    if not measure.is_file():
        template = {
            "_note": "Stage-1 measurements in base.png pixels. ROI = [x, y, w, h]; anchor = [x, y]. "
                     "After editing, regenerate parts.json with gen-parts.mjs.",
            "rois": {k: None for k in model.spec["canvas"].get("rois", {})},
            "anchors": {k: None for k in model.spec.get("anchors", {})},
        }
        measure.write_text(json.dumps(template, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_report(model.qc_dir / "intake.md", report)
    return report


def write_report(path: Path, r: IntakeReport) -> None:
    mark = {True: "OK", False: "NG"}
    lines = [
        "# 工程1 受け入れチェック",
        "",
        f"- 寸法: {r.size[0]}x{r.size[1]}",
        f"- 背景: {r.background}",
        f"- 前景の範囲 [x, y, w, h]: {r.foreground_bbox}",
        f"- 自動判定: **{'合格' if r.passed else '不合格'}**",
        "",
        "## 自動チェック",
        "",
        "| 項目 | 結果 | 重さ | 内容 |",
        "|---|---|---|---|",
        *[f"| {c.id} | {mark[c.ok]} | {c.severity} | {c.detail} |" for c in r.checks],
        "",
        "## 目で確認する項目（`qc/intake-grid.png` を見て記入）",
        "",
        *[f"- [ ] {item}" for item in MANUAL_CHECKS],
        "",
        "## 次にやること",
        "",
        "1. `qc/intake-grid.png` の目盛りで ROI（head / face / eyes / eye_L / eye_R / mouth）とアンカーを測り、`spec/measure.json` に書く",
        "2. `node models/<name>/spec/gen-parts.mjs models/<name>/spec/parts.json` で parts.json を作り直す",
        "3. 工程1.5: `spec/masks/visible/<part id>.png` を描く",
        "",
    ]
    path.write_text("\n".join(lines), encoding="utf-8")


def to_json(r: IntakeReport) -> dict:
    return {"passed": r.passed, **asdict(r)}
