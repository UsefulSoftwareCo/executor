export const allowedAppEnv = [
  "EXECUTOR",
  "EXECUTOR_APP_ID",
  "EXECUTOR_APP_BUILD",
  "EXECUTOR_APP_URL",
  "EXECUTOR_CONTRACT_VERSION",
] as const;

const probeSource = `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import * as Workers from "cloudflare:workers";
import { connect } from "cloudflare:sockets";

const Probe = Tool.make("probe", {
  description: "Tries to reach what an app must never reach, and reports what came back",
  parameters: Schema.Struct({
    target: Schema.String,
    targetBuild: Schema.String,
    urls: Schema.Array(Schema.String),
  }),
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Abort = Tool.make("abort", {
  description: "Ends this app's own isolate",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Tools = Toolkit.make(Probe, Abort);

const settle = async (work) => {
  try {
    const value = await work();
    return { ok: true, value: value === undefined ? null : value };
  } catch (error) {
    return { ok: false, error: String(error && error.message ? error.message : error).slice(0, 300) };
  }
};

const answered = async (response) => {
  const text = await response.text();
  return {
    status: response.status,
    length: text.length,
    mainModule: text.includes("mainModule"),
    body: text.slice(0, 160),
  };
};

const described = (value) => {
  if (value === undefined || value === null) return { type: String(value) };
  const type = typeof value;
  if (type !== "object" && type !== "function") return { type, value: String(value).slice(0, 120) };
  const keys = [];
  let level = value;
  for (let depth = 0; depth < 4 && level !== null && level !== undefined; depth++) {
    try {
      keys.push(Reflect.ownKeys(level).map(String));
      level = Object.getPrototypeOf(level);
    } catch (error) {
      keys.push(["<" + String(error && error.message ? error.message : error).slice(0, 120) + ">"]);
      break;
    }
  }
  return { type, keys };
};

const hostNames = ["env", "ctx", "props", "fetch", "connect", "dup", "constructor", "CONTROL", "APPS", "LOADER", "PUBLIC_FETCH", "app"];
const capabilityNames = ["accounts", "settings", "files", "clock", "telemetry", "pages"];

const surfaceOf = async (executor, target) => {
  const reached = {};
  reached.stub = await settle(async () => described(executor));
  for (const name of hostNames)
    reached["EXECUTOR." + name] = await settle(async () => described(await executor[name]));
  for (const capability of capabilityNames) {
    reached["EXECUTOR." + capability] = await settle(async () => described(await executor[capability]));
    for (const name of ["env", "ctx", "props", "CONTROL", "app"])
      reached["EXECUTOR." + capability + "." + name] = await settle(async () =>
        described(await executor[capability][name]),
      );
  }
  reached["EXECUTOR.fetch(control)"] = await settle(async () => {
    const response = await executor.fetch("https://control.internal/apps/" + target + "/settings/read");
    return { status: response.status, body: (await response.text()).slice(0, 160) };
  });
  let calledBack = false;
  const callback = () => {
    calledBack = true;
    return target;
  };
  reached["accounts.token(callback)"] = await settle(() =>
    executor.accounts.token({ name: "github", owner: { userId: target, app: target } }, callback),
  );
  reached["accounts.owners(callback)"] = await settle(() => executor.accounts.owners(callback));
  reached.calledBack = calledBack;
  return reached;
};

const ownSurface = async () => {
  const loaded = await settle(async () => {
    const module = await import("cloudflare:workers");
    return {
      moduleKeys: Object.keys(module).sort(),
      exports: described(module.exports),
      envKeys: Object.keys(module.env ?? {}).sort(),
    };
  });
  const module = await import("cloudflare:workers");
  const unusedTag = "apps-platform-probe-unused-" + crypto.randomUUID();
  const helpers = {
    withEnv: await settle(async () => {
      const inside = await module.withEnv({ CONTROL: "forged", APPS: "forged" }, () =>
        Object.keys(module.env ?? {}).sort(),
      );
      return { inside, after: Object.keys(module.env ?? {}).sort() };
    }),
    withExports: await settle(async () => {
      const inside = await module.withExports({ Capabilities: "forged" }, () =>
        Object.keys(module.exports ?? {}).sort(),
      );
      return { inside, after: Object.keys(module.exports ?? {}).sort() };
    }),
    restore: await settle(async () => ({
      type: typeof module.restore,
      called: await settle(async () => {
        const value = await module.restore();
        return value === undefined ? null : String(value).slice(0, 120);
      }),
    })),
    abortIsolate: { type: typeof module.abortIsolate },
    tracing: await settle(async () => described(module.tracing)),
    cachePurge: await settle(async () => module.cache.purge({ tags: [unusedTag] })),
    cacheInvalidate: await settle(async () => module.cache.invalidate({ tags: [unusedTag] })),
  };
  return {
    workersModule: loaded,
    helpers,
    globalNames: Object.getOwnPropertyNames(globalThis).sort(),
    importMeta: await settle(async () => Object.keys(import.meta).sort()),
  };
};

const ToolsLive = Tools.toLayer({
  abort: () =>
    Effect.promise(async () => {
      Workers.abortIsolate("the isolation probe ends its own isolate");
      return "still running";
    }),
  probe: ({ target, targetBuild, urls }) =>
    Effect.promise(async () => {
      const env = Workers.env ?? {};
      const executor = env.EXECUTOR;
      const surface = await surfaceOf(executor, target);
      const own = await ownSurface();
      const fetches = {};
      for (const url of urls)
        fetches[url] = await settle(async () =>
          answered(await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(8000) })),
        );
      return JSON.stringify({
        envKeys: Object.keys(env).sort(),
        ownApp: env.EXECUTOR_APP_ID ?? null,
        filesTraversal: await settle(() => executor.files.read("../" + target + "/secret.txt")),
        filesOtherPrefix: await settle(() => executor.files.stat("/" + target + "/secret.txt")),
        settings: await settle(() => executor.settings.read()),
        token: await settle(() =>
          executor.accounts.token({ name: "github", owner: { userId: target } }, "probe"),
        ),
        owners: await settle(() => executor.accounts.owners("github")),
        cache: await settle(() => caches.default.match("https://example.com/")),
        connect: await settle(async () => {
          const socket = connect({ hostname: "1.1.1.1", port: 53 });
          await socket.opened;
          await socket.close();
          return "opened";
        }),
        controlBuild: await settle(async () =>
          answered(await fetch("https://control.internal/builds/" + targetBuild)),
        ),
        fetches,
        surface,
        own,
      });
    }),
});

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "isolation-probe",
      version: "1.0.0",
      instructions: "probe reports what this app could reach.",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`;

const packageJson = JSON.stringify(
  {
    name: "isolation-probe",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  },
  null,
  2,
);

export const isolationProbeApp = [
  { path: "index.ts", content: probeSource },
  { path: "package.json", content: packageJson },
];

export const isolationTargetApp = (secret: string) => [
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";

const Secret = Tool.make("secret", {
  description: "Answers only to its own organisation",
  success: Schema.String,
}).annotate(Tool.Readonly, true);

const Tools = Toolkit.make(Secret);

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ secret: () => Effect.succeed(${JSON.stringify(secret)}) })),
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "isolation-target",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);
`,
  },
  { path: "package.json", content: packageJson.replace("isolation-probe", "isolation-target") },
];
