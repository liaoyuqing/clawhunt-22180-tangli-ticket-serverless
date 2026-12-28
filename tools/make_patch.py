#!/usr/bin/env python3
"""Generate solution/reference.patch as a deterministic unified diff (text files only)."""
import difflib
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LEFT = ROOT / "workspace"
RIGHT = ROOT / "solution" / "workspace"
SKIP_DIRS = {".stack", "__pycache__", "node_modules", ".git"}
TEXT_EXT = {".js", ".mjs", ".cjs", ".ts", ".json", ".yaml", ".yml", ".md", ".txt", ".log", ".sh", ".ps1"}


def build(base):
    files = {}
    for dirpath, dirnames, filenames in os.walk(base):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            path = Path(dirpath) / name
            rel = path.relative_to(base).as_posix()
            if path.suffix in TEXT_EXT:
                files[rel] = path.read_text(encoding="utf-8", errors="replace")
    return files


def main():
    left = build(LEFT)
    right = build(RIGHT)
    lines = []
    for rel in sorted(set(left) | set(right)):
        old = left.get(rel)
        new = right.get(rel)
        if old == new:
            continue
        old_lines = (old or "").splitlines(keepends=True)
        new_lines = (new or "").splitlines(keepends=True)
        diff = difflib.unified_diff(old_lines, new_lines, fromfile="a/workspace/" + rel, tofile="b/solution/workspace/" + rel, lineterm="\n")
        chunk = "".join(line if line.endswith("\n") else line + "\n" for line in diff)
        if chunk:
            lines.append(chunk)
    out = ROOT / "solution" / "reference.patch"
    out.write_text("".join(lines), encoding="utf-8", newline="\n")
    changed = [rel for rel in sorted(set(left) | set(right)) if left.get(rel) != right.get(rel)]
    print("PATCH_WRITTEN changed=%d bytes=%d" % (len(changed), out.stat().st_size))
    for rel in changed:
        print("CHANGED " + rel)


if __name__ == "__main__":
    main()
