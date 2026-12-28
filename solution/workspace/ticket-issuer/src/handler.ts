import { DynamoDBClient, PutItemCommand } from "../../ticket-core/aws-lite.js";
import { isExpired, missingFields, nowMs, verifyTicketSignature } from "../../ticket-core/index.js";

interface SqsRecord {
  messageId: string;
  body: string;
}

interface SqsEvent {
  Records?: SqsRecord[];
}

interface TicketOrder {
  orderId: string;
  eventId: string;
  eventName: string;
  seat: string;
  priceCents: number;
  expiresAt: string;
  signature: string;
}

interface BatchFailure {
  itemIdentifier: string;
}

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

async function writeTicket(order: TicketOrder, issuedAt: string): Promise<void> {
  const ticket = {
    orderId: order.orderId,
    ticketId: "TKT-" + order.orderId,
    eventId: order.eventId,
    eventName: order.eventName,
    seat: order.seat,
    priceCents: order.priceCents,
    issuedAt,
    schemaVersion: "2",
  };
  try {
    await ddb.send(new PutItemCommand({
      TableName: process.env.TICKETS_TABLE,
      Item: ticket,
      ConditionExpression: "attribute_not_exists(orderId)",
    }));
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name === "ConditionalCheckFailedException") return;
    throw error;
  }
}

export const handler = async (event: SqsEvent) => {
  const records = event.Records ?? [];
  const batchItemFailures: BatchFailure[] = [];
  const now = nowMs();
  const issuedAt = new Date(now).toISOString();
  const secret = process.env.TICKET_SIGNING_SECRET ?? "";

  for (const record of records) {
    try {
      let order: TicketOrder;
      try {
        order = JSON.parse(record.body) as TicketOrder;
      } catch (error) {
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }
      if (missingFields(order).length > 0) {
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }
      if (!verifyTicketSignature(order, secret)) {
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }
      if (isExpired(order, now)) {
        batchItemFailures.push({ itemIdentifier: record.messageId });
        continue;
      }
      try {
        await writeTicket(order, issuedAt);
      } catch (error) {
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    } catch (error) {
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
