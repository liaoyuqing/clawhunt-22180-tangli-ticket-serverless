// Local Lambda runner: loads the handler artifact selected by the simulator, invokes it
// with an SQS/API event and records {ok,result} or {ok:false,error} for the parent process.
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const [handlerFile, exportName, eventPath, resultPath] = process.argv.slice(2);

function writeResult(payload) {
  fs.writeFileSync(resultPath, JSON.stringify(payload));
}

try {
  const mod = await import(pathToFileURL(handlerFile).href);
  const handler = mod[exportName];
  if (typeof handler !== "function") {
    writeResult({ ok: false, error: { name: "Runtime.HandlerNotFound", message: `Handler export "${exportName}" is missing in ${handlerFile}` } });
    process.exit(0);
  }
  const event = JSON.parse(fs.readFileSync(eventPath, "utf8"));
  const context = {
    functionName: process.env.AWS_LAMBDA_FUNCTION_NAME || "tangli-local",
    invokedFunctionArn: "arn:aws:lambda:us-east-1:000000000000:function:tangli-local:live",
    awsRequestId: "req-local-fixed",
    getRemainingTimeInMillis: () => 30000
  };
  const result = await handler(event, context);
  writeResult({ ok: true, result: result === undefined ? null : result });
} catch (error) {
  writeResult({ ok: false, error: { name: (error && error.name) || "Error", message: (error && error.message) || String(error), stack: error && error.stack ? String(error.stack) : null } });
}
