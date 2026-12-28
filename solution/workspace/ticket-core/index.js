// Shared ticket-domain helpers for the Tangli ticket services (synthetic exercise data only).
import crypto from "node:crypto";

export const REQUIRED_FIELDS = ["orderId", "eventId", "eventName", "seat", "priceCents", "expiresAt", "signature"];

export function nowMs() {
  const raw = process.env.TICKET_CLOCK;
  if (raw) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return Date.now();
}

export function signingPayload(order) {
  return [order.orderId, order.eventId, order.eventName, order.seat, order.priceCents, order.expiresAt].join("|");
}

export function signTicket(order, secret) {
  return crypto.createHmac("sha256", secret).update(signingPayload(order)).digest("hex");
}

export function verifyTicketSignature(order, secret) {
  if (!secret || typeof order.signature !== "string") return false;
  const expected = signTicket(order, secret);
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(order.signature, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function isExpired(order, atMs) {
  const expires = Date.parse(order.expiresAt);
  return !Number.isFinite(expires) || expires <= atMs;
}

export function missingFields(order) {
  const missing = [];
  if (!order || typeof order !== "object") return ["body"];
  for (const field of REQUIRED_FIELDS) {
    const value = order[field];
    if (value === undefined || value === null || value === "" || (typeof value === "number" && !Number.isFinite(value))) {
      missing.push(field);
    }
  }
  if (typeof order.priceCents !== "number" || !Number.isInteger(order.priceCents) || order.priceCents < 0) {
    missing.push("priceCents:type");
  }
  return missing;
}
