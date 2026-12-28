// Version 1 of the ticket issuer (pre-upgrade release): no dedupe, no expiry check.
import { randomUUID } from "node:crypto";
import { DynamoDBClient, PutItemCommand } from "../ticket-core/aws-lite.js";

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

export const handler = async (event) => {
  for (const record of (event.Records || [])) {
    const order = JSON.parse(record.body);
    await ddb.send(new PutItemCommand({
      TableName: process.env.TICKETS_TABLE,
      Item: {
        orderId: order.orderId,
        ticketId: randomUUID(),
        eventId: order.eventId,
        eventName: order.eventName,
        seat: order.seat,
        priceCents: order.priceCents,
        issuedAt: new Date().toISOString(),
        schemaVersion: "2",
      },
    }));
  }
  return { processed: (event.Records || []).length };
};
