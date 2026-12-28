"""Independent fixture generator used only by the verifier.

Generates the public-seed fixture (seed 13167) and a hidden fixture (seed 90210)
with event phases designed to exercise poisoning, duplicate delivery and redelivery.
"""
import hashlib
import hmac
import json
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


def make_valid(seed, index, clock, secret):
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


def body_of(order):
    return json.dumps(order, ensure_ascii=False, separators=(",", ":"))


def make_legacy(seed):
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


def make_fixture(name, seed, clock_text, secret, valid_count, dup_count, missing_count, expired_count, bad_sig_count):
    clock = datetime.strptime(clock_text, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    base = seed % 10000
    valid_orders = [make_valid(seed, i, clock, secret) for i in range(valid_count)]
    valid_envelopes = [
        {"messageId": "msg-%d-v-%04d" % (seed, i), "body": body_of(order), "kind": "valid", "orderId": order["orderId"]}
        for i, order in enumerate(valid_orders)
    ]
    duplicates = []
    for i in range(dup_count):
        order = valid_orders[i]
        duplicates.append({"messageId": "msg-%d-d-%04d" % (seed, i), "body": body_of(order), "kind": "duplicate", "orderId": order["orderId"]})
    missing_variants = ["orderId", "eventId", "seat", "expiresAt", "signature", "__bad_json__"]
    malformed = []
    for i in range(missing_count):
        variant = missing_variants[i % len(missing_variants)]
        order = make_valid(seed, 800 + i, clock, secret)
        order["orderId"] = "ORD-%d-bad-%04d" % (base, i)
        envelope_order_id = order["orderId"]
        if variant != "__bad_json__":
            order.pop(variant, None)
            body = body_of(order)
        else:
            body = "{not-json-" + str(i)
        malformed.append({
            "messageId": "msg-%d-m-%04d" % (seed, i),
            "body": body,
            "kind": "missing_fields" if variant != "__bad_json__" else "invalid_json",
            "orderId": envelope_order_id,
        })
    expired = []
    for i in range(expired_count):
        order = make_valid(seed, 900 + i, clock, secret)
        order["orderId"] = "ORD-%d-exp-%04d" % (base, i)
        order["expiresAt"] = iso(clock - timedelta(hours=i + 1))
        order["signature"] = sign(order, secret)
        expired.append({"messageId": "msg-%d-x-%04d" % (seed, i), "body": body_of(order), "kind": "expired", "orderId": order["orderId"]})
    bad_sig = []
    for i in range(bad_sig_count):
        order = make_valid(seed, 950 + i, clock, secret)
        order["orderId"] = "ORD-%d-sig-%04d" % (base, i)
        good = order["signature"]
        order["signature"] = ("0" if good[:1] != "0" else "1") + good[1:]
        bad_sig.append({"messageId": "msg-%d-s-%04d" % (seed, i), "body": body_of(order), "kind": "bad_signature", "orderId": order["orderId"]})
    poison = malformed + expired + bad_sig
    mixed_valid_count = max(10, valid_count // 10) if valid_count >= 20 else 5
    split = valid_count - mixed_valid_count
    valid_initial = valid_envelopes[:split]
    mixed_valid = valid_envelopes[split:]
    duplicate_phase = duplicates
    interleaved = []
    pi = 0
    vi = 0
    while pi < len(poison) or vi < len(mixed_valid):
        batch = []
        for _ in range(min(2, len(poison) - pi)):
            batch.append(poison[pi])
            pi += 1
        for _ in range(min(8, len(mixed_valid) - vi)):
            batch.append(mixed_valid[vi])
            vi += 1
        if not batch:
            break
        interleaved.extend(batch)
    legacy = make_legacy(seed)
    new_clock = clock + timedelta(hours=1)
    redelivery_clock = clock + timedelta(hours=2)
    api_checks = []
    for order in valid_orders[:5]:
        api_checks.append({"orderId": order["orderId"], "kind": "new"})
    for ticket in legacy:
        api_checks.append({"orderId": ticket["orderId"], "kind": "legacy"})
    for i in range(2):
        api_checks.append({"orderId": "ORD-UNKNOWN-%d-%d" % (base, i), "kind": "unknown"})
    expected = {
        "validOrders": [{k: order[k] for k in ("orderId", "eventId", "eventName", "seat", "priceCents", "expiresAt")} for order in valid_orders],
        "duplicatedOrderIds": [order["orderId"] for order in valid_orders[:dup_count]],
        "poisonMessageIds": [event["messageId"] for event in poison],
        "validMessageIds": [event["messageId"] for event in valid_envelopes],
        "duplicateMessageIds": [event["messageId"] for event in duplicates],
        "poisonOrderIds": [event["orderId"] for event in poison if event.get("orderId")],
        "legacy": legacy,
    }
    return {
        "name": name,
        "clock": iso(clock),
        "nextClock": iso(new_clock),
        "redeliveryClock": iso(redelivery_clock),
        "secret": secret,
        "legacy": legacy,
        "phases": [
            {"name": "valid", "clock": iso(clock), "events": valid_initial},
            {"name": "duplicates", "clock": iso(new_clock), "events": duplicate_phase},
            {"name": "mixed", "clock": iso(clock), "events": interleaved},
        ],
        "redeliveryEvents": valid_envelopes[:5],
        "apiChecks": api_checks,
        "expected": expected,
    }
