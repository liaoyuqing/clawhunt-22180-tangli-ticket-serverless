#!/usr/bin/env python3
"""Deterministic synthetic fixture generator for the Tangli ticket exercise.

All orders, seats, event titles and signatures are invented with a fixed seed.
No real customer data, credentials or third-party content is used.
"""
import argparse
import hashlib
import hmac
import json
import os
from datetime import datetime, timedelta, timezone

EVENT_TITLES = ["梨花渡", "长夜灯", "雪落长安", "南墙", "渡口", "旧时月"]
PRICES = [18000, 28000, 38000, 48000, 58000]
SEAT_ROWS = "ABCDEFGH"


def iso(dt):
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def sign(order, secret):
    canonical = "|".join([
        order["orderId"], order["eventId"], order["eventName"], order["seat"],
        str(order["priceCents"]), order["expiresAt"],
    ])
    return hmac.new(secret.encode("utf-8"), canonical.encode("utf-8"), hashlib.sha256).hexdigest()


def valid_order(seed, index, clock, secret):
    base = seed % 10000
    order = {
        "orderId": "ORD-%d-%04d" % (base, index),
        "eventId": "EVT-%d-%02d" % (base, index % 6),
        "eventName": EVENT_TITLES[index % 6],
        "seat": "%s-%02d" % (SEAT_ROWS[index % 8], (index * 7) % 40 + 1),
        "priceCents": PRICES[index % 5],
        "expiresAt": iso(clock + timedelta(hours=24)),
    }
    order["signature"] = sign(order, secret)
    return order


def build_events(seed, clock, secret, valid_count, dup_count, missing_count, expired_count):
    base = seed % 10000
    events = []
    valid_orders = []
    for index in range(valid_count):
        order = valid_order(seed, index, clock, secret)
        valid_orders.append(order)
        events.append({
            "messageId": "msg-%d-v-%04d" % (seed, index),
            "body": json.dumps(order, ensure_ascii=False, separators=(",", ":")),
            "kind": "valid",
            "orderId": order["orderId"],
        })
    for index in range(dup_count):
        order = valid_orders[index]
        events.append({
            "messageId": "msg-%d-d-%04d" % (seed, index),
            "body": json.dumps(order, ensure_ascii=False, separators=(",", ":")),
            "kind": "duplicate",
            "orderId": order["orderId"],
        })
    missing_variants = ["orderId", "eventId", "seat", "expiresAt", "signature", "__bad_json__"]
    for index in range(missing_count):
        variant = missing_variants[index % len(missing_variants)]
        order = valid_order(seed, 800 + index, clock, secret)
        order["orderId"] = "ORD-%d-bad-%04d" % (base, index)
        envelope_order_id = order["orderId"]
        if variant != "__bad_json__":
            order.pop(variant, None)
        if variant == "__bad_json__":
            body = "{not-json-" + str(index)
        else:
            body = json.dumps(order, ensure_ascii=False, separators=(",", ":"))
        events.append({
            "messageId": "msg-%d-m-%04d" % (seed, index),
            "body": body,
            "kind": "missing_fields" if variant != "__bad_json__" else "invalid_json",
            "orderId": envelope_order_id,
        })
    for index in range(expired_count):
        order = valid_order(seed, 900 + index, clock, secret)
        order["orderId"] = "ORD-%d-exp-%04d" % (base, index)
        order["expiresAt"] = iso(clock - timedelta(hours=index + 1))
        order["signature"] = sign(order, secret)
        events.append({
            "messageId": "msg-%d-x-%04d" % (seed, index),
            "body": json.dumps(order, ensure_ascii=False, separators=(",", ":")),
            "kind": "expired",
            "orderId": order["orderId"],
        })
    return events, valid_orders


def build_legacy(seed, clock):
    base = seed % 10000
    tickets = []
    for index in range(12):
        tickets.append({
            "orderId": "ORD-LEG-%d-%04d" % (base, index),
            "ticketId": "LEG-%d-%04d" % (base, index),
            "eventId": "EVT-%d-%02d" % (base, index % 6),
            "eventName": EVENT_TITLES[index % 6],
            "seat": "%s-%02d" % (SEAT_ROWS[(index + 3) % 8], 10 + index),
            "priceCents": PRICES[index % 5],
            "issuedAt": "2026-10-15T10:00:00.000Z",
            "schemaVersion": "1",
        })
    return tickets


def main():
    parser = argparse.ArgumentParser(description="Generate synthetic Tangli ticket seed")
    parser.add_argument("--seed", type=int, default=13167)
    parser.add_argument("--clock", default="2026-12-01T12:00:00Z")
    parser.add_argument("--secret", default="tangli-local-hmac-secret-13167")
    parser.add_argument("--valid", type=int, default=210)
    parser.add_argument("--duplicates", type=int, default=20)
    parser.add_argument("--missing", type=int, default=6)
    parser.add_argument("--expired", type=int, default=4)
    parser.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "workspace", "seed"))
    args = parser.parse_args()
    clock = datetime.strptime(args.clock, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    events, _ = build_events(args.seed, clock, args.secret, args.valid, args.duplicates, args.missing, args.expired)
    legacy = build_legacy(args.seed, clock)
    out = os.path.abspath(args.out)
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "events.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump(events, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    with open(os.path.join(out, "legacy-tickets.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump(legacy, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    manifest = {
        "generator": "tools/gen_orders.py",
        "seed": args.seed,
        "clock": args.clock,
        "signingSecret": args.secret,
        "events": len(events),
        "validUnique": args.valid,
        "duplicates": args.duplicates,
        "missingFields": args.missing,
        "expired": args.expired,
        "legacyTickets": len(legacy),
        "note": "All data is synthetic; signingSecret is a local test value and not a real credential.",
    }
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump(manifest, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print("SEED_GENERATED events=%d legacy=%d seed=%d" % (len(events), len(legacy), args.seed))


if __name__ == "__main__":
    main()
