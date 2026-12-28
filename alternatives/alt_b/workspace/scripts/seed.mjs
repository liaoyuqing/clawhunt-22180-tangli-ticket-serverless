// Seeds the legacy ticket table (simulator admin path, bypasses IAM by design).
import fs from "node:fs";
import { readState, writeState } from "../sim/stack.mjs";
import { STATE_PATH, seedLegacy } from "./local-tools.mjs";

const state = readState(STATE_PATH);
const count = seedLegacy(state);
writeState(STATE_PATH, state);
console.log("SEED_OK legacyTickets=" + count);
