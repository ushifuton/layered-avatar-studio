"""parts/raw/extract-log.json: one entry per alignment attempt."""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path


def path_for(raw_dir: Path) -> Path:
    return raw_dir / "extract-log.json"


def read(raw_dir: Path) -> list[dict]:
    p = path_for(raw_dir)
    if not p.is_file():
        return []
    return json.loads(p.read_text(encoding="utf-8"))


def _sha_of(path: str | None) -> str | None:
    """Entries written before genSha existed: hash the generated file if it is still there."""
    if not path or not Path(path).is_file():
        return None
    import hashlib
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()[:16]


def attempts(raw_dir: Path, name: str) -> int:
    """Number of distinct generated images aligned for this target."""
    return len({e.get("genSha") or _sha_of(e.get("gen")) or i
                for i, e in enumerate(read(raw_dir)) if e.get("name") == name and e.get("step") == "align"})


def append(raw_dir: Path, entry: dict) -> dict:
    entries = read(raw_dir)
    entry = {"time": datetime.now(timezone.utc).isoformat(timespec="seconds"), **entry}
    entries.append(entry)
    p = path_for(raw_dir)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return entry


def attempt_for(raw_dir: Path, name: str, gen_sha: str) -> int:
    """Attempt number of a generated image: re-aligning the same image is not a new attempt."""
    seen: list[str] = []
    for e in read(raw_dir):
        if e.get("name") == name and e.get("step") == "align":
            sha = e.get("genSha") or _sha_of(e.get("gen")) or f"legacy-{len(seen)}"
            if sha not in seen:
                seen.append(sha)
    return seen.index(gen_sha) + 1 if gen_sha in seen else len(seen) + 1
