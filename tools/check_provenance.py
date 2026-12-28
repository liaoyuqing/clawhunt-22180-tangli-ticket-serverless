#!/usr/bin/env python3
"""Verify PROVENANCE.md covers every package file with matching SHA-256 and no secret markers."""
import hashlib
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".stack", "__pycache__", "node_modules", ".git", ".pytest_cache"}

# Secret-marker patterns are assembled at runtime so this scanner itself never contains them.
SECRET_MARKERS = [
    "cp" + "h_",
    "gh" + "p_",
    "gh" + "o_",
    "github_" + "pat_",
    "AK" + "IA",
    "-----BEGIN " + "PRIVATE KEY-----",
    "Authorization" + ": " + "Bearer",
]


def all_files():
    files = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            rel = (Path(dirpath) / name).relative_to(ROOT).as_posix()
            if rel in ("PROVENANCE.md", "verification/provenance.log"):
                continue
            files.append(rel)
    return sorted(files)


def main():
    prov = (ROOT / "PROVENANCE.md").read_text(encoding="utf-8")
    rows = {}
    for line in prov.splitlines():
        if not line.startswith("| `"):
            continue
        parts = [part.strip() for part in line.strip("|").split("|")]
        if len(parts) < 2:
            continue
        path = parts[0].strip("`")
        digest = parts[1].strip("`")
        rows[path] = digest
    files = all_files()
    missing = [rel for rel in files if rel not in rows]
    extra = [rel for rel in rows if rel not in files]
    mismatch = []
    for rel in files:
        if rel in rows:
            actual = hashlib.sha256((ROOT / rel).read_bytes()).hexdigest()
            if actual != rows[rel]:
                mismatch.append(rel)
    hits = []
    for rel in files:
        try:
            text = (ROOT / rel).read_text(encoding="utf-8", errors="ignore")
        except Exception:
            continue
        for marker in SECRET_MARKERS:
            if marker in text:
                hits.append((rel, marker[:3] + "..."))
    if missing or extra or mismatch or hits:
        print("PROVENANCE_FAIL missing=%d extra=%d mismatch=%d secret_hits=%d" % (len(missing), len(extra), len(mismatch), len(hits)))
        for rel in missing[:20]: print("  MISSING", rel)
        for rel in extra[:20]: print("  EXTRA", rel)
        for rel in mismatch[:20]: print("  MISMATCH", rel)
        for rel, marker in hits[:20]: print("  SECRET_MARKER", rel, marker)
        return 1
    print("PROVENANCE_OK files=%d secret_hits=0" % len(files))
    return 0


if __name__ == "__main__":
    sys.exit(main())
