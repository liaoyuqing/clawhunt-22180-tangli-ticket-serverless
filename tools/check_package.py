#!/usr/bin/env python3
"""Package completeness check for tangli-ticket-serverless."""
import hashlib
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "verifier" / "vendor"))
import yaml

REQUIRED = [
    "brief/task.md", "brief/feedback-r1.md", "brief/feedback-r2.md",
    "workspace/infra/template.yaml", "workspace/ticket-api/src/handler.ts", "workspace/ticket-api/dist/handler.js",
    "workspace/ticket-issuer/src/handler.ts", "workspace/ticket-issuer/dist/handler.js",
    "workspace/ticket-core/index.js", "workspace/ticket-core/aws-lite.js", "workspace/ticket-core/package.json",
    "workspace/seed/events.json", "workspace/seed/legacy-tickets.json", "workspace/seed/manifest.json",
    "workspace/scripts/build.mjs", "workspace/scripts/reproduce.mjs", "workspace/sim/stack.mjs",
    "solution/workspace/infra/template.yaml", "solution/workspace/ticket-issuer/src/handler.ts",
    "solution/workspace/ticket-issuer/dist/handler.js", "solution/NOTES.md",
    "verifier/run_verifier.py", "verifier/fixtures.py", "verifier/harness/run.mjs", "verifier/harness/stack.mjs",
    "verifier/harness/frozen/TicketApiFunction/handler.js", "verifier/harness/frozen/TicketIssuerFunction/handler.js",
    "verifier/REVIEW.md", "alternatives/alt_b/workspace/ticket-issuer/src/handler.ts",
    "tools/gen_orders.py", "tools/check_package.py", "tools/check_provenance.py",
    "README.md", "PROVENANCE.md", "MANIFEST.md", "LICENSE", ".gitattributes",
]
SKIP_DIRS = {".stack", "__pycache__", "node_modules", ".git"}


def all_files():
    files = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS)
        for name in sorted(filenames):
            files.append((Path(dirpath) / name).relative_to(ROOT).as_posix())
    return files


def fail(message):
    print("PACKAGE_FAIL " + message)
    return 1


def main():
    missing = [rel for rel in REQUIRED if not (ROOT / rel).exists()]
    if missing:
        print("PACKAGE_FAIL missing required files: " + ", ".join(missing[:20]))
        return 1
    manifest = json.loads((ROOT / "workspace" / "seed" / "manifest.json").read_text(encoding="utf-8"))
    events = json.loads((ROOT / "workspace" / "seed" / "events.json").read_text(encoding="utf-8"))
    legacy = json.loads((ROOT / "workspace" / "seed" / "legacy-tickets.json").read_text(encoding="utf-8"))
    counts = {kind: 0 for kind in ("valid", "duplicate", "missing_fields", "invalid_json", "expired")}
    for event in events:
        counts[event.get("kind")] = counts.get(event.get("kind"), 0) + 1
    checks = [
        (len(events) == 240, "workspace seed must contain 240 events"),
        (counts["valid"] == 210, "workspace seed must contain 210 valid events"),
        (counts["duplicate"] == 20, "workspace seed must contain 20 duplicates"),
        (counts["missing_fields"] + counts["invalid_json"] == 6, "workspace seed must contain 6 malformed events"),
        (counts["expired"] == 4, "workspace seed must contain 4 expired events"),
        (len(legacy) == 12, "workspace seed must contain 12 legacy tickets"),
        (manifest.get("validUnique") == 210 and manifest.get("legacyTickets") == 12, "manifest counts mismatch"),
    ]
    for ok, message in checks:
        if not ok:
            return fail(message)
    for rel in ("workspace/infra/template.yaml", "solution/workspace/infra/template.yaml", "alternatives/alt_b/workspace/infra/template.yaml"):
        parsed = yaml.safe_load((ROOT / rel).read_text(encoding="utf-8"))
        if "Resources" not in parsed or "TicketIssuerFunction" not in parsed["Resources"]:
            return fail("template does not contain expected resources: " + rel)
    # include dist freshness: reference dist must contain the conditional write and failure reporting
    issuer_dist = (ROOT / "solution" / "workspace" / "ticket-issuer" / "dist" / "handler.js").read_text(encoding="utf-8")
    if "attribute_not_exists(orderId)" not in issuer_dist or "batchItemFailures" not in issuer_dist:
        return fail("reference dist handler is not built from the fixed source")
    files = all_files()
    print("PACKAGE_OK files=%d events=%d legacy=%d counts=%s" % (len(files), len(events), len(legacy), json.dumps(counts, sort_keys=True)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
