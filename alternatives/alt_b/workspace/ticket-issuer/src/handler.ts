// Alternative correct implementation: pre-check existing tickets, then conditional insert.
import { DynamoDBClient, GetItemCommand, PutItemCommand } from "../../ticket-core/aws-lite.js";
import { isExpired, missingFields, nowMs, verifyTicketSignature } from "../../ticket-core/index.js";

interface SqsRecord { messageId: string; body: string; }
interface SqsEvent { Records?: SqsRecord[]; }
interface TicketOrder {
  orderId: string; eventId: string; eventName: string; seat: string;
  priceCents: number; expiresAt: string; signature: string;
}
interface BatchFailure { itemIdentifier: string; }

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

async function ticketAlreadyExists(orderId: string): Promise<boolean> {
  const found = await ddb.send(new GetItemCommand({ TableName: process.env.TICKETS_TABLE, Key: { orderId } }));
  return Boolean((found as { Item?: unknown }).Item);
}

async function persist(order: TicketOrder, issuedAt: string): Promise<void> {
  if (await ticketAlreadyExists(order.orderId)) return;
  const item = {
    orderId: order.orderId,
    ticketId: "ALT-" + order.orderId + "-" + order.eventId,
    eventId: order.eventId,
    eventName: order.eventName,
    seat: order.seat,
    priceCents: order.priceCents,
    issuedAt,
    schemaVersion: "2",
  };
  try {
    await ddb.send(new PutItemCommand({ TableName: process.env.TICKETS_TABLE, Item: item, ConditionExpression: "attribute_not_exists(orderId)" }));
  } catch (error) {
    if ((error as { name?: string }).name === "ConditionalCheckFailedException") return;
    throw error;
  }
}

export const handler = async (event: SqsEvent) => {
  const failures: BatchFailure[] = [];
  const now = nowMs();
  const issuedAt = new Date(now).toISOString();
  const secret = process.env.TICKET_SIGNING_SECRET ?? "";
  for (const record of event.Records ?? []) {
    let order: TicketOrder;
    try {
      order = JSON.parse(record.body) as TicketOrder;
    } catch (error) {
      failures.push({ itemIdentifier: record.messageId });
      continue;
    }
    if (missingFields(order).length > 0 || !verifyTicketSignature(order, secret) || isExpired(order, now)) {
      failures.push({ itemIdentifier: record.messageId });
      continue;
    }
    try {
      await persist(order, issuedAt);
    } catch (error) {
      failures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures: failures };
};
