// Clean reproduction: reset state, deploy, seed legacy rows, replay seed events,
// print deterministic summary lines and call the ticket API for sample orders.
import fs from "node:fs";
import { deployStack, emptyState, writeState } from "../sim/stack.mjs";
import { ROOT, STATE_DIR, STATE_PATH, seedLegacy, enqueueSeedEvents, runQueue, sampleApis, seedManifest } from "./local-tools.mjs";

fs.rmSync(STATE_DIR, { recursive: true, force: true });
fs.mkdirSync(STATE_DIR, { recursive: true });
const state = emptyState();
const report = deployStack({ templatePath: ROOT + "/infra/template.yaml", baselineRoot: ROOT + "/baseline", state });
const legacyCount = seedLegacy(state);
writeState(STATE_PATH, state);
const manifest = seedManifest();
const { events, clock } = enqueueSeedEvents(state);
writeState(STATE_PATH, state);
const result = runQueue(state, STATE_PATH, clock);
writeState(STATE_PATH, state);
const apis = sampleApis(state, STATE_PATH, clock);
const ticketItems = Object.values(state.tables["tangli-tickets"].items);
const tickets = ticketItems.length;
const dlq = state.queues["tangli-tickets-dlq"].messages.length;
const handlerOk = Object.values(report.functions).filter((fn) => fn.handlerResolved).length;
console.log(`SUMMARY clock=${manifest.clock} events=${events}`);
console.log(`SUMMARY deploy functions=${Object.keys(report.functions).length} handlerResolved=${handlerOk} apiRoutes=${report.apiRoutes.length} eventSources=${report.eventSources.length}`);
for (const [id, fn] of Object.entries(report.functions)) console.log(`SUMMARY alias ${id} live=${fn.liveAliasTarget} latest=${fn.latestVersion}`);
for (const source of report.eventSources) console.log(`SUMMARY eventSource ${source.function} queue=${source.queueName} allPermissions=${source.allPermissions} responseType=${source.functionResponseType || "none"}`);
console.log(`SUMMARY queue tangli-tickets-queue visibility=${report.queues["tangli-tickets-queue"].visibilityTimeout} maxReceiveCount=${report.queues["tangli-tickets-queue"].maxReceiveCount}`);
console.log(`SUMMARY process rounds=${result.rounds} invoked=${result.invoked} processed=${result.processed} dlqAdded=${result.dlqAdded} remaining=${result.remaining} parked=${result.parked}`);
console.log(`SUMMARY tickets=${tickets} legacy=${legacyCount} dlq=${dlq}`);
console.log(`SUMMARY api new=${apis.newStatuses.length ? apis.newStatuses.join(",") : "none"} legacy=${apis.legacyStatuses.join(",")} unknown=${apis.unknown}`);
console.log("REPRO_DONE");
