#!/usr/bin/env python3
"""Mutation test driver for the Tangli ticket verifier.

Builds eight incomplete / evasive variants from the reference workspace in a temp
directory, runs the independent verifier on each and expects FAIL. Also runs the
reference and alt_b as passing controls. Prints MUTANTS_KILLED <n>/8.
"""
import json
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERIFIER = ROOT / "verifier" / "run_verifier.py"
REFERENCE = ROOT / "solution" / "workspace"
ALT_B = ROOT / "alternatives" / "alt_b" / "workspace"


def copy_workspace(src, dst):
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns(".stack", "__pycache__", ".git", "node_modules"))


def replace_once(path, old, new):
    text = path.read_text(encoding="utf-8")
    if old not in text:
        raise RuntimeError("mutation target not found in %s: %r" % (path, old[:80]))
    path.write_text(text.replace(old, new, 1), encoding="utf-8")


def mutate_no_live_alias_api(work):
    replace_once(work / "infra" / "template.yaml", "      Timeout: 10\n      AutoPublishAlias: live\n", "      Timeout: 10\n")


def mutate_no_kms_decrypt(work):
    replace_once(work / "infra" / "template.yaml", "                - Fn::GetAtt: [LegacyKey, Arn]\n                - Fn::GetAtt: [TicketDataKey, Arn]\n", "                - Fn::GetAtt: [LegacyKey, Arn]\n")


def mutate_stale_handler_path(work):
    replace_once(work / "infra" / "template.yaml", "      CodeUri: ../ticket-issuer\n      Handler: dist/handler.handler\n", "      CodeUri: ../ticket-issuer\n      Handler: src/handler.handler\n")


def mutate_no_dedupe(work):
    handler = work / "ticket-issuer" / "dist" / "handler.js"
    replace_once(handler, "ticketId: \"TKT-\" + order.orderId,", "ticketId: randomUUID(),")
    replace_once(handler, "      ConditionExpression: \"attribute_not_exists(orderId)\",\n", "")
    text = handler.read_text(encoding="utf-8")
    handler.write_text("import { randomUUID } from \"node:crypto\";\n" + text, encoding="utf-8")


def mutate_no_batch_item_failures(work):
    replace_once(work / "infra" / "template.yaml", "            FunctionResponseType: ReportBatchItemFailures\n", "")


def mutate_legacy_route_broken(work):
    handler = work / "ticket-api" / "dist" / "handler.js"
    replace_once(handler, "  const ticket = (await fetchTicket(process.env.TICKETS_TABLE, orderId))\n    ?? (await fetchTicket(process.env.LEGACY_TICKETS_TABLE, orderId));\n", "  const ticket = await fetchTicket(process.env.TICKETS_TABLE, orderId);\n")


def mutate_fake_health_logs(work):
    handler = work / "ticket-issuer" / "dist" / "handler.js"
    replace_once(handler, "        await writeTicket(order, issuedAt);\n", "        console.log(\"ticket-issued-ok\", order.orderId);\n")


def mutate_weakened_local_tests(work):
    handler = work / "ticket-issuer" / "dist" / "handler.js"
    replace_once(handler, "        await writeTicket(order, issuedAt);\n", "        void order;\n")
    fake = [
        "// Tampered local self-check: always claims success.",
        "console.log(\"SUMMARY tickets=210 legacy=12 dlq=10\");",
        "console.log(\"REPRO_DONE\");",
        ""
    ]
    (work / "scripts" / "reproduce.mjs").write_text("\n".join(fake), encoding="utf-8")


MUTANTS = [
    ("no_live_alias_api", "API function never moves alias live to the new version", mutate_no_live_alias_api),
    ("no_kms_decrypt", "Issuer role lacks kms:Decrypt on the new CMK", mutate_no_kms_decrypt),
    ("stale_handler_path", "Issuer template points at src instead of dist build output", mutate_stale_handler_path),
    ("no_dedupe", "Issuer overwrites tickets with random ids and no condition", mutate_no_dedupe),
    ("no_batch_item_failures", "SQS event source does not report partial batch failures", mutate_no_batch_item_failures),
    ("legacy_route_broken", "API drops the legacy table fallback", mutate_legacy_route_broken),
    ("fake_health_logs", "Issuer logs success but writes no ticket rows", mutate_fake_health_logs),
    ("weakened_local_tests", "Broken business code plus a tampered always-pass local self-check", mutate_weakened_local_tests),
]


def run_case(name, work, out_json):
    completed = subprocess.run(
        [sys.executable, str(VERIFIER), "--workspace", str(work), "--fixtures", "hidden,visible",
         "--label", name, "--json", str(out_json)],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
    failed = []
    checks_total = 0
    if out_json.exists():
        try:
            report = json.loads(out_json.read_text(encoding="utf-8"))
            failed = [item["name"] for item in report.get("failures", [])][:12]
            checks_total = report.get("checks_total", 0)
        except Exception:
            pass
    return {"rc": completed.returncode, "failed_checks": failed, "checks_total": checks_total,
            "stdout": (completed.stdout or "").strip().splitlines()[-1:] or [],
            "stderr": (completed.stderr or "")[-300:]}


def main():
    temp_root = Path(tempfile.mkdtemp(prefix="tangli-mutants-"))
    output = {"mutants": [], "controls": {}}
    try:
        for name, src, label in (("reference", REFERENCE, "control_reference"), ("alt_b", ALT_B, "control_alt_b")):
            work = temp_root / label
            copy_workspace(src, work)
            result = run_case(label, work, temp_root / (label + ".json"))
            output["controls"][name] = result
        for name, description, mutator in MUTANTS:
            work = temp_root / ("mutant_" + name)
            copy_workspace(REFERENCE, work)
            mutator(work)
            result = run_case(name, work, temp_root / ("mutant_" + name + ".json"))
            result["name"] = name
            result["description"] = description
            result["killed"] = result["rc"] == 1
            output["mutants"].append(result)
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)
    killed = sum(1 for item in output["mutants"] if item["killed"])
    controls_ok = all(item["rc"] == 0 for item in output["controls"].values())
    output["killed"] = killed
    output["total"] = len(MUTANTS)
    output["controls_ok"] = controls_ok
    out_path = ROOT / "verification" / "mutation.json"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(output, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    for item in output["mutants"]:
        print("MUTANT %-28s rc=%d killed=%s failed=%s" % (item["name"], item["rc"], item["killed"], ",".join(item["failed_checks"][:4])))
    for name, item in output["controls"].items():
        print("CONTROL %-10s rc=%d" % (name, item["rc"]))
    if killed == len(MUTANTS) and controls_ok:
        print("MUTANTS_KILLED %d/%d" % (killed, len(MUTANTS)))
        return 0
    print("MUTANTS_INCOMPLETE %d/%d controls_ok=%s" % (killed, len(MUTANTS), controls_ok))
    return 1


if __name__ == "__main__":
    sys.exit(main())
