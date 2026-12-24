from __future__ import annotations

import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from conftest import GRAY, H, ROIS, W, composite, part, simulate_generation, spec, visible_masks, write_model
from layered_toolkit import commands, intake
from layered_toolkit.__main__ import main
from layered_toolkit.canvas import crop_padded, expand_to_aspect, nearest_aspect, parse_aspect, paste_back, read_mask, read_rgba
from layered_toolkit.spec import Model, SpecError

REPO = Path(__file__).resolve().parents[2]


def iou(a: np.ndarray, b: np.ndarray) -> float:
    return float((a & b).sum()) / max(1, int((a | b).sum()))


def gen_size(info: dict, long_side: int = 1024) -> tuple[int, int]:
    r = parse_aspect(info["aspect"])
    return (long_side, int(round(long_side / r))) if r >= 1 else (int(round(long_side * r)), long_side)


def save_gen(model_dir: Path, name: str, img: np.ndarray) -> None:
    from layered_toolkit.canvas import write_png
    write_png(model_dir / "parts" / "raw" / f"{name}.gen.png", img)


# ---------------------------------------------------------------- canvas
@pytest.mark.parametrize("rect", [(10, 20, 100, 40), (400, 700, 100, 60), (0, 0, 512, 768), (200, 300, 30, 200)])
@pytest.mark.parametrize("aspect", ["1:1", "2:3", "16:9", "9:16"])
def test_expand_to_aspect_contains_roi_and_matches_aspect(rect, aspect):
    r = expand_to_aspect(rect, aspect, (W, H))
    x, y, w, h = rect
    assert r.x <= x and r.y <= y and r.x + r.w >= x + w and r.y + r.h >= y + h
    assert abs(r.w / r.h - parse_aspect(aspect)) < 0.02
    if r.w <= W and r.h <= H:
        assert r.x >= 0 and r.y >= 0 and r.x + r.w <= W and r.y + r.h <= H


def test_crop_and_paste_back_round_trip(layers):
    base = composite(layers)
    r = expand_to_aspect(tuple(ROIS["head"]), nearest_aspect(212, 260, ["1:1", "3:4", "2:3"]), (W, H))
    crop = crop_padded(base, r, GRAY)
    big = cv2.resize(crop, (crop.shape[1] * 3, crop.shape[0] * 3), interpolation=cv2.INTER_CUBIC)
    back = paste_back(big, r, (W, H))
    region = np.s_[r.y:r.y + r.h, r.x:r.x + r.w]
    assert np.abs(back[region][..., :3].astype(int) - base[region][..., :3].astype(int)).mean() < 2.0


# ---------------------------------------------------------------- intake
def test_intake_accepts_gray_background(tmp_path, layers):
    m = Model.load(write_model(tmp_path / "m", composite(layers)))
    report = intake.run(m)
    assert report.passed, [c for c in report.checks if not c.ok]
    assert (m.qc_dir / "intake.md").is_file() and (m.qc_dir / "intake-grid.png").is_file()
    measure = json.loads((m.root / "spec" / "measure.json").read_text(encoding="utf-8"))
    assert set(measure["rois"]) == set(ROIS)


def test_intake_accepts_transparent_background(tmp_path, layers):
    base = composite(layers)
    fg = np.zeros((H, W), bool)
    for layer in layers.values():
        fg |= layer[..., 3] > 0
    base[..., 3] = np.where(fg, 255, 0)
    report = intake.run(Model.load(write_model(tmp_path / "m", base)))
    assert report.passed and report.background == "transparent"


def test_intake_rejects_white_background(tmp_path, layers):
    report = intake.run(Model.load(write_model(tmp_path / "m", composite(layers, bg=(255, 255, 255)))))
    assert not report.passed
    assert any(c.id == "background_not_white" and not c.ok for c in report.checks)


def test_intake_rejects_wrong_aspect_and_tight_margin(tmp_path, layers):
    base = composite(layers)[:700]
    report = intake.run(Model.load(write_model(tmp_path / "m", base)))
    failed = {c.id for c in report.checks if not c.ok}
    assert "aspect" in failed
    tight = composite(layers)
    tight[:, :8] = (200, 40, 40, 255)  # content touching the left edge
    report = intake.run(Model.load(write_model(tmp_path / "n", tight)))
    assert any(c.id == "margin" and not c.ok for c in report.checks)


# ---------------------------------------------------------------- spec
def test_real_tenshi_spec_resolves_every_generated_target():
    m = Model.load(REPO / "models" / "tenshi")
    names = m.generated_targets()
    assert len(names) >= 22
    for n in names:
        t = m.target(n)
        assert t.align in ("ecc", "ecc_edge", "variant_anchor", "identity"), (n, t.align)
        assert t.desc, n
    # Every ROI the spec refers to is measured (stage 1) and lies inside the canvas.
    cw, ch = m.spec["canvas"].get("size") or (2210, 3315)
    for name in m.spec["canvas"]["rois"]:
        x, y, w, h = m.roi_rect(name, (cw, ch))
        assert 0 <= x and 0 <= y and x + w <= cw and y + h <= ch, name


def test_prepare_refuses_claude_owned_and_grouped_parts(model_dir):
    m = Model.load(model_dir)
    with pytest.raises(SpecError):
        commands.prepare(m, "eye_L")
    with pytest.raises(SpecError):
        commands.prepare(m, "brow_L")


# ---------------------------------------------------------------- align: hidden parts
@pytest.mark.parametrize("name,dx,dy,scale", [
    ("body", 9.0, -6.0, 1.02),
    ("hair_back", -14.0, 11.0, 0.98),
    ("head_base", 6.0, 4.0, 1.015),
])
def test_align_recovers_shift_and_scale(model_dir, layers, name, dx, dy, scale):
    m = Model.load(model_dir)
    info = commands.prepare(m, name)
    assert (model_dir / "parts" / "raw" / f"{name}.input.png").is_file()
    gen = simulate_generation(layers[name], info["rect"], gen_size(info), dx, dy, scale)
    save_gen(model_dir, name, gen)
    entry = commands.align(m, name)
    assert entry["status"] in ("pass", "review"), entry
    assert entry["ecc"]["cc"] >= 0.9

    aligned = read_rgba(model_dir / "parts" / "raw" / f"{name}.png")
    truth = layers[name][..., 3] > 127
    assert iou(aligned[..., 3] > 127, truth) > 0.97
    vis = visible_masks(layers)[name]
    core = cv2.erode(vis.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool)
    base = read_rgba(model_dir / "source" / "base.png")
    err = np.abs(aligned[..., :3].astype(int) - base[..., :3].astype(int)).max(axis=2)[core]
    assert np.median(err) < 8, np.median(err)

    gm = read_mask(model_dir / "parts" / "raw" / f"{name}.gen-mask.png")
    assert iou(gm, truth & ~vis) > 0.85
    assert entry["genmask"]["overflowRatio"] < 0.005
    log = json.loads((model_dir / "parts" / "raw" / "extract-log.json").read_text(encoding="utf-8"))
    assert log[-1]["name"] == name and log[-1]["attempt"] == 1


def test_align_thin_parts_with_edge_mode(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "brows")
    full = np.maximum(layers["brow_L"], layers["brow_R"])
    save_gen(model_dir, "brows", simulate_generation(full, info["rect"], gen_size(info), 5.0, -4.0, 1.01))
    entry = commands.align(m, "brows")
    assert entry["ecc"]["mode"] == "ecc_edge"
    assert entry["status"] == "review"  # brows always need a visual check (review flag in the spec)
    assert entry["ecc"]["cc"] >= 0.75
    aligned = read_rgba(model_dir / "parts" / "raw" / "brows.png")
    assert iou(aligned[..., 3] > 127, full[..., 3] > 127) > 0.85


def test_head_base_counts_face_details_as_generated(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "head_base")
    save_gen(model_dir, "head_base", simulate_generation(layers["head_base"], info["rect"], gen_size(info), 3, 2, 1.0))
    commands.align(m, "head_base")
    gm = read_mask(model_dir / "parts" / "raw" / "head_base.gen-mask.png")
    eyes = (layers["eye_L"][..., 3] > 127) | (layers["brow_L"][..., 3] > 127)
    eyes = cv2.erode(eyes.astype(np.uint8), np.ones((5, 5), np.uint8)).astype(bool)
    assert gm[eyes].mean() > 0.98


def test_overflow_is_reported(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "body")
    fat = layers["body"].copy()
    fat[..., 3] = cv2.dilate(fat[..., 3], np.ones((25, 25), np.uint8))
    fat[..., :3] = np.where(layers["body"][..., 3:4] > 0, fat[..., :3], 238)
    save_gen(model_dir, "body", simulate_generation(fat, info["rect"], gen_size(info), 0, 0, 1.0))
    entry = commands.align(m, "body")
    assert entry["genmask"]["overflowRatio"] > 0.005
    assert entry["status"] == "review"


def test_missing_alpha_fails_then_chroma_key_recovers(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "body")
    opaque = simulate_generation(layers["body"], info["rect"], gen_size(info), 4, 3, 1.0, opaque_bg=GRAY)
    save_gen(model_dir, "body", opaque)
    entry = commands.align(m, "body")
    assert entry["status"] == "fail" and "no-alpha" in entry["reasons"][0]
    assert main(["align", str(model_dir), "body", "--key", "auto"]) in (0, 3)
    aligned = read_rgba(model_dir / "parts" / "raw" / "body.png")
    assert iou(aligned[..., 3] > 127, layers["body"][..., 3] > 127) > 0.97
    log = json.loads((model_dir / "parts" / "raw" / "extract-log.json").read_text(encoding="utf-8"))
    # Re-aligning the same generated image (now with the key) is not a new attempt.
    assert [e["attempt"] for e in log] == [1, 1] and log[-1]["alpha"]["keyed"] == "#808080"


def test_missing_visible_masks_degrade_to_review(tmp_path, layers):
    root = write_model(tmp_path / "m", composite(layers))  # no stage-1.5 masks
    m = Model.load(root)
    info = commands.prepare(m, "body")
    save_gen(root, "body", simulate_generation(layers["body"], info["rect"], gen_size(info), 4, -3, 1.0))
    entry = commands.align(m, "body")
    assert entry["status"] == "review"
    assert not (root / "parts" / "raw" / "body.gen-mask.png").exists()


def test_failed_alignment_after_max_attempts_asks_for_manual(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "body")
    def junk(seed):
        rng = np.random.default_rng(seed)
        j = rng.integers(0, 255, (gen_size(info)[1], gen_size(info)[0], 4), dtype=np.uint8)
        j[..., 3] = np.where(rng.random(j.shape[:2]) > 0.5, 255, 0)
        return j
    save_gen(model_dir, "body", junk(1))
    first = commands.align(m, "body")
    again = commands.align(m, "body")              # same image again: still attempt 1
    save_gen(model_dir, "body", junk(2))           # a regenerated image: attempt 2
    second = commands.align(m, "body")
    assert first["status"] == again["status"] == second["status"] == "fail"
    assert (first["attempt"], again["attempt"], second["attempt"]) == (1, 1, 2)
    assert first["next"] == "regenerate" and second["next"] == "manual alignment"


# ---------------------------------------------------------------- align: variants
def test_variant_anchor_aligns_context_and_isolates_changes(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "face_eye_closed")
    closed = dict(layers)
    for side, cx in (("L", 218), ("R", 294)):
        e = np.zeros_like(layers["eye_L"])
        cv2.ellipse(e, (cx, 232), (20, 8), 0, 200, 340, (30, 24, 40, 255), 3, cv2.LINE_AA)
        closed[f"eye_{side}"] = e
    context = composite(closed)
    gen = simulate_generation(context, info["rect"], gen_size(info), 7.0, -5.0, 1.0)
    save_gen(model_dir, "face_eye_closed", gen)
    entry = commands.align(m, "face_eye_closed")
    assert entry["status"] == "pass", entry
    diff = read_mask(model_dir / "parts" / "raw" / "face_eye_closed.diff.png")
    changed = np.zeros((H, W), bool)
    for side in "LR":
        changed |= (layers[f"eye_{side}"][..., 3] > 127) ^ (closed[f"eye_{side}"][..., 3] > 127)
    changed = cv2.erode(changed.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    assert diff[changed].mean() > 0.9
    allowed = np.zeros((H, W), bool)
    for k in ("eye_L", "eye_R"):
        x, y, w, h = ROIS[k]
        allowed[y - 3:y + h + 3, x - 3:x + w + 3] = True
    assert not (diff & ~allowed).any()
    gm = read_mask(model_dir / "parts" / "raw" / "face_eye_closed.gen-mask.png")
    assert gm.sum() > 0


def test_cli_targets_and_prepare(model_dir, capsys):
    assert main(["targets", str(model_dir)]) == 0
    names = json.loads(capsys.readouterr().out)
    assert "brows" in names and "brow_L" not in names and "eye_L" not in names
    assert main(["prepare", str(model_dir), "body", "bangs"]) == 0


# ---------------------------------------------------------------- normalize
def test_normalize_pads_to_2_3_with_margins_and_keeps_original(tmp_path, layers):
    from layered_toolkit import normalize

    base = composite(layers)[30:710, :]           # 512x680: wrong aspect, tight top margin
    root = write_model(tmp_path / "m", base)
    m = Model.load(root)
    report, _ = intake.analyze(m.load_base(), m.spec)
    assert not report.passed
    info = normalize.run(m, report.foreground_bbox)
    cw, ch = info["canvas"]
    assert cw * 3 == ch * 2
    out = read_rgba(root / "source" / "base.png")
    assert out.shape[:2] == (ch, cw)
    ox, oy = info["offset"]
    assert np.array_equal(out[oy:oy + 680, ox:ox + 512], base)  # original pixels untouched
    assert np.array_equal(read_rgba(root / "source" / "base.original.png"), base)
    m.spec["canvas"]["recommended"] = [0, 0]
    assert intake.analyze(out, m.spec)[0].passed
    with pytest.raises(SpecError):
        normalize.run(m, report.foreground_bbox)   # refuses to run twice


def test_normalize_plan_for_delivered_tenshi_size():
    from layered_toolkit.normalize import plan

    (cw, ch), (ox, oy) = plan((2016, 3176), [208, 129, 1417, 3013])
    assert cw * 3 == ch * 2 and cw >= 2016 and ch >= 3176
    assert 129 + oy >= 0.045 * ch and (3176 - 3142) + (ch - 3176 - oy) >= 0.045 * ch


def test_score_treats_undefined_correlation_as_no_match():
    from layered_toolkit.align import _score

    t = np.random.default_rng(0).random((60, 60)).astype(np.float32)
    flat = np.zeros_like(t)
    m = np.zeros((60, 60), np.uint8)
    m[20:40, 20:40] = 255
    assert _score(t, flat, m, np.eye(2, 3, dtype=np.float32)) == -1.0


# ---------------------------------------------------------------- stage 2/3 bookkeeping
def test_status_align_all_and_restore(model_dir, layers):
    m = Model.load(model_dir)
    rows = {r["name"]: r for r in commands.status(m)}
    assert rows["body"]["next"] == "generate" and not rows["body"]["prepared"]
    info = commands.prepare(m, "body")
    save_gen(model_dir, "body", simulate_generation(layers["body"], info["rect"], gen_size(info), 6, -4, 1.0))
    assert {r["name"]: r for r in commands.status(m)}["body"]["next"] == "align"
    out = commands.align_all(m)
    assert [e["name"] for e in out] == ["body"] and out[0]["status"] == "pass"
    assert commands.align_all(m) == []          # nothing new
    rows = {r["name"]: r for r in commands.status(m)}
    assert rows["body"]["status"] == "pass" and rows["body"]["next"].startswith("stage 3")

    res = commands.restore(m, "body")
    assert res["trimmedOverflowPx"] < 0.02 * int(visible_masks(layers)["body"].sum())  # only the rim over the hair
    restored = read_rgba(model_dir / "parts" / "raw" / "body.restored.png")
    vis = visible_masks(layers)["body"]
    base = read_rgba(model_dir / "source" / "base.png")
    # Away from the silhouette edge (where the background is decontaminated) colours are base.png's.
    core = cv2.erode(vis.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
    assert np.array_equal(restored[core, :3], base[core, :3]) and res["restoredPx"] == int(vis.sum())
    assert (restored[core, 3] == 255).all()
    # The dark outline on the silhouette survives decontamination (it is not a background mix).
    outline = vis & (base[..., :3].max(axis=2) < 60)
    assert (restored[outline, 3] > 200).mean() > 0.95
    with pytest.raises(SpecError):
        commands.restore(m, "face_eye_closed")  # variants have nothing to restore


def test_crop_mask_parts_come_straight_from_base(model_dir, layers):
    m = Model.load(model_dir)
    assert set(commands.crop_targets(m)) == {"eye_L", "eye_R"}
    commands.crop(m, "eye_L")
    out = read_rgba(model_dir / "parts" / "eye_L.png")
    vis = visible_masks(layers)["eye_L"]
    base = read_rgba(model_dir / "source" / "base.png")
    assert np.array_equal(out[vis, :3], base[vis, :3]) and (out[~vis, 3] == 0).all()
    with pytest.raises(SpecError):
        commands.crop(m, "body")


def test_restore_trims_overflow_and_fills_holes(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "body")
    fat = layers["body"].copy()
    fat[..., 3] = cv2.dilate(fat[..., 3], np.ones((25, 25), np.uint8))
    fat[..., :3] = np.where(layers["body"][..., 3:4] > 0, fat[..., :3], 238)
    fat[400:430, 200:240, 3] = 0                   # a hole inside the visible body
    save_gen(model_dir, "body", simulate_generation(fat, info["rect"], gen_size(info), 0, 0, 1.0))
    commands.align(m, "body")
    res = commands.restore(m, "body")
    assert res["trimmedOverflowPx"] > 1000 and res["filledHolesPx"] > 500
    out = read_rgba(model_dir / "parts" / "raw" / "body.restored.png")
    reg_vis = visible_masks(layers)["body"]
    far = ~cv2.dilate(layers["body"][..., 3], np.ones((9, 9), np.uint8)).astype(bool)
    behind_head = layers["head_base"][..., 3] > 127
    assert (out[far & ~behind_head, 3] == 0).all()                       # spill outside the silhouette is gone
    core = cv2.erode(reg_vis.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(bool)
    assert (out[core, 3] == 255).all()                                    # the hole is filled from base.png


# ---------------------------------------------------------------- stage 3
def test_harmonize_removes_colour_step_at_the_seam(layers):
    from layered_toolkit.stage3 import harmonize

    base = composite(layers)
    body = layers["body"].copy()
    vis = visible_masks(layers)["body"]
    gen = (body[..., 3] > 0) & ~vis
    shifted = body.copy()
    shifted[..., :3] = np.clip(body[..., :3].astype(int) * 0.82 + 6, 0, 255).astype(np.uint8)  # generator recoloured (darker)
    out, info = harmonize(shifted, base, vis)
    assert info["seamStepBefore"] > 8
    assert info["seamStepAfter"] < info["seamStepBefore"] * 0.35
    truth = body[..., :3].astype(int)
    assert np.abs(out[gen, :3].astype(int) - truth[gen]).mean() < 6


def _arm_model(tmp_path):
    """A one-arm model: shoulder (100,100) -> elbow (100,300) -> wrist (100,500)."""
    W2, H2 = 400, 600
    base = np.full((H2, W2, 4), (128, 128, 128, 255), np.uint8)
    arm = np.zeros((H2, W2, 4), np.uint8)
    cv2.line(arm, (120, 80), (120, 520), (240, 200, 190, 255), 40)
    vis = arm[..., 3] > 0
    vis[60:200] = False                      # upper arm hidden under a sleeve
    base[vis] = arm[vis]
    sp = {"canvas": {"recommended": [W2, H2], "rois": {}, "fallbackBackground": "#808080"},
          "anchorPoints": {"shoulder_L": [120, 80], "elbow_L": [120, 300], "wrist_L": [120, 470]}, "anchors": {},
          "extractGroups": {"arm_L_all": {"owner": "agy", "members": ["arm_L_upper", "arm_L_lower", "hand_L"], "roi": "full",
                                          "method": "generate_hidden", "desc": "arm", "hidden": [], "align": "ecc",
                                          "maxGenRatio": 0.5, "split": "joint"}},
          "parts": [part("arm_L_upper", 76, "generate_hidden", "agy", group="arm_L_all"),
                    part("arm_L_lower", 77, "generate_hidden", "agy", group="arm_L_all"),
                    part("hand_L", 78, "generate_hidden", "agy", group="arm_L_all")]}
    sp["parts"][0]["extract"].update(marginPx=12, marginUnder=["joint:elbow_L"])
    root = write_model(tmp_path / "arm", base, None, sp)
    from layered_toolkit.canvas import write_png
    for k, rows in {"arm_L_upper": (0, 300), "arm_L_lower": (300, 470), "hand_L": (470, 600)}.items():
        m = vis.copy()
        m[:rows[0]] = False
        m[rows[1]:] = False
        write_png(root / "spec" / "masks" / "visible" / f"{k}.png", m)
    write_png(root / "parts" / "raw" / "arm_L_all.restored.png", arm)
    return root, arm


def test_finalize_splits_joint_groups_with_round_margin(tmp_path):
    from layered_toolkit import stage3

    root, arm = _arm_model(tmp_path)
    m = Model.load(root)
    res = stage3.finalize(m, "arm_L_all")
    assert set(res["parts"]) == {"arm_L_upper", "arm_L_lower", "hand_L"}
    up = read_rgba(root / "parts" / "arm_L_upper.png")[..., 3] > 0
    low = read_rgba(root / "parts" / "arm_L_lower.png")[..., 3] > 0
    hand = read_rgba(root / "parts" / "hand_L.png")[..., 3] > 0
    total = arm[..., 3] > 0
    assert ((up | low | hand) == total).all()           # nothing lost
    assert up[120:280].any() and not up[360:].any()     # upper arm stays above the elbow (plus margin)
    overlap = up & low
    ys = np.nonzero(overlap)[0]
    assert len(ys) and 300 - 20 <= ys.min() and ys.max() <= 300 + 20   # round margin only around the elbow
    assert not (low & hand).any()                        # lower arm has no margin rule here


def test_qc_on_a_complete_synthetic_model(model_dir, layers):
    from layered_toolkit import stage3
    from layered_toolkit.canvas import write_png

    m = Model.load(model_dir)
    for k, layer in layers.items():
        if k in ("brow_L", "brow_R"):
            continue                                       # leave two parts missing on purpose
        write_png(model_dir / "parts" / f"{k}.png", layer)
    rep = stage3.qc(m)
    rows = {r["check"]: r for r in rep["rows"]}
    assert not rows["G1-1"]["ok"] and set(rep["missing"]) >= {"brow_L", "brow_R"}
    assert rows["G1-2"]["ok"], rows["G1-2"]["detail"]
    assert (model_dir / "qc" / "report.md").is_file() and (model_dir / "qc" / "contact-sheet.png").is_file()
    rework = json.loads((model_dir / "qc" / "rework.json").read_text(encoding="utf-8"))
    assert {r["part"] for r in rework} >= {"brow_L", "brow_R"}


def test_decontaminate_edges_removes_background_from_antialiasing():
    from layered_toolkit.stage3 import decontaminate_edges

    h, w = 80, 80
    bg = (229, 226, 232)
    fg = np.array([200, 40, 50], np.float32)
    yy, xx = np.mgrid[0:h, 0:w]
    cov = np.clip(20.5 - np.hypot(xx - 40, yy - 40), 0, 1)             # disc of radius ~20, 1px soft edge
    img = np.zeros((h, w, 4), np.uint8)
    img[..., :3] = (fg * cov[..., None] + np.array(bg) * (1 - cov[..., None])).round().astype(np.uint8)
    vis = cov > 0
    img[vis, 3] = 255
    out, n = decontaminate_edges(img, vis, ~vis, bg)
    soft = (cov > 0.1) & (cov < 0.9)
    assert n > 0
    assert np.abs(out[soft, 3] / 255.0 - cov[soft]).mean() < 0.08            # alpha follows coverage
    assert np.abs(out[soft, :3].astype(float) - fg).max(axis=1).mean() < 20   # colour without the background


def test_extend_margins_paints_under_the_occluder(tmp_path):
    from layered_toolkit import stage3
    from layered_toolkit.canvas import write_png

    W2, H2 = 300, 450
    base = np.full((H2, W2, 4), (128, 128, 128, 255), np.uint8)
    bow = np.zeros((H2, W2, 4), np.uint8)
    cv2.rectangle(bow, (100, 200), (200, 240), (200, 40, 50, 255), -1)   # visible bow
    vis_bow = bow[..., 3] > 0
    hair_vis = np.zeros((H2, W2), bool)
    hair_vis[180:260, 200:240] = True                                    # a lock in front, right of the bow
    sp = {"canvas": {"recommended": [W2, H2], "rois": {}, "fallbackBackground": "#808080"}, "anchorPoints": {}, "anchors": {},
          "extractGroups": {},
          "parts": [part("bowtie", 90, "generate_hidden", "agy"), part("hair_side_R", 140, "generate_hidden", "agy")]}
    sp["parts"][0]["extract"].update(marginPx=12, marginUnder=["hair_side_R"])
    root = write_model(tmp_path / "bow", base, {"bowtie": vis_bow, "hair_side_R": hair_vis}, sp)
    write_png(root / "parts" / "bowtie.png", bow)                        # generated bow stops at the hair
    m = Model.load(root)
    res = stage3.extend_margins(m)
    assert res and res[0]["id"] == "bowtie" and res[0]["before"] < 0.1 and res[0]["after"] >= 0.95
    out = read_rgba(root / "parts" / "bowtie.png")
    ext = out[205:235, 202:210]
    assert (ext[..., 3] == 255).all() and np.abs(ext[..., :3].astype(int) - [200, 40, 50]).max() < 20


def test_programmatic_parts(model_dir, layers):
    from layered_toolkit import programmatic
    from layered_toolkit.canvas import write_png

    m = Model.load(model_dir)
    m.spec["anchorPoints"] = {"eye_center_L": [218, 228], "eye_center_R": [294, 228]}
    m.spec["parts"].append(part("blush", 112, "programmatic", "claude", allow="face", default_visible=False))
    m.spec["parts"].append(part("skirt_back", 40, "programmatic", "claude"))
    b = programmatic.blush(m)
    x, y, w, h = ROIS["face"]
    assert b[..., 3].max() > 100 and (b[..., 3][:y].max() == 0)            # stays inside the face ROI
    with pytest.raises(SpecError):
        programmatic.skirt_back(m)                                        # needs skirt_front first
    write_png(model_dir / "parts" / "skirt_front.png", layers["body"])
    sb = programmatic.skirt_back(m)
    inner = sb[..., 3] > 0
    assert inner.sum() > 0 and not (inner & ~(layers["body"][..., 3] > 0)).any()   # inset inside the front


def test_review_verdict_overrides_next_step(model_dir, layers):
    m = Model.load(model_dir)
    info = commands.prepare(m, "body")
    save_gen(model_dir, "body", simulate_generation(layers["body"], info["rect"], gen_size(info), 3, 2, 1.0))
    commands.align(m, "body")
    commands.review(m, "body", "accept", "looks right")
    row = {r["name"]: r for r in commands.status(m)}["body"]
    assert row["verdict"] == "accept" and row["next"].startswith("stage 3")
    save_gen(model_dir, "body", simulate_generation(layers["body"], info["rect"], gen_size(info), 6, 2, 1.0))
    commands.align(m, "body")                      # a new image: the old verdict no longer applies
    assert {r["name"]: r for r in commands.status(m)}["body"]["verdict"] is None
