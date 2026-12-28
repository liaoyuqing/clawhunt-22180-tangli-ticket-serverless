// Version 1 of the ticket lookup API (pre-upgrade release).
// It only knows the legacy table and has no fallback to the new Tickets table.
import { DynamoDBClient, GetItemCommand } from "../ticket-core/aws-lite.js";

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

function response(statusCode, payload) {
  return { statusCode, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) };
}

export const handler = async (event) => {
  const orderId = event && event.pathParameters ? event.pathParameters.orderId : undefined;
  if (!orderId) return response(400, { error: "missing_order_id" });
  const result = await ddb.send(new GetItemCommand({ TableName: process.env.LEGACY_TICKETS_TABLE, Key: { orderId } }));
  if (!result.Item) return response(404, { error: "ticket_not_found", orderId });
  return response(200, result.Item);
};
