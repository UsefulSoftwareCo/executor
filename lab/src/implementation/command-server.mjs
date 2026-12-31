import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const waiting = new Map();
const text = (value) => ({ content: [{ type: "text", text: String(value) }] });
let calls = 0;

const tools = {
  count: { annotations: { readOnlyHint: true }, run: () => text(`${process.pid}:${++calls}`) },
  environment: {
    annotations: { readOnlyHint: true },
    run: () =>
      text(
        Object.entries(process.env)
          .map(([name, value]) => (name.endsWith("_PROXY") ? `${name}=${value}` : name))
          .sort()
          .join(" "),
      ),
  },
  secret: {
    annotations: { readOnlyHint: true },
    run: () =>
      text(
        `${process.env.API_KEY?.length ?? 0} ${process.argv.slice(2).join("|").length} ${process.env.API_KEY}`,
      ),
  },
  crash: {
    run: () => {
      process.stderr.write(`about to fail with ${process.env.API_KEY}\n`);
      process.exit(3);
    },
  },
  remove: { annotations: { destructiveHint: true }, run: () => text("removed") },
  slow: {
    run: async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return text(++calls);
    },
  },
  helper: {
    run: () =>
      text(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" }).pid),
  },
  ask: {
    run: async () => {
      const id = `ask-${waiting.size}`;
      const answer = new Promise((resolve) => waiting.set(id, resolve));
      send({
        id,
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "Which color?",
          requestedSchema: { type: "object", properties: { color: { type: "string" } } },
        },
      });
      return text(JSON.stringify(await answer));
    },
  },
};

process.stdout.write("this line is not JSON\n");
createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === undefined) return waiting.get(id)?.(result);
  if (method === "initialize")
    return send({
      id,
      result: {
        protocolVersion: params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: "stand-in", version: "1.0.0" },
      },
    });
  if (method === "tools/list")
    return send({
      id,
      result: {
        tools: Object.entries(tools).map(([name, { annotations }]) => ({
          name,
          inputSchema: { type: "object" },
          ...(annotations === undefined ? {} : { annotations }),
        })),
      },
    });
  if (method === "tools/call") send({ id, result: await tools[params.name].run() });
});
