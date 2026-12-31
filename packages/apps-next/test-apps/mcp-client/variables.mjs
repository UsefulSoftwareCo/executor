import { createInterface } from "node:readline";

const [, , mode] = process.argv;
if (mode === "stops") {
  process.stderr.write("COMMAND_TEST_TOKEN is not set\n");
  process.exit(1);
}

const schema = { type: "object", properties: {} };
const readOnly = { readOnlyHint: true };

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  const respond = (result) =>
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
  if (method === "initialize")
    respond({
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "variables", version: "1.0.0" },
    });
  else if (method === "tools/list")
    respond({
      tools: ["names", "needs", "fails"].map((name) => ({
        name,
        description: name,
        inputSchema: schema,
        annotations: readOnly,
      })),
    });
  else if (params.name === "names")
    respond({
      content: [{ type: "text", text: JSON.stringify(Object.keys(process.env).sort()) }],
    });
  else if (params.name === "needs" && process.env.COMMAND_TEST_TOKEN === undefined) {
    process.stderr.write("Set COMMAND_TEST_TOKEN or EXECUTOR_COMMAND_TEST first\n");
    process.exit(1);
  } else
    respond({
      isError: params.name === "fails",
      content: [{ type: "text", text: params.name === "fails" ? "Out of paper" : "ready" }],
    });
}
