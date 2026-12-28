// Deterministic local AWS-compatible deployment simulator for the Tangli exercise.
// Small subset: SAM-style Lambda functions/versions/aliases, API events, SQS event
// sources with visibility/redrive and ReportBatchItemFailures, DynamoDB tables with
// conditional writes, KMS keys and IAM policy evaluation. No network, no credentials.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { load as parseYaml } from "../vendor/js-yaml.mjs";

export const REGION = "us-east-1";
export const ACCOUNT = "000000000000";

export function emptyState() {
  return {
    schema: "tangli-local-stack/1",
    region: REGION,
    account: ACCOUNT,
    tables: {},
    queues: {},
    kmsKeys: {},
    functions: {},
    aliases: {},
    roles: {},
    eventSources: [],
    apiRoutes: []
  };
}

export function readState(statePath) {
  return JSON.parse(fs.readFileSync(statePath, "utf8"));
}

export function writeState(statePath, state) {
  const temp = statePath + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(state, null, 2));
  fs.renameSync(temp, statePath);
}

export function replaceState(target, source) {
  for (const key of Object.keys(target)) delete target[key];
  Object.assign(target, source);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function wildcardMatch(pattern, value, ignoreCase = false) {
  const source = "^" + escapeRegExp(String(pattern)).replaceAll("\\*", ".*").replaceAll("\\?", ".") + "$";
  return new RegExp(source, ignoreCase ? "i" : "").test(String(value));
}

export function isAllowed(policies, action, resourceArn) {
  let allowed = false;
  for (const statement of policies || []) {
    const actions = Array.isArray(statement.actions) ? statement.actions : [statement.actions];
    const resources = Array.isArray(statement.resources) ? statement.resources : [statement.resources];
    const actionHit = actions.some((item) => wildcardMatch(item, action, true));
    const resourceHit = resources.some((item) => wildcardMatch(item, resourceArn, true));
    if (!actionHit || !resourceHit) continue;
    if (String(statement.effect).toLowerCase() === "deny") return false;
    allowed = true;
  }
  return allowed;
}

const PSEUDO = {
  "AWS::Region": REGION,
  "AWS::AccountId": ACCOUNT,
  "AWS::Partition": "aws",
  "AWS::StackName": "tangli-staging",
  "AWS::StackId": "stack-tangli-staging"
};

function buildRefs(resources, keyIds) {
  const refs = {};
  for (const [id, resource] of Object.entries(resources)) {
    const type = resource.Type;
    const props = resource.Properties || {};
    if (type === "AWS::SQS::Queue") {
      const name = props.QueueName || id;
      refs[id] = { ref: name, attrs: { Arn: `arn:aws:sqs:${REGION}:${ACCOUNT}:${name}`, QueueName: name, QueueUrl: `https://sqs.${REGION}.amazonaws.com/${ACCOUNT}/${name}` } };
    } else if (type === "AWS::DynamoDB::Table") {
      const name = props.TableName || id;
      refs[id] = { ref: name, attrs: { Arn: `arn:aws:dynamodb:${REGION}:${ACCOUNT}:table/${name}` } };
    } else if (type === "AWS::KMS::Key") {
      const keyId = props.KeyId || keyIds[id] || `key-${id.toLowerCase()}`;
      refs[id] = { ref: keyId, attrs: { Arn: `arn:aws:kms:${REGION}:${ACCOUNT}:key/${keyId}`, KeyId: keyId } };
    } else if (type === "AWS::Serverless::Function" || type === "AWS::Lambda::Function") {
      const name = props.FunctionName || id;
      refs[id] = { ref: name, attrs: { Arn: `arn:aws:lambda:${REGION}:${ACCOUNT}:function:${name}`, FunctionName: name } };
    } else {
      refs[id] = { ref: id, attrs: {} };
    }
  }
  return refs;
}

function makeResolver(refs) {
  const resolveRef = (id) => {
    if (Object.prototype.hasOwnProperty.call(PSEUDO, id)) return PSEUDO[id];
    if (refs[id]) return refs[id].ref;
    throw new Error("Unresolved Ref: " + id);
  };
  const resolveGetAtt = (spec) => {
    const parts = Array.isArray(spec) ? spec : String(spec).split(".");
    const id = parts[0];
    const attr = parts.slice(1).join(".");
    const entry = refs[id];
    if (!entry) throw new Error("Unresolved GetAtt: " + JSON.stringify(spec));
    if (entry.attrs && entry.attrs[attr] !== undefined) return entry.attrs[attr];
    return entry.attrs && entry.attrs.Arn ? entry.attrs.Arn : `${id}.${attr}`;
  };
  const resolveSub = (spec) => {
    let template = spec;
    let mapping = null;
    if (Array.isArray(spec)) { template = spec[0]; mapping = spec[1] || null; }
    return String(template).replace(/\$\{([^}]+)\}/g, (whole, inner) => {
      if (mapping && Object.prototype.hasOwnProperty.call(mapping, inner)) return resolveValue(mapping[inner]);
      if (inner.includes(".")) {
        const [id, attr] = inner.split(".");
        const val = resolveGetAtt([id, attr]);
        return typeof val === "string" ? val : JSON.stringify(val);
      }
      if (inner.startsWith("!")) return whole;
      const val = resolveRef(inner);
      return typeof val === "string" ? val : JSON.stringify(val);
    });
  };
  const resolveValue = (value) => {
    if (Array.isArray(value)) return value.map((item) => resolveValue(item));
    if (value && typeof value === "object") {
      if (Object.prototype.hasOwnProperty.call(value, "Ref")) return resolveRef(value.Ref);
      if (Object.prototype.hasOwnProperty.call(value, "Fn::GetAtt")) return resolveGetAtt(value["Fn::GetAtt"]);
      if (Object.prototype.hasOwnProperty.call(value, "Fn::Sub")) return resolveSub(value["Fn::Sub"]);
      if (Object.prototype.hasOwnProperty.call(value, "Fn::Join")) {
        const spec = value["Fn::Join"];
        return (Array.isArray(spec[1]) ? spec[1] : []).map((item) => resolveValue(item)).join(spec[0]);
      }
      if (Object.prototype.hasOwnProperty.call(value, "Fn::If")) {
        const spec = value["Fn::If"];
        return resolveValue(spec[2]);
      }
      const out = {};
      for (const [key, inner] of Object.entries(value)) out[key] = resolveValue(inner);
      return out;
    }
    return value;
  };
  return resolveValue;
}

const MANAGED_POLICIES = {
  AWSLambdaBasicExecutionRole: [{ effect: "Allow", actions: ["logs:CreateLogGroup", "logs:CreateLogStream", "logs:PutLogEvents"], resources: ["*"] }],
  AWSLambdaSQSQueueExecutionPolicy: [{ effect: "Allow", actions: ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"], resources: ["*"] }],
  AWSLambdaDynamoDBExecutionRole: [{ effect: "Allow", actions: ["dynamodb:*"], resources: ["*"] }]
};

function flatten(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export function extractPolicies(policies) {
  const out = [];
  const addDocument = (document) => {
    for (const statement of flatten(document && document.Statement)) {
      if (!statement || typeof statement !== "object") continue;
      out.push({ effect: statement.Effect || "Allow", actions: flatten(statement.Action), resources: flatten(statement.Resource) });
    }
  };
  for (const item of flatten(policies)) {
    if (typeof item === "string") {
      const shortName = item.includes("/") ? item.split("/").pop() : item;
      if (MANAGED_POLICIES[shortName]) out.push(...MANAGED_POLICIES[shortName]);
    } else if (item && typeof item === "object") {
      if (item.Statement) addDocument(item);
      else if (item.PolicyDocument) addDocument(item.PolicyDocument);
      else if (item.Action) addDocument({ Statement: item });
    }
  }
  return out;
}

function resolveHandlerFile(codeUri, handler) {
  if (typeof handler !== "string" || !handler.includes(".")) {
    return { handlerError: "Runtime.HandlerNotFound: Handler is not configured" };
  }
  const index = handler.lastIndexOf(".");
  const modulePart = handler.slice(0, index);
  const exportName = handler.slice(index + 1);
  const candidates = [];
  if (/\.(js|mjs|cjs)$/.test(modulePart)) candidates.push(modulePart);
  else candidates.push(modulePart + ".js", modulePart + ".mjs", modulePart + ".cjs");
  for (const candidate of candidates) {
    const file = path.resolve(codeUri, candidate);
    if (fs.existsSync(file)) return { handlerFile: file, exportName, handlerError: null };
  }
  return { handlerError: `Runtime.HandlerNotFound: ${handler} (no JS artifact under ${codeUri}; looked for ${candidates.join(", ")})` };
}

function queueNameByArnOrName(state, value, queues) {
  for (const name of Object.keys(queues)) {
    if (value === name || value === queues[name].arn || value === queues[name].url) return name;
  }
  return null;
}

export function deployStack(options) {
  const { templatePath, baselineRoot, state } = options;
  const parsed = parseYaml(fs.readFileSync(templatePath, "utf8"));
  if (!parsed || !parsed.Resources) throw new Error("Template has no Resources section");
  const resources = parsed.Resources;
  const keyIds = {};
  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type === "AWS::KMS::Key") keyIds[id] = `key-${id.toLowerCase()}`;
  }
  const refs = buildRefs(resources, keyIds);
  const resolveValue = makeResolver(refs);
  for (const [id, resource] of Object.entries(resources)) {
    resource.Properties = resolveValue(resource.Properties || {});
  }

  state.kmsKeys = state.kmsKeys || {};
  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type !== "AWS::KMS::Key") continue;
    state.kmsKeys[id] = { id: keyIds[id], arn: refs[id].attrs.Arn, description: resource.Properties.Description || "" };
  }

  state.tables = state.tables || {};
  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type !== "AWS::DynamoDB::Table") continue;
    const name = refs[id].ref;
    const keySchema = flatten(resource.Properties.KeySchema);
    const hashKey = keySchema.find((entry) => entry.KeyType === "HASH") || keySchema[0];
    const existing = state.tables[name] || { items: {} };
    existing.name = name;
    existing.arn = refs[id].attrs.Arn;
    existing.keyAttr = hashKey ? hashKey.AttributeName : "orderId";
    existing.items = existing.items || {};
    state.tables[name] = existing;
  }

  state.queues = state.queues || {};
  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type !== "AWS::SQS::Queue") continue;
    const name = refs[id].ref;
    const props = resource.Properties;
    const existing = state.queues[name] || { messages: [], parked: [] };
    existing.name = name;
    existing.arn = refs[id].attrs.Arn;
    existing.url = refs[id].attrs.QueueUrl;
    existing.visibilityTimeout = Number(props.VisibilityTimeout ?? 30);
    existing.messageRetentionPeriod = Number(props.MessageRetentionPeriod ?? 34560);
    existing.kmsKeyArn = props.KmsMasterKeyId ? String(props.KmsMasterKeyId) : null;
    existing.redrive = props.RedrivePolicy ? { deadLetterTargetArn: props.RedrivePolicy.deadLetterTargetArn, maxReceiveCount: Number(props.RedrivePolicy.maxReceiveCount ?? 0) } : null;
    existing.messages = existing.messages || [];
    existing.parked = existing.parked || [];
    state.queues[name] = existing;
  }
  for (const name of Object.keys(state.queues)) {
    const queue = state.queues[name];
    queue.redrive = queue.redrive || null;
    if (queue.redrive && queue.redrive.deadLetterTargetArn) {
      let dlqName = null;
      for (const candidate of Object.keys(state.queues)) {
        if (candidate === name) continue;
        if (state.queues[candidate].arn === queue.redrive.deadLetterTargetArn) dlqName = candidate;
      }
      queue.redrive.deadLetterQueueName = dlqName;
    }
  }

  state.functions = state.functions || {};
  state.aliases = state.aliases || {};
  state.roles = state.roles || {};
  state.eventSources = [];
  state.apiRoutes = [];
  const errors = [];

  for (const [id, resource] of Object.entries(resources)) {
    if (resource.Type !== "AWS::Serverless::Function" && resource.Type !== "AWS::Lambda::Function") continue;
    const props = resource.Properties;
    if (!props || !props.CodeUri) { errors.push(`${id}: missing CodeUri`); continue; }
    const codeUri = path.resolve(path.dirname(templatePath), String(props.CodeUri));
    const previous = state.functions[id] || { versions: [] };
    const versions = previous.versions || [];
    if (versions.length === 0) {
      const baselineDir = path.join(baselineRoot, id);
      const baselineResolved = resolveHandlerFile(baselineDir, "handler.handler");
      versions.push({ version: 1, codeUri: baselineDir, handler: "handler.handler", handlerFile: baselineResolved.handlerFile || null, exportName: baselineResolved.exportName || "handler", handlerError: baselineResolved.handlerError, baseline: true });
      state.aliases[id] = { live: 1, latest: 1 };
    }
    const nextVersion = Math.max(...versions.map((entry) => entry.version)) + 1;
    const resolved = resolveHandlerFile(codeUri, props.Handler);
    versions.push({ version: nextVersion, codeUri, handler: props.Handler, handlerFile: resolved.handlerFile || null, exportName: resolved.exportName || "handler", handlerError: resolved.handlerError, baseline: false });
    const fn = {
      logicalId: id,
      name: props.FunctionName || id,
      arn: refs[id].attrs.Arn,
      codeUri,
      handler: props.Handler,
      runtime: props.Runtime || "nodejs20.x",
      timeout: Number(props.Timeout ?? 3),
      memorySize: Number(props.MemorySize ?? 128),
      env: (props.Environment && props.Environment.Variables) || {},
      policies: extractPolicies(props.Policies),
      autoPublishAlias: props.AutoPublishAlias || null,
      versions
    };
    state.functions[id] = fn;
    state.roles[id] = { policies: fn.policies };
    if (fn.autoPublishAlias) {
      state.aliases[id].live = nextVersion;
    }
    state.aliases[id].latest = nextVersion;
    state.aliases[id].aliasName = fn.autoPublishAlias || "live";
    const events = props.Events || {};
    for (const [eventName, eventDef] of Object.entries(events)) {
      const eventProps = eventDef.Properties || {};
      if (eventDef.Type === "Api") {
        state.apiRoutes.push({ function: id, path: eventProps.Path, method: String(eventProps.Method || "GET").toUpperCase(), eventName });
      } else if (eventDef.Type === "SQS") {
        const queueName = queueNameByArnOrName(state, eventProps.Queue, state.queues);
        state.eventSources.push({
          function: id,
          queueName,
          queueArn: queueName ? state.queues[queueName].arn : null,
          batchSize: Number(eventProps.BatchSize ?? 10),
          maximumBatchingWindow: Number(eventProps.MaximumBatchingWindowInSeconds ?? 0),
          functionResponseType: eventProps.FunctionResponseType || null,
          enabled: eventProps.Enabled !== false,
          eventName
        });
        if (!queueName) errors.push(`${id}/${eventName}: SQS queue not found`);
      }
    }
  }

  const report = buildReport(state);
  report.errors = errors;
  return report;
}

function buildReport(state) {
  const functions = {};
  for (const [id, fn] of Object.entries(state.functions || {})) {
    const latest = state.aliases[id] ? state.aliases[id].latest : null;
    const live = state.aliases[id] ? state.aliases[id].live : null;
    const version = fn.versions.find((entry) => entry.version === latest) || fn.versions[fn.versions.length - 1];
    const ticketsTable = state.tables["tangli-tickets"];
    const legacyTable = state.tables["tangli-legacy-tickets"];
    functions[id] = {
      logicalId: id,
      name: fn.name,
      latestVersion: latest,
      liveAliasTarget: live,
      autoPublishAlias: fn.autoPublishAlias,
      timeout: fn.timeout,
      memorySize: fn.memorySize,
      runtime: fn.runtime,
      handler: fn.handler,
      handlerResolved: !version.handlerError,
      handlerError: version.handlerError || null,
      env: fn.env,
      canReadTickets: ticketsTable ? isAllowed(fn.policies, "dynamodb:GetItem", ticketsTable.arn) : false,
      canReadLegacy: legacyTable ? isAllowed(fn.policies, "dynamodb:GetItem", legacyTable.arn) : false,
      canWriteTickets: ticketsTable ? isAllowed(fn.policies, "dynamodb:PutItem", ticketsTable.arn) : false
    };
  }
  const queues = {};
  for (const [name, queue] of Object.entries(state.queues || {})) {
    queues[name] = {
      arn: queue.arn,
      visibilityTimeout: queue.visibilityTimeout,
      kmsKeyArn: queue.kmsKeyArn,
      dlqName: queue.redrive ? queue.redrive.deadLetterQueueName || null : null,
      maxReceiveCount: queue.redrive ? queue.redrive.maxReceiveCount : null
    };
  }
  const eventSources = (state.eventSources || []).map((mapping) => {
    const queue = mapping.queueName ? state.queues[mapping.queueName] : null;
    const fn = state.functions[mapping.function];
    const policies = fn ? fn.policies : [];
    const required = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"];
    const sqsActions = {};
    for (const action of required) sqsActions[action] = queue ? isAllowed(policies, action, queue.arn) : false;
    const kmsRequired = !!(queue && queue.kmsKeyArn);
    return {
      function: mapping.function,
      queueName: mapping.queueName,
      batchSize: mapping.batchSize,
      functionResponseType: mapping.functionResponseType,
      enabled: mapping.enabled,
      sqsActions,
      kmsDecryptAllowed: kmsRequired ? isAllowed(policies, "kms:Decrypt", queue.kmsKeyArn) : true,
      allPermissions: required.every((action) => sqsActions[action]) && (kmsRequired ? isAllowed(policies, "kms:Decrypt", queue.kmsKeyArn) : true)
    };
  });
  return {
    ok: true,
    functions,
    queues,
    eventSources,
    apiRoutes: (state.apiRoutes || []).map((route) => ({ ...route })),
    tables: Object.fromEntries(Object.entries(state.tables || {}).map(([name, table]) => [name, { arn: table.arn, keyAttr: table.keyAttr }])),
    kmsKeys: state.kmsKeys || {}
  };
}

export function buildRuntimeReport(state) {
  return buildReport(state);
}

export function invokeFunction(options) {
  const { state, statePath, fnLogicalId, event, clock, runnerPath } = options;
  const fn = state.functions[fnLogicalId];
  if (!fn) return { ok: false, error: { name: "ResourceNotFoundException", message: "Function not found: " + fnLogicalId } };
  const alias = state.aliases[fnLogicalId] ? state.aliases[fnLogicalId].live : null;
  const version = fn.versions.find((entry) => entry.version === alias) || fn.versions[fn.versions.length - 1];
  if (!version || version.handlerError) {
    return { ok: false, error: { name: "Runtime.HandlerNotFound", message: version ? version.handlerError : "No published version" } };
  }
  writeState(statePath, state);
  const scratch = statePath + ".scratch";
  fs.mkdirSync(scratch, { recursive: true });
  const eventPath = path.join(scratch, "event.json");
  const resultPath = path.join(scratch, "result.json");
  fs.writeFileSync(eventPath, JSON.stringify(event === undefined ? null : event));
  fs.rmSync(resultPath, { force: true });
  const env = {
    ...process.env,
    ...(fn.env || {}),
    LSTACK_STATE_PATH: statePath,
    LSTACK_ROLE: fnLogicalId,
    AWS_REGION: REGION,
    AWS_DEFAULT_REGION: REGION,
    TICKET_CLOCK: clock
  };
  const timeoutMs = Math.max(1000, (Number(fn.timeout) || 3) * 1000);
  const res = spawnSync(process.execPath, [runnerPath, version.handlerFile, version.exportName, eventPath, resultPath], {
    env,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024
  });
  replaceState(state, readState(statePath));
  if (res.error && res.error.code === "ETIMEDOUT") {
    return { ok: false, error: { name: "TaskTimedOut", message: "Task timed out after " + (timeoutMs / 1000).toFixed(2) + " seconds" } };
  }
  if (!fs.existsSync(resultPath)) {
    return { ok: false, error: { name: "Runtime.ExitError", message: String(res.stderr || (res.error && res.error.message) || "no result file") } };
  }
  try {
    return JSON.parse(fs.readFileSync(resultPath, "utf8"));
  } catch (error) {
    return { ok: false, error: { name: "Runtime.InvalidResponse", message: String(error && error.message) } };
  }
}

export function enqueueMessages(state, queueName, messages) {
  const queue = state.queues[queueName];
  if (!queue) throw new Error("Queue not found: " + queueName);
  for (const message of messages) {
    queue.messages.push({ messageId: message.messageId, body: message.body, receiveCount: 0, phase: message.phase || null });
  }
}

export function processQueue(options) {
  const { state, statePath, fnLogicalId, queueName, clock, runnerPath, maxRounds = 2000 } = options;
  const mapping = (state.eventSources || []).find((entry) => entry.function === fnLogicalId && entry.queueName === queueName);
  const initialRemaining = state.queues[queueName] ? state.queues[queueName].messages.length : 0;
  if (!mapping) return { ok: false, reason: "no_event_source", rounds: 0, invoked: 0, processed: 0, dlqAdded: 0, remaining: initialRemaining, parked: 0, stuck: 0, errors: [] };
  if (mapping.enabled === false) return { ok: false, reason: "event_source_disabled", rounds: 0, invoked: 0, processed: 0, dlqAdded: 0, remaining: initialRemaining, parked: 0, stuck: 0, errors: ["Event source mapping is disabled"] };
  const checkQueue = state.queues[queueName];
  const fn = state.functions[fnLogicalId];
  const required = ["sqs:ReceiveMessage", "sqs:DeleteMessage", "sqs:GetQueueAttributes", "sqs:ChangeMessageVisibility"];
  const missing = required.filter((action) => !isAllowed(fn.policies, action, checkQueue.arn));
  if (checkQueue.kmsKeyArn && !isAllowed(fn.policies, "kms:Decrypt", checkQueue.kmsKeyArn)) missing.push("kms:Decrypt");
  if (missing.length > 0) return { ok: false, reason: "event_source_disabled", missing, rounds: 0, invoked: 0, processed: 0, dlqAdded: 0, remaining: initialRemaining, parked: 0, stuck: 0, errors: ["Event source role is missing: " + missing.join(", ")] };
  const batchSize = Math.min(Math.max(1, Number(mapping.batchSize) || 10), 10);
  let rounds = 0;
  let invoked = 0;
  let processed = 0;
  let dlqAdded = 0;
  let stuck = 0;
  const errors = [];
  const MAX_UNREDRIVEN_RECEIVES = 5;
  while (rounds < maxRounds) {
    let queue = state.queues[queueName];
    const maxReceive = queue.redrive ? Number(queue.redrive.maxReceiveCount) || 0 : 0;
    const dlqName = queue.redrive ? queue.redrive.deadLetterQueueName : null;
    if (maxReceive > 0) {
      const exhausted = queue.messages.filter((message) => message.receiveCount >= maxReceive);
      if (exhausted.length > 0) {
        for (const message of exhausted) {
          if (dlqName && state.queues[dlqName]) {
            state.queues[dlqName].messages.push({ messageId: message.messageId, body: message.body, receiveCount: message.receiveCount, dlqReason: "maxReceiveCount" });
            dlqAdded += 1;
          } else {
            queue.parked.push({ ...message, parkedReason: "no_redrive" });
            stuck += 1;
          }
        }
        queue.messages = queue.messages.filter((message) => !exhausted.includes(message));
      }
    } else {
      const tooMany = queue.messages.filter((message) => message.receiveCount >= MAX_UNREDRIVEN_RECEIVES);
      if (tooMany.length > 0) {
        for (const message of tooMany) queue.parked.push({ ...message, parkedReason: "no_redrive" });
        stuck += tooMany.length;
        queue.messages = queue.messages.filter((message) => !tooMany.includes(message));
      }
    }
    queue = state.queues[queueName];
    if (queue.messages.length === 0) break;
    rounds += 1;
    const batch = queue.messages.slice(0, batchSize);
    for (const message of batch) message.receiveCount = (message.receiveCount || 0) + 1;
    const event = {
      Records: batch.map((message) => ({
        messageId: message.messageId,
        receiptHandle: "receipt-" + message.messageId + "-" + message.receiveCount,
        body: message.body,
        attributes: { ApproximateReceiveCount: String(message.receiveCount), SentTimestamp: "0" },
        eventSource: "aws:sqs",
        eventSourceARN: queue.arn,
        awsRegion: REGION
      }))
    };
    const out = invokeFunction({ state, statePath, fnLogicalId, event, clock, runnerPath });
    invoked += 1;
    if (!out.ok) {
      const name = out.error ? out.error.name : "InvocationError";
      if (errors.length < 20) errors.push(name + ": " + (out.error ? out.error.message : "unknown"));
      continue;
    }
    const failureIds = new Set();
    if (mapping.functionResponseType === "ReportBatchItemFailures" && out.result && Array.isArray(out.result.batchItemFailures)) {
      for (const failure of out.result.batchItemFailures) {
        if (failure && typeof failure.itemIdentifier === "string") failureIds.add(failure.itemIdentifier);
      }
    }
    const deleteIds = new Set(batch.filter((message) => !failureIds.has(message.messageId)).map((message) => message.messageId));
    const current = state.queues[queueName];
    current.messages = current.messages.filter((message) => !deleteIds.has(message.messageId));
    processed += deleteIds.size;
  }
  const finalQueue = state.queues[queueName];
  return { ok: true, rounds, invoked, processed, dlqAdded, remaining: finalQueue.messages.length, parked: finalQueue.parked.length, stuck, errors };
}

export function callApi(options) {
  const { state, statePath, clock, runnerPath, orderId, method = "GET", routePath = "/v1/orders/{orderId}/ticket" } = options;
  const route = (state.apiRoutes || []).find((entry) => entry.path === routePath && entry.method === method);
  if (!route) return { statusCode: 0, error: "route_not_found", routePath };
  const event = {
    httpMethod: method,
    resource: routePath,
    path: routePath.replace("{orderId}", encodeURIComponent(orderId || "")),
    pathParameters: { orderId },
    headers: { accept: "application/json" },
    queryStringParameters: null,
    requestContext: { stage: "live", httpMethod: method, resourcePath: routePath }
  };
  const out = invokeFunction({ state, statePath, fnLogicalId: route.function, event, clock, runnerPath });
  if (!out.ok) return { statusCode: 500, error: out.error };
  let parsed = null;
  try { parsed = out.result && out.result.body ? JSON.parse(out.result.body) : null; } catch (error) { parsed = null; }
  return { statusCode: out.result ? out.result.statusCode : 500, body: parsed, rawBody: out.result ? out.result.body : null, functionLogicalId: route.function };
}
