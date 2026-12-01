const source = `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const Burn = Tool.make("burn", {
  description: "Spends a fixed amount of processor time and reports how much work it did",
  parameters: Schema.Struct({ rounds: Schema.Number }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Wait = Tool.make("wait", {
  description: "Waits on a timer without computing, then reports how long it asked to wait",
  parameters: Schema.Struct({ seconds: Schema.Number }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Copy = Tool.make("copy", {
  description: "Names this copy of the app, so a restart shows as a new name",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Tools = Toolkit.make(Burn, Wait, Copy);

let copy;

const work = (rounds) => {
  let value = 0x9e3779b9;
  for (let round = 0; round < rounds; round++) {
    value = Math.imul(value ^ (value >>> 15), 0x2c1b3c6d);
    value = Math.imul(value ^ (value >>> 12), 0x297a2d39);
    value ^= value >>> 15;
  }
  return value;
};

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(
    Tools.toLayer({
      burn: ({ rounds }) => Effect.sync(() => JSON.stringify({ rounds, value: work(rounds) })),
      copy: () => Effect.sync(() => (copy ??= crypto.randomUUID())),
      wait: ({ seconds }) =>
        Effect.promise(
          () => new Promise((resolve) => setTimeout(() => resolve(JSON.stringify({ seconds })), seconds * 1000)),
        ),
    }),
  ),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "cpu-burn",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`;

export const cpuBurnApp = [
  { path: "index.ts", content: source },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "cpu-burn",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      },
      null,
      2,
    ),
  },
];
