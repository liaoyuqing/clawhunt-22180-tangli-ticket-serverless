// Deploys the template into the local simulator state. On a fresh state the disposable
// pre-upgrade version 1 (from baseline/) is published together with a new version 2.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { deployStack, emptyState, readState, writeState } from "../sim/stack.mjs";
import { ROOT, STATE_DIR, STATE_PATH } from "./local-tools.mjs";

fs.mkdirSync(STATE_DIR, { recursive: true });
const state = fs.existsSync(STATE_PATH) ? readState(STATE_PATH) : emptyState();
const report = deployStack({ templatePath: path.join(ROOT, "infra", "template.yaml"), baselineRoot: path.join(ROOT, "baseline"), state });
writeState(STATE_PATH, state);
console.log("DEPLOY_OK functions=" + Object.keys(report.functions).length + " eventSources=" + report.eventSources.length + " apiRoutes=" + report.apiRoutes.length);
for (const [id, fn] of Object.entries(report.functions)) console.log(`FUNCTION ${id} latest=${fn.latestVersion} live=${fn.liveAliasTarget} handlerResolved=${fn.handlerResolved}`);
for (const source of report.eventSources) console.log(`EVENT_SOURCE ${source.function} queue=${source.queueName} allPermissions=${source.allPermissions} responseType=${source.functionResponseType || "none"}`);
