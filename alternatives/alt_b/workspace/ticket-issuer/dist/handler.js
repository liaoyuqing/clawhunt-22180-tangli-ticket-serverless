// Alternative correct implementation: pre-check existing tickets, then conditional insert.
import { DynamoDBClient, GetItemCommand, PutItemCommand } from "../../ticket-core/aws-lite.js";
import { isExpired, missingFields, nowMs, verifyTicketSignature } from "../../ticket-core/index.js";

                                                        
                                             
                       
                                                                    
                                                           
 
                                                  

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

async function ticketAlreadyExists(orderId        )                   {
  const found = await ddb.send(new GetItemCommand({ TableName: process.env.TICKETS_TABLE, Key: { orderId } }));
  return Boolean((found                      ).Item);
}

async function persist(order             , issuedAt        )                {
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
    if ((error                     ).name === "ConditionalCheckFailedException") return;
    throw error;
  }
}

export const handler = async (event          ) => {
  const failures                 = [];
  const now = nowMs();
  const issuedAt = new Date(now).toISOString();
  const secret = process.env.TICKET_SIGNING_SECRET ?? "";
  for (const record of event.Records ?? []) {
    let order             ;
    try {
      order = JSON.parse(record.body)               ;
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
