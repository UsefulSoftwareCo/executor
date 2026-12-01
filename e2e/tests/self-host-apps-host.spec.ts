import { expect, layer } from "@effect/vitest";
import { checkSource } from "../support/check-source.ts";
import { Effect, Fiber, FileSystem, Layer, Path, Redacted, Schedule, Schema } from "effect";
import { createHash, randomUUID } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { pageBuildSandbox } from "../support/page-build-kernel.ts";
import { selfHostPageRefusedBelowLandlock4 } from "../support/page-build-host.ts";
import {
  keptSecretScript,
  keptSecretText,
  privatePageFiles,
  publicRouteAnswer,
  publicRouteFiles,
} from "../support/kept-assets-files.ts";
import {
  builtInPageFiles,
  expectBuiltInPage,
  expectRoutesAfterFallback,
  outsideSurfacePage,
  servedBuiltInPage,
} from "../support/built-in-page-app.ts";
import { withViteBuild } from "../support/vite-page.ts";
import { body, type Session } from "../support/api.ts";
import { McpClient } from "../support/mcp-client.ts";
import { McpOAuth } from "../support/mcp-oauth.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence, Telemetry } from "../support/evidence.ts";
import { appsManifest } from "../support/apps-release.ts";
import { Browser } from "../support/browser.ts";
import { fakeOAuthService } from "../support/fake-oauth-service.ts";
import { openPrivateApp } from "../support/app-pages.ts";
import { Echo, TABLE_METHODS, echoApp, methodsApp } from "../support/echo-app.ts";
import { Target } from "../support/platform.ts";
import { serverControl } from "../support/server-control.ts";
import { freeSeat } from "../support/seats.ts";
import { privateAddress } from "../support/private-address.ts";
import {
  ProbeResult,
  egressProbeFiles,
  expectEgressClosed,
  listeningOrigins,
  redirector,
} from "../support/app-egress.ts";
import { serverProcessFile } from "../support/managed-server.ts";
import {
  Deployed,
  appAddress,
  asPlainMember,
  selfHostAppsHostSetup,
} from "../support/self-host-apps.ts";

const Searched = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, input: Schema.String })),
});
const Described = Schema.Struct({
  items: Schema.Array(Schema.Struct({ path: Schema.String, signature: Schema.String })),
});
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ path: Schema.String, ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const Executed = Schema.Struct({
  execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
});
const SkillIndex = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({ name: Schema.String, app: Schema.Struct({ slug: Schema.String }) }),
  ),
});
const SkillDocument = Schema.Struct({ content: Schema.String });
const Reminder = Schema.Struct({ state: Schema.String });
const Runs = Schema.Array(Schema.Struct({ kind: Schema.String, detail: Schema.String }));

const exampleFiles = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.resolve("packages/apps-next/example");
  const files: Array<{ path: string; content: string }> = [];
  const walk = (directory: string): Effect.Effect<void, unknown> =>
    Effect.gen(function* () {
      for (const name of yield* fs.readDirectory(path.join(root, directory))) {
        const relative = directory === "" ? name : `${directory}/${name}`;
        if ((yield* fs.stat(path.join(root, relative))).type === "Directory") yield* walk(relative);
        else
          files.push({
            path: relative,
            content: yield* fs.readFileString(path.join(root, relative)),
          });
      }
    });
  yield* walk("");
  return files;
});

const todaysApp = (label: string) => [
  {
    path: "index.ts",
    content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Today's ${label}", tools: router({ ping: query({ input: object({}) }, async () => "pong from today's format") }) });`,
  },
  appsManifest,
];

const builtPage = [
  {
    path: "ui/dist/index.html",
    content:
      '<!doctype html><title>Caller</title><script type="module" src="/assets/page.js"></script><p>caller page</p>',
  },
  { path: "ui/dist/assets/page.js", content: 'document.body.dataset.page = "caller";' },
];

const callerApp = (name: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name,
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Access, Session } from "apps"
import { Effect, FileSystem, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { HttpRouter, HttpServerResponse } from "effect/http"

export const access = Access.declare({ public: ["/hooks/ping"] })

const Caller = Tool.make("caller", {
  description: "Who is calling, as the app sees it",
  success: Schema.Unknown,
  failure: Session.NoSession
}).annotate(Tool.Readonly, true)
const Note = Tool.make("note", {
  description: "Write a note",
  parameters: Schema.Struct({ text: Schema.String }),
  success: Schema.String,
  dependencies: [FileSystem.FileSystem]
})
const Notes = Tool.make("notes", {
  description: "The notes written so far",
  success: Schema.Array(Schema.String),
  dependencies: [FileSystem.FileSystem]
}).annotate(Tool.Readonly, true)
const Probe = Tool.make("probe", {
  description: "Fetch a URL from inside the app and say what happened",
  parameters: Schema.Struct({ url: Schema.String }),
  success: Schema.Unknown
})
const Tools = Toolkit.make(Caller, Note, Notes, Probe)
const ToolsLive = Tools.toLayer({
  caller: () => Session.current.pipe(Effect.map((session) => ({ ...session }))),
  note: ({ text }) =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory("/written", { recursive: true })
      const name = "/written/" + text + "-" + crypto.randomUUID()
      yield* fs.writeFileString(name, text)
      return "noted " + text
    }).pipe(Effect.orDie),
  notes: () =>
    Effect.gen(function*() {
      const fs = yield* FileSystem.FileSystem
      if (!(yield* fs.exists("/written"))) return []
      return (yield* fs.readDirectory("/written")).map((name) => name.split("-")[0]!).sort()
    }).pipe(Effect.orDie),
  probe: ({ url }) =>
    Effect.promise(async () => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
        return { reached: true, status: response.status, body: (await response.text()).slice(0, 200) }
      } catch (error) {
        return { reached: false, error: String(error) }
      }
    })
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "caller",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

const Routes = Layer.mergeAll(
  HttpRouter.add("GET", "/files/write", Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory("/notes", { recursive: true })
    yield* fs.writeFileString("/notes/hello.txt", "hello file")
    return HttpServerResponse.jsonUnsafe({ written: true })
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/files/read", Effect.gen(function*() {
    const fs = yield* FileSystem.FileSystem
    return HttpServerResponse.jsonUnsafe({
      text: yield* fs.readFileString("/notes/hello.txt"),
      listing: yield* fs.readDirectory("/notes")
    })
  }).pipe(Effect.orDie)),
  HttpRouter.add("GET", "/me", Session.current.pipe(
    Effect.map((session) => HttpServerResponse.jsonUnsafe(session)),
    Effect.catchTag("NoSession", (error) => Effect.succeed(HttpServerResponse.jsonUnsafe(error, { status: 401 })))
  )),
  HttpRouter.add("POST", "/hooks/ping", Session.current.pipe(
    Effect.match({
      onFailure: () => HttpServerResponse.jsonUnsafe({ received: true, caller: null }),
      onSuccess: (session) => HttpServerResponse.jsonUnsafe({ received: true, caller: session.user.id })
    })
  ))
)

export const app = Layer.mergeAll(Mcp, Routes)
`,
  },
];

const gmailDeclaringApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "declared-gmail",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts } from "apps"
import { Gmail } from "apps/providers/google"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

export const accounts = Accounts.declare({ user: { mailbox: Gmail } })

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "declared-gmail",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const checkedApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "checked-accounts",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Checked = Provider.apiKey({
  name: "Checked key service",
  label: "API key",
  hosts: ["api.example.com"],
  check: ${checkSource("https://api.example.com/me", { externalId: "id" })}
})
const Unchecked = Provider.apiKey({ name: "Unchecked key service", label: "API key", hosts: ["api.example.com"] })

export const accounts = Accounts.declare({ user: { checked: Checked, unchecked: Unchecked } })

const Ping = Tool.make("ping", { success: Schema.String }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping)
export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(Tools.toLayer({ ping: () => Effect.succeed("pong") })),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "checked-accounts",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const oauthAccountApp = (issuer: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "oauth-link-probe",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServerResponse } from "effect/http"

const Service = Provider.oauth2({
  name: "Probe OAuth service",
  discover: ${JSON.stringify(issuer)},
  scopes: ["read"],
  hosts: [${JSON.stringify(new URL(issuer).host)}],
  check: ${checkSource(`${issuer}/me`, { externalId: "id", username: "login" })}
})
export const accounts = Accounts.declare({ user: { service: Service } })

export const app = Layer.mergeAll(HttpRouter.add("GET", "/", Effect.succeed(HttpServerResponse.text("probe"))))
`,
  },
];

const accountsApp = (keyScope: "user" | "app") => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "member-accounts",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider, Settings } from "apps"
import { Effect, Layer, Redacted, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Key = Provider.apiKey({ name: "Member key service", label: "API key", hosts: ["api.example.com"] })
const Shared = Provider.apiKey({ name: "Team key service", label: "Token" })

export const accounts = Accounts.declare(${
      keyScope === "user"
        ? "{ user: { key: Key }, app: { shared: Shared } }"
        : "{ app: { key: Key, shared: Shared } }"
    })

export const settings = Settings.declare({
  TIME_ZONE: Settings.text("Time zone", { default: "UTC", check: Effect.void }),
  API_SECRET: Settings.secret("API secret")
})

const hex = (bytes: ArrayBuffer) => Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("")
const Outcome = Schema.Struct({ ok: Schema.Boolean, fingerprint: Schema.optionalKey(Schema.String), error: Schema.optionalKey(Schema.String) })
const describe = (account: Effect.Effect<Accounts.Account, unknown, any>) =>
  Effect.gen(function*() {
    const credential = yield* (yield* account).credential
    const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(Redacted.value(credential.token))))
    return { ok: true, fingerprint: hex(digest).slice(0, 16) }
  }).pipe(Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) })))

const user = accounts.user as Record<string, Accounts.UserAccount>
const appAccounts = accounts.app as Record<string, Accounts.AppAccount>
const Mine = Tool.make("mine", { success: Outcome }).annotate(Tool.Readonly, true)
const Of = Tool.make("of", { parameters: Schema.Struct({ userId: Schema.String }), success: Outcome }).annotate(Tool.Readonly, true)
const Team = Tool.make("team", { success: Outcome }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Mine, Of, Team)
const ToolsLive = Tools.toLayer({
  mine: () => user["key"] === undefined ? Effect.succeed({ ok: false, error: "NotDeclared" }) : describe(user["key"].mine),
  of: ({ userId }) => user["key"] === undefined ? Effect.succeed({ ok: false, error: "NotDeclared" }) : describe(user["key"].of(userId)),
  team: () => describe(appAccounts["shared"]!)
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "member-accounts",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)
`,
  },
];

const LinkOwner = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), userId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("app") }),
]);
const AccountsView = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(
        Schema.Struct({ owner: LinkOwner, account: Schema.String, state: Schema.String }),
      ),
      choices: Schema.Array(Schema.Struct({ account: Schema.String })),
    }),
  ),
});
const Uses = Schema.Struct({
  uses: Schema.Array(
    Schema.Struct({ app: Schema.String, claimedCaller: Schema.NullOr(Schema.String) }),
  ),
});

const fingerprintOf = (value: string) =>
  createHash("sha256").update(value).digest("hex").slice(0, 16);

const departureApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "member-departure",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Accounts, Provider } from "apps"
import { Cron, Effect, Layer, Schema, Stream } from "effect"
import { ClusterCron } from "effect/cluster"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const Key = Provider.apiKey({ name: "Departure key service", label: "API key", hosts: ["api.example.com"] })
export const accounts = Accounts.declare({ user: { key: Key } })

const record = (kind: string, who: string) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql\`CREATE TABLE IF NOT EXISTS events (kind TEXT, who TEXT, at INTEGER)\`
    yield* sql\`INSERT INTO events VALUES (\${kind}, \${who}, \${Date.now()})\`
  })

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => record("link", event.account.userId ?? "app"),
  onUnlink: (event) => record("unlink", event.account.userId ?? "app")
})

const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("*/5 * * * * *", "UTC"),
  execute: Effect.gen(function*() {
    const users = yield* accounts.user.key.all.pipe(
      Stream.map((account) => account.userId ?? ""),
      Stream.runCollect
    )
    yield* record("run", Array.from(users).sort().join(","))
  }).pipe(Effect.orDie)
})

const Event = Schema.Struct({ kind: Schema.String, who: Schema.String, at: Schema.Number })
const Events = Tool.make("events", { success: Schema.Array(Event) }).annotate(Tool.Readonly, true)
const Of = Tool.make("of", { parameters: Schema.Struct({ userId: Schema.String }), success: Schema.Struct({ ok: Schema.Boolean, error: Schema.optionalKey(Schema.String) }) }).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Events, Of)
const ToolsLive = Tools.toLayer({
  of: ({ userId }) =>
    accounts.user.key.of(userId).pipe(
      Effect.flatMap((account) => account.credential),
      Effect.as({ ok: true }),
      Effect.catch((error: any) => Effect.succeed({ ok: false, error: String(error._tag) }))
    ),
  events: () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* sql\`CREATE TABLE IF NOT EXISTS events (kind TEXT, who TEXT, at INTEGER)\`
      return (yield* sql\`SELECT kind, who, at FROM events ORDER BY at\`) as any
    }).pipe(Effect.orDie)
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({
    name: "member-departure",
    version: "1.0.0",
    path: "/mcp",
    protocols: [McpProtocol.v2026_07_28]
  }))
)

export const app = Layer.mergeAll(Mcp, Tick)
`,
  },
];
const DepartureEvents = Schema.Struct({
  execution: Schema.Struct({
    value: Schema.Struct({
      value: Schema.Array(
        Schema.Struct({ kind: Schema.String, who: Schema.String, at: Schema.Number }),
      ),
    }),
  }),
});

const WakeRun = Schema.Struct({
  run: Schema.String,
  name: Schema.String,
  status: Schema.String,
  startedAt: Schema.String,
  wakeAt: Schema.NullOr(Schema.String),
  payload: Schema.Unknown,
});
const WakeRuns = Schema.Struct({ runs: Schema.Array(WakeRun) });
const retryWakeApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "retry-wakes",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Settings } from "apps"
import { Cron, DateTime, Duration, Effect, Layer, Schema } from "effect"
import { ClusterCron } from "effect/cluster"
import { Activity, DurableClock, Workflow, WorkflowEngine } from "effect/workflow"

export const settings = Settings.declare({
  MODE: Settings.text("Mode", { default: "plain" })
})

class Flaky extends Schema.TaggedError<Flaky>()("Flaky", { message: Schema.String }) {}

const retrying = <A, E, R>(
  activity: Effect.Effect<A, E, R>,
  options: { readonly name: string; readonly times: number; readonly pause: Duration.Input }
) => {
  const attempt = (n: number): Effect.Effect<A, E, R | WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance> =>
    activity.pipe(
      Effect.provideService(Activity.CurrentAttempt, n),
      Effect.catch((error) =>
        n > options.times
          ? Effect.fail(error)
          : DurableClock.sleep({ name: options.name + "-pause-" + n, duration: options.pause }).pipe(
              Effect.andThen(attempt(n + 1))
            )
      )
    )
  return attempt(1)
}

export const Probe = Workflow.make("Probe", {
  payload: { id: Schema.String, slot: Schema.String },
  success: Schema.String,
  error: Flaky,
  idempotencyKey: ({ id, slot }) => id + ":" + slot
})

const ProbeLive = Probe.toLayer(({ id }) =>
  retrying(
    Activity.make({
      name: "flaky",
      success: Schema.String,
      error: Flaky,
      execute: Effect.gen(function*() {
        const attempt = yield* Activity.CurrentAttempt
        if (attempt === 1) return yield* new Flaky({ message: "the first attempt fails" })
        return "done " + id
      })
    }),
    { name: "flaky", times: 2, pause: "10 seconds" }
  )
)

const Kick = ClusterCron.make({
  name: "kick",
  cron: Cron.parseUnsafe("0 0 6 1 1 *", "UTC"),
  execute: Effect.gen(function*() {
    const slot = DateTime.formatIso(yield* ClusterCron.CurrentScheduledTime)
    for (const id of ["one", "two"]) yield* Probe.execute({ id, slot }, { discard: true })
  }).pipe(Effect.orDie)
})

export const app = Layer.mergeAll(ProbeLive, Kick)
`,
  },
];

const appsHostWorkerd = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { processGroup } = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
    )(yield* fs.readFileString(`${directory}/server-process.json`));
    const store = `${directory}/data/apps-host/executor-apps-host-wakes/`;
    const found: Array<number> = [];
    for (const entry of yield* fs.readDirectory("/proc")) {
      if (!/^\d+$/u.test(entry)) continue;
      const stat = yield* fs
        .readFileString(`/proc/${entry}/stat`)
        .pipe(Effect.orElseSucceed(() => ""));
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      const command = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));
      if (command !== "workerd" || Number(fields[2]) !== processGroup) continue;
      const handles = yield* fs
        .readDirectory(`/proc/${entry}/fd`)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const handle of handles) {
        const target = yield* fs
          .readLink(`/proc/${entry}/fd/${handle}`)
          .pipe(Effect.orElseSucceed(() => ""));
        if (target.startsWith(store)) {
          found.push(Number(entry));
          break;
        }
      }
    }
    expect(found, "one workerd holds the app host's wake book").toHaveLength(1);
    return found[0]!;
  });

const busyApp = [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "busy",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  {
    path: "index.ts",
    content: `import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"

const Spin = Tool.make("spin", { success: Schema.Struct({ x: Schema.Number, ms: Schema.Number }) })
const Forever = Tool.make("forever", { success: Schema.Number })
const Tools = Toolkit.make(Spin, Forever)
const ToolsLive = Tools.toLayer({
  spin: () => Effect.sync(() => {
    const started = Date.now()
    let x = 0
    for (let i = 0; i < 3_000_000_000; i++) x = (x * 31 + i) | 0
    return { x, ms: Date.now() - started }
  }),
  forever: () => Effect.sync(() => {
    let x = 0
    for (;;) x = (x * 31 + 1) | 0
    return x
  })
})

export const app = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "busy", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)
`,
  },
];

const neighbourApp = (version: string) => [
  {
    path: "package.json",
    content: JSON.stringify({
      name: "neighbour",
      private: true,
      type: "module",
      dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
    }),
  },
  { path: "version.txt", content: version },
  {
    path: "index.ts",
    content: `import { Cron, DateTime, Effect, Layer, Schema } from "effect"
import { ClusterCron } from "effect/cluster"
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai"
import { SqlClient } from "effect/sql"

const table = (sql: SqlClient.SqlClient) => sql\`CREATE TABLE IF NOT EXISTS ticks (slot INTEGER, ran INTEGER)\`

const Tick = ClusterCron.make({
  name: "tick",
  cron: Cron.parseUnsafe("*/5 * * * * *", "UTC"),
  execute: Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    const slot = DateTime.toEpochMillis(yield* ClusterCron.CurrentScheduledTime)
    yield* table(sql)
    yield* sql\`INSERT INTO ticks VALUES (\${slot}, \${Date.now()})\`
  }).pipe(Effect.orDie)
})

const Ping = Tool.make("ping", { success: Schema.Number }).annotate(Tool.Readonly, true)
const Ticks = Tool.make("ticks", {
  success: Schema.Array(Schema.Struct({ slot: Schema.Number, ran: Schema.Number }))
}).annotate(Tool.Readonly, true)
const Tools = Toolkit.make(Ping, Ticks)
const ToolsLive = Tools.toLayer({
  ping: () => Effect.sync(() => Date.now()),
  ticks: () => Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* table(sql)
    return (yield* sql\`SELECT slot, ran FROM ticks ORDER BY slot\`) as any
  }).pipe(Effect.orDie)
})

const Mcp = McpServer.toolkit(Tools).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(McpServer.layerHttpRequestScoped({ name: "neighbour", version: "1.0.0", path: "/mcp", protocols: [McpProtocol.v2026_07_28] }))
)

export const app = Layer.mergeAll(Mcp, Tick)
`,
  },
];

const busyTodaysApp = [
  {
    path: "index.ts",
    content: `import { defineApp, query, object, router } from "apps";
export default defineApp({}, { name: "Today's busy", tools: router({
  spin: query({ input: object({}) }, async () => { let x = 0; for (let i = 0; i < 3_000_000_000; i++) x = (x * 31 + i) | 0; return x; }),
  forever: query({ input: object({}) }, async () => { let x = 0; for (;;) x = (x * 31 + 1) | 0; return x; })
}) });`,
  },
  appsManifest,
];

const workerdMemory = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const { processGroup } = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(Schema.Struct({ processGroup: Schema.Number })),
    )(yield* fs.readFileString(`${directory}/server-process.json`));
    const found: Array<{ pid: number; config: string; rssKb: number }> = [];
    for (const entry of yield* fs.readDirectory("/proc")) {
      if (!/^\d+$/u.test(entry)) continue;
      const stat = yield* fs
        .readFileString(`/proc/${entry}/stat`)
        .pipe(Effect.orElseSucceed(() => ""));
      const command = stat.slice(stat.indexOf("(") + 1, stat.lastIndexOf(")"));
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (command !== "workerd" || Number(fields[2]) !== processGroup) continue;
      const line = (yield* fs
        .readFileString(`/proc/${entry}/cmdline`)
        .pipe(Effect.orElseSucceed(() => ""))).split("\0");
      const status = yield* fs
        .readFileString(`/proc/${entry}/status`)
        .pipe(Effect.orElseSucceed(() => ""));
      found.push({
        pid: Number(entry),
        config: line.find((part) => part.endsWith(".capnp")) ?? "?",
        rssKb: Number(/VmRSS:\s+(\d+)/u.exec(status)?.[1] ?? "0"),
      });
    }
    return found;
  });

const busyAppMeasurement = (busyFiles: ReadonlyArray<unknown>, format: string) =>
  Effect.gen(function* () {
    const { api, actors, prefix, deploy, agent, setAudience } = yield* selfHostAppsHostSetup;
    const evidence = yield* Evidence;
    const target = yield* Target;
    const fs = yield* FileSystem.FileSystem;
    const busy = yield* deploy(actors.owner, `Busy ${randomUUID().slice(0, 8)}`, busyFiles);
    const neighbour = yield* deploy(
      actors.owner,
      `Neighbour ${randomUUID().slice(0, 8)}`,
      neighbourApp("1"),
    );
    yield* setAudience(neighbour.id, { kind: "everyone" });
    const memoryAtStart = yield* workerdMemory(target.directory);
    const caller = yield* agent(actors.owner, "busy-caller");
    const prober = yield* agent(actors.admin, "prober");
    const callOn = (client: typeof caller, step: string, slug: string, tool: string) =>
      client.raw(step, "call", {
        calls: { path: `tools[${JSON.stringify(slug)}].${tool}`, input: {} },
      });
    const timed = <A>(effect: Effect.Effect<A, unknown>, seconds = 90) =>
      Effect.gen(function* () {
        const started = Date.now();
        const outcome = yield* effect.pipe(
          Effect.timeout(`${seconds} seconds`),
          Effect.map((value: unknown) =>
            typeof value === "object" && value !== null && "status" in value
              ? `answered ${String((value as { status: unknown }).status)}`
              : "answered",
          ),
          Effect.catch((error: unknown) =>
            Effect.succeed(
              typeof error === "object" && error !== null && "_tag" in error
                ? String((error as { _tag: unknown })._tag)
                : "failed",
            ),
          ),
        );
        return { outcome, ms: Date.now() - started };
      });
    let redeploys = 1;
    const probes = (label: string, viaProber = prober) =>
      Effect.all(
        {
          neighbourTool: timed(
            callOn(viaProber, `${label}: neighbour ping`, neighbour.slug, "ping"),
          ),
          listApps: timed(api.request(actors.admin, "GET", `${prefix}/apps`)),
          redeployNeighbour: timed(
            Effect.suspend(() => {
              redeploys += 1;
              return api.request(actors.owner, "POST", `${prefix}/apps/${neighbour.id}/deploy`, {
                files: neighbourApp(String(redeploys)),
              });
            }),
          ),
          dashboardPage: timed(api.request(actors.admin, "GET", "/")),
          mcpSearch: timed(
            viaProber.raw(`${label}: search`, "search", {
              namespace: neighbour.slug,
              query: "",
            }),
          ),
        },
        { concurrency: "unbounded" },
      );

    const baseline = yield* probes("Baseline");
    const spinning = yield* Effect.forkChild(timed(callOn(caller, "Spin", busy.slug, "spin"), 120));
    yield* Effect.sleep("300 millis");
    const duringSpin = yield* probes("During spin");
    const spin = yield* Fiber.join(spinning);
    const afterSpin = yield* timed(callOn(caller, "Spin again", busy.slug, "spin"), 120);

    const foreverStarted = Date.now();
    const forever = yield* Effect.forkChild(
      timed(callOn(caller, "Forever", busy.slug, "forever"), 150),
    );
    yield* Effect.sleep("300 millis");
    const duringForever = yield* probes("During forever");
    const foreverResult = yield* Fiber.join(forever);
    const logDuring = yield* fs
      .readFileString(`${target.directory}/server.log`)
      .pipe(Effect.orElseSucceed(() => ""));
    yield* Effect.logInfo(
      `busy-app-before-restart ${format} ${JSON.stringify({
        baseline,
        spin,
        duringSpin,
        afterSpin,
        forever: foreverResult,
        duringForever,
        logLines: logDuring
          .split("\n")
          .filter((line) => /stall|did not answer|504|FirstResponse/iu.test(line))
          .slice(0, 20),
      })}`,
    );
    yield* serverControl("kill");
    yield* serverControl("start").pipe(
      Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }),
    );
    const restartedAt = Date.now();
    const callerAfter = yield* agent(actors.owner, "busy-caller-after-restart");
    const proberAfter = yield* agent(actors.admin, "prober-after-restart");
    const afterRestart = yield* probes("After restart", proberAfter);
    const busyAgain = yield* timed(
      callOn(callerAfter, "Spin after restart", busy.slug, "spin"),
      120,
    );
    const calls = yield* api.request(
      actors.owner,
      "GET",
      `${prefix}/apps/${busy.id}/records/calls?kind=tool&limit=20`,
    );
    yield* Effect.sleep("12 seconds");
    const ticks = yield* callOn(callerAfter, "Neighbour ticks", neighbour.slug, "ticks");
    const rows =
      (
        ticks.structuredContent as {
          execution?: { value?: { value?: ReadonlyArray<{ slot: number; ran: number }> } };
        }
      ).execution?.value?.value ?? [];
    const late = (from: number, to: number) =>
      rows
        .filter((row) => row.slot >= from && row.slot <= to)
        .map((row) => ({
          slot: new Date(row.slot).toISOString(),
          lateMs: row.ran - row.slot,
        }));
    const stallLines = logDuring
      .split("\n")
      .filter((line) => /stall|did not answer|504|FirstResponse/iu.test(line))
      .slice(0, 20);
    const measurements = {
      memoryAtStart,
      flavour:
        process.env.EXECUTOR_E2E_SELF_HOST_RUNTIME === undefined ? "from source" : "released image",
      iterations: { spin: 3_000_000_000 },
      baseline,
      spin,
      duringSpin,
      afterSpin,
      forever: { caller: foreverResult, startedAt: new Date(foreverStarted).toISOString() },
      duringForever,
      stallLines,
      restartedAt: new Date(restartedAt).toISOString(),
      afterRestart,
      busyAgain,
      busyCalls: calls.body,
      neighbourJobDuringForever: late(foreverStarted - 5000, restartedAt),
      neighbourJobAll: late(0, Number.MAX_SAFE_INTEGER),
    };
    yield* evidence.json(`busy-app-measurements-${format}.json`, measurements);
    yield* Effect.logInfo(`busy-app-measurements ${format} ${JSON.stringify(measurements)}`);
    expect(busyAgain.outcome.startsWith("answered")).toBe(true);
  });

const CallerSession = Schema.Struct({
  user: Schema.Struct({ id: Schema.String, name: Schema.String, email: Schema.String }),
  organization: Schema.Struct({ id: Schema.String }),
  role: Schema.Literals(["owner", "admin", "member"]),
});
const ToolCallTotal = Schema.Struct({ total: Schema.Number });
const Connection = Schema.Struct({ id: Schema.String });

const privateFixture = Effect.gen(function* () {
  const address = privateAddress();
  if (address === undefined)
    return yield* Effect.die(new Error("This machine has no private IPv4 address to test with"));
  let requests = 0;
  const server = createServer((_request, response) => {
    requests += 1;
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("private fixture");
  });
  const port = yield* Effect.acquireRelease(
    Effect.callback<number>((resume) => {
      server.listen(0, "0.0.0.0", () => {
        const address = server.address();
        resume(
          typeof address === "object" && address !== null
            ? Effect.succeed(address.port)
            : Effect.die(new Error("The private fixture needs a TCP port")),
        );
      });
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );
  return { port, privateAddress: address, requests: Effect.sync(() => requests) };
});

const changingTools = `import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { SqlClient } from "effect/sql";
const Enable = Tool.make("enable_extra", { description: "Turn on the extra tool", success: Schema.String });
const Extra = Tool.make("extra", { description: "A tool that appears later", success: Schema.String }).annotate(Tool.Readonly, true);
const Base = Toolkit.make(Enable);
const More = Toolkit.make(Extra);
const BaseLive = Base.toLayer(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return { enable_extra: () => sql\`INSERT INTO flags (name) VALUES ('extra') ON CONFLICT DO NOTHING\`.pipe(Effect.as("enabled"), Effect.orDie) };
}));
const MoreLive = More.toLayer({ extra: () => Effect.succeed("extra answered") });
const ExtraVisible = McpServer.visibility(Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return () => sql\`SELECT name FROM flags WHERE name = 'extra'\`.pipe(Effect.map((rows) => rows.length > 0), Effect.orDie);
}));
const registrations = Layer.mergeAll(
  McpServer.toolkit(Base).pipe(Layer.provide(BaseLive)),
  McpServer.toolkit(More).pipe(Layer.provide(ExtraVisible.layer), Layer.provide(MoreLive)),
);
export const app = McpServer.layerHttpRequestScoped({
  name: "changing",
  version: "1.0.0",
  path: "/mcp",
  protocols: [McpProtocol.v2026_07_28],
  cacheHints: { tools: { ttl: "1 hour", cacheScope: "private" } },
  registrations,
});
`;

layer(HostedLive, { excludeTestServices: true })("Self-host app host", (it) => {
  it.effect(scenarios.selfHostAppsHostReadFails.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, cleanups } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const marker = randomUUID().slice(0, 8);
        const today = yield* deploy(actors.owner, `Read fails ${marker}`, todaysApp(marker));
        const created = yield* api.request(actors.owner, "POST", `${prefix}/apps`, {
          name: `Never deployed ${marker}`,
          files: [{ path: "index.ts", content: "export default {};" }, appsManifest],
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const undeployed = yield* body(
          Schema.Struct({ id: Schema.String, slug: Schema.String }),
          created,
        );
        cleanups.push(api.request(actors.owner, "DELETE", `${prefix}/apps/${undeployed.id}`));
        const port = new URL(target.metadata.origin).port;
        const open = (slug: string, headers: Record<string, string>) =>
          Effect.map(
            appAddress(
              target.metadata.origin,
              `${slug}.${actors.organization.slug}.localhost:${port}`,
              `/read-fails-${marker}`,
              headers,
            ),
            (answer) => ({
              status: answer.status,
              contentType: answer.headers["content-type"] ?? null,
              text: answer.text,
            }),
          );
        const failing = { "x-executor-test-apps-host-read-fails": "1" };
        const todayRead = yield* open(today.slug, {});
        const todayFailed = yield* open(today.slug, failing);
        const undeployedRead = yield* open(undeployed.slug, {});
        const undeployedFailed = yield* open(undeployed.slug, failing);
        yield* evidence.json("apps-host-read-fails.json", {
          todayRead,
          todayFailed,
          undeployedRead,
          undeployedFailed,
        });
        expect(
          todayFailed,
          "a today's app with a version gets today's answer byte for byte",
        ).toEqual(todayRead);
        expect(undeployedFailed, "and so does one never deployed, not an empty 503").toEqual(
          undeployedRead,
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostAmongVersioned.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, agent } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence,
          telemetry = yield* Telemetry;
        const marker = randomUUID().slice(0, 8);
        const today = yield* Effect.forEach([1, 2, 3], (index) =>
          deploy(actors.owner, `Versioned ${marker} ${index}`, todaysApp(`${marker} ${index}`)),
        );
        const { raw } = yield* agent(actors.owner, "owner");
        const appsHostStatements = Effect.gen(function* () {
          const request = (yield* evidence.requests)
            .filter((entry) => entry.path === "/mcp")
            .at(-1);
          if (request === undefined)
            return yield* Effect.die(new Error("MCP request evidence missing"));
          return yield* telemetry.query(request.traceId).pipe(
            Effect.flatMap((result) => {
              const statements = result.data
                .filter(({ span }) => span.operationName === "sql.execute")
                .map(({ span }) => String(span.tags["db.query.text"] ?? ""));
              return statements.length === 0
                ? Effect.fail(new Error("SQL statements must reach the collector"))
                : Effect.succeed(statements.filter((text) => text.includes("apps_host_active")));
            }),
            Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 40 }),
            Effect.timeout("25 seconds"),
          );
        });
        const callToday = (label: string) =>
          raw(label, "call", {
            calls: { path: `tools[${JSON.stringify(today[0]!.slug)}].ping`, input: {} },
          });
        yield* raw("Search with only versioned apps", "search", { query: "notes", limit: 100 });
        const allVersionedSearch = yield* appsHostStatements;
        const allVersionedCalled = yield* callToday("Call today's app with only versioned apps");
        const allVersionedCall = yield* appsHostStatements;
        const next = yield* deploy(actors.owner, `Unversioned ${marker}`, yield* exampleFiles);
        const searched = yield* raw("Search every app", "search", { query: "notes", limit: 100 });
        const searchStatements = yield* appsHostStatements;
        const reached = yield* raw("Call the unversioned app", "call", {
          calls: { path: `tools[${JSON.stringify(next.slug)}].list_notes`, input: {} },
        });
        const versioned = yield* callToday("Call an app in today's format");
        const versionedStatements = yield* appsHostStatements;
        yield* evidence.json("among-versioned.json", {
          allVersionedSearch,
          allVersionedCall,
          searchStatements,
          versionedStatements,
          found: JSON.stringify(searched.structuredContent).includes(next.slug),
        });
        expect(
          allVersionedSearch,
          "with every app versioned, a search asks the app host nothing",
        ).toEqual([]);
        expect(
          allVersionedCall,
          "with every app versioned, a call asks the app host nothing",
        ).toEqual([]);
        expect(JSON.stringify(allVersionedCalled.structuredContent)).toContain(
          "pong from today's format",
        );
        expect(
          JSON.stringify(searched.structuredContent),
          "search finds the unversioned app",
        ).toContain(next.slug);
        const narrowListing = (text: string) =>
          /^select\s+a\.app,\s*a\.deployment\s+from\s+apps_host_active/u.test(text.trim());
        const fullRead = (text: string) => /^select\s+d\.app,\s*d\.id/u.test(text.trim());
        const shown = JSON.stringify({ searchStatements, versionedStatements });
        expect(
          searchStatements.filter(narrowListing).length,
          `with an unversioned app, a search lists the app host's apps in exactly one narrow statement: ${shown}`,
        ).toBe(1);
        expect(
          searchStatements.filter(fullRead).length,
          `with an unversioned app, a search reads the apps it searches in at most one batched statement: ${shown}`,
        ).toBeLessThanOrEqual(1);
        expect(
          searchStatements.filter((text) => !narrowListing(text) && !fullRead(text)),
          "a search asks the app host nothing else",
        ).toEqual([]);
        expect(JSON.stringify(reached.structuredContent)).toContain('"ok":true');
        expect(JSON.stringify(versioned.structuredContent)).toContain("pong from today's format");
        expect(
          versionedStatements,
          `with an unversioned app, a call into an app in today's format makes only the one narrow listing: ${shown}`,
        ).toHaveLength(1);
        expect(narrowListing(versionedStatements[0] ?? ""), shown).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHost.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, organization, deploy, userOf, agent } = yield* selfHostAppsHostSetup;
        const files = yield* exampleFiles;
        const app = yield* deploy(actors.owner, `Notes ${randomUUID().slice(0, 8)}`, files);
        const legacy = yield* deploy(
          actors.owner,
          `Today ${randomUUID().slice(0, 8)}`,
          todaysApp("format"),
        );
        const owner = yield* userOf(actors.owner);
        const { tool } = yield* agent(actors.owner, "owner");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;

        const found = yield* tool(
          "Search the new-format app",
          "search",
          { namespace: app.slug, query: "" },
          Searched,
        );
        expect(found.items.map((item) => item.path)).toEqual(
          expect.arrayContaining(["add_note", "list_notes", "start_reminder", "whoami"].map(path)),
        );
        const described = yield* tool(
          "Describe a tool",
          "describe",
          { paths: [path("add_note")] },
          Described,
        );
        expect(described.items[0]?.signature).toContain("text: string");
        const added = yield* tool(
          "Call a tool",
          "call",
          { calls: { path: path("add_note"), input: { text: "from the gateway" } } },
          Called,
        );
        expect(added.execution.value.value).toMatchObject({ id: 1, text: "from the gateway" });
        const who = yield* tool(
          "Call a tool that reads the caller",
          "call",
          { calls: { path: path("whoami"), input: {} } },
          Called,
        );
        expect(who.execution.value.value).toEqual({
          userId: owner.id,
          organizationId: organization,
        });
        const listed = yield* tool(
          "Execute against the app",
          "execute",
          { code: `return await tools[${JSON.stringify(app.slug)}].list_notes({})` },
          Executed,
        );
        expect(listed.execution.value).toMatchObject([{ id: 1, text: "from the gateway" }]);
        const skills = yield* tool("List skills", "skills", {}, SkillIndex);
        expect(
          skills.skills
            .filter((skill) => skill.app.slug === app.slug)
            .map((skill) => skill.name)
            .sort(),
        ).toEqual(["notes", "tools"]);
        const notesSkill = yield* tool(
          "Read the app's skill",
          "skills",
          { app: app.slug, name: "notes" },
          SkillDocument,
        );
        expect(notesSkill.content).toContain("add_note");

        const pong = yield* tool(
          "Call today's format beside it",
          "call",
          { calls: { path: `tools[${JSON.stringify(legacy.slug)}].ping`, input: {} } },
          Called,
        );
        expect(pong.execution.value.value).toBe("pong from today's format");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.selfHostAppsHostIdentity.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, organization, prefix, deploy, userOf, agent, setAudience } =
          yield* selfHostAppsHostSetup;
        const app = yield* deploy(
          actors.owner,
          `Caller ${randomUUID().slice(0, 8)}`,
          callerApp("caller"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const caller = `tools[${JSON.stringify(app.slug)}].caller`;
        const mcp = yield* McpClient;
        const seenBy = (actor: Session, label: string) =>
          Effect.gen(function* () {
            const { tool } = yield* agent(actor, label);
            const called = yield* tool(
              "Call the tool that returns the caller",
              "call",
              { calls: { path: caller, input: {} } },
              Called,
            );
            return yield* Schema.decodeUnknownEffect(CallerSession)(called.execution.value.value);
          });
        const admin = yield* userOf(actors.admin);
        const member = yield* userOf(actors.member);
        expect(yield* seenBy(actors.admin, "admin")).toEqual({
          user: { id: admin.id, name: admin.name, email: admin.email },
          organization: { id: organization },
          role: "admin",
        });
        expect(yield* seenBy(actors.member, "member")).toEqual({
          user: { id: member.id, name: member.name, email: member.email },
          organization: { id: organization },
          role: "member",
        });

        const logged = yield* api
          .request(actors.owner, "GET", `${prefix}/tool-calls?app=${app.id}&range=24h`)
          .pipe(
            Effect.flatMap((response) => body(ToolCallTotal, response)),
            Effect.repeat({
              until: ({ total }) => total >= 2,
              schedule: Schedule.spaced("100 millis"),
            }),
            Effect.timeout("10 seconds"),
          );
        expect(logged.total).toBeGreaterThanOrEqual(2);

        const created = yield* api.request(actors.owner, "POST", `${prefix}/mcp-connections`, {
          id: randomUUID(),
          name: `Read-only ${randomUUID().slice(0, 6)}`,
          apps: [{ app: app.id, runsAs: [{ kind: "app" }], tools: { kind: "readOnly" } }],
        });
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const connection = yield* body(Connection, created);
        const browser = yield* Browser;
        const oauth = yield* McpOAuth;
        yield* browser.login(actors.owner);
        const grant = yield* oauth.authorizeConnection(connection.id);
        const scoped = yield* mcp.connect(
          Redacted.make(Redacted.value(grant.tokens).access_token),
          "self-host-apps-host-read-only",
          { connection: connection.id },
        );
        const scopedCall = (step: string, path: string, input: unknown) =>
          scoped.use(step, (client, signal) =>
            client.callTool({ name: "call", arguments: { calls: { path, input } } }, undefined, {
              signal,
            }),
          );
        const read = yield* scopedCall("Call the read-only tool on a read-only grant", caller, {});
        expect(
          Schema.is(Called)(read.structuredContent),
          JSON.stringify(read.structuredContent),
        ).toBe(true);
        const write = yield* scopedCall(
          "Call a tool that is not read-only on a read-only grant",
          `tools[${JSON.stringify(app.slug)}].note`,
          { text: "refused" },
        );
        expect(
          Schema.is(Called)(write.structuredContent),
          JSON.stringify(write.structuredContent),
        ).toBe(false);
        yield* (yield* Evidence).json("read-only-grant-refusal.json", write.structuredContent);
        expect(JSON.stringify(write.structuredContent)).not.toContain("noted refused");
      }).pipe(Effect.provide(Layer.mergeAll(McpClient.layer, McpOAuth.layer))),
    ),
  );

  it.effect(scenarios.selfHostAppsHostAudience.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, userOf, agent, setAudience, groupOf } =
          yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const app = yield* deploy(actors.owner, `Audience ${randomUUID().slice(0, 8)}`, [
          ...callerApp("audience"),
          ...builtPage,
        ]);
        yield* setAudience(app.id, { kind: "everyone" });
        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const appOrigin = `http://${host}`;
        const address = (
          path: string,
          headers: Record<string, string> = {},
          send?: { readonly method: string; readonly body: string },
        ) => appAddress(target.metadata.origin, host, path, headers, send);

        yield* browser.login(actors.member);
        yield* openPrivateApp(`${appOrigin}/me`);
        const cookies = yield* browser.use("Read the member's app session", (page) =>
          page.context().cookies(appOrigin),
        );
        const cookie = cookies
          .filter((cookie) => cookie.name.endsWith("executor_app"))
          .map((cookie) => `${cookie.name}=${cookie.value}`)
          .join("; ");
        expect(cookie).not.toBe("");
        const member = yield* userOf(actors.member);
        const allowed = yield* address("/me", { cookie });
        expect(allowed.status, allowed.text).toBe(200);
        expect(JSON.parse(allowed.text)).toMatchObject({
          user: { id: member.id, email: member.email },
          role: "member",
        });

        const asset = yield* address("/assets/page.js", { cookie });
        expect(asset.status, asset.text).toBe(200);
        expect(asset.text).toContain("caller");
        const page = yield* address("/", { cookie, accept: "text/html" });
        expect(page.status, page.text).toBe(200);
        expect(page.text).toContain("caller page");

        const admins = yield* groupOf(actors.admin, `Admins ${randomUUID().slice(0, 8)}`);
        yield* setAudience(app.id, { kind: "groups", groups: [admins] });
        const refused = yield* address("/me", { cookie });
        expect(refused.status, refused.text).toBe(403);
        for (const path of ["/", "/index.html", "/assets/page.js"]) {
          const outside = yield* address(path, { cookie, accept: "text/html" });
          expect(outside.status, `${path}: ${outside.text}`).toBe(403);
          expect(outside.text).not.toContain("caller");
          const signedOut = yield* address(path);
          expect([401, 302], `${path}: ${signedOut.status} ${signedOut.text}`).toContain(
            signedOut.status,
          );
          expect(signedOut.text).not.toContain("caller");
        }
        const caller = `tools[${JSON.stringify(app.slug)}].caller`;
        const asMember = yield* agent(actors.member, "member");
        const call = yield* asMember.raw("Call outside the audience", "call", {
          calls: { path: caller, input: {} },
        });
        expect(Schema.is(Called)(call.structuredContent)).toBe(false);
        expect(JSON.stringify(call.structuredContent)).not.toContain(member.id);
        const asAdmin = yield* agent(actors.admin, "admin");
        const admin = yield* userOf(actors.admin);
        const inside = yield* asAdmin.tool(
          "Call inside the audience",
          "call",
          { calls: { path: caller, input: {} } },
          Called,
        );
        expect(inside.execution.value.value).toMatchObject({
          user: { id: admin.id },
          role: "admin",
        });

        const navigation = yield* address("/me", {
          accept: "text/html",
          "sec-fetch-mode": "navigate",
        });
        expect(navigation.status, navigation.text).toBe(302);
        expect(String(navigation.headers.location)).toContain("/app-auth?request=");
        const crossSite = yield* address("/me", { cookie, origin: "http://elsewhere.example" });
        expect(crossSite.status, crossSite.text).toBe(403);
        const anonymous = yield* address("/me");
        expect(anonymous.status, anonymous.text).toBe(401);

        const ping = yield* address("/hooks/ping", {}, { method: "POST", body: "ping" });
        expect(ping.status, ping.text).toBe(200);
        expect(JSON.parse(ping.text)).toEqual({ received: true, caller: null });
        const forged = yield* address(
          "/hooks/ping",
          {
            cookie,
            "x-executor-identity": JSON.stringify({
              user: { id: member.id },
              organization: { id: actors.organization.id },
            }),
          },
          { method: "POST", body: "ping" },
        );
        expect(forged.status, forged.text).toBe(200);
        expect(JSON.parse(forged.text)).toEqual({ received: true, caller: null });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.selfHostAppsHostRestart.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, agent, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const evidence = yield* Evidence;
        const notes = yield* deploy(
          actors.owner,
          `Notes ${randomUUID().slice(0, 8)}`,
          yield* exampleFiles,
        );
        const files = yield* deploy(
          actors.owner,
          `Files ${randomUUID().slice(0, 8)}`,
          callerApp("files"),
        );
        yield* setAudience(notes.id, { kind: "everyone" });
        yield* setAudience(files.id, { kind: "everyone" });
        const port = new URL(target.metadata.origin).port;
        const hostOf = (slug: string) => `${slug}.${actors.organization.slug}.localhost:${port}`;
        const signedIn = (slug: string) =>
          Effect.gen(function* () {
            yield* openPrivateApp(`http://${hostOf(slug)}/me`);
            const cookies = yield* browser.use("Read the app session", (page) =>
              page.context().cookies(`http://${hostOf(slug)}`),
            );
            return cookies
              .filter((cookie) => cookie.name.endsWith("executor_app"))
              .map((cookie) => `${cookie.name}=${cookie.value}`)
              .join("; ");
          });
        yield* browser.login(actors.owner);
        const notesCookie = yield* signedIn(notes.slug);
        const filesCookie = yield* signedIn(files.slug);
        const read = (slug: string, cookie: string, path: string) =>
          appAddress(target.metadata.origin, hostOf(slug), path, { cookie }).pipe(
            Effect.flatMap((reply) =>
              reply.status === 200
                ? Effect.succeed(reply.text)
                : Effect.fail(new Error(`${path} answered ${reply.status}: ${reply.text}`)),
            ),
          );
        expect(JSON.parse(yield* read(files.slug, filesCookie, "/files/write"))).toEqual({
          written: true,
        });

        const { tool } = yield* agent(actors.owner, "owner");
        yield* tool(
          "Start a workflow that sleeps",
          "call",
          {
            calls: {
              path: `tools[${JSON.stringify(notes.slug)}].start_reminder`,
              input: { id: "r1", seconds: 10 },
            },
          },
          Called,
        );
        const reminder = read(notes.slug, notesCookie, "/reminder/r1").pipe(
          Effect.flatMap((text) =>
            Schema.decodeUnknownEffect(Schema.fromJsonString(Reminder))(text),
          ),
        );
        yield* reminder.pipe(
          Effect.flatMap((state) =>
            state.state === "suspended"
              ? Effect.void
              : Effect.fail(new Error(`The reminder is ${state.state}, not asleep yet`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 40 }),
        );
        yield* serverControl("restart");
        const finished = yield* reminder.pipe(
          Effect.flatMap((state) =>
            state.state === "complete"
              ? Effect.succeed(state)
              : Effect.fail(new Error(`The reminder is ${state.state}`)),
          ),
          Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
        );
        expect(finished.state).toBe("complete");
        const runs = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Runs))(
          yield* read(notes.slug, notesCookie, "/runs"),
        );
        yield* evidence.json("runs.json", runs);
        expect(runs.filter((run) => run.detail === "r1").map((run) => run.kind)).toEqual([
          "reminder-started",
          "reminder-finished",
        ]);
        expect(JSON.parse(yield* read(files.slug, filesCookie, "/files/read"))).toEqual({
          text: "hello file",
          listing: ["hello.txt"],
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.selfHostAppsHostEgress.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const target = yield* Target;
        const evidence = yield* Evidence;
        const helper = yield* redirector;
        yield* serverControl("stop");
        yield* serverControl("environment", 200, {
          EXECUTOR_URL_ALLOW_HTTP_ORIGINS: JSON.stringify([helper.origin]),
        });
        yield* serverControl("start");
        const { actors, deploy, agent, setAudience } = yield* selfHostAppsHostSetup;
        const fixture = yield* privateFixture;
        const app = yield* deploy(
          actors.owner,
          `Egress ${randomUUID().slice(0, 8)}`,
          egressProbeFiles({
            path: "package.json",
            content: JSON.stringify({
              name: "egress-probe",
              private: true,
              type: "module",
              dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
            }),
          }),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const { tool } = yield* agent(actors.owner, "owner");
        const probe = (url: string) =>
          tool(
            `Fetch ${url} from the app`,
            "call",
            { calls: { path: `tools[${JSON.stringify(app.slug)}].probe`, input: { url } } },
            Called,
          ).pipe(
            Effect.flatMap((called) =>
              Schema.decodeUnknownEffect(ProbeResult)(called.execution.value.value),
            ),
          );
        const executor = new URL(target.metadata.origin).origin;
        const listeners = yield* listeningOrigins(`${target.directory}/${serverProcessFile}`);
        yield* evidence.json("listeners.json", listeners);
        expect(
          listeners.map((listener) => new URL(listener.origin).port),
          "the server's listening ports were read, Executor's own among them",
        ).toContain(new URL(executor).port);
        const control = listeners
          .filter((listener) => new URL(listener.origin).port !== new URL(executor).port)
          .map((listener) => listener.origin);
        const places = { executor, allowedOrigin: helper.origin, control };
        const seen = yield* expectEgressClosed(probe, places);
        const own = [
          `http://127.0.0.1:${fixture.port}/secret`,
          `http://${fixture.privateAddress}:${fixture.port}/secret`,
        ];
        const ownSeen = yield* Effect.forEach(own, (url) =>
          Effect.map(probe(url), (result) => ({ url, result })),
        );
        yield* evidence.json("egress-closed.json", { places, seen, ownSeen });
        for (const { url, result } of ownSeen)
          expect(result.outcome, `${url}: ${JSON.stringify(result)}`).toBe("refused");
        expect(yield* fixture.requests, "the private fixture was never reached").toBe(0);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(scenarios.selfHostAppsHostApprovals.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, agent, setAudience } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Approvals ${randomUUID().slice(0, 8)}`,
          callerApp("approvals"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const { raw, tool } = yield* agent(actors.member, "member");
        const note = `tools[${JSON.stringify(app.slug)}].note`;
        const viaCall = yield* tool(
          "Approve a call",
          "call",
          { calls: { path: note, input: { text: "call" } } },
          Called,
        );
        expect(viaCall.execution.value.value).toBe("noted call");
        yield* raw("Approve a batch", "call", {
          calls: [
            { path: note, input: { text: "batcha" } },
            { path: note, input: { text: "batchb" } },
          ],
        });
        const viaExecute = yield* tool(
          "Approve inside execute",
          "execute",
          { code: `return await ${note}({ text: "execute" })` },
          Executed,
        );
        expect(viaExecute.execution.value).toBe("noted execute");
        const written = yield* tool(
          "Read the notes",
          "call",
          { calls: { path: `tools[${JSON.stringify(app.slug)}].notes`, input: {} } },
          Called,
        );
        expect(written.execution.value.value).toEqual(["batcha", "batchb", "call", "execute"]);
        const LoggedCalls = Schema.Struct({
          items: Schema.Array(
            Schema.Struct({ tool: Schema.NullOr(Schema.String), status: Schema.String }),
          ),
        });
        const logged = yield* api
          .request(actors.owner, "GET", `${prefix}/tool-calls?app=${app.id}&range=24h`)
          .pipe(
            Effect.flatMap((response) => body(LoggedCalls, response)),
            Effect.repeat({
              until: ({ items }) =>
                items.filter((item) => item.tool === "note" && item.status === "succeeded")
                  .length >= 4,
              schedule: Schedule.spaced("200 millis"),
            }),
            Effect.timeout("15 seconds"),
          );
        yield* evidence.json("tool-calls.json", logged);
        expect(
          logged.items.filter((item) => item.tool === "note" && item.status === "succeeded").length,
        ).toBe(4);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostQuestionRestart.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, agent } = yield* selfHostAppsHostSetup;
        const app = yield* deploy(
          actors.owner,
          `Notes ${randomUUID().slice(0, 8)}`,
          yield* exampleFiles,
        );
        const path = `tools[${JSON.stringify(app.slug)}]`;
        const before = yield* agent(actors.owner, "before");
        yield* before.tool(
          "Add a note",
          "call",
          { calls: { path: `${path}.add_note`, input: { text: "to be cleared" } } },
          Called,
        );
        const Asked = Schema.Struct({
          status: Schema.Literal("input-required"),
          requestId: Schema.String,
        });
        const asked = yield* before.tool(
          "Call a tool that asks",
          "call",
          { calls: { path: `${path}.clear_notes`, input: {} } },
          Asked,
        );
        yield* serverControl("restart");
        const after = yield* agent(actors.owner, "after", undefined, before.key);
        const answered = yield* after.tool(
          "Answer yes after the restart",
          "resume",
          {
            requestId: asked.requestId,
            response: { action: "accept", content: { confirm: true } },
          },
          Schema.Struct({
            status: Schema.Literal("completed"),
            execution: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
          }),
        );
        expect(answered.execution.value).toMatchObject({ ok: true, value: "Deleted 1 notes" });
        const listed = yield* after.tool(
          "List the notes after the answer",
          "call",
          { calls: { path: `${path}.list_notes`, input: {} } },
          Called,
        );
        expect(listed.execution.value.value).toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostUnlistedTool.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, agent } = yield* selfHostAppsHostSetup;
        const example = yield* exampleFiles;
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const app = yield* deploy(actors.owner, `Changing ${randomUUID().slice(0, 8)}`, [
          manifest,
          {
            path: "migrations/0001_flags.sql",
            content: "CREATE TABLE flags (name TEXT PRIMARY KEY)",
          },
          { path: "index.ts", content: changingTools },
        ]);
        const { tool } = yield* agent(actors.owner, "owner");
        const path = (name: string) => `tools[${JSON.stringify(app.slug)}].${name}`;
        const found = yield* tool(
          "List the tools at deploy",
          "search",
          { namespace: app.slug, query: "" },
          Searched,
        );
        expect(found.items.map((item) => item.path)).toEqual([path("enable_extra")]);
        const enabled = yield* tool(
          "Turn on the extra tool",
          "call",
          { calls: { path: path("enable_extra"), input: {} } },
          Called,
        );
        expect(enabled.execution.value.value).toBe("enabled");
        const before = yield* tool(
          "Call the new tool before the listing knows it",
          "call",
          { calls: { path: path("extra"), input: {} } },
          Called,
        );
        expect(before.execution.value.value).toBe("extra answered");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostAccounts.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const {
          api,
          actors,
          deploy,
          redeploy,
          userOf,
          agent,
          setAudience,
          groupOf,
          startConnection,
          submitKey,
          linkKey,
        } = yield* selfHostAppsHostSetup;
        const a = actors.member,
          b = actors.admin,
          m = actors.owner;
        const bUser = yield* userOf(b);
        const aUser = yield* userOf(a);
        yield* asPlainMember(b);

        const app = yield* deploy(
          m,
          `Member accounts ${randomUUID().slice(0, 8)}`,
          accountsApp("user"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const pages = `/dashboard/api/apps-host/apps/${app.id}/accounts`;
        const start = (actor: Session, appId: string, name: string) =>
          api.request(
            actor,
            "POST",
            `/dashboard/api/apps-host/apps/${appId}/accounts/${name}/connections`,
          );
        const started = startConnection;
        const submit = submitKey;
        const linked = linkKey;
        const view = (actor: Session) =>
          Effect.gen(function* () {
            const response = yield* api.request(actor, "GET", pages);
            expect(response.status, JSON.stringify(response.body)).toBe(200);
            const accounts = (yield* body(AccountsView, response)).accounts;
            const of = (name: string) => {
              const found = accounts.find((entry) => entry.name === name);
              if (found === undefined) throw new Error(`No declared account ${name}`);
              return found;
            };
            return of;
          });
        const keyLinks = (actor: Session) =>
          Effect.map(view(actor), (of) =>
            of("key")
              .links.filter((link) => link.state === "linked")
              .map(
                (link) =>
                  `${link.owner.kind === "user" ? link.owner.userId : "app"}:${link.account}`,
              )
              .sort(),
          );

        const forA = yield* started(a, app.id, "key");
        expect(forA.url).toContain(`/connections/${forA.connection}`);
        for (const [who, actor] of [
          ["B", b],
          ["M", m],
        ] as const) {
          const refused = yield* submit(actor, forA.connection, `${who}-completes-a`);
          expect(refused.status, `${who}: ${JSON.stringify(refused.body)}`).toBe(403);
        }
        expect(yield* keyLinks(m)).toEqual([]);
        const aFirst = yield* linked(a, app.id, "key", "a-first-key");
        const aSecond = yield* linked(a, app.id, "key", "a-second-key");
        const bKey = yield* linked(b, app.id, "key", "b-key");
        const mKey = yield* linked(m, app.id, "key", "m-key");

        const teamByA = yield* start(a, app.id, "shared");
        expect(teamByA.status, JSON.stringify(teamByA.body)).toBe(403);
        const team = yield* linked(m, app.id, "shared", "team-token");

        for (const [label, actor, account] of [
          ["A links B's account", a, bKey],
          ["A links M's team account", a, team],
          ["B links A's account", b, aFirst],
          ["A links an unknown account", a, `acc_${randomUUID()}`],
          ["A links a malformed account id", a, `acct_${randomUUID()}`],
        ] as const) {
          const refused = yield* api.request(actor, "PUT", `${pages}/key/link`, { account });
          expect(refused.status, `${label}: ${JSON.stringify(refused.body)}`).toBe(403);
        }
        const shareByA = yield* api.request(a, "PUT", `${pages}/shared/link`, { account: aFirst });
        expect(shareByA.status, JSON.stringify(shareByA.body)).toBe(403);

        const changing = yield* deploy(
          m,
          `Changing accounts ${randomUUID().slice(0, 8)}`,
          accountsApp("user"),
        );
        yield* setAudience(changing.id, { kind: "everyone" });
        const stale = yield* started(a, changing.id, "key");
        yield* redeploy(m, changing.id, accountsApp("app"));
        const changed = yield* submit(a, stale.connection, "a-stale-key");
        expect(changed.status, JSON.stringify(changed.body)).not.toBe(200);
        const changedView = yield* api.request(
          m,
          "GET",
          `/dashboard/api/apps-host/apps/${changing.id}/accounts`,
        );
        expect(changedView.status, JSON.stringify(changedView.body)).toBe(200);
        expect(JSON.stringify(changedView.body)).not.toContain(aUser.id);

        const other = yield* deploy(
          m,
          `Other accounts ${randomUUID().slice(0, 8)}`,
          accountsApp("user"),
        );
        yield* setAudience(other.id, { kind: "everyone" });
        const forOther = yield* started(a, other.id, "key");
        const onlyB = yield* groupOf(b, `Only B ${randomUUID().slice(0, 8)}`);
        yield* setAudience(other.id, { kind: "groups", groups: [onlyB] });
        const afterLosingUse = yield* submit(a, forOther.connection, "a-other-key");
        expect(afterLosingUse.status, JSON.stringify(afterLosingUse.body)).toBe(403);
        const otherView = yield* api.request(
          m,
          "GET",
          `/dashboard/api/apps-host/apps/${other.id}/accounts`,
        );
        expect(otherView.status, JSON.stringify(otherView.body)).toBe(200);
        expect(JSON.stringify(otherView.body)).not.toContain(aUser.id);

        expect(yield* keyLinks(a)).toEqual([`${aUser.id}:${aSecond}`]);
        expect(yield* keyLinks(m)).toEqual(
          [
            `${aUser.id}:${aSecond}`,
            `${bUser.id}:${bKey}`,
            `${(yield* userOf(m)).id}:${mKey}`,
          ].sort(),
        );
        const aView = yield* view(a);
        expect(aView("shared").links.map((link) => link.account)).toEqual([team]);
        expect(aView("key").choices.map((choice) => choice.account)).toEqual([aFirst]);

        const asA = yield* agent(a, "a");
        const tool = `tools[${JSON.stringify(app.slug)}]`;
        expect(
          (yield* asA.tool(
            "A's own key",
            "call",
            { calls: { path: `${tool}.mine`, input: {} } },
            Called,
          )).execution.value.value,
        ).toMatchObject({ ok: true, fingerprint: fingerprintOf("a-second-key") });
        expect(
          (yield* asA.tool(
            "B's key in A's request",
            "call",
            { calls: { path: `${tool}.of`, input: { userId: bUser.id } } },
            Called,
          )).execution.value.value,
        ).toMatchObject({ ok: true, fingerprint: fingerprintOf("b-key") });
        const usesPath = `/dashboard/api/apps-host/accounts/${bKey}/uses`;
        const seenByB = yield* api.request(b, "GET", usesPath);
        expect(seenByB.status, JSON.stringify(seenByB.body)).toBe(200);
        expect((yield* body(Uses, seenByB)).uses).toContainEqual({
          app: app.id,
          claimedCaller: aUser.id,
        });
        const seenByA = yield* api.request(a, "GET", usesPath);
        expect(seenByA.status, JSON.stringify(seenByA.body)).toBe(403);

        const aUnlinksB = yield* api.request(a, "DELETE", `${pages}/key/link?userId=${bUser.id}`);
        expect(aUnlinksB.status, JSON.stringify(aUnlinksB.body)).toBe(403);
        expect(yield* keyLinks(m)).toContain(`${bUser.id}:${bKey}`);
        const mUnlinksB = yield* api.request(m, "DELETE", `${pages}/key/link?userId=${bUser.id}`);
        expect(mUnlinksB.status, JSON.stringify(mUnlinksB.body)).toBe(200);
        const aUnlinksOwn = yield* api.request(a, "DELETE", `${pages}/key/link`);
        expect(aUnlinksOwn.status, JSON.stringify(aUnlinksOwn.body)).toBe(200);
        const gone = Effect.flatMap(keyLinks(m), (links) =>
          links.some((link) => link.startsWith(`${bUser.id}:`) || link.startsWith(`${aUser.id}:`))
            ? Effect.fail("still linked" as const)
            : Effect.succeed(links),
        ).pipe(Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }));
        expect(yield* gone).toEqual([`${(yield* userOf(m)).id}:${mKey}`]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsMcpConnectionOwnAccounts.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, linkKey } = yield* selfHostAppsHostSetup;
        const app = yield* deploy(
          actors.owner,
          `Own accounts ${randomUUID().slice(0, 8)}`,
          accountsApp("user"),
        );
        const account = yield* linkKey(actors.owner, app.id, "key", `own-key-${randomUUID()}`);
        const asApp = yield* api.request(actors.owner, "POST", `${prefix}/mcp-connections`, {
          id: randomUUID(),
          name: `As the app ${randomUUID().slice(0, 6)}`,
          apps: [{ app: app.id, runsAs: [{ kind: "app" }], tools: { kind: "all" } }],
        });
        expect(asApp.status, JSON.stringify(asApp.body)).toBe(200);
        const asAccount = yield* api.request(actors.owner, "POST", `${prefix}/mcp-connections`, {
          id: randomUUID(),
          name: `As an account ${randomUUID().slice(0, 6)}`,
          apps: [
            { app: app.id, runsAs: [{ kind: "account", id: account }], tools: { kind: "all" } },
          ],
        });
        expect(asAccount.status, JSON.stringify(asAccount.body)).toBe(200);
        expect(JSON.stringify(asAccount.body)).not.toContain("NewFormatAppAccounts");
        for (const path of [
          `${prefix}/apps/${app.id}/accounts/user/key`,
          `${prefix}/apps/${app.id}/accounts/app/shared`,
        ]) {
          const answer = yield* api.request(actors.owner, "GET", path);
          expect(answer.status, `${path}: ${JSON.stringify(answer.body)}`).toBe(200);
          expect(JSON.stringify(answer.body)).not.toContain("NewFormatAppAccounts");
        }
        const inventory = yield* body(
          Schema.Struct({
            links: Schema.Array(Schema.Struct({ app: Schema.String, account: Schema.String })),
          }),
          yield* api.request(actors.owner, "GET", `${prefix}/inventory`),
        );
        expect(
          inventory.links.filter((link) => link.app === app.id),
          "no row is written to today's link tables for a new-format app",
        ).toEqual([]);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsConnectPageCheck.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, startConnection } = yield* selfHostAppsHostSetup;
        const app = yield* deploy(
          actors.owner,
          `Checked accounts ${randomUUID().slice(0, 8)}`,
          checkedApp,
        );
        const Answer = Schema.Struct({ checkable: Schema.Boolean });
        const checkableFor = (name: string) =>
          Effect.gen(function* () {
            const { connection } = yield* startConnection(actors.owner, app.id, name);
            const answer = yield* api.request(
              actors.owner,
              "GET",
              `${prefix}/connections/${connection}`,
            );
            expect(answer.status, JSON.stringify(answer.body)).toBe(200);
            return (yield* body(Answer, answer)).checkable;
          });
        expect(
          yield* checkableFor("checked"),
          "the connect page offers a check for a provider that declares how Executor reads who an account is",
        ).toBe(true);
        expect(yield* checkableFor("unchecked")).toBe(false);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsOAuthDirectoryDeclared.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy } = yield* selfHostAppsHostSetup;
        yield* deploy(
          actors.owner,
          `Declared Gmail ${randomUUID().slice(0, 8)}`,
          gmailDeclaringApp,
        );
        const Directory = Schema.Struct({
          services: Schema.Array(
            Schema.Struct({ providers: Schema.Array(Schema.Struct({ name: Schema.String })) }),
          ),
          unresolved: Schema.Array(Schema.Struct({ name: Schema.String })),
        });
        const listed = yield* api.request(actors.owner, "GET", `${prefix}/oauth-clients`);
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        const directory = yield* body(Directory, listed);
        const names = [
          ...directory.services.flatMap((service) => service.providers.map((entry) => entry.name)),
          ...directory.unresolved.map((entry) => entry.name),
        ];
        expect(
          names,
          "the admin's OAuth-client directory lists a provider only a new-format app declares",
        ).toContain("Gmail");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsDeclaredAccountsShown.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, setAudience, linkKey } = yield* selfHostAppsHostSetup;
        const browser = yield* Browser;
        const app = yield* deploy(
          actors.owner,
          `Declared shown ${randomUUID().slice(0, 8)}`,
          accountsApp("user"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const slug = actors.organization.slug;
        yield* browser.login(actors.owner);
        yield* browser.use("The owner opens the apps", (page) => page.goto(`/org/${slug}/apps`));
        yield* browser.use("The app card names the accounts the app declares", (page) =>
          page
            .getByRole("link", { name: `Open ${app.name}`, exact: true })
            .getByText("Uses Member key service, Team key service")
            .waitFor(),
        );
        yield* browser.use("The owner opens the app", (page) =>
          page.goto(`/org/${slug}/apps/${app.id}`),
        );
        const declared = (page: import("playwright").Page) =>
          page.getByRole("list", { name: "Declared accounts" });
        yield* browser.use("The overview names its declared accounts", (page) =>
          declared(page).getByText("key", { exact: true }).waitFor(),
        );
        yield* browser.use("A member's own account is missing until they link it", (page) =>
          declared(page).getByText("Missing for you").waitFor(),
        );
        yield* browser.use("The tools are not held back behind accounts", (page) =>
          page
            .getByRole("region", { name: "App tools preview" })
            .getByText("mine")
            .first()
            .waitFor(),
        );
        yield* linkKey(actors.owner, app.id, "key", `shown-key-${randomUUID()}`);
        yield* browser.use("After linking, the overview says it is linked", (page) =>
          page
            .reload()
            .then(() => declared(page).getByText("Linked", { exact: true }).first().waitFor()),
        );
        yield* browser.checkpoint("self-host new-format app overview naming its declared accounts");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostAccountPages.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, setAudience, linkKey } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const a = actors.member,
          b = actors.admin,
          m = actors.owner;
        yield* asPlainMember(b);
        const firstDeploy = yield* api.request(m, "POST", `${prefix}/apps/deploy`, {
          name: `Account pages ${randomUUID().slice(0, 8)}`,
          files: accountsApp("user"),
        });
        expect(firstDeploy.status, JSON.stringify(firstDeploy.body)).toBe(200);
        const app = yield* body(Deployed, firstDeploy);
        yield* Effect.addFinalizer(() =>
          api.request(m, "DELETE", `${prefix}/apps/${app.id}`).pipe(Effect.ignore),
        );
        expect(firstDeploy.body, "the deploy names the app's settings").toMatchObject({
          settings: [
            { name: "TIME_ZONE", secret: false, set: true },
            { name: "API_SECRET", secret: true, set: false },
          ],
        });
        yield* setAudience(app.id, { kind: "everyone" });
        const base = `/dashboard/api/apps-host/apps/${app.id}`;
        const bKey = yield* linkKey(b, app.id, "key", "b-pages-key");

        const secret = `secret-${randomUUID()}`;
        const settingsRefusals = [
          ["read settings", "GET", `${base}/settings`, undefined],
          ["write a secret", "PUT", `${base}/settings/API_SECRET`, { value: "a-wrote-this" }],
          ["write a text", "PUT", `${base}/settings/TIME_ZONE`, { value: "Mars/Base" }],
          ["check a setting", "POST", `${base}/settings/TIME_ZONE/check`, {}],
        ] as const;
        for (const [label, method, path, payload] of settingsRefusals) {
          const refused = yield* api.request(a, method, path, payload);
          expect(refused.status, `A: ${label}: ${JSON.stringify(refused.body)}`).toBe(403);
          expect(JSON.stringify(refused.body)).not.toContain(secret);
        }
        const saved = yield* api.request(m, "PUT", `${base}/settings/API_SECRET`, {
          value: secret,
        });
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const listedSettings = yield* api.request(m, "GET", `${base}/settings`);
        expect(listedSettings.status, JSON.stringify(listedSettings.body)).toBe(200);
        expect(JSON.stringify(listedSettings.body)).not.toContain(secret);
        expect(JSON.stringify(listedSettings.body)).not.toContain("a-wrote-this");
        expect(JSON.stringify(listedSettings.body)).not.toContain("Mars/Base");
        expect(listedSettings.body).toMatchObject({
          settings: expect.arrayContaining([
            expect.objectContaining({ name: "API_SECRET", set: true, value: null }),
          ]),
        });
        const redeployed = yield* api.request(m, "POST", `${prefix}/apps/${app.id}/deploy`, {
          files: accountsApp("user"),
        });
        expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
        expect(JSON.stringify(redeployed.body)).not.toContain(secret);
        expect(redeployed.body, "a redeploy names the saved secret as set").toMatchObject({
          settings: [
            { name: "TIME_ZONE", secret: false, set: true },
            { name: "API_SECRET", secret: true, set: true },
          ],
        });
        const checked = yield* api.request(m, "POST", `${base}/settings/TIME_ZONE/check`, {});
        expect(checked.status, JSON.stringify(checked.body)).toBe(200);
        expect(JSON.stringify(checked.body)).not.toContain(secret);

        const healthByA = yield* api.request(a, "POST", `${base}/accounts/key/check`, {
          account: bKey,
        });
        expect(healthByA.status, JSON.stringify(healthByA.body)).toBe(403);
        for (const [who, actor] of [
          ["B", b],
          ["M", m],
        ] as const) {
          const health = yield* api.request(actor, "POST", `${base}/accounts/key/check`, {
            account: bKey,
          });
          expect(health.status, `${who}: ${JSON.stringify(health.body)}`).toBe(200);
        }

        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const link = `http://${host}/_executor/accounts/link?name=key&return=%2Fafter`;
        yield* browser.login(a);
        const opened = yield* browser.use(
          "Signed out of the app, the link page sends the member to sign in, then opens the connection",
          (page) =>
            Promise.all([
              page.waitForResponse(
                (response) => {
                  const url = new URL(response.url());
                  return (
                    url.host === host &&
                    url.pathname === "/_executor/accounts/link" &&
                    response.status() === 303
                  );
                },
                { timeout: 60_000 },
              ),
              page.goto(link),
            ]).then(([response]) => ({
              location: response.headers()["location"] ?? "",
              redirects: (() => {
                const hops: Array<string> = [];
                let request = response.request().redirectedFrom();
                while (request !== null) {
                  hops.unshift(new URL(request.url()).pathname);
                  request = request.redirectedFrom();
                }
                return hops;
              })(),
            })),
        );
        const location = new URL(opened.location, target.metadata.origin);
        expect(location.origin).toBe(target.metadata.origin);
        expect(location.pathname).toMatch(/^\/org\/[^/]+\/connections\/[^/]+$/u);
        expect(opened.redirects).toContain("/app-auth");
        const connection = decodeURIComponent(location.pathname.split("/").at(-1) ?? "");
        const shown = yield* api.request(a, "GET", `${prefix}/connections/${connection}`);
        expect(shown.status, JSON.stringify(shown.body)).toBe(200);
        expect(shown.body).toMatchObject({ target: { app: app.id, requirement: "key" } });

        const cookies = yield* browser.use("Read the member's app session", (page) =>
          page.context().cookies(`http://${host}`),
        );
        const cookie = cookies
          .filter((entry) => entry.name.endsWith("executor_app"))
          .map((entry) => `${entry.name}=${entry.value}`)
          .join("; ");
        expect(cookie).not.toBe("");
        const offOrigin = yield* appAddress(
          target.metadata.origin,
          host,
          `/_executor/accounts/link?name=key&return=${encodeURIComponent("https://elsewhere.example/")}`,
          { cookie, accept: "text/html", "sec-fetch-mode": "navigate", "sec-fetch-site": "none" },
        );
        expect(offOrigin.status, offOrigin.text).toBe(400);
        expect(offOrigin.text).toContain("return address");
        expect(offOrigin.headers.location).toBeUndefined();
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostMemberDeparture.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, userOf, agent, setAudience, linkKey } =
          yield* selfHostAppsHostSetup;
        const leaver = yield* userOf(actors.member);
        const stayer = yield* userOf(actors.owner);
        const apps = [
          yield* deploy(actors.owner, `Departure one ${randomUUID().slice(0, 8)}`, departureApp),
          yield* deploy(actors.owner, `Departure two ${randomUUID().slice(0, 8)}`, departureApp),
        ];
        for (const app of apps) {
          yield* setAudience(app.id, { kind: "everyone" });
          yield* linkKey(actors.member, app.id, "key", `leaver-${app.slug}`);
          yield* linkKey(actors.owner, app.id, "key", `stayer-${app.slug}`);
        }
        const asOwner = yield* agent(actors.owner, "owner");
        const events = (app: { readonly slug: string }, step: string) =>
          Effect.map(
            asOwner.tool(
              step,
              "call",
              { calls: { path: `tools[${JSON.stringify(app.slug)}].events`, input: {} } },
              DepartureEvents,
            ),
            (called) => called.execution.value.value,
          );
        const until = <A>(read: Effect.Effect<A, unknown>, ready: (value: A) => boolean) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 45 }),
          );
        const both = [leaver.id, stayer.id].sort().join(",");
        for (const app of apps)
          yield* until(events(app, `Runs see both members in ${app.slug}`), (rows) =>
            rows.some((row) => row.kind === "run" && row.who === both),
          );

        const seat = yield* freeSeat;
        yield* Effect.addFinalizer(() => seat.rejoin.pipe(Effect.orDie));
        const removedAt = Date.now();

        for (const app of apps) {
          const after = yield* until(
            events(app, `The leaver's unlink hook ran and a later run skips them in ${app.slug}`),
            (rows) =>
              rows.some((row) => row.kind === "unlink" && row.who === leaver.id) &&
              rows.some((row) => row.kind === "run" && row.at > removedAt + 1000),
          );
          const later = after.filter((row) => row.kind === "run" && row.at > removedAt + 1000);
          expect(later.length).toBeGreaterThan(0);
          for (const run of later) expect(run.who).toBe(stayer.id);
          expect(after.filter((row) => row.kind === "unlink").map((row) => row.who)).toEqual([
            leaver.id,
          ]);
          const view = yield* until(
            api.request(actors.owner, "GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
            (response) =>
              response.status === 200 && !JSON.stringify(response.body).includes(leaver.id),
          );
          expect(view.status, JSON.stringify(view.body)).toBe(200);
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsMemberDepartureRetried.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, userOf, agent, setAudience, linkKey } =
          yield* selfHostAppsHostSetup;
        const leaver = yield* userOf(actors.member);
        const stayer = yield* userOf(actors.owner);
        const app = yield* deploy(
          actors.owner,
          `Departure retried ${randomUUID().slice(0, 8)}`,
          departureApp,
        );
        yield* setAudience(app.id, { kind: "everyone" });
        yield* linkKey(actors.member, app.id, "key", `leaver-${app.slug}`);
        yield* linkKey(actors.owner, app.id, "key", `stayer-${app.slug}`);
        const asOwner = yield* agent(actors.owner, "owner");
        const events = (step: string) =>
          Effect.map(
            asOwner.tool(
              step,
              "call",
              { calls: { path: `tools[${JSON.stringify(app.slug)}].events`, input: {} } },
              DepartureEvents,
            ),
            (called) => called.execution.value.value,
          );
        const until = <A>(read: Effect.Effect<A, unknown>, ready: (value: A) => boolean) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 45 }),
          );

        const seat = yield* freeSeat;
        yield* Effect.addFinalizer(() => seat.rejoin.pipe(Effect.orDie));

        const after = yield* until(
          events("The leaver's unlink hook ran after the first try at ending their links failed"),
          (rows) => rows.some((row) => row.kind === "unlink" && row.who === leaver.id),
        );
        expect(
          after.filter((row) => row.kind === "unlink").map((row) => row.who),
          "only the leaver is unlinked; the stayer keeps their link",
        ).toEqual([leaver.id]);
        expect(stayer.id).not.toBe(leaver.id);
        const target = yield* Target;
        const fs = yield* FileSystem.FileSystem;
        expect(
          (yield* fs.readFileString(`${target.directory}/server.log`)).includes(
            "Ending a departed member's links to new-format apps failed; trying again",
          ),
          "the first try at ending the leaver's links failed, so the hook ran on a retry",
        ).toBe(true);
        const view = yield* until(
          api.request(actors.owner, "GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
          (response) =>
            response.status === 200 && !JSON.stringify(response.body).includes(leaver.id),
        );
        expect(view.status, JSON.stringify(view.body)).toBe(200);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.selfHostAppsDepartureAnswerUnchanged.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, setAudience, linkKey, userOf } =
            yield* selfHostAppsHostSetup;
          const evidence = yield* Evidence;
          const organizationId = actors.organization.id;
          const app = yield* deploy(
            actors.owner,
            `Departure answer ${randomUUID().slice(0, 8)}`,
            departureApp,
          );
          yield* setAudience(app.id, { kind: "everyone" });
          const email = (yield* userOf(actors.member)).email;
          const rejoin = Effect.gen(function* () {
            const invited = yield* api.request(
              actors.owner,
              "POST",
              "/api/auth/organization/invite-member",
              { organizationId, email, role: "member" },
            );
            expect(invited.status, JSON.stringify(invited.body)).toBe(200);
            const accepted = yield* api.request(
              actors.member,
              "POST",
              "/api/auth/organization/accept-invitation",
              { invitationId: (invited.body as { readonly id: string }).id },
            );
            expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
          });
          const masked = (value: unknown): unknown =>
            Array.isArray(value)
              ? value.map(masked)
              : value !== null && typeof value === "object"
                ? Object.fromEntries(
                    Object.entries(value).map(([key, inner]) => [
                      key,
                      /^(id|memberId|userId|createdAt|updatedAt|expiresAt)$/u.test(key)
                        ? typeof inner
                        : masked(inner),
                    ]),
                  )
                : value;
          const departures = (label: string) =>
            Effect.gen(function* () {
              yield* linkKey(actors.member, app.id, "key", `${label}-removed-${app.slug}`);
              const removed = yield* api.request(
                actors.owner,
                "POST",
                "/api/auth/organization/remove-member",
                { organizationId, memberIdOrEmail: email },
              );
              yield* rejoin;
              yield* linkKey(actors.member, app.id, "key", `${label}-left-${app.slug}`);
              const left = yield* api.request(
                actors.member,
                "POST",
                "/api/auth/organization/leave",
                { organizationId },
              );
              if (left.status === 200) yield* rejoin;
              return {
                removed: { status: removed.status, body: masked(removed.body) },
                left: { status: left.status, body: masked(left.body) },
              };
            });
          const working = yield* departures("working");
          yield* serverControl("stop");
          yield* serverControl("environment", 200, {
            EXECUTOR_TEST_APPS_HOST_FAIL_MEMBER_DEPARTURES: "99",
          });
          yield* serverControl("start");
          const failing = yield* departures("failing");
          yield* evidence.json("departure-answers.json", { working, failing });
          expect(working.removed.status, JSON.stringify(working.removed.body)).toBe(200);
          for (const key of ["removed", "left"] as const)
            expect(
              JSON.stringify(failing[key]),
              `${key}: with ending the member's app-host links failing, the answer is byte for byte the one it gives with them ending, ids and times aside`,
            ).toBe(JSON.stringify(working[key]));
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    240_000,
  );

  it.effect(scenarios.selfHostAppsDepartedLinkUnused.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, userOf, agent, setAudience, linkKey } =
          yield* selfHostAppsHostSetup;
        const leaver = yield* userOf(actors.member);
        const stayer = yield* userOf(actors.owner);
        const app = yield* deploy(
          actors.owner,
          `Departed unused ${randomUUID().slice(0, 8)}`,
          departureApp,
        );
        yield* setAudience(app.id, { kind: "everyone" });
        yield* linkKey(actors.member, app.id, "key", `leaver-${app.slug}`);
        yield* linkKey(actors.owner, app.id, "key", `stayer-${app.slug}`);
        const asOwner = yield* agent(actors.owner, "owner");
        const call = <A>(step: string, tool: string, input: unknown, schema: Schema.Codec<A>) =>
          Effect.map(
            asOwner.tool(
              step,
              "call",
              { calls: { path: `tools[${JSON.stringify(app.slug)}].${tool}`, input } },
              Schema.Struct({
                execution: Schema.Struct({ value: Schema.Struct({ value: schema }) }),
              }),
            ),
            (called) => called.execution.value.value,
          );
        const Rows = Schema.Array(
          Schema.Struct({ kind: Schema.String, who: Schema.String, at: Schema.Number }),
        );
        const Used = Schema.Struct({
          ok: Schema.Boolean,
          error: Schema.optionalKey(Schema.String),
        });
        const until = <A>(read: Effect.Effect<A, unknown>, ready: (value: A) => boolean) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 100 }),
          );
        const both = [leaver.id, stayer.id].sort().join(",");
        yield* until(call("Runs see both members", "events", {}, Rows), (rows) =>
          rows.some((row) => row.kind === "run" && row.who === both),
        );
        expect(
          yield* call(
            "The app reads the leaver's account while they are a member",
            "of",
            { userId: leaver.id },
            Used,
          ),
        ).toEqual({ ok: true });

        const seat = yield* freeSeat;
        yield* Effect.addFinalizer(() => seat.rejoin.pipe(Effect.orDie));
        const removedAt = Date.now();

        const refused = yield* call(
          "The app asks for the leaver's account after they left",
          "of",
          { userId: leaver.id },
          Used,
        );
        expect(refused.ok, "a departed member's account is not given to the app").toBe(false);
        const ended = yield* until(
          call("The sweep ends the leaver's link, and their unlink hook runs", "events", {}, Rows),
          (rows) => rows.some((row) => row.kind === "unlink" && row.who === leaver.id),
        );
        const unlinkedAt = Math.min(
          ...ended
            .filter((row) => row.kind === "unlink" && row.who === leaver.id)
            .map((row) => row.at),
        );
        const between = ended.filter(
          (row) => row.kind === "run" && row.at > removedAt + 1000 && row.at < unlinkedAt,
        );
        expect(
          between.length,
          "a scheduled run happened while the leaver's link still stood, before the sweep ended it",
        ).toBeGreaterThan(0);
        for (const run of between)
          expect(run.who, "a run with nobody present skips a departed member").toBe(stayer.id);
        const target = yield* Target;
        const fs = yield* FileSystem.FileSystem;
        expect(
          (yield* fs.readFileString(`${target.directory}/server.log`)).includes(
            "A departed member's links to new-format apps were not ended",
          ),
          "every try at ending the leaver's links failed, so only the sweep ended them",
        ).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostWakes.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, redeploy, agent } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const files = yield* exampleFiles;
        const app = yield* deploy(actors.owner, `Wakes ${randomUUID().slice(0, 8)}`, files);
        const { tool } = yield* agent(actors.owner, "owner");
        const runs = (step: string, query: string) =>
          api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/runs?${query}`).pipe(
            Effect.flatMap((response) => body(WakeRuns, response)),
            Effect.tap((page) =>
              evidence.json(`${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`, page),
            ),
            Effect.map((page) => page.runs),
          );
        const until = <A>(
          read: Effect.Effect<A, unknown>,
          ready: (value: A) => boolean,
          seconds: number,
        ) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: seconds / 2 }),
          );
        const remind = (id: string, seconds: number) =>
          tool(
            `Start reminder ${id}`,
            "call",
            {
              calls: {
                path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
                input: { id, seconds },
              },
            },
            Called,
          );
        const reminder = (id: string) => (rows: ReadonlyArray<typeof WakeRun.Type>) =>
          rows.find((row) => (row.payload as { id?: string } | null)?.id === id);

        yield* remind("still", 10);
        const still = yield* until(
          runs("Reminder with no redeploy", "kind=workflow&name=Reminder"),
          (rows) => reminder("still")(rows)?.status === "completed",
          90,
        );
        expect(reminder("still")(still)?.status).toBe("completed");

        yield* remind("redeployed", 15);
        yield* until(
          runs("Reminder asleep before the redeploys", "kind=workflow&name=Reminder"),
          (rows) => reminder("redeployed")(rows)?.status === "sleeping",
          30,
        );
        const redeployedAt = new Date().toISOString();
        for (const n of [1, 2])
          yield* redeploy(actors.owner, app.id, [
            ...files,
            { path: "redeploy.txt", content: `redeploy ${n}` },
          ]);
        const woke = yield* until(
          runs("Reminder after two redeploys", "kind=workflow&name=Reminder"),
          (rows) => reminder("redeployed")(rows)?.status === "completed",
          90,
        );
        expect(reminder("redeployed")(woke)?.status).toBe("completed");

        const ticks = yield* until(
          runs("Scheduled runs after the redeploys", "kind=scheduled&name=tick"),
          (rows) => rows.some((row) => row.startedAt > redeployedAt && row.status === "completed"),
          60,
        );
        expect(ticks.some((row) => row.startedAt > redeployedAt)).toBe(true);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostRetryWakes.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, redeploy, setSetting } = yield* selfHostAppsHostSetup;
        const evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Retry wakes ${randomUUID().slice(0, 8)}`,
          retryWakeApp,
        );
        yield* setSetting(actors.owner, app.id, "MODE", "set");
        const runs = (step: string) =>
          api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/runs?name=Probe`).pipe(
            Effect.flatMap((response) => body(WakeRuns, response)),
            Effect.tap((page) =>
              evidence.json(`${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`, page),
            ),
            Effect.map((page) => page.runs),
          );
        const until = <A>(
          read: Effect.Effect<A, unknown>,
          ready: (value: A) => boolean,
          seconds: number,
        ) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: seconds }),
          );
        for (const round of [1, 2, 3]) {
          const kicked = yield* api.request(
            actors.owner,
            "POST",
            `${prefix}/apps/${app.id}/jobs/kick/run`,
          );
          expect(kicked.status, JSON.stringify(kicked.body)).toBe(200);
          yield* until(
            runs(`Round ${round}: both probes asleep in their retry pause`),
            (rows) => rows.filter((row) => row.status === "sleeping").length === 2,
            30,
          );
          yield* Effect.all(
            [1, 2].map((n) =>
              redeploy(actors.owner, app.id, [
                ...retryWakeApp,
                { path: "redeploy.txt", content: `round ${round} redeploy ${n}` },
              ]),
            ),
            { concurrency: 2 },
          );
          const done = yield* until(
            runs(`Round ${round}: probes after two redeploys at once in their pause`),
            (rows) => rows.length === 2 * round && rows.every((row) => row.status === "completed"),
            90,
          );
          expect(done.map((row) => row.status)).toEqual(
            Array.from({ length: 2 * round }, () => "completed"),
          );
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostWakesAfterHostRestart.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, agent } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const files = yield* exampleFiles;
        const app = yield* deploy(actors.owner, `Host restart ${randomUUID().slice(0, 8)}`, files);
        const { tool } = yield* agent(actors.owner, "owner");
        const runs = (step: string) =>
          api
            .request(
              actors.owner,
              "GET",
              `${prefix}/apps/${app.id}/runs?kind=workflow&name=Reminder`,
            )
            .pipe(
              Effect.flatMap((response) => body(WakeRuns, response)),
              Effect.tap((page) =>
                evidence.json(`${step.toLowerCase().replaceAll(/[^a-z0-9]+/gu, "-")}.json`, page),
              ),
              Effect.map((page) => page.runs),
            );
        const until = <A>(
          read: Effect.Effect<A, unknown>,
          ready: (value: A) => boolean,
          seconds: number,
        ) =>
          read.pipe(
            Effect.flatMap((value) =>
              ready(value) ? Effect.succeed(value) : Effect.fail("not yet" as const),
            ),
            Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: seconds / 2 }),
          );
        const status = (rows: ReadonlyArray<typeof WakeRun.Type>) =>
          rows.find((row) => (row.payload as { id?: string } | null)?.id === "across")?.status;
        yield* tool(
          "Start a reminder",
          "call",
          {
            calls: {
              path: `tools[${JSON.stringify(app.slug)}].start_reminder`,
              input: { id: "across", seconds: 20 },
            },
          },
          Called,
        );
        yield* until(runs("Reminder asleep"), (rows) => status(rows) === "sleeping", 30);
        const pid = yield* appsHostWorkerd(target.directory);
        yield* evidence.json("killed-workerd.json", { pid });
        process.kill(pid, "SIGKILL");
        yield* Effect.sleep("45 seconds");
        const woke = yield* runs(
          "Reminder read once, after its wake time, the app untouched meanwhile",
        );
        expect(status(woke)).toBe("completed");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.selfHostAppsHostBusyApp.title,
    (context) =>
      withHostedCase(
        context,
        busyAppMeasurement(busyApp, "new").pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 15 * 60_000 },
  );
  it.effect(
    scenarios.selfHostAppsHostBusyTodaysApp.title,
    (context) =>
      withHostedCase(
        context,
        busyAppMeasurement(busyTodaysApp, "today").pipe(Effect.provide(McpClient.layer)),
      ),
    { timeout: 15 * 60_000 },
  );

  it.effect(scenarios.selfHostAppsBuiltPage.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const png = Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
          "base64",
        );
        const files = (yield* exampleFiles).flatMap((file) =>
          file.path === "index.ts"
            ? [
                {
                  ...file,
                  content: file.content.replace(
                    'Access.declare({ public: ["/webhooks/ping"] })',
                    'Access.declare({ public: ["/", "/logo.png", "/webhooks/ping"] })',
                  ),
                },
              ]
            : file.path === "package.json"
              ? [
                  {
                    ...file,
                    content: JSON.stringify({
                      ...(JSON.parse(file.content) as Record<string, unknown>),
                      devDependencies: undefined,
                    }),
                  },
                ]
              : file.path === "ui/vite.config.ts"
                ? [{ ...file, content: 'throw new Error("the app\'s build ran on the host");\n' }]
                : [file],
        );
        const app = yield* deploy(actors.owner, `Built page ${randomUUID().slice(0, 8)}`, [
          ...files,
          {
            path: "ui/dist/index.html",
            content: '<!doctype html><title>Built before the deploy</title><img src="/logo.png">\n',
          },
          { path: "ui/dist/logo.png", content: png.toString("base64"), encoding: "base64" },
        ]);
        const server = new URL(target.metadata.origin);
        const host = `${app.slug}.${actors.organization.slug}.localhost:${server.port}`;
        const fetched = (path: string) =>
          Effect.callback<
            { readonly status: number; readonly type: string; readonly bytes: Buffer },
            Error
          >((resume) => {
            const chunks: Array<Buffer> = [];
            const sent = httpRequest(
              {
                host: server.hostname,
                port: server.port,
                path,
                headers: { host, accept: "text/html", "sec-fetch-mode": "navigate" },
              },
              (response) => {
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () =>
                  resume(
                    Effect.succeed({
                      status: response.statusCode ?? 0,
                      type: String(response.headers["content-type"]),
                      bytes: Buffer.concat(chunks),
                    }),
                  ),
                );
              },
            );
            sent.on("error", (error) => resume(Effect.fail(error)));
            sent.end();
          });
        const page = yield* fetched("/");
        expect(page.status, page.bytes.toString()).toBe(200);
        expect(page.bytes.toString()).toContain("Built before the deploy");
        const logo = yield* fetched("/logo.png");
        expect(logo.status).toBe(200);
        expect(logo.type).toContain("image/png");
        expect(Buffer.compare(logo.bytes, png)).toBe(0);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsBuiltInPageOverMcp.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, agent } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const manifest = (yield* exampleFiles).find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const owner = yield* agent(actors.owner, "owner");
        const deployed = yield* owner.tool(
          "Deploy an app with a page over MCP",
          "call",
          {
            calls: {
              path: "tools.executor.apps.deploy",
              input: {
                body: {
                  name: `Built-in page ${randomUUID().slice(0, 8)}`,
                  files: builtInPageFiles(manifest),
                },
              },
            },
          },
          Schema.Struct({
            execution: Schema.Struct({
              ok: Schema.Literal(true),
              value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
            }),
          }),
        );
        const answer = deployed.execution.value.value as {
          readonly id: string;
          readonly address: { readonly url: string };
          readonly warnings?: ReadonlyArray<{ readonly code: string }>;
        };
        yield* Effect.addFinalizer(() =>
          api.request(actors.owner, "DELETE", `${prefix}/apps/${answer.id}`).pipe(Effect.ignore),
        );
        const server = new URL(target.metadata.origin);
        const host = new URL(answer.address.url).host;
        const fetchText = (path: string) =>
          Effect.callback<string, Error>((resume) => {
            const chunks: Array<Buffer> = [];
            const sent = httpRequest(
              {
                host: server.hostname,
                port: server.port,
                path,
                headers: { host, accept: "text/html", "sec-fetch-mode": "navigate" },
              },
              (response) => {
                response.on("data", (chunk: Buffer) => chunks.push(chunk));
                response.on("end", () => resume(Effect.succeed(Buffer.concat(chunks).toString())));
              },
            );
            sent.on("error", (error) => resume(Effect.fail(error)));
            sent.end();
          });
        const served = yield* servedBuiltInPage(fetchText);
        yield* evidence.json("built-in-page.json", {
          warnings: answer.warnings ?? [],
          script: served.script,
          stylesheet: served.stylesheet,
          html: served.html,
        });
        expect(
          (answer.warnings ?? []).map((warning) => warning.code),
          "the page is built, not left unbuilt",
        ).not.toContain("PageNotBuilt");
        expectBuiltInPage(served);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsDashboard.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, userOf, agent, setAudience } =
          yield* selfHostAppsHostSetup;
        const browser = yield* Browser;
        const fs = yield* FileSystem.FileSystem;
        const example = (yield* exampleFiles).map((file) =>
          file.path === "index.ts"
            ? { ...file, content: file.content.replace(/, Tick\)(;?)$/mu, ")$1") }
            : file,
        );
        expect(example.find((file) => file.path === "index.ts")?.content).not.toMatch(/, Tick\)/u);
        const manifest = example.find((file) => file.path === "package.json");
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const notes = yield* deploy(actors.owner, `Notes ${randomUUID().slice(0, 8)}`, [
          ...example.filter((file) => file.path !== "package.json"),
          {
            path: "package.json",
            content: JSON.stringify({
              ...(JSON.parse(manifest.content) as Record<string, unknown>),
              devDependencies: undefined,
            }),
          },
          {
            path: "ui/dist/index.html",
            content:
              '<!doctype html><title>Notes</title><div id="root">Built before the deploy</div>\n',
          },
        ]);
        const payments = yield* deploy(actors.owner, `Payments ${randomUUID().slice(0, 8)}`, [
          manifest,
          {
            path: "index.ts",
            content: yield* fs.readFileString("packages/apps-next/testing/needs-setup/index.ts"),
          },
        ]);
        yield* setAudience(notes.id, { kind: "everyone" });
        yield* setAudience(payments.id, { kind: "everyone" });
        const admin = yield* userOf(actors.admin);
        const member = yield* userOf(actors.member);
        const path = (name: string) => `tools[${JSON.stringify(notes.slug)}].${name}`;

        const asMember = yield* agent(actors.member, "dashboard-member");
        yield* asMember.tool(
          "The member adds a note",
          "call",
          { calls: { path: path("add_note"), input: { text: "from the member" } } },
          Called,
        );
        yield* asMember.raw("The member starts a reminder", "call", {
          calls: { path: path("start_reminder"), input: { id: "member", seconds: 1 } },
        });
        const asAdmin = yield* agent(actors.admin, "dashboard-admin");
        yield* asAdmin.tool(
          "The admin asks who they are",
          "call",
          { calls: { path: path("whoami"), input: {} } },
          Called,
        );
        yield* asAdmin.raw("The admin starts a reminder", "call", {
          calls: { path: path("start_reminder"), input: { id: "admin", seconds: 1 } },
        });

        const Calls = Schema.Struct({
          calls: Schema.Array(
            Schema.Struct({
              name: Schema.NullOr(Schema.String),
              caller: Schema.NullOr(Schema.String),
            }),
          ),
        });
        const Runs = Schema.Struct({
          runs: Schema.Array(
            Schema.Struct({
              run: Schema.String,
              name: Schema.String,
              caller: Schema.NullOr(Schema.String),
              status: Schema.String,
            }),
          ),
        });
        const read = <A>(actor: Session, url: string, schema: Schema.Codec<A>) =>
          Effect.flatMap(api.request(actor, "GET", url), (response) => body(schema, response));
        const callsOf = (actor: Session) =>
          read(actor, `${prefix}/apps/${notes.id}/records/calls?kind=tool`, Calls);
        const runsOf = (actor: Session) =>
          read(actor, `${prefix}/apps/${notes.id}/runs`, Runs).pipe(
            Effect.repeat({
              until: (page) =>
                page.runs.length > 0 && page.runs.every((run) => run.status === "completed"),
              schedule: Schedule.spaced("500 millis"),
              times: 60,
            }),
          );
        const memberCalls = yield* callsOf(actors.member);
        expect(memberCalls.calls.map((call) => call.caller)).toEqual(
          memberCalls.calls.map(() => member.id),
        );
        expect(memberCalls.calls.map((call) => call.name)).toContain("add_note");
        expect(memberCalls.calls.map((call) => call.name)).not.toContain("whoami");
        const adminCalls = yield* callsOf(actors.admin);
        expect(new Set(adminCalls.calls.map((call) => call.caller))).toEqual(
          new Set([member.id, admin.id]),
        );
        const memberRuns = yield* runsOf(actors.member);
        expect(memberRuns.runs.map((run) => run.caller)).toEqual([member.id]);
        const adminRuns = yield* runsOf(actors.admin);
        expect(adminRuns.runs).toHaveLength(2);
        const adminRun = adminRuns.runs.find((run) => run.caller === admin.id);
        if (adminRun === undefined) return yield* Effect.die(new Error("No run of the admin"));
        const hidden = yield* api.request(
          actors.member,
          "GET",
          `${prefix}/apps/${notes.id}/runs/${adminRun.run}`,
        );
        expect(hidden.status).toBe(404);
        const refused = yield* api.request(
          actors.member,
          "POST",
          `${prefix}/apps/${notes.id}/runs/${memberRuns.runs[0]?.run}/rerun`,
        );
        expect(refused.status).toBe(403);
        const Facts = Schema.Struct({
          format: Schema.String,
          needsSetup: Schema.NullOr(Schema.Struct({ settings: Schema.Array(Schema.String) })),
        });
        const notesFacts = yield* read(actors.member, `${prefix}/apps/${notes.id}/host`, Facts);
        expect(notesFacts).toMatchObject({ format: "next", needsSetup: null });
        const paymentsFacts = yield* read(
          actors.member,
          `${prefix}/apps/${payments.id}/host`,
          Facts,
        );
        expect(paymentsFacts.needsSetup?.settings).toContain("STRIPE_SECRET");

        const slug = actors.organization.slug;
        const appPage = (app: string, view?: string) =>
          `/org/${slug}/apps/${app}${view === undefined ? "" : `?view=${view}`}`;
        yield* browser.login(actors.admin);
        yield* browser.use("The admin opens the apps", (page) => page.goto(`/org/${slug}/apps`));
        yield* browser.use("The app waiting for setup says so on its card", (page) =>
          page
            .getByRole("link", { name: `Open ${payments.name}, needs setup`, exact: true })
            .getByText("Needs setup")
            .waitFor(),
        );
        yield* browser.checkpoint("self-host apps list with an app waiting for setup");
        yield* browser.use("The admin opens the new-format app", (page) =>
          page.goto(appPage(notes.id)),
        );
        yield* browser.use("Its overview shows its runs", (page) =>
          page
            .getByRole("region", { name: "App runs preview" })
            .getByText("Reminder", { exact: true })
            .first()
            .waitFor(),
        );
        yield* browser.use("It is shown as deployed with its page link", (page) =>
          page
            .getByRole("link", { name: /Open app/u })
            .first()
            .waitFor(),
        );
        yield* browser.checkpoint("self-host new-format app overview, admin");
        yield* browser.use("The admin opens Runs", (page) => page.goto(appPage(notes.id, "runs")));
        expect(
          yield* browser.use("The admin sees both reminders", (page) =>
            page
              .getByRole("button", { name: /^View Reminder run/u })
              .first()
              .waitFor()
              .then(() => page.getByRole("button", { name: /^View Reminder run/u }).count()),
          ),
        ).toBe(2);
        yield* browser.use("Each run names the person whose call started it", (page) =>
          page
            .getByRole("region", { name: "App runs" })
            .getByText("Started by Test member")
            .first()
            .waitFor()
            .then(() =>
              page
                .getByRole("region", { name: "App runs" })
                .getByText("Started by Test admin")
                .first()
                .waitFor(),
            ),
        );
        expect(
          yield* browser.use("The admin keeps only the member's runs", (page) =>
            page
              .getByRole("combobox", { name: "Started by" })
              .selectOption({ label: "Test member" })
              .then(() =>
                page
                  .getByRole("region", { name: "App runs" })
                  .getByText("Started by Test admin")
                  .waitFor({ state: "detached" }),
              )
              .then(() =>
                page
                  .getByRole("region", { name: "App runs" })
                  .getByText("Started by Test member")
                  .first()
                  .waitFor(),
              )
              .then(() => page.getByRole("button", { name: /^View Reminder run/u }).count()),
          ),
        ).toBe(1);
        yield* browser.checkpoint("self-host runs, admin");
        yield* browser.use("The admin opens Calls", (page) =>
          page.goto(appPage(notes.id, "calls")),
        );
        yield* browser.use("The admin sees the member's call and their own", (page) =>
          page
            .getByRole("region", { name: "App calls" })
            .getByText("whoami", { exact: true })
            .first()
            .waitFor()
            .then(() =>
              page
                .getByRole("region", { name: "App calls" })
                .getByText("add_note", { exact: true })
                .first()
                .waitFor(),
            ),
        );
        yield* browser.checkpoint("self-host calls, admin");
        yield* browser.use("The admin opens Versions", (page) =>
          page.goto(appPage(notes.id, "versions")),
        );
        yield* browser.use("The version is listed", (page) =>
          page.getByText("Active version").first().waitFor(),
        );
        yield* browser.checkpoint("self-host versions, admin");
        yield* browser.use("The admin opens whoami", (page) =>
          page.goto(`${appPage(notes.id, "tools")}&tool=whoami`),
        );
        yield* browser.use("The admin runs it from the dashboard", (page) =>
          page.getByRole("button", { name: "Run tool", exact: true }).click(),
        );
        yield* browser.use("The dashboard asks for approval, as whoami is not read-only", (page) =>
          page.getByRole("heading", { name: "Review tool request", exact: true }).waitFor(),
        );
        yield* browser.use("The admin approves it, and its result is shown", (page) =>
          page
            .getByRole("button", { name: "Approve", exact: true })
            .click()
            .then(() =>
              page
                .getByRole("region", { name: "Tool result" })
                .getByText(admin.id)
                .first()
                .waitFor(),
            ),
        );
        yield* browser.checkpoint("self-host tool run from the dashboard, admin");
        yield* browser.use("The admin opens the app waiting for setup", (page) =>
          page.goto(appPage(payments.id)),
        );
        yield* browser.use("It says what it is waiting for", (page) =>
          page
            .getByRole("alert")
            .filter({ hasText: "This app is waiting for setup" })
            .getByText("STRIPE_SECRET")
            .first()
            .waitFor(),
        );
        yield* browser.checkpoint("self-host app waiting for setup, admin");

        yield* browser.login(actors.member);
        yield* browser.use("The member opens Runs", (page) => page.goto(appPage(notes.id, "runs")));
        expect(
          yield* browser.use("The member sees only their own reminder", (page) =>
            page
              .getByRole("button", { name: /^View Reminder run/u })
              .first()
              .waitFor()
              .then(() => page.getByRole("button", { name: /^View Reminder run/u }).count()),
          ),
        ).toBe(1);
        yield* browser.use("Running it again is refused with a reason", (page) =>
          page
            .getByRole("button", { name: /^View Reminder run/u })
            .click()
            .then(() =>
              page
                .getByRole("region", { name: "Run details" })
                .getByRole("button", { name: "Run again" })
                .waitFor(),
            ),
        );
        expect(
          yield* browser.use("The button is disabled", (page) =>
            page
              .getByRole("region", { name: "Run details" })
              .getByRole("button", { name: "Run again" })
              .isDisabled(),
          ),
        ).toBe(true);
        yield* browser.checkpoint("self-host runs, member");
        yield* browser.use("The member opens Calls", (page) =>
          page.goto(appPage(notes.id, "calls")),
        );
        yield* browser.use("The member sees their own call", (page) =>
          page
            .getByRole("region", { name: "App calls" })
            .getByText("add_note", { exact: true })
            .first()
            .waitFor(),
        );
        expect(
          yield* browser.use("The member does not see the admin's call", (page) =>
            page.getByRole("region", { name: "App calls" }).getByText("whoami").count(),
          ),
        ).toBe(0);
        yield* browser.checkpoint("self-host calls, member");
        yield* browser.use("The member opens Versions", (page) =>
          page.goto(appPage(notes.id, "versions")),
        );
        yield* browser.use("Versions are kept for those who manage the app", (page) =>
          page
            .getByText("The app creator and organization admins can inspect app source.")
            .waitFor(),
        );
        yield* browser.checkpoint("self-host versions, member");
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsSessionStaysWithApp.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, userOf, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const evidence = yield* Evidence;
        const first = yield* deploy(
          actors.owner,
          `Echo ${randomUUID().slice(0, 8)}`,
          echoApp("echo-one"),
        );
        const second = yield* deploy(
          actors.owner,
          `Echo ${randomUUID().slice(0, 8)}`,
          echoApp("echo-two"),
        );
        yield* setAudience(first.id, { kind: "everyone" });
        yield* setAudience(second.id, { kind: "everyone" });
        const member = yield* userOf(actors.member);
        const port = new URL(target.metadata.origin).port;
        const hostOf = (app: { readonly slug: string }) =>
          `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const firstOrigin = `http://${hostOf(first)}`;

        yield* browser.login(actors.member);
        yield* openPrivateApp(`${firstOrigin}/echo`);
        const cookies = yield* browser.use("Read the member's session at the first app", (page) =>
          page.context().cookies(firstOrigin),
        );
        const appCookies = cookies.filter((cookie) => cookie.name.endsWith("executor_app"));
        expect(appCookies.length).toBeGreaterThan(0);
        const cookie = appCookies.map((found) => `${found.name}=${found.value}`).join("; ");
        const values = appCookies.map((found) => found.value);

        const issued = yield* api.request(actors.member, "POST", "/api/auth/api-key/create", {
          name: "Session replay",
        });
        expect(issued.status, JSON.stringify(issued.body)).toBe(200);
        const key = yield* body(Schema.Struct({ key: Schema.String, id: Schema.String }), issued);
        yield* Effect.addFinalizer(() =>
          Effect.ignore(
            api.request(actors.member, "POST", "/api/auth/api-key/delete", { keyId: key.id }),
          ),
        );

        const seen = yield* appAddress(target.metadata.origin, hostOf(first), "/echo", {
          cookie,
          authorization: `Bearer ${key.key}`,
          "x-executor-identity": JSON.stringify({
            user: { id: "someone-else" },
            organization: { id: "elsewhere" },
          }),
        });
        expect(seen.status, seen.text).toBe(200);
        const echoed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Echo))(seen.text);
        yield* evidence.json("what-the-app-saw.json", echoed);
        expect(echoed.user).toBe(member.id);
        expect(Object.keys(echoed.headers)).not.toContain("cookie");
        expect(Object.keys(echoed.headers)).not.toContain("authorization");
        for (const value of [...values, key.key, "someone-else"])
          expect(JSON.stringify(echoed.headers)).not.toContain(value);

        const elsewhere = yield* appAddress(target.metadata.origin, hostOf(second), "/echo", {
          cookie,
        });
        yield* evidence.json("replayed-at-another-app.json", {
          status: elsewhere.status,
          text: elsewhere.text,
        });
        expect(elsewhere.text).not.toContain(member.id);
        expect([401, 302, 403]).toContain(elsewhere.status);

        for (const value of values) {
          const product = yield* appAddress(
            target.metadata.origin,
            `localhost:${port}`,
            `${prefix}/apps`,
            {
              cookie: `better-auth.session_token=${value}; ${cookie}`,
            },
          );
          expect([401, 403]).toContain(product.status);
          const bearer = yield* appAddress(
            target.metadata.origin,
            `localhost:${port}`,
            `${prefix}/apps`,
            {
              authorization: `Bearer ${value}`,
            },
          );
          expect([401, 403]).toContain(bearer.status);
        }
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsAddressMethods.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, prefix, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const evidence = yield* Evidence;
        const app = yield* deploy(
          actors.owner,
          `Methods ${randomUUID().slice(0, 8)}`,
          methodsApp("methods"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const startedAt = Date.now();
        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const appOrigin = `http://${host}`;
        yield* browser.login(actors.member);
        yield* openPrivateApp(`${appOrigin}/closed`);
        const cookies = yield* browser.use("Read the member's app session", (page) =>
          page.context().cookies(appOrigin),
        );
        const cookie = cookies
          .filter((found) => found.name.endsWith("executor_app"))
          .map((found) => `${found.name}=${found.value}`)
          .join("; ");
        expect(cookie).not.toBe("");

        const send = (
          method: string,
          path: string,
          signedIn: boolean,
          payload?: string,
          framing: Record<string, string> = payload === undefined
            ? {}
            : { "content-length": String(new TextEncoder().encode(payload).length) },
        ) =>
          appAddress(
            target.metadata.origin,
            host,
            path,
            {
              ...(signedIn ? { cookie, origin: appOrigin } : {}),
              ...(payload === undefined ? {} : { "content-type": "application/octet-stream" }),
              ...framing,
            },
            payload === undefined && method === "GET" ? undefined : { method, body: payload ?? "" },
          );
        const outcomes: Array<{ method: string; path: string; signedIn: boolean; status: number }> =
          [];
        for (const signedIn of [false, true])
          for (const path of ["/open", "/closed"])
            for (const method of TABLE_METHODS) {
              const payload = method === "GET" ? undefined : `${method} ${path}`;
              const reply = yield* send(method, path, signedIn, payload);
              outcomes.push({ method, path, signedIn, status: reply.status });
              if (path === "/open" || signedIn) {
                expect(
                  reply.status,
                  `${method} ${path} signed in: ${signedIn}: ${reply.text}`,
                ).toBe(207);
                expect(JSON.parse(reply.text)).toEqual({
                  method,
                  bytes: payload === undefined ? 0 : new TextEncoder().encode(payload).length,
                });
              } else
                expect([401, 302, 403], `${method} ${path} with no session`).toContain(
                  reply.status,
                );
            }
        const large = "x".repeat(4 * 1024 * 1024);
        const big = yield* send("POST", "/open", false, large, {
          "content-length": String(large.length),
          expect: "100-continue",
        });
        expect(big.status, big.text.slice(0, 300)).toBe(207);
        expect(JSON.parse(big.text)).toEqual({ method: "POST", bytes: large.length });
        const chunked = yield* send("PUT", "/open", false, "sent in chunks", {
          "transfer-encoding": "chunked",
        });
        expect(chunked.status, chunked.text).toBe(207);
        yield* evidence.json("outcomes.json", outcomes);

        const otherSite = "https://elsewhere.example";
        const rowsAsked = [
          { row: 1, path: "/open", headers: {} },
          { row: 2, path: "/closed", headers: {} },
          { row: 3, path: "/closed", headers: { cookie, origin: otherSite } },
          { row: 4, path: "/closed", headers: { cookie } },
        ] as const;
        const answered: Array<{
          readonly row: number;
          readonly request: string;
          readonly status: number;
          readonly body: string;
        }> = [];
        for (const asked of rowsAsked) {
          const payload = `row ${asked.row}`;
          const ask = appAddress(
            target.metadata.origin,
            host,
            asked.path,
            {
              "content-type": "application/octet-stream",
              "content-length": String(payload.length),
              ...asked.headers,
            },
            { method: "POST", body: payload },
          );
          const first = yield* ask;
          const answer =
            first.status === 429
              ? yield* Effect.sleep(
                  `${Number((JSON.parse(first.text) as { readonly retryAfterSeconds?: number }).retryAfterSeconds ?? 1) + 1} seconds`,
                ).pipe(Effect.andThen(ask))
              : first;
          answered.push({
            row: asked.row,
            request: `POST ${asked.path}${"origin" in asked.headers ? ` Origin ${otherSite}` : " no Origin"}${"cookie" in asked.headers ? " with a session" : " no session"}`,
            status: answer.status,
            body: answer.text.slice(0, 200),
          });
        }
        yield* evidence.json("unsafe-method-rows.json", answered);
        for (const row of answered) {
          if (row.request.startsWith("POST /open")) {
            expect(row.status, `row ${row.row}: ${row.body}`).toBe(207);
          } else {
            expect([302, 401, 403, 404], `row ${row.row}: ${row.body}`).toContain(row.status);
            expect(row.body, `row ${row.row}`).not.toContain('"method":"POST"');
          }
        }

        const Recorded = Schema.Struct({
          calls: Schema.Array(Schema.Struct({ name: Schema.NullOr(Schema.String) })),
        });
        const recorded = yield* body(
          Recorded,
          yield* api.request(
            actors.owner,
            "GET",
            `${prefix}/apps/${app.id}/records/calls?kind=request&since=${new Date(startedAt).toISOString()}&limit=200`,
          ),
        );
        const names = recorded.calls.map((call) => call.name ?? "").sort();
        yield* evidence.json("recorded.json", names);
        expect(names).toEqual(
          [
            ...TABLE_METHODS.map((method) => `${method} /open`),
            ...TABLE_METHODS.map((method) => `${method} /open`),
            ...TABLE_METHODS.map((method) => `${method} /closed`),
            "GET /closed",
            "POST /open",
            "PUT /open",
            "POST /open",
          ].sort(),
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsBunEntryPageBuild.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const files = (yield* exampleFiles).map((file) =>
          file.path === "index.ts"
            ? {
                ...file,
                content: file.content.replace(
                  'Access.declare({ public: ["/webhooks/ping"] })',
                  'Access.declare({ public: ["/", "/webhooks/ping"] })',
                ),
              }
            : file,
        );
        const app = yield* deploy(actors.owner, `Built here ${randomUUID().slice(0, 8)}`, files);
        const port = new URL(target.metadata.origin).port;
        const page = yield* appAddress(
          target.metadata.origin,
          `${app.slug}.${actors.organization.slug}.localhost:${port}`,
          "/",
          { accept: "text/html", "sec-fetch-mode": "navigate" },
        );
        expect(page.status, page.text.slice(0, 200)).toBe(200);
        expect(page.text).toContain('id="root"');
        expect(page.text).toMatch(/src="\/assets\/[^"]+\.js"/u);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(
    scenarios.selfHostAppsPageFallbackKeepsRoutes.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy } = yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence;
          const app = yield* deploy(
            actors.admin,
            `Page outside the surface ${randomUUID().slice(0, 8)}`,
            outsideSurfacePage(yield* exampleFiles),
          );
          const port = new URL(target.metadata.origin).port;
          const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
          const document = yield* appAddress(target.metadata.origin, host, "/");
          const script = /<script type="module"[^>]* src="(\/assets\/[^"]+\.js)"/u.exec(
            document.text,
          )?.[1];
          expect(script, "the page loads its built script").toBeDefined();
          const answers = {
            script: (yield* appAddress(target.metadata.origin, host, script!)).text,
            notes: yield* appAddress(target.metadata.origin, host, "/api/notes"),
          };
          yield* evidence.json("page-fallback-routes.json", {
            script,
            notes: { status: answers.notes.status, text: answers.notes.text.slice(0, 400) },
          });
          expectRoutesAfterFallback(answers);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(
    scenarios.selfHostAppsPageBuildConfined.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const sandbox = yield* pageBuildSandbox;
          if (!sandbox.builds) return yield* selfHostPageRefusedBelowLandlock4(sandbox.abi ?? -1);
          const { actors, deploy } = yield* selfHostAppsHostSetup;
          const target = yield* Target,
            evidence = yield* Evidence,
            fs = yield* FileSystem.FileSystem,
            path = yield* Path.Path;
          const outside = yield* fs.makeTempDirectoryScoped({
            prefix: "executor-self-host-page-outside-",
          });
          const secret = path.join(outside, "secret.txt");
          const escape = path.join(outside, "escaped.txt");
          yield* fs.writeFileString(secret, "only the server may read this");
          const probes = [
            'import react from "@vitejs/plugin-react";',
            'import { defineConfig } from "vite";',
            'import { readFileSync, writeFileSync } from "node:fs";',
            'const attempt = (run) => { try { run(); return "allowed"; } catch (error) { return "refused: " + (error.code ?? String(error)); } };',
            "export default defineConfig(() => {",
            "  const results = {",
            `    readOutside: attempt(() => readFileSync(${JSON.stringify(secret)}, "utf8")),`,
            `    writeOutside: attempt(() => writeFileSync(${JSON.stringify(escape)}, "x")),`,
            '    readServerEnvironment: attempt(() => readFileSync("/proc/" + process.ppid + "/environ")),',
            "  };",
            '  return { plugins: [react(), { name: "confinement", generateBundle() { this.emitFile({ type: "asset", fileName: "confinement.json", source: JSON.stringify(results) }); } }] };',
            "});",
          ].join("\n");
          const files = withViteBuild(yield* exampleFiles).map((file) =>
            file.path === "index.ts"
              ? {
                  ...file,
                  content: file.content.replace(
                    'Access.declare({ public: ["/webhooks/ping"] })',
                    'Access.declare({ public: ["/", "/confinement.json", "/webhooks/ping"] })',
                  ),
                }
              : file.path === "ui/vite.config.ts"
                ? { ...file, content: probes }
                : file,
          );
          const app = yield* deploy(
            actors.admin,
            `Page build confined ${randomUUID().slice(0, 8)}`,
            files,
          );
          const port = new URL(target.metadata.origin).port;
          const confinement = yield* appAddress(
            target.metadata.origin,
            `${app.slug}.${actors.organization.slug}.localhost:${port}`,
            "/confinement.json",
          );
          expect(confinement.status, confinement.text.slice(0, 200)).toBe(200);
          const results = JSON.parse(confinement.text) as Record<string, string>;
          yield* evidence.json("confinement.json", results);
          expect(Object.keys(results).sort()).toEqual([
            "readOutside",
            "readServerEnvironment",
            "writeOutside",
          ]);
          for (const [tried, outcome] of Object.entries(results))
            expect(outcome, `a member's page build: ${tried}`).toMatch(/^refused: /u);
          expect(yield* fs.exists(escape), "nothing was written outside the build").toBe(false);
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );

  it.effect(scenarios.selfHostAppsConnectReturnsToApp.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const app = yield* deploy(
          actors.owner,
          `Return ${randomUUID().slice(0, 8)}`,
          accountsApp("user"),
        );
        yield* setAudience(app.id, { kind: "everyone" });
        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        yield* browser.login(actors.member);
        yield* browser.use("Start linking from the app's own address", (page) =>
          page
            .goto(`http://${host}/_executor/accounts/link?name=key&return=%2Fafter`)
            .then(() => page.getByLabel("API key").first().waitFor({ timeout: 60_000 })),
        );
        yield* browser.checkpoint("linking an account started from the app");
        const landed = yield* browser.use(
          "Finish linking on the connection page, and land back on the app's page signed in",
          (page) =>
            Promise.all([
              page.waitForResponse(
                (response) => {
                  const url = new URL(response.url());
                  return url.host === host && url.pathname === "/after";
                },
                { timeout: 60_000 },
              ),
              page
                .getByLabel("API key")
                .first()
                .fill("member-key-for-return")
                .then(() => page.getByRole("button", { name: "Connect account" }).click()),
            ]).then(([response]) => response.status()),
        );
        expect(landed, "the app answered the return itself, not a sign-in redirect").toBe(404);
        yield* browser.checkpoint("back on the app after linking");
        const listed = yield* api.request(
          actors.member,
          "GET",
          `/dashboard/api/apps-host/apps/${app.id}/accounts`,
        );
        expect(listed.status, JSON.stringify(listed.body)).toBe(200);
        expect(JSON.stringify(listed.body)).toContain('"name":"key"');
        expect(listed.body).toMatchObject({
          accounts: expect.arrayContaining([
            expect.objectContaining({
              name: "key",
              links: expect.arrayContaining([expect.objectContaining({ state: "linked" })]),
            }),
          ]),
        });
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsHostShippedVendorSets.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, agent } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const evidence = yield* Evidence;
        const fs = yield* FileSystem.FileSystem;
        const files = (yield* exampleFiles).filter((file) => !file.path.startsWith("ui/"));
        const stores = [
          `${target.directory}/data/apps-host/vendor`,
          `${target.directory}/data/apps-host/data/vendor`,
        ];
        const store = Effect.gen(function* () {
          for (const candidate of stores) if (yield* fs.exists(candidate)) return candidate;
          return yield* Effect.die(new Error(`No vendor store in ${stores.join(" or ")}`));
        });
        const sets = Effect.flatMap(store, (directory) =>
          Effect.map(fs.readDirectory(directory), (names) =>
            names.filter((name) => /^[0-9a-f]{64}\.json$/u.test(name)).sort(),
          ),
        );
        const builds = Effect.map(
          fs.readFileString(`${target.directory}/server.log`),
          (log) =>
            log
              .split("\n")
              .filter((line) => line.includes("A vendor set was built during a deploy")).length,
        );
        const restartShipping = (directory: string) =>
          Effect.gen(function* () {
            yield* serverControl("stop");
            yield* serverControl("environment", 200, {
              EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: directory,
            });
            yield* serverControl("start");
          });

        const nothingShipped = `${target.directory}/shipped-nothing`;
        yield* fs.makeDirectory(nothingShipped, { recursive: true });
        yield* restartShipping(nothingShipped);
        const first = yield* deploy(actors.owner, `Shipped one ${randomUUID().slice(0, 8)}`, files);
        const [pairA] = yield* sets;
        expect(
          pairA,
          "the first deploy built its pair's set into the instance's store",
        ).toBeDefined();
        expect(yield* builds).toBe(1);

        const pairB = `${"b".repeat(64)}.json`;
        const upgrade = `${target.directory}/shipped-upgrade`;
        yield* fs.makeDirectory(upgrade, { recursive: true });
        yield* fs.writeFileString(`${upgrade}/${pairB}`, "{}");
        yield* restartShipping(upgrade);
        const { tool } = yield* agent(actors.owner, "owner");
        yield* tool(
          "The kept version answers after the upgrade",
          "call",
          { calls: { path: `tools[${JSON.stringify(first.slug)}].list_notes`, input: {} } },
          Called,
        );
        const afterUpgrade = yield* sets;
        expect(
          afterUpgrade,
          "the kept version's set stays, and the release's set is added",
        ).toEqual([pairA!, pairB].sort());
        expect(yield* builds, "the kept version started without building anything").toBe(1);

        const shipped = `${target.directory}/shipped-release`;
        yield* fs.makeDirectory(shipped, { recursive: true });
        yield* serverControl("stop");
        const directory = yield* store;
        yield* fs.copyFile(`${directory}/${pairA!}`, `${shipped}/${pairA!}`);
        yield* fs.remove(`${directory}/${pairA!}`);
        yield* serverControl("environment", 200, {
          EXECUTOR_TEST_APPS_HOST_SHIPPED_VENDOR: shipped,
        });
        yield* serverControl("start");
        yield* deploy(actors.owner, `Shipped two ${randomUUID().slice(0, 8)}`, files);
        yield* evidence.json("shipped-vendor-sets.json", {
          pairA,
          afterUpgrade,
          final: yield* sets,
          builds: yield* builds,
        });
        expect(yield* builds, "a deploy whose pair the release ships builds nothing").toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );

  it.effect(scenarios.selfHostAppsConnectOAuthFromApp.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { api, actors, deploy } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser;
        const service = yield* fakeOAuthService;
        const app = yield* deploy(
          actors.owner,
          `OAuth link ${randomUUID().slice(0, 8)}`,
          oauthAccountApp(service.origin),
        );
        const saved = yield* api.request(
          actors.owner,
          "POST",
          `/api/organizations/${actors.organization.id}/oauth-clients`,
          { issuer: service.origin, clientId: "probe-client", clientSecret: "probe-client-secret" },
        );
        expect(saved.status, JSON.stringify(saved.body)).toBe(200);
        const client = (yield* body(
          Schema.Struct({ client: Schema.Struct({ id: Schema.String }) }),
          saved,
        )).client.id;
        yield* Effect.addFinalizer(() =>
          Effect.ignore(
            api.request(
              actors.owner,
              "DELETE",
              `/api/organizations/${actors.organization.id}/oauth-clients/${client}`,
            ),
          ),
        );
        const port = new URL(target.metadata.origin).port;
        const host = `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        yield* browser.login(actors.owner);
        yield* browser.use("Start linking the OAuth account from the app's own address", (page) =>
          page
            .goto(`http://${host}/_executor/accounts/link?name=service&return=%2Flinked`)
            .then(() => page.getByRole("dialog").waitFor({ timeout: 30_000 })),
        );
        yield* browser.checkpoint("linking an OAuth account started from the app");
        const loading = yield* browser.use(
          "The dialog's account setup finishes loading within 15 seconds",
          (page) =>
            page
              .getByRole("dialog")
              .getByRole("button", { name: /^(Connect|Continue to) Probe OAuth service$/u })
              .or(page.getByRole("dialog").getByText("Organization access denied"))
              .first()
              .waitFor({ timeout: 15_000 })
              .then(
                () => "loaded",
                () => "still loading",
              ),
        );
        yield* browser.checkpoint("the OAuth account setup after loading");
        expect(loading).toBe("loaded");
        const shown = yield* browser.use("The dialog offers the sign-in, with no refusal", (page) =>
          page
            .getByRole("dialog")
            .innerText()
            .then((text) =>
              page
                .getByRole("dialog")
                .getByRole("button", { name: /^(Connect|Continue to) Probe OAuth service$/u })
                .count()
                .then((buttons) => ({ text, buttons })),
            ),
        );
        expect(shown.text).not.toContain("Organization access denied");
        expect(shown.buttons, shown.text).toBe(1);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
  it.effect(
    scenarios.selfHostAppsKeptAssetUnderPublicRoute.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy, redeploy } = yield* selfHostAppsHostSetup;
          const target = yield* Target;
          const evidence = yield* Evidence;
          const app = yield* deploy(
            actors.owner,
            `Kept under a route ${randomUUID().slice(0, 8)}`,
            privatePageFiles,
          );
          yield* redeploy(actors.owner, app.id, publicRouteFiles);
          const port = new URL(target.metadata.origin).port;
          const reply = yield* appAddress(
            target.metadata.origin,
            `${app.slug}.${actors.organization.slug}.localhost:${port}`,
            `/assets/${keptSecretScript}`,
          );
          yield* evidence.json("kept-under-public-route.json", {
            status: reply.status,
            text: reply.text,
          });
          expect(
            {
              status: reply.status,
              leaked: reply.text.includes(keptSecretText),
              answeredByCurrent: reply.text.includes(publicRouteAnswer),
            },
            "an outsider asking a path the current version declares public gets the current version's own answer, not a file kept from an earlier private page",
          ).toEqual({ status: 200, leaked: false, answeredByCurrent: true });
        }).pipe(Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
