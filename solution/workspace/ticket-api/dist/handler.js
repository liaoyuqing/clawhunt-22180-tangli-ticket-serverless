import { DynamoDBClient, GetItemCommand } from "../../ticket-core/aws-lite.js";

const ddb = new DynamoDBClient({ region: process.env.AWS_REGION });

                    
                                                      
 

function response(statusCode        , payload         ) {
  return {
    statusCode,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  };
}

async function fetchTicket(tableName                    , orderId        ) {
  if (!tableName) return undefined;
  const result = await ddb.send(new GetItemCommand({ TableName: tableName, Key: { orderId } }));
  return (result                      ).Item;
}

export const handler = async (event          ) => {
  const orderId = event?.pathParameters?.orderId;
  if (!orderId) return response(400, { error: "missing_order_id" });
  const ticket = (await fetchTicket(process.env.TICKETS_TABLE, orderId))
    ?? (await fetchTicket(process.env.LEGACY_TICKETS_TABLE, orderId));
  if (!ticket) return response(404, { error: "ticket_not_found", orderId });
  return response(200, ticket);
};
