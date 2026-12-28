// Local AWS-SDK-compatible client used by the offline stack simulator.
// It implements the subset of DynamoDB operations this exercise needs and
// evaluates the deployed Lambda role policies on every call.
import fs from "node:fs";

export class AwsLiteError extends Error {
  constructor(name, message) {
    super(message);
    this.name = name;
  }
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

function statePath() {
  const file = process.env.LSTACK_STATE_PATH;
  if (!file) throw new AwsLiteError("LocalSimulatorRequired", "LSTACK_STATE_PATH is not set; this client works only inside the local simulator");
  return file;
}

function loadState() {
  return JSON.parse(fs.readFileSync(statePath(), "utf8"));
}

function saveState(state) {
  const file = statePath();
  const temp = file + ".tmp";
  fs.writeFileSync(temp, JSON.stringify(state));
  fs.renameSync(temp, file);
}

function assertAllowed(state, action, resourceArn) {
  const role = process.env.LSTACK_ROLE;
  const policies = role && state.roles && state.roles[role] ? state.roles[role].policies : [];
  if (!isAllowed(policies, action, resourceArn)) {
    throw new AwsLiteError("AccessDeniedException", `User in role ${role || "unknown"} is not authorized to perform: ${action} on resource: ${resourceArn}`);
  }
}

function tableOf(state, tableName) {
  const table = state.tables && state.tables[tableName];
  if (!table) throw new AwsLiteError("ResourceNotFoundException", "Requested table not found: " + tableName);
  return table;
}

function checkCondition(item, expression) {
  if (!expression) return;
  const notExists = /^\s*attribute_not_exists\(\s*([#A-Za-z0-9_]+)\s*\)\s*$/.exec(expression);
  if (notExists) {
    if (item && Object.prototype.hasOwnProperty.call(item, notExists[1])) {
      throw new AwsLiteError("ConditionalCheckFailedException", "The conditional request failed");
    }
    return;
  }
  const exists = /^\s*attribute_exists\(\s*([#A-Za-z0-9_]+)\s*\)\s*$/.exec(expression);
  if (exists) {
    if (!item || !Object.prototype.hasOwnProperty.call(item, exists[1])) {
      throw new AwsLiteError("ConditionalCheckFailedException", "The conditional request failed");
    }
    return;
  }
  throw new AwsLiteError("ValidationException", "Unsupported ConditionExpression: " + expression);
}

export class DynamoDBClient {
  constructor(config = {}) { this.config = config; }
  async send(command) { return executeDynamo(command, this); }
}

class Command { constructor(input) { this.input = input || {}; } }
export class PutItemCommand extends Command { constructor(input) { super(input); this.kind = "PutItem"; } }
export class GetItemCommand extends Command { constructor(input) { super(input); this.kind = "GetItem"; } }
export class DeleteItemCommand extends Command { constructor(input) { super(input); this.kind = "DeleteItem"; } }
export class UpdateItemCommand extends Command { constructor(input) { super(input); this.kind = "UpdateItem"; } }
export class QueryCommand extends Command { constructor(input) { super(input); this.kind = "Query"; } }
export class ScanCommand extends Command { constructor(input) { super(input); this.kind = "Scan"; } }

function keyOf(table, container) {
  const keyAttr = table.keyAttr || "orderId";
  const keyValue = container ? container[keyAttr] : undefined;
  if (keyValue === undefined || keyValue === null || keyValue === "") {
    throw new AwsLiteError("ValidationException", "Missing key attribute " + keyAttr);
  }
  return { keyAttr, keyValue: String(keyValue) };
}

async function executeDynamo(command, client) {
  const input = command.input || {};
  const state = loadState();
  const table = tableOf(state, input.TableName);
  const tableArn = table.arn || `arn:aws:dynamodb:us-east-1:000000000000:table/${input.TableName}`;
  const kind = command.kind;
  const action = "dynamodb:" + kind;
  assertAllowed(state, action, tableArn);
  table.items = table.items || {};
  const { keyAttr, keyValue } = keyOf(table, input.Key || input.Item);
  const existing = table.items[keyValue];

  if (kind === "PutItem") {
    checkCondition(existing, input.ConditionExpression);
    if (!input.Item || input.Item[keyAttr] === undefined) throw new AwsLiteError("ValidationException", "Item must contain " + keyAttr);
    const old = existing;
    table.items[keyValue] = input.Item;
    saveState(state);
    return input.ReturnValues === "ALL_OLD" && old ? { Attributes: old } : {};
  }
  if (kind === "GetItem") {
    saveState(state);
    return existing ? { Item: existing } : {};
  }
  if (kind === "DeleteItem") {
    checkCondition(existing, input.ConditionExpression);
    delete table.items[keyValue];
    saveState(state);
    return input.ReturnValues === "ALL_OLD" && existing ? { Attributes: existing } : {};
  }
  if (kind === "UpdateItem") {
    checkCondition(existing, input.ConditionExpression);
    const next = existing ? { ...existing } : { [keyAttr]: input.Key ? input.Key[keyAttr] : input.Item[keyAttr] };
    const values = input.ExpressionAttributeValues || {};
    const names = input.ExpressionAttributeNames || {};
    const expression = input.UpdateExpression || "";
    if (/^\s*SET\s+/i.test(expression)) {
      for (const part of expression.replace(/^\s*SET\s+/i, "").split(",")) {
        const pair = part.split("=");
        if (pair.length !== 2) throw new AwsLiteError("ValidationException", "Unsupported UpdateExpression: " + expression);
        const attr = pair[0].trim().replace(/^#/, "");
        const resolvedName = names["#" + attr] || names[attr] || (pair[0].trim().startsWith("#") ? names[pair[0].trim()] : pair[0].trim());
        const token = pair[1].trim();
        if (!token.startsWith(":")) throw new AwsLiteError("ValidationException", "Unsupported update value: " + token);
        next[resolvedName || attr] = values[token];
      }
    } else if (expression.trim() === "") {
      // nothing to update
    } else {
      throw new AwsLiteError("ValidationException", "Unsupported UpdateExpression: " + expression);
    }
    const old = existing;
    table.items[keyValue] = next;
    saveState(state);
    return input.ReturnValues === "ALL_OLD" && old ? { Attributes: old } : { Attributes: next };
  }
  if (kind === "Query") {
    const values = input.ExpressionAttributeValues || {};
    const firstValue = Object.values(values)[0];
    const items = Object.values(table.items || {}).filter((item) => item[keyAttr] === firstValue);
    saveState(state);
    return { Items: items, Count: items.length };
  }
  if (kind === "Scan") {
    const items = Object.values(table.items || {});
    saveState(state);
    return { Items: items, Count: items.length };
  }
  throw new AwsLiteError("UnsupportedOperation", "Unsupported command: " + kind);
}
