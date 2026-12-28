#!/usr/bin/env python3
"""Independent verifier for the Tangli ticket serverless deployment task.

Usage:
    python verifier/run_verifier.py [--workspace PATH] [--json OUT] [--fixtures visible,hidden]

The verifier only trusts the candidate workspace files that are inputs to deployment
(template, Lambda artifacts, shared domain helpers). It deploys with its own frozen
simulator and baseline artifacts, generates its own fixtures, and asserts an oracle
computed in Python. Exit code 0 = VERIFIER_OK, 1 = VERIFIER_FAIL, 2 = usage/setup error.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path

VERIFIER_DIR = Path(__file__).resolve().parent
PACKAGE_ROOT = VERIFIER_DIR.parent
sys.path.insert(0, str(VERIFIER_DIR / "vendor"))
sys.path.insert(0, str(VERIFIER_DIR))

import yaml  # vendored PyYAML, used only for a quick static read of the template
import fixtures as fixture_lib

DEFAULT_SECRET = "tangli-local-hmac-secret-13167"
QUEUE = "tangli-tickets-queue"
DLQ = "tangli-tickets-dlq"
ISSUER = "TicketIssuerFunction"
API = "TicketApiFunction"


def record(checks, name, ok, detail=""):
    checks.append({"name": name, "ok": bool(ok), "detail": str(detail)})


def read_secret(template_path):
    try:
        with open(template_path, "r", encoding="utf-8") as handle:
            template = yaml.safe_load(handle.read())
        variables = template["Resources"][ISSUER]["Properties"]["Environment"]["Variables"]
        value = variables.get("TICKET_SIGNING_SECRET")
        return value if isinstance(value, str) and value else DEFAULT_SECRET
    except Exception:
        return DEFAULT_SECRET


def canonical(items):
    return sorted(items, key=lambda item: json.dumps(item, sort_keys=True, ensure_ascii=False))


def snapshot_key(snapshot):
    return json.dumps({
        "tickets": canonical(snapshot.get("tickets", [])),
        "legacy": canonical(snapshot.get("legacy", [])),
        "dlq": canonical(snapshot.get("dlq", [])),
        "sourceRemaining": sorted(snapshot.get("sourceRemaining", [])),
        "sourceParked": snapshot.get("sourceParked", 0),
    }, sort_keys=True, ensure_ascii=False)


def parse_iso(value):
    if not isinstance(value, str):
        return False
    try:
        datetime.fromisoformat(value.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def evaluate_fixture(fixture, observed, checks):
    prefix = fixture["name"] + ":"
    expected = fixture["expected"]
    deploy = observed.get("deploy", {})
    functions = deploy.get("functions", {})
    queues = deploy.get("queues", {})
    event_sources = deploy.get("eventSources", [])
    routes = deploy.get("apiRoutes", [])
    phases = {phase["name"]: phase for phase in observed.get("phases", [])}
    snapshots = observed.get("snapshots", {})
    final = observed.get("final", {})

    record(checks, prefix + "deploy_errors", deploy.get("ok") is True and not deploy.get("errors"), deploy.get("errors"))
    record(checks, prefix + "functions_present", API in functions and ISSUER in functions, list(functions))
    for fn_id in (API, ISSUER):
        info = functions.get(fn_id, {})
        record(checks, prefix + "handler_resolved_" + fn_id, info.get("handlerResolved") is True, info.get("handlerError"))
        record(checks, prefix + "live_alias_" + fn_id,
               info.get("liveAliasTarget") is not None and info.get("liveAliasTarget") == info.get("latestVersion"),
               "live=%s latest=%s" % (info.get("liveAliasTarget"), info.get("latestVersion")))
    api_route = any(route.get("function") == API and route.get("path") == "/v1/orders/{orderId}/ticket"
                    and str(route.get("method", "")).upper() == "GET" for route in routes)
    record(checks, prefix + "api_route", api_route, routes)
    mapping = next((source for source in event_sources if source.get("function") == ISSUER and source.get("queueName") == QUEUE), None)
    record(checks, prefix + "event_source_mapping", mapping is not None, event_sources)
    if mapping:
        record(checks, prefix + "event_source_enabled", mapping.get("enabled") is True, mapping.get("enabled"))
        record(checks, prefix + "batch_item_failures", mapping.get("functionResponseType") == "ReportBatchItemFailures", mapping.get("functionResponseType"))
        record(checks, prefix + "event_source_permissions", mapping.get("allPermissions") is True,
               {"sqsActions": mapping.get("sqsActions"), "kms": mapping.get("kmsDecryptAllowed")})
        batch_size = mapping.get("batchSize")
        record(checks, prefix + "batch_size", isinstance(batch_size, (int, float)) and 1 <= batch_size <= 10, batch_size)
    queue = queues.get(QUEUE, {})
    issuer_timeout = functions.get(ISSUER, {}).get("timeout", 0)
    visibility = queue.get("visibilityTimeout", 0)
    record(checks, prefix + "issuer_timeout_min", isinstance(issuer_timeout, (int, float)) and issuer_timeout >= 10, issuer_timeout)
    record(checks, prefix + "visibility_ratio", isinstance(visibility, (int, float)) and visibility >= 6 * issuer_timeout,
           "visibility=%s timeout=%s" % (visibility, issuer_timeout))
    record(checks, prefix + "queue_dlq", queue.get("dlqName") == DLQ and isinstance(queue.get("maxReceiveCount"), (int, float))
           and 2 <= queue.get("maxReceiveCount") <= 10, {"dlqName": queue.get("dlqName"), "maxReceiveCount": queue.get("maxReceiveCount")})
    record(checks, prefix + "queue_cmk", bool(queue.get("kmsKeyArn")), queue.get("kmsKeyArn"))
    api_fn = functions.get(API, {})
    issuer_fn = functions.get(ISSUER, {})
    record(checks, prefix + "api_perms", api_fn.get("canReadTickets") is True and api_fn.get("canReadLegacy") is True,
           {"tickets": api_fn.get("canReadTickets"), "legacy": api_fn.get("canReadLegacy")})
    record(checks, prefix + "issuer_write_perm", issuer_fn.get("canWriteTickets") is True, issuer_fn.get("canWriteTickets"))

    for phase_name in ("valid", "duplicates", "mixed"):
        phase = phases.get(phase_name)
        result = phase.get("result") if phase else None
        record(checks, prefix + "phase_" + phase_name + "_processed",
               bool(phase) and result is not None and result.get("ok") is True and result.get("remaining") == 0
               and result.get("parked") == 0, result)

    valid_orders = {order["orderId"]: order for order in expected["validOrders"]}
    tickets = final.get("tickets", [])
    ticket_by_order = {item.get("orderId"): item for item in tickets if isinstance(item, dict)}
    record(checks, prefix + "ticket_count", len(ticket_by_order) == len(valid_orders) and len(tickets) == len(valid_orders),
           "tickets=%d expected=%d" % (len(tickets), len(valid_orders)))
    record(checks, prefix + "ticket_order_set", set(ticket_by_order) == set(valid_orders),
           "missing=%s extra=%s" % (sorted(set(valid_orders) - set(ticket_by_order))[:5], sorted(set(ticket_by_order) - set(valid_orders))[:5]))
    field_errors = []
    ticket_ids = []
    for order_id, order in valid_orders.items():
        item = ticket_by_order.get(order_id)
        if not item:
            continue
        for field in ("eventId", "eventName", "seat", "priceCents"):
            if item.get(field) != order.get(field):
                field_errors.append("%s.%s=%r expected %r" % (order_id, field, item.get(field), order.get(field)))
        if item.get("schemaVersion") != "2":
            field_errors.append("%s.schemaVersion=%r" % (order_id, item.get("schemaVersion")))
        if not isinstance(item.get("ticketId"), str) or not item.get("ticketId"):
            field_errors.append("%s.ticketId missing" % order_id)
        else:
            ticket_ids.append(item.get("ticketId"))
        if not parse_iso(item.get("issuedAt")):
            field_errors.append("%s.issuedAt invalid" % order_id)
    record(checks, prefix + "ticket_fields", not field_errors, field_errors[:10])
    record(checks, prefix + "ticket_id_unique", len(ticket_ids) == len(set(ticket_ids)), "unique=%d total=%d" % (len(set(ticket_ids)), len(ticket_ids)))
    record(checks, prefix + "no_poison_tickets", not (set(ticket_by_order) & set(expected.get("poisonOrderIds", []))),
           sorted(set(ticket_by_order) & set(expected.get("poisonOrderIds", []))))

    valid_snapshot = snapshots.get("valid", {})
    duplicate_snapshot = snapshots.get("duplicates", {})
    valid_items = {item.get("orderId"): item for item in valid_snapshot.get("tickets", []) if isinstance(item, dict)}
    duplicate_items = {item.get("orderId"): item for item in duplicate_snapshot.get("tickets", []) if isinstance(item, dict)}
    duplicate_errors = []
    for order_id in expected["duplicatedOrderIds"]:
        if order_id not in valid_items:
            duplicate_errors.append(order_id + " missing after valid phase")
            continue
        if duplicate_items.get(order_id) != valid_items.get(order_id):
            duplicate_errors.append(order_id + " changed on duplicate delivery")
    record(checks, prefix + "duplicate_delivery_idempotent", not duplicate_errors and len(duplicate_items) == len(valid_items),
           duplicate_errors[:8])
    record(checks, prefix + "duplicates_no_new_orders", set(duplicate_items) == set(valid_items),
           "added=%s" % sorted(set(duplicate_items) - set(valid_items))[:5])

    dlq = final.get("dlq", [])
    dlq_ids = {message.get("messageId") for message in dlq if isinstance(message, dict)}
    poison_ids = set(expected["poisonMessageIds"])
    record(checks, prefix + "dlq_poison_exact", dlq_ids == poison_ids,
           "dlq=%d poison=%d missing=%s extra=%s" % (len(dlq_ids), len(poison_ids), sorted(poison_ids - dlq_ids)[:5], sorted(dlq_ids - poison_ids)[:5]))
    record(checks, prefix + "dlq_no_valid", not (dlq_ids & (set(expected["validMessageIds"]) | set(expected["duplicateMessageIds"]))),
           sorted(dlq_ids & (set(expected["validMessageIds"]) | set(expected["duplicateMessageIds"])))[:5])
    record(checks, prefix + "source_drained", final.get("sourceRemaining") == [] and final.get("sourceParked") == 0,
           {"remaining": len(final.get("sourceRemaining", [])), "parked": final.get("sourceParked")})

    legacy_expected = {ticket["orderId"]: ticket for ticket in expected["legacy"]}
    legacy_actual = {ticket.get("orderId"): ticket for ticket in final.get("legacy", []) if isinstance(ticket, dict)}
    record(checks, prefix + "legacy_preserved", legacy_actual == legacy_expected,
           "actual=%d expected=%d" % (len(legacy_actual), len(legacy_expected)))
    for order_id, ticket in legacy_expected.items():
        if legacy_actual.get(order_id) != ticket:
            record(checks, prefix + "legacy_row_" + order_id, False, "legacy row changed")
            break

    api = observed.get("api", {})
    new_checks = api.get("newOrders", [])
    legacy_checks = api.get("legacyOrders", [])
    unknown_checks = api.get("unknownOrders", [])
    new_ok = len(new_checks) == 5 and all(
        item.get("statusCode") == 200 and isinstance(item.get("body"), dict)
        and item.get("body") == ticket_by_order.get(item.get("orderId")) for item in new_checks)
    record(checks, prefix + "api_new_orders", new_ok, [(item.get("orderId"), item.get("statusCode")) for item in new_checks])
    legacy_ok = len(legacy_checks) == len(legacy_expected) and all(
        item.get("statusCode") == 200 and isinstance(item.get("body"), dict)
        and item.get("body") == legacy_expected.get(item.get("orderId"))
        for item in legacy_checks)
    record(checks, prefix + "api_legacy_orders", legacy_ok, [(item.get("orderId"), item.get("statusCode")) for item in legacy_checks])
    record(checks, prefix + "api_unknown_404", len(unknown_checks) == 2 and all(item.get("statusCode") == 404 for item in unknown_checks),
           [(item.get("orderId"), item.get("statusCode")) for item in unknown_checks])

    redelivery = observed.get("redelivery", {})
    inv1 = redelivery.get("invocation1", {})
    inv2 = redelivery.get("invocation2", {})
    redelivery_ok = inv1.get("ok") is True and inv2.get("ok") is True
    record(checks, prefix + "redelivery_invoked", redelivery_ok, {"inv1": inv1.get("error"), "inv2": inv2.get("error")})
    no_failure_returned = True
    for invocation in (inv1, inv2):
        result = invocation.get("result")
        if isinstance(result, dict) and isinstance(result.get("batchItemFailures"), list) and result.get("batchItemFailures"):
            no_failure_returned = False
        if result is None:
            no_failure_returned = False
    record(checks, prefix + "redelivery_valid_success", no_failure_returned, {"inv1": inv1.get("result"), "inv2": inv2.get("result")})
    record(checks, prefix + "redelivery_state_unchanged",
           snapshot_key(redelivery.get("before", {})) == snapshot_key(redelivery.get("afterFirst", {}))
           and snapshot_key(redelivery.get("before", {})) == snapshot_key(redelivery.get("afterSecond", {})),
           "before/after snapshots differ")


def main():
    parser = argparse.ArgumentParser(description="Independent verifier for the Tangli ticket task")
    parser.add_argument("--workspace", default=str(PACKAGE_ROOT / "solution" / "workspace"))
    parser.add_argument("--json", default=None)
    parser.add_argument("--fixtures", default="visible,hidden")
    parser.add_argument("--label", default="")
    parser.add_argument("--keep-temp", action="store_true")
    args = parser.parse_args()
    workspace = Path(args.workspace).resolve()
    template = workspace / "infra" / "template.yaml"
    if not template.exists():
        print("VERIFIER_FAIL setup: template not found at " + str(template))
        return 2
    node = shutil.which("node")
    if not node:
        print("VERIFIER_FAIL setup: node is not on PATH")
        return 2
    secret = read_secret(template)
    fixture_defs = {
        "visible": dict(name="visible", seed=13167, clock_text="2026-12-01T12:00:00Z", secret=secret,
                        valid_count=210, dup_count=20, missing_count=6, expired_count=4, bad_sig_count=0),
        "hidden": dict(name="hidden", seed=90210, clock_text="2027-03-15T09:30:00Z", secret=secret,
                       valid_count=100, dup_count=10, missing_count=6, expired_count=4, bad_sig_count=4),
    }
    selected = [name.strip() for name in args.fixtures.split(",") if name.strip() in fixture_defs]
    if not selected:
        print("VERIFIER_FAIL setup: no known fixtures selected")
        return 2
    temp_root = Path(tempfile.mkdtemp(prefix="tangli-verify-"))
    checks = []
    stdout_text = ""
    stderr_text = ""
    observed_by_fixture = {}
    try:
        work = temp_root / "workspace"
        shutil.copytree(workspace, work, ignore=shutil.ignore_patterns(".stack", ".git", "node_modules", "__pycache__", "*.tmp"))
        frozen_client = VERIFIER_DIR / "harness" / "frozen" / "ticket-core" / "aws-lite.js"
        target_client = work / "ticket-core" / "aws-lite.js"
        if target_client.exists():
            shutil.copyfile(frozen_client, target_client)
        fixtures = []
        for name in selected:
            fixtures.append(fixture_lib.make_fixture(**fixture_defs[name]))
        harness_config = {
            "workspace": str(work),
            "baselineRoot": str(VERIFIER_DIR / "harness" / "frozen"),
            "runnerPath": str(VERIFIER_DIR / "harness" / "runner.mjs"),
            "stateDir": str(temp_root / "state"),
            "fixtures": fixtures,
        }
        (temp_root / "state").mkdir(parents=True, exist_ok=True)
        config_path = temp_root / "harness-config.json"
        out_path = temp_root / "harness-output.json"
        config_path.write_text(json.dumps(harness_config, ensure_ascii=False), encoding="utf-8")
        env = dict(os.environ)
        env["NODE_NO_WARNINGS"] = "1"
        completed = subprocess.run([node, str(VERIFIER_DIR / "harness" / "run.mjs"), str(config_path), str(out_path)],
                                   capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900, env=env)
        stdout_text = completed.stdout or ""
        stderr_text = completed.stderr or ""
        record(checks, "harness_exit", completed.returncode == 0, "exit=%s stderr=%s" % (completed.returncode, stderr_text[-500:]))
        if out_path.exists():
            observed_all = json.loads(out_path.read_text(encoding="utf-8"))
            observed_by_fixture = {item["name"]: item for item in observed_all.get("fixtures", [])}
            for fixture in fixtures:
                observed = observed_by_fixture.get(fixture["name"])
                if observed is None:
                    record(checks, fixture["name"] + ":observed", False, "fixture output missing")
                    continue
                evaluate_fixture(fixture, observed, checks)
        else:
            record(checks, "harness_output", False, "harness did not produce output")
            for fixture in fixtures:
                record(checks, fixture["name"] + ":observed", False, "missing")
    finally:
        if not args.keep_temp:
            shutil.rmtree(temp_root, ignore_errors=True)
        else:
            print("TEMP_KEPT " + str(temp_root))
    failures = [check for check in checks if not check["ok"]]
    verdict = "PASS" if not failures else "FAIL"
    report = {
        "label": args.label or workspace.name,
        "workspace": str(workspace),
        "verdict": verdict,
        "checks_total": len(checks),
        "checks_passed": len(checks) - len(failures),
        "failures": failures,
        "checks": checks,
        "harness_stdout": stdout_text.strip(),
        "harness_stderr": stderr_text.strip()[-2000:],
        "fixtures": sorted(observed_by_fixture.keys()),
    }
    repls = []
    for old, new in ((str(temp_root), "<tmp>"), (str(PACKAGE_ROOT), "<package>"), (str(workspace), "<workspace>")):
        repls.append((old, new))
        if "\\" in old:
            repls.append((old.replace("\\", "\\\\"), new))

    def scrub_obj(value):
        if isinstance(value, str):
            for old, new in repls:
                value = value.replace(old, new)
            return value
        if isinstance(value, list):
            return [scrub_obj(item) for item in value]
        if isinstance(value, dict):
            return {key: scrub_obj(item) for key, item in value.items()}
        return value

    report = scrub_obj(report)
    failures = report["failures"]
    if args.json:
        out_file = Path(args.json)
        out_file.parent.mkdir(parents=True, exist_ok=True)
        out_file.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    if verdict == "PASS":
        print("VERIFIER_OK checks=%d fixtures=%s" % (len(checks), ",".join(selected)))
        return 0
    print("VERIFIER_FAIL failed=%d checks=%d" % (len(failures), len(checks)))
    for failure in failures[:25]:
        print("  FAIL " + failure["name"] + " :: " + failure["detail"][:300])
    return 1


if __name__ == "__main__":
    sys.exit(main())
