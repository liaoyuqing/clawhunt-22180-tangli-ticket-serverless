// Runs the visible seed through the already-deployed local stack and prints a summary.
import fs from "node:fs";
import { readState, writeState } from "../sim/stack.mjs";
import { STATE_PATH, enqueueSeedEvents, runQueue, sampleApis, seedManifest } from "./local-tools.mjs";

const state = readState(STATE_PATH);
const manifest = seedManifest();
const { events, clock } = enqueueSeedEvents(state);
writeState(STATE_PATH, state);
const result = runQueue(state, STATE_PATH, clock);
writeState(STATE_PATH, state);
const apis = sampleApis(state, STATE_PATH, clock);
const tickets = Object.keys(state.tables["tangli-tickets"].items);
const dlq = state.queues["tangli-tickets-dlq"].messages.length;
console.log(`SMOKE events=${events} processed=${result.processed} rounds=${result.rounds} invoked=${result.invoked} dlqAdded=${result.dlqAdded} remaining=${result.remaining}`);
console.log(`SMOKE tickets=${tickets.length} legacy=${Object.keys(state.tables["tangli-legacy-tickets"].items).length} dlq=${dlq} parked=${result.parked}`);
console.log(`SMOKE api new=${apis.newStatuses.length ? apis.newStatuses.join(",") : "none"} legacy=${apis.legacyStatuses.join(",")} unknown=${apis.unknown}`);
console.log("SMOKE_DONE");
