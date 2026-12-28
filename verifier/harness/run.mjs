// Independent verification harness. It deploys the candidate workspace through its own
// copy of the simulator, uses frozen version-1 baseline artifacts and writes raw
// observations to JSON; all oracle assertions live in ../run_verifier.py.
import fs from "node:fs";
import path from "node:path";
import { deployStack, emptyState, writeState, readState, enqueueMessages, processQueue, invokeFunction, callApi, replaceState } from "./stack.mjs";

const configPath = process.argv[2];
const outPath = process.argv[3];
const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
const QUEUE = "tangli-tickets-queue";
const DLQ = "tangli-tickets-dlq";
const ISSUER = "TicketIssuerFunction";

function snapshot(state) {
  return {
    tickets: state.tables["tangli-tickets"] ? Object.values(state.tables["tangli-tickets"].items) : [],
    legacy: state.tables["tangli-legacy-tickets"] ? Object.values(state.tables["tangli-legacy-tickets"].items) : [],
    dlq: state.queues[DLQ] ? state.queues[DLQ].messages.map((message) => ({ messageId: message.messageId, body: message.body, receiveCount: message.receiveCount })) : [],
    sourceRemaining: state.queues[QUEUE] ? state.queues[QUEUE].messages.map((message) => message.messageId) : [],
    sourceParked: state.queues[QUEUE] ? state.queues[QUEUE].parked.length : 0
  };
}

const output = { fixtures: [] };

for (const fixture of config.fixtures) {
  const statePath = path.join(config.stateDir, "state-" + fixture.name + ".json");
  fs.rmSync(statePath, { recursive: true, force: true });
  fs.rmSync(statePath + ".scratch", { recursive: true, force: true });
  const state = emptyState();
  const deploy = deployStack({
    templatePath: path.join(config.workspace, "infra", "template.yaml"),
    baselineRoot: config.baselineRoot,
    state
  });
  const legacyTable = state.tables["tangli-legacy-tickets"];
  legacyTable.items = {};
  for (const ticket of fixture.legacy) legacyTable.items[ticket.orderId] = ticket;
  writeState(statePath, state);
  const fixtureOut = {
    name: fixture.name,
    deploy,
    phases: [],
    snapshots: {}
  };
  for (const phase of fixture.phases) {
    enqueueMessages(state, QUEUE, phase.events);
    writeState(statePath, state);
    const result = processQueue({
      state, statePath, fnLogicalId: ISSUER, queueName: QUEUE,
      clock: phase.clock, runnerPath: config.runnerPath, maxRounds: 5000
    });
    writeState(statePath, state);
    fixtureOut.phases.push({ name: phase.name, clock: phase.clock, events: phase.events.length, result });
    fixtureOut.snapshots[phase.name] = snapshot(state);
  }
  const fixtureClock = fixture.clock;
  // Direct re-invocation (at-least-once / timeout retry simulation), bypassing SQS deletion.
  const before = snapshot(state);
  const redelivery = fixture.redeliveryEvents || [];
  const redeliveryRecords = redelivery.map((message) => ({
    messageId: message.messageId,
    receiptHandle: "redelivery-" + message.messageId,
    body: message.body,
    attributes: { ApproximateReceiveCount: "2", SentTimestamp: "0" },
    eventSource: "aws:sqs",
    eventSourceARN: state.queues[QUEUE] ? state.queues[QUEUE].arn : "arn:aws:sqs:us-east-1:000000000000:tangli-tickets-queue",
    awsRegion: "us-east-1"
  }));
  const redeliveryClock = fixture.redeliveryClock || fixtureClock;
  const redeliveryInvocation1 = invokeFunction({ state, statePath, fnLogicalId: ISSUER, event: { Records: redeliveryRecords }, clock: redeliveryClock, runnerPath: config.runnerPath });
  const afterFirst = snapshot(state);
  const redeliveryInvocation2 = invokeFunction({ state, statePath, fnLogicalId: ISSUER, event: { Records: redeliveryRecords }, clock: redeliveryClock, runnerPath: config.runnerPath });
  const afterSecond = snapshot(state);
  fixtureOut.redelivery = {
    count: redeliveryRecords.length,
    clock: redeliveryClock,
    invocation1: redeliveryInvocation1,
    invocation2: redeliveryInvocation2,
    before,
    afterFirst,
    afterSecond
  };
  const api = { newOrders: [], legacyOrders: [], unknownOrders: [] };
  for (const item of fixture.apiChecks || []) {
    const response = callApi({ state, statePath, clock: fixtureClock, runnerPath: config.runnerPath, orderId: item.orderId });
    const target = item.kind === "new" ? api.newOrders : (item.kind === "legacy" ? api.legacyOrders : api.unknownOrders);
    target.push({ orderId: item.orderId, statusCode: response.statusCode, body: response.body, error: response.error || null });
  }
  fixtureOut.api = api;
  fixtureOut.final = snapshot(state);
  fixtureOut.finalReport = deploy;
  output.fixtures.push(fixtureOut);
}

fs.writeFileSync(outPath, JSON.stringify(output, null, 2), "utf8");
console.log("HARNESS_DONE fixtures=" + output.fixtures.length);
