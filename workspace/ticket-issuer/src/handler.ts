import { randomUUID } from "node:crypto";
import { DynamoDBClient, PutItemCommand } from "../../ticket-core/aws-lite.js";
import { missingFields, nowMs, verifyTicketSignature } from "../../ticket-core/index.js";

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

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

export const handler = async (event: SqsEvent) => {
  const records = event.Records ?? [];
  for (const record of records) {
    const order = JSON.parse(record.body) as TicketOrder;
    const missing = missingFields(order);
    if (missing.length > 0) {
      throw new Error("invalid ticket message, missing: " + missing.join(","));
    }
    if (!verifyTicketSignature(order, process.env.TICKET_SIGNING_SECRET ?? "")) {
      throw new Error("invalid ticket signature");
    }
    await ddb.send(new PutItemCommand({
      TableName: process.env.TICKETS_TABLE,
      Item: {
        orderId: order.orderId,
        ticketId: randomUUID(),
        eventId: order.eventId,
        eventName: order.eventName,
        seat: order.seat,
        priceCents: order.priceCents,
        issuedAt: new Date(nowMs()).toISOString(),
        schemaVersion: "2",
      },
    }));
  }
  return { processed: records.length };
};
