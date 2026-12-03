import { Deferred, Effect, Fiber, Scope } from "effect";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startAppsHost } from "../src/node/host-process.ts";
import { defaultHostLimits } from "../src/contracts/limits.ts";
import { CapabilityPaths } from "../src/contracts/capability-paths.ts";
import type { AppsHost } from "../src/node/host-client.ts";

const copyModule = (
  bytes: number,
  dueEveryMs: number | null,
  answers: string | null,
  pending: boolean,
  cleanupFails: boolean,
) => `
import { DurableObject, WorkerEntrypoint } from "cloudflare:workers";
const description = {
  contractVersion: 1, appsVersion: "2.0.0", effectVersion: "4.1.6", mcp: null, accounts: [],
  settings: [], scheduledJobs: [], unknownReason: null, startFailure: null, publicPaths: [],
  http: { firstResponseMs: null },
};
const dueEveryMs = ${dueEveryMs};
const answers = ${JSON.stringify(answers)};
const pending = ${pending};
const cleanupFails = ${cleanupFails};
const status = (env) => ({
  inFlight: false, openCalls: 0, reasons: dueEveryMs === null ? [] : ["due"],
  next: dueEveryMs === null ? null : Date.now() + dueEveryMs, askAgainAt: null, failure: null,
  parked: [], databaseBytes: ${bytes}, isolate: "held-host", build: answers ?? env.EXECUTOR_APP_BUILD,
});
let seq = 0;
export default class extends WorkerEntrypoint {
  async describe() { return description; }
}
export class App extends DurableObject {
  #taken = false;
  #pending() {
    if (!pending || this.#taken) return undefined;
    return [{ seq: 1, build: this.env.EXECUTOR_APP_BUILD, name: "waiting", id: "waiting-1",
      occurredAt: 0, data: {}, member: null }];
  }
  async build() { return answers ?? this.env.EXECUTOR_APP_BUILD; }
  async status() { return status(this.env); }
  async migrate() { return { applied: [], unknown: [] }; }
  async wake() { return { status: status(this.env), batch: null, events: this.#pending() }; }
  async settle() {
    if (dueEveryMs === null) return { status: status(this.env), batch: null, events: this.#pending() };
    seq += 1;
    return {
      status: status(this.env), batch: null,
      events: [{ seq, build: this.env.EXECUTOR_APP_BUILD, name: "settled", id: "settled-" + seq,
        occurredAt: Date.now(), data: {}, member: null }],
    };
  }
  async cleanup() {
    if (cleanupFails) throw new Error("this copy's cleanup refuses");
    seq += 1;
    return {
      status: status(this.env), batch: null,
      events: [{ seq, build: this.env.EXECUTOR_APP_BUILD, name: "cleaned", id: "cleaned-" + seq,
        occurredAt: Date.now(), data: {}, member: null }],
    };
  }
  async eventsTaken() { this.#taken = true; }
  async fetch() { return new Response("answered by " + this.env.EXECUTOR_APP_BUILD); }
}
`;

const heldOwner = "organization:org-held";

export interface Held {
  readonly host: AppsHost;
  readonly app: string;
  readonly store: (
    build: string,
    databaseBytes: number,
    dueEveryMs?: number | null,
    answers?: string | null,
    pending?: boolean,
    cleanupFails?: boolean,
  ) => Effect.Effect<void, unknown>;
  readonly deploy: (build: string) => Effect.Effect<unknown, unknown>;
  readonly handedOver: () => number;
  readonly refuseNext: (count: number) => void;
  readonly holdEvents: Effect.Effect<{
    readonly reached: Effect.Effect<void>;
    readonly release: Effect.Effect<void>;
  }>;
}

export const heldHost = (
  limits: Partial<typeof defaultHostLimits>,
  options: { readonly eventsRetryForTestMs?: number } = {},
) =>
  Effect.gen(function* () {
    const app = `app_held_${crypto.randomUUID()}`;
    let gate: { reached: Deferred.Deferred<void>; release: Deferred.Deferred<void> } | undefined;
    let handedOver = 0;
    let refusing = 0;
    const capabilities = Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = new URL(request.url, "https://control.internal");
      if (url.pathname !== CapabilityPaths.appEvents(app)) return undefined;
      handedOver += 1;
      const held = gate;
      if (held !== undefined) {
        gate = undefined;
        yield* Deferred.succeed(held.reached, undefined);
        yield* Deferred.await(held.release);
      }
      if (refusing > 0) {
        refusing -= 1;
        return HttpServerResponse.empty({ status: 503 });
      }
      return HttpServerResponse.jsonUnsafe({ ok: true, value: { refused: [] } });
    });
    const host = yield* startAppsHost({
      directory: mkdtempSync(path.join(tmpdir(), "held-host-")),
      capabilities,
      hostLimits: { ...defaultHostLimits, ...limits },
      egress: { allowPrivateAppFetch: true },
      ...options,
    });
    const store = (
      build: string,
      databaseBytes: number,
      dueEveryMs: number | null = null,
      answers: string | null = null,
      pending = false,
      cleanupFails = false,
    ) =>
      host.storeBuild(build, {
        mainModule: "copy.js",
        modules: {
          "copy.js": copyModule(databaseBytes, dueEveryMs, answers, pending, cleanupFails),
        },
        url: `https://${app}.held.invalid`,
        vendor: null,
      });
    const deploy = (build: string) =>
      Effect.gen(function* () {
        const deployed = yield* host.deploy(app, build, heldOwner);
        yield* host.deployed(app, build);
        return deployed;
      });
    const holdEvents = Effect.gen(function* () {
      const reached = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      gate = { reached, release };
      return {
        reached: Deferred.await(reached),
        release: Effect.andThen(
          Effect.sync(() => {
            gate = undefined;
          }),
          Deferred.succeed(release, undefined),
        ),
      };
    });
    return {
      host,
      app,
      store,
      deploy,
      handedOver: () => handedOver,
      refuseNext: (count: number) => {
        refusing = count;
      },
      holdEvents,
    } satisfies Held;
  });

const cleanupHandover = Effect.gen(function* () {
  const held = yield* heldHost({ databaseBytes: 1000 });
  yield* held.store("bld_full", 5000);
  yield* held.store("bld_emptied", 10);
  const first = yield* held.deploy("bld_full");
  const before = yield* held.host.records(held.app, { op: "health" });
  const gate = yield* held.holdEvents;
  const recheck = yield* Effect.forkChild(
    held.host.records(held.app, { op: "health", recheck: true }),
  );
  yield* gate.reached;
  const second = yield* held.deploy("bld_emptied");
  const afterDeploy = yield* held.host.records(held.app, { op: "health" });
  yield* gate.release;
  yield* Fiber.join(recheck);
  const afterRelease = yield* held.host.records(held.app, { op: "health" });
  const calls = yield* held.host.records(held.app, { op: "calls", filter: {} } as never);
  return { first, second, before, afterDeploy, afterRelease, calls };
});

const restartUnderAlarm = Effect.gen(function* () {
  const held = yield* heldHost({ wakeSpacingMs: 0, wakesPerHour: 100_000 });
  yield* held.store("bld_due", 10, 300);
  const deployed = yield* held.deploy("bld_due");
  const gate = yield* held.holdEvents;
  yield* gate.reached;
  yield* held.host.restart(held.app);
  yield* gate.release;
  yield* Effect.sleep("2 seconds");
  const calls = yield* held.host.records(held.app, { op: "calls", filter: {} } as never);
  return { deployed, calls };
});

const lateEarlierNotification = Effect.gen(function* () {
  const held = yield* heldHost({ wakeSpacingMs: 0, wakesPerHour: 100_000 });
  yield* held.store("bld_earlier", 10);
  yield* held.store("bld_later", 10, 300);
  yield* held.host.deploy(held.app, "bld_earlier", heldOwner);
  yield* held.host.deploy(held.app, "bld_later", heldOwner);
  yield* held.host.deployed(held.app, "bld_earlier");
  yield* Effect.sleep("2 seconds");
  const beforeLaterRecorded = held.handedOver();
  yield* held.host.deployed(held.app, "bld_later");
  yield* Effect.sleep("2 seconds");
  return { beforeLaterRecorded, afterLaterRecorded: held.handedOver() };
});

const wrongBuildCandidate = Effect.gen(function* () {
  const held = yield* heldHost({ databaseBytes: 1000 });
  yield* held.store("bld_kept", 10);
  yield* held.store("bld_candidate", 5000, null, "bld_stale");
  const kept = yield* held.deploy("bld_kept");
  const candidate = yield* held.host.deploy(held.app, "bld_candidate", heldOwner);
  const running = yield* held.host.running(held.app);
  const health = yield* held.host.records(held.app, { op: "health" });
  const calls = yield* held.host.records(held.app, { op: "calls", filter: {} } as never);
  return { kept, candidate, running, health, calls };
});

const idleKeepsOutboxRetry = Effect.gen(function* () {
  const held = yield* heldHost(
    { idleHoldMs: 0, idleGapMs: 500, wakeSpacingMs: 0, wakesPerHour: 100_000 },
    { eventsRetryForTestMs: 1500 },
  );
  yield* held.store("bld_quiet", 10, null, null, true);
  held.refuseNext(1);
  const deployed = yield* held.deploy("bld_quiet");
  yield* Effect.sleep("8 seconds");
  const calls = yield* held.host.records(held.app, { op: "calls", filter: {} } as never);
  return { deployed, handedOver: held.handedOver(), calls };
});

const failedCleanupPaced = Effect.gen(function* () {
  const held = yield* heldHost({ databaseBytes: 1000, wakeSpacingMs: 0, wakesPerHour: 100_000 });
  yield* held.store("bld_refusing", 5000, -1000, null, false, true);
  const deployed = yield* held.deploy("bld_refusing");
  yield* Effect.sleep("6 seconds");
  const calls = yield* held.host.records(held.app, { op: "calls", filter: {} } as never);
  return { deployed, calls };
});

const scenarios: Readonly<Record<string, Effect.Effect<unknown, unknown, Scope.Scope>>> = {
  "cleanup-handover": cleanupHandover,
  "restart-under-alarm": restartUnderAlarm,
  "late-earlier-notification": lateEarlierNotification,
  "wrong-build-candidate": wrongBuildCandidate,
  "idle-keeps-outbox-retry": idleKeepsOutboxRetry,
  "failed-cleanup-paced": failedCleanupPaced,
};

const name = process.argv[2];
const scenario = name === undefined ? undefined : scenarios[name];
if (scenario === undefined) {
  console.error(`usage: held-host.ts ${Object.keys(scenarios).join("|")}`);
  process.exit(2);
}
Effect.runPromise(
  Effect.scoped(scenario).pipe(
    Effect.provide(NodeServices.layer),
    Effect.timeout("120 seconds"),
  ) as never,
).then(
  (result) => {
    console.log(JSON.stringify(result));
    process.exit(0);
  },
  (error) => {
    console.error(String((error as Error)?.stack ?? error).slice(0, 4000));
    process.exit(1);
  },
);
