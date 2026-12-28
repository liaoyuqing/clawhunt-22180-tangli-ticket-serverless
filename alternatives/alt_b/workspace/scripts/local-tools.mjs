// Shared helpers for the solver-facing local commands (deploy/seed/smoke/reproduce).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { enqueueMessages, processQueue, callApi } from "../sim/stack.mjs";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const STATE_DIR = path.join(ROOT, ".stack");
export const STATE_PATH = path.join(STATE_DIR, "state.json");
export const RUNNER_PATH = path.join(ROOT, "scripts", "runner.mjs");
export const QUEUE = "tangli-tickets-queue";

export function seedManifest() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "manifest.json"), "utf8"));
}

export function seedLegacy(state) {
  const legacy = JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "legacy-tickets.json"), "utf8"));
  const table = state.tables["tangli-legacy-tickets"];
  table.items = {};
  for (const ticket of legacy) table.items[ticket.orderId] = ticket;
  return legacy.length;
}

export function enqueueSeedEvents(state) {
  const manifest = seedManifest();
  const events = JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "events.json"), "utf8"));
  enqueueMessages(state, QUEUE, events);
  return { events: events.length, clock: manifest.clock };
}

export function runQueue(state, statePath, clock) {
  return processQueue({
    state, statePath, fnLogicalId: "TicketIssuerFunction", queueName: QUEUE,
    clock, runnerPath: RUNNER_PATH, maxRounds: 2000
  });
}

export function sampleApis(state, statePath, clock) {
  const legacy = JSON.parse(fs.readFileSync(path.join(ROOT, "seed", "legacy-tickets.json"), "utf8"));
  const newOrders = Object.keys(state.tables["tangli-tickets"].items).sort().slice(0, 3);
  const newStatuses = newOrders.map((orderId) => callApi({ state, statePath, clock, runnerPath: RUNNER_PATH, orderId }).statusCode);
  const legacyStatuses = legacy.slice(0, 2).map((ticket) => callApi({ state, statePath, clock, runnerPath: RUNNER_PATH, orderId: ticket.orderId }).statusCode);
  const unknown = callApi({ state, statePath, clock, runnerPath: RUNNER_PATH, orderId: "ORD-UNKNOWN-0001" }).statusCode;
  return { newOrders, newStatuses, legacyStatuses, unknown };
}
