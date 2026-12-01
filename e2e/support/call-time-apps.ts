import { appsManifest } from "./apps-release.ts";

export const newFormatPing = (version: string) => [
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const Ping = Tool.make("ping", {
  description: "Answers at once",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Tools = Toolkit.make(Ping);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed(${JSON.stringify(`pong ${version}`)}) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "call-time",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "call-time",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      },
      null,
      2,
    ),
  },
];

export const todaysFormatPing = (version: string) => [
  {
    path: "index.ts",
    content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Call time", tools: router({ ping: query({ input: object({}) }, async () => ${JSON.stringify(`pong ${version}`)}) }) });`,
  },
  appsManifest,
];

export const spinRounds = 20_000_000;

export const rebuildProbe = (version: string) => [
  {
    path: "index.ts",
    content: `import { Duration, Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { DurableClock, Workflow, WorkflowEngine } from "effect/workflow";

const Ticker = Workflow.make("Ticker", {
  payload: { id: Schema.String, ticks: Schema.Finite },
  success: Schema.Finite,
  idempotencyKey: ({ id }) => id,
});

const TickerLive = Ticker.toLayer(({ ticks }) =>
  Effect.gen(function* () {
    for (let i = 0; i < ticks; i++)
      yield* DurableClock.sleep({ name: "tick-" + i, duration: Duration.seconds(1) });
    return ticks;
  }),
);

const Tools = Toolkit.make(
  Tool.make("ping", { description: "Answers at once", success: Schema.String }).annotate(
    Tool.Readonly,
    true,
  ),
  Tool.make("spin", {
    description: "A fixed loop, with which isolate ran it and how many loops that isolate has run",
    success: Schema.Struct({
      x: Schema.Finite,
      isolate: Schema.String,
      spins: Schema.Finite,
      ms: Schema.Finite,
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("tick", {
    description: "Start a run that sleeps one second at a time",
    parameters: Schema.Struct({ id: Schema.String, ticks: Schema.Finite }),
    success: Schema.String,
    dependencies: [WorkflowEngine.WorkflowEngine],
  }),
);

let isolate: string | undefined;
let spins = 0;

const ToolsLive = Tools.toLayer({
  ping: () => Effect.succeed(${JSON.stringify(`pong ${version}`)}),
  spin: () =>
    Effect.sync(() => {
      isolate ??= crypto.randomUUID();
      spins += 1;
      const from = Date.now();
      let x = 0;
      for (let i = 0; i < ${spinRounds}; i++) x = (x * 31 + i) % 1000003;
      return { x, isolate, spins, ms: Date.now() - from };
    }),
  tick: (input) => Effect.as(Ticker.execute(input, { discard: true }), "ticking"),
});

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "rebuild-probe",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

export const app = Layer.mergeAll(Mcp, TickerLive);
`,
  },
  {
    path: "package.json",
    content: JSON.stringify(
      {
        name: "rebuild-probe",
        private: true,
        type: "module",
        dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
      },
      null,
      2,
    ),
  },
];
