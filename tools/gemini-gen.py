#!/usr/bin/env python3
"""Generate layered-avatar-studio part images via the Gemini API.

Reads `models/<model>/parts/raw/<name>.input.json` (produced by `layered-toolkit prepare`),
sends `.input.png` (and `.ref.png` when present) + prompt to Gemini `generateContent`,
saves the returned image untouched to `parts/raw/<name>.gen.png`, and appends
model/token/cost records to `parts/raw/api-gen-log.jsonl`.

API key resolution (in priority order):
    1. `--key-file <path>` CLI option (plain key or `GEMINI_API_KEY=...` file)
    2. `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) environment variable
    3. `.env` inside the repository root (gitignored)
By default, no personal paths outside this repository are read.

Usage (from repository root):
    uv run --project toolkit python tools/gemini-gen.py models/flandre <target> --dry-run
    uv run --project toolkit python tools/gemini-gen.py models/flandre <target> --key-file <path-to-key-file> --overwrite
    uv run --project toolkit python tools/gemini-gen.py --list-models --key-file <path-to-key-file>
    uv run --project toolkit python tools/gemini-gen.py models/flandre --summary
"""
from __future__ import annotations

import argparse
import base64
import datetime as dt
import hashlib
import io
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from PIL import Image

API_BASE = "https://generativelanguage.googleapis.com/v1beta"
DEFAULT_MODEL = "gemini-3-pro-image"
DEFAULT_IMAGE_SIZE = "1K"

# Approximate USD pricing table (Tier 1 paid API).
# Token-based calculation is used when usageMetadata provides token counts;
# per-image fallback is used if image output tokens are not reported separately.
MODEL_PRICING: dict[str, dict[str, float]] = {
    "gemini-3-pro-image": {
        "input_per_1m": 2.00,
        "output_image_per_1m": 120.00,
        "output_text_per_1m": 12.00,
        "flat_1k": 0.134,
        "flat_2k": 0.134,
        "flat_4k": 0.240,
    },
    "gemini-3.1-flash-image": {
        "input_per_1m": 0.50,
        "output_image_per_1m": 60.00,
        "output_text_per_1m": 3.00,
        "flat_1k": 0.067,
        "flat_2k": 0.101,
        "flat_4k": 0.151,
    },
    # ASSUMPTION: nano-banana-3 is billed per returned layer image (flat_*), not by output tokens.
    # flat_* = USD per returned image ($30/1M image tokens x 1120/1680/3780 tok).
    # input_per_1m / output_text_per_1m (thinking + text) are assumed placeholders (flash-image tier).
    "gemini-nano-banana-3": {
        "input_per_1m": 0.50,
        "output_image_per_1m": 0.0,
        "output_text_per_1m": 3.00,
        "flat_1k": 0.0336,
        "flat_2k": 0.0504,
        "flat_4k": 0.1134,
        "per_image_flat": 1.0,
    },
    "gemini-2.5-flash-image": {
        "input_per_1m": 0.30,
        "output_image_per_1m": 30.00,
        "output_text_per_1m": 2.50,
        "flat_1k": 0.039,
        "flat_2k": 0.039,
        "flat_4k": 0.039,
    },
}


def repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def candidate_key_files() -> list[Path]:
    """Return repository-local fallback key files (never personal paths outside the repo)."""
    return [repo_root() / ".env"]


def _parse_key_file(path: Path) -> str | None:
    if not path.is_file():
        return None
    for raw_line in path.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#"):
            continue
        if "=" in line:
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'")
            if k in ("GEMINI_API_KEY", "GOOGLE_API_KEY") and v:
                return v
        else:
            val = line.strip('"').strip("'")
            if val:
                return val
    return None


def resolve_api_key(key_file: Path | None = None) -> tuple[str | None, str | None]:
    """Return (api_key, source_description). Never prints or logs the key value.

    When `key_file` is explicitly provided via `--key-file`, only that file is read.
    Otherwise checks `GEMINI_API_KEY` / `GOOGLE_API_KEY` env vars, then repo-local `.env`.
    """
    if key_file is not None:
        val = _parse_key_file(key_file)
        if val:
            return val, f"key-file:{key_file}"
        return None, None
    for env_name in ("GEMINI_API_KEY", "GOOGLE_API_KEY"):
        val = os.environ.get(env_name, "").strip()
        if val:
            return val, f"env:{env_name}"
    for path in candidate_key_files():
        val = _parse_key_file(path)
        if val:
            return val, f"file:{path}"
    return None, None


def _missing_key_message(key_file: str | None) -> str:
    if key_file:
        return (
            f"Gemini API key could not be loaded from --key-file: {key_file} "
            "(file missing or contains no valid key)."
        )
    return (
        "Gemini API key not found. Set the GEMINI_API_KEY environment variable, "
        "pass --key-file <path>, or place GEMINI_API_KEY=... in the repository .env file."
    )


def _pricing_for(model: str) -> dict[str, float]:
    for prefix, table in MODEL_PRICING.items():
        if model.startswith(prefix):
            return table
    return MODEL_PRICING[DEFAULT_MODEL]


def estimate_cost_usd(
    model: str, image_size: str, usage: dict[str, Any] | None, n_images: int = 1
) -> tuple[float, str]:
    """Estimated cost of one API call. n_images only matters for per-image-flat models."""
    p = _pricing_for(model)
    size_key = f"flat_{image_size.lower()}"
    flat = p.get(size_key, p["flat_1k"])
    if p.get("per_image_flat"):
        u = usage or {}
        prompt_tokens = int(u.get("promptTokenCount") or 0)
        # ASSUMPTION: thinking tokens and text output tokens are billed at output_text_per_1m.
        txt_tokens = int(u.get("thoughtsTokenCount") or 0) + sum(
            int(d.get("tokenCount") or 0)
            for d in (u.get("candidatesTokensDetails") or [])
            if str(d.get("modality", "")).upper() != "IMAGE"
        )
        cost = (
            flat * max(n_images, 1)
            + (prompt_tokens * p["input_per_1m"] + txt_tokens * p["output_text_per_1m"]) / 1_000_000.0
        )
        return round(cost, 5), "per-image-flat+input+thought-tokens"
    if not usage:
        return round(flat, 5), "flat-fallback"

    prompt_tokens = int(usage.get("promptTokenCount") or 0)
    cand_details = usage.get("candidatesTokensDetails") or []
    img_out_tokens = 0
    txt_out_tokens = 0
    for item in cand_details:
        mod = str(item.get("modality", "")).upper()
        cnt = int(item.get("tokenCount") or 0)
        if mod == "IMAGE":
            img_out_tokens += cnt
        else:
            txt_out_tokens += cnt
    thought_tokens = int(usage.get("thoughtsTokenCount") or 0)

    if img_out_tokens > 0:
        cost = (
            prompt_tokens * p["input_per_1m"]
            + img_out_tokens * p["output_image_per_1m"]
            + (txt_out_tokens + thought_tokens) * p["output_text_per_1m"]
        ) / 1_000_000.0
        return round(cost, 5), "token-detail"

    # Modality breakdown omitted: use flat image price + input token cost.
    cost = flat + (prompt_tokens * p["input_per_1m"]) / 1_000_000.0
    return round(cost, 5), "flat+input-tokens"


def api_request(url: str, api_key: str, payload: dict[str, Any] | None = None, timeout: int = 180) -> dict[str, Any]:
    headers = {"x-goog-api-key": api_key}
    data = None
    method = "GET"
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
        method = "POST"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")
        raise RuntimeError(f"HTTP {e.code} {e.reason}: {body[:1200]}") from None
    except urllib.error.URLError as e:
        raise RuntimeError(f"Network error: {e.reason}") from None


def list_image_models(api_key: str) -> list[dict[str, Any]]:
    url = f"{API_BASE}/models?pageSize=200"
    data = api_request(url, api_key, timeout=30)
    models = data.get("models", [])
    interesting = []
    for m in models:
        name = m.get("name", "")
        short = name.removeprefix("models/")
        if any(tok in short.lower() for tok in ("image", "banana", "imagen")):
            interesting.append({
                "name": short,
                "displayName": m.get("displayName", ""),
                "methods": m.get("supportedGenerationMethods", []),
            })
    return interesting


def _encode_image_part(path: Path) -> dict[str, Any]:
    suffix = path.suffix.lower()
    mime = {".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}.get(suffix, "image/png")
    b64 = base64.b64encode(path.read_bytes()).decode("ascii")
    return {"inlineData": {"mimeType": mime, "data": b64}}


def _inspect_image_bytes(raw_bytes: bytes, mime: str) -> tuple[bytes, dict[str, Any]]:
    """Keep PNG bytes untouched; convert non-PNG losslessly to PNG. Return (png_bytes, stats)."""
    im = Image.open(io.BytesIO(raw_bytes))
    im.load()
    orig_format = (im.format or mime).upper()
    if mime.lower() == "image/png" or orig_format == "PNG":
        out_bytes = raw_bytes
        converted = False
    else:
        buf = io.BytesIO()
        im.save(buf, format="PNG")
        out_bytes = buf.getvalue()
        converted = True

    has_alpha = "A" in im.getbands()
    transparent_ratio = 0.0
    opaque_ratio = 1.0
    if has_alpha:
        alpha = im.getchannel("A")
        hist = alpha.histogram()
        total = im.width * im.height or 1
        transparent_ratio = round(sum(hist[:16]) / total, 4)
        opaque_ratio = round(sum(hist[240:]) / total, 4)

    stats = {
        "width": im.width,
        "height": im.height,
        "mode": im.mode,
        "origMime": mime,
        "convertedToPng": converted,
        "hasAlpha": has_alpha,
        "transparentRatio": transparent_ratio,
        "opaqueRatio": opaque_ratio,
        "bytes": len(out_bytes),
        "sha256": hashlib.sha256(out_bytes).hexdigest()[:16],
    }
    return out_bytes, stats


def build_payload(
    input_path: Path,
    ref_paths: list[Path],
    prompt: str,
    aspect: str,
    image_size: str,
    background: str | None,
) -> dict[str, Any]:
    parts: list[dict[str, Any]] = [_encode_image_part(input_path)]
    for rp in ref_paths:
        parts.append(_encode_image_part(rp))
    parts.append({"text": prompt})

    image_cfg: dict[str, Any] = {
        "aspectRatio": aspect,
        "imageSize": image_size,
    }
    if background and background != "omit":
        image_cfg["background"] = background

    return {
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "responseModalities": ["TEXT", "IMAGE"],
            "imageConfig": image_cfg,
        },
    }


def extract_images_from_response(resp: dict[str, Any]) -> tuple[list[tuple[bytes, str]], list[str]]:
    """Return ALL inlineData images (bytes, mime) in response order, plus text parts."""
    texts: list[str] = []
    images: list[tuple[bytes, str]] = []
    for cand in resp.get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            if part.get("text"):
                texts.append(part["text"])
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
                if mime.startswith("image/"):
                    images.append((base64.b64decode(inline["data"]), mime))
    if not images:
        reason = [c.get("finishReason") for c in resp.get("candidates") or []]
        raise RuntimeError(
            f"No image returned in API response (finishReason={reason}, "
            f"promptFeedback={resp.get('promptFeedback')}, text={texts[:2]})"
        )
    return images, texts


def extract_image_from_response(resp: dict[str, Any]) -> tuple[bytes, str, list[str]]:
    texts: list[str] = []
    candidates = resp.get("candidates") or []
    for cand in candidates:
        content = cand.get("content") or {}
        for part in content.get("parts") or []:
            if "text" in part and part["text"]:
                texts.append(part["text"])
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and inline.get("data"):
                mime = inline.get("mimeType") or inline.get("mime_type") or "image/png"
                if mime.startswith("image/"):
                    return base64.b64decode(inline["data"]), mime, texts
    reason = [c.get("finishReason") for c in candidates]
    block = resp.get("promptFeedback")
    raise RuntimeError(f"No image returned in API response (finishReason={reason}, promptFeedback={block}, text={texts[:2]})")


def show_summary(model_dir: Path) -> int:
    log_path = model_dir / "parts" / "raw" / "api-gen-log.jsonl"
    if not log_path.is_file():
        print(f"No log yet at {log_path}")
        return 0
    rows = [json.loads(line) for line in log_path.read_text(encoding="utf-8").splitlines() if line.strip()]
    total_cost = sum(float(r.get("estimatedCostUsd", 0.0)) for r in rows)
    by_model: dict[str, list[dict[str, Any]]] = {}
    for r in rows:
        by_model.setdefault(r.get("model", "unknown"), []).append(r)
    print(f"Log: {log_path} ({len(rows)} calls, total est. ${total_cost:.4f})")
    for m, items in by_model.items():
        c = sum(float(i.get("estimatedCostUsd", 0.0)) for i in items)
        print(f"  - {m}: {len(items)} images, est. ${c:.4f}")
    print("\nRecent calls:")
    for r in rows[-15:]:
        print(
            f"  {r['timestamp']} | {r['target']:16s} | {r['model']} ({r['imageSize']}) | "
            f"{r['width']}x{r['height']} {r['mode']:4s} alpha={r['hasAlpha']} (tr={r['transparentRatio']:.2f}) | "
            f"${r['estimatedCostUsd']:.4f}"
        )
    return 0


def run_target(
    model_dir: Path,
    target: str,
    args: argparse.Namespace,
    api_key: str | None,
    key_source: str | None,
) -> dict[str, Any]:
    raw_dir = model_dir / "parts" / "raw"
    info_path = raw_dir / f"{target}.input.json"
    if info_path.is_file():
        info = json.loads(info_path.read_text(encoding="utf-8"))
    elif args.input and args.output and (args.prompt or args.prompt_file):
        # Standalone mode (e.g. layer decomposition): no .input.json needed.
        info = {"aspect": args.aspect or "1:1", "method": "standalone", "input": args.input, "output": args.output, "prompt": ""}
    else:
        raise FileNotFoundError(f"Missing {info_path} (run `layered-toolkit prepare {model_dir} {target}` first, or pass --input/--output/--prompt for standalone mode)")

    input_path = Path(args.input) if args.input else (model_dir / info["input"])
    if not input_path.is_file():
        raise FileNotFoundError(f"Missing input image: {input_path}")

    ref_paths: list[Path] = []
    if not args.no_ref and info.get("reference"):
        rp = model_dir / info["reference"]
        if rp.is_file():
            ref_paths.append(rp)
    for extra in args.extra_ref or []:
        ep = Path(extra)
        if not ep.is_file():
            raise FileNotFoundError(f"Missing extra reference image: {ep}")
        ref_paths.append(ep)

    if args.prompt_file:
        prompt = Path(args.prompt_file).read_text(encoding="utf-8").strip()
    elif args.prompt:
        prompt = args.prompt.strip()
    else:
        prompt = str(info["prompt"]).strip()

    aspect = args.aspect or info["aspect"]
    out_path = Path(args.output) if args.output else (model_dir / info["output"])
    method = info.get("method", "unknown")

    if out_path.exists() and not args.overwrite and not args.dry_run:
        raise FileExistsError(f"Output already exists: {out_path} (pass --overwrite to replace)")

    bg_cfg = args.background
    if bg_cfg == "auto":
        bg_cfg = "TRANSPARENT" if method == "generate_hidden" else "omit"

    print(f"\n[{target}] method={method} aspect={aspect} size={args.image_size} model={args.model} bg={bg_cfg}")
    print(f"  input : {input_path}")
    print(f"  refs  : {[str(p) for p in ref_paths] if ref_paths else 'none'}")
    print(f"  output: {out_path}")
    print(f"  prompt: {prompt[:160]}{'...' if len(prompt) > 160 else ''}")

    if args.dry_run:
        print(f"  key   : {key_source or 'NOT FOUND'}")
        est, basis = estimate_cost_usd(args.model, args.image_size, None)
        print(f"  dry-run OK (est. ${est:.4f} [{basis}])")
        return {"target": target, "dryRun": True, "estimatedCostUsd": est}

    if not api_key:
        raise RuntimeError(_missing_key_message(args.key_file))

    payload = build_payload(input_path, ref_paths, prompt, aspect, args.image_size, bg_cfg)
    url = f"{API_BASE}/models/{args.model}:generateContent"
    resp = api_request(url, api_key, payload=payload, timeout=args.timeout)
    if args.save_response:
        out_path.parent.mkdir(parents=True, exist_ok=True)
        resp_path = out_path.with_name(f"{out_path.stem}.response.json")
        resp_path.write_text(json.dumps(_strip_inline_data(resp), ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"  RESP  : {resp_path}")
    images, texts = extract_images_from_response(resp)
    usage = resp.get("usageMetadata") or {}
    n_img = len(images)
    call_cost, cost_basis = estimate_cost_usd(args.model, args.image_size, usage, n_img)
    multi = n_img > 1
    log_path = Path(args.log_path) if args.log_path else raw_dir / "api-gen-log.jsonl"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    record: dict[str, Any] = {}
    for idx, (raw_bytes, mime) in enumerate(images, start=1):
        png_bytes, stats = _inspect_image_bytes(raw_bytes, mime)
        this_out = out_path.with_name(f"{out_path.stem}_p{idx:02d}{out_path.suffix}") if multi else out_path
        this_out.write_bytes(png_bytes)
        # Call cost is split evenly so per-record sums equal the call cost.
        est_cost = round(call_cost / n_img, 5)
        record = _build_record(
            args, target, aspect, bg_cfg, method, input_path, ref_paths, this_out, prompt, texts,
            stats, usage, est_cost, cost_basis, idx, n_img, call_cost,
        )
        with log_path.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")
        print(
            f"  SAVED : [{idx}/{n_img}] {this_out.name} {stats['width']}x{stats['height']} {stats['mode']} "
            f"(orig={stats['origMime']}, converted={stats['convertedToPng']}, "
            f"hasAlpha={stats['hasAlpha']}, transparent={stats['transparentRatio']:.2%}, "
            f"sha={stats['sha256']})"
        )
    print(f"  COST  : est. ${call_cost:.4f} ({cost_basis}, {n_img} image(s)) | usage={usage}")
    return {**record, "estimatedCostUsd": call_cost, "imageCount": n_img}


def _strip_inline_data(obj: Any) -> Any:
    """Deep-copy a response with base64 image payloads replaced by their length (for audit logs)."""
    if isinstance(obj, dict):
        out = {}
        for k, v in obj.items():
            if k in ("data", "thoughtSignature", "thought_signature") and isinstance(v, str) and len(v) > 256:
                out[k] = f"<base64 {len(v)} chars>"
            else:
                out[k] = _strip_inline_data(v)
        return out
    if isinstance(obj, list):
        return [_strip_inline_data(v) for v in obj]
    return obj


def _build_record(
    args, target, aspect, bg_cfg, method, input_path, ref_paths, out_path, prompt, texts,
    stats, usage, est_cost, cost_basis, idx, n_img, call_cost,
) -> dict[str, Any]:
    record = {
        "timestamp": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "target": target,
        "model": args.model,
        "imageSize": args.image_size,
        "aspect": aspect,
        "backgroundConfig": bg_cfg,
        "method": method,
        "inputPath": str(input_path),
        "refPaths": [str(p) for p in ref_paths],
        "outputPath": str(out_path),
        "prompt": prompt,
        "responseText": " ".join(texts)[:300] if texts else "",
        **stats,
        "usageMetadata": usage,
        "estimatedCostUsd": est_cost,
        "costBasis": cost_basis,
    }
    if n_img > 1:
        record.update({"imageIndex": idx, "imageCount": n_img, "callCostUsd": call_cost})
    return record


def main() -> int:
    ap = argparse.ArgumentParser(description="Generate layered-avatar-studio parts via Gemini API")
    ap.add_argument("model_dir", nargs="?", help="Model directory, e.g. models/tenshi")
    ap.add_argument("targets", nargs="*", help="Target names (from parts/raw/<name>.input.json)")
    ap.add_argument("--model", default=DEFAULT_MODEL, help=f"Gemini model ID (default: {DEFAULT_MODEL})")
    ap.add_argument("--image-size", default=DEFAULT_IMAGE_SIZE, choices=["1K", "2K", "4K"], help="Output resolution tier (default: 1K)")
    ap.add_argument("--aspect", default=None, help="Override aspectRatio (default: from .input.json)")
    ap.add_argument(
        "--background",
        default="omit",
        choices=["omit", "auto", "AUTO", "TRANSPARENT", "OPAQUE", "transparent", "opaque"],
        help=(
            "imageConfig.background setting (default: omit; lowercase 'auto' sends TRANSPARENT for generate_hidden, "
            "uppercase 'AUTO' is sent to the API verbatim — use omit/AUTO for layer decomposition)"
        ),
    )
    ap.add_argument("--input", default=None, help="Override input image path (single target)")
    ap.add_argument("--output", default=None, help="Override output PNG path (single target)")
    ap.add_argument("--extra-ref", action="append", help="Attach extra reference image(s)")
    ap.add_argument("--no-ref", action="store_true", help="Do not attach .ref.png from .input.json")
    ap.add_argument("--prompt", default=None, help="Override prompt text (single target)")
    ap.add_argument("--prompt-file", default=None, help="Override prompt from UTF-8 text file (single target)")
    ap.add_argument("--overwrite", action="store_true", help="Allow overwriting existing .gen.png")
    ap.add_argument("--timeout", type=int, default=180, help="HTTP timeout seconds (default: 180; use >=300 for decomposition)")
    ap.add_argument("--log-path", default=None, help="Override api-gen-log.jsonl path (default: <model>/parts/raw/api-gen-log.jsonl)")
    ap.add_argument("--save-response", action="store_true", help="Also save the API response (image data stripped) as <output-stem>.response.json")
    ap.add_argument(
        "--key-file",
        default=None,
        help="Path to a file containing the Gemini API key (plain key or GEMINI_API_KEY=...)",
    )
    ap.add_argument("--dry-run", action="store_true", help="Validate inputs/config/key without calling API")
    ap.add_argument("--list-models", action="store_true", help="List available image models for this API key")
    ap.add_argument("--summary", action="store_true", help="Print cumulative generation/cost summary")
    args = ap.parse_args()

    api_key, key_source = resolve_api_key(Path(args.key_file) if args.key_file else None)

    if args.list_models:
        if not api_key:
            print(f"ERROR: {_missing_key_message(args.key_file)}", file=sys.stderr)
            return 2
        print(f"Key source: {key_source}")
        for m in list_image_models(api_key):
            print(f"  {m['name']:36s} | {m['displayName']} | {m['methods']}")
        return 0

    if not args.model_dir:
        ap.error("model_dir is required (unless --list-models is used)")
    model_dir = Path(args.model_dir)

    if args.summary:
        return show_summary(model_dir)

    if not args.targets:
        ap.error("specify at least one target name (or use --summary / --list-models)")
    if len(args.targets) > 1 and any([args.input, args.output, args.prompt, args.prompt_file]):
        ap.error("--input/--output/--prompt/--prompt-file can only be used with a single target")

    results = []
    for t in args.targets:
        try:
            results.append(run_target(model_dir, t, args, api_key, key_source))
        except Exception as e:
            print(f"ERROR [{t}]: {e}", file=sys.stderr)
            return 1

    total = sum(float(r.get("estimatedCostUsd", 0.0)) for r in results)
    print(f"\nDone: {len(results)} target(s), batch est. ${total:.4f}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
