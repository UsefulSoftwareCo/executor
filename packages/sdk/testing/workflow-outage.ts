import type { WorkflowDriver } from "apps/contracts";
import { Effect, Fiber, Redacted, Result } from "effect";
import { TestClock } from "effect/testing";
import { OAuthReconnectRequired, OAuthRenewalFailed } from "../src/contracts/oauth.ts";
import { StorageError } from "../src/contracts/shared.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { makeWorkflowRuns } from "../src/implementation/workflows.ts";
import {
  accountOf,
  backgroundApp,
  backgroundApps,
  backgroundDatabase,
  openBackgroundStorage,
} from "./background-apps.ts";

const account = accountOf("desk");
const failures = {
  "sign-in service down": () => new OAuthRenewalFailed({ account, reason: "service_unavailable" }),
  "storage down": () => new StorageError(),
  "sign-in ended": () => new OAuthReconnectRequired({ account }),
};

export const runThroughOutage = (outage: {
  readonly failure: keyof typeof failures;
  readonly at: "opening the run" | "a step";
  readonly lasts: "a moment" | "for good";
}) =>
  Effect.gen(function* () {
    const storage = yield* openBackgroundStorage;
    const apps = yield* backgroundApps({ owner: "owner_acme", storage });
    yield* apps.connect("desk");
    let reads = 0;
    let failsFrom = Number.POSITIVE_INFINITY;
    const readAccounts = () =>
      Effect.suspend(() => {
        reads += 1;
        return reads === failsFrom || (outage.lasts === "for good" && reads > failsFrom)
          ? Effect.fail(failures[outage.failure]())
          : Effect.succeed([() => ({})]);
      });
    const { runs, host } = makeWorkflowRuns(
      storage,
      {
        workflow: ({
          command,
          workflow,
        }: {
          readonly command: { readonly operation: string; readonly input: unknown };
          readonly workflow: {
            readonly driver: WorkflowDriver;
            readonly resolve: () => ReturnType<WorkflowDriver["do"]>;
          };
        }) =>
          command.operation === "workflow-run"
            ? workflow.driver.do("send", { retries: { limit: 2, delay: 1 } }, () =>
                workflow.resolve().pipe(Effect.as("sent")),
              )
            : Effect.succeed(command.input),
      } as never,
      readAccounts as never,
      yield* aesGcmCredentials(Redacted.make("0".repeat(64)), globalThis.crypto),
      yield* hostCrypto,
      { hostApi: () => undefined } as never,
      {
        start: () => Effect.void,
        status: () => Effect.succeed({ status: "running" }),
        terminate: () => Effect.void,
      },
    );
    const run = yield* runs.start({
      app: backgroundApp,
      accounts: { app: { team: [account] } },
      workflow: "nightly",
      input: {},
      key: "once",
    });
    reads = 0;
    failsFrom = outage.at === "opening the run" ? 1 : 2;
    let tries = 0;
    const engine = {
      do: (_name, _options, work) =>
        Effect.suspend(() => {
          tries += 1;
          return work();
        }).pipe(Effect.retry({ times: 2, while: (error) => error.retryable })),
      sleep: () => Effect.void,
      sleepUntil: () => Effect.void,
    } as WorkflowDriver;
    const executing = yield* host.execute(run.id, engine).pipe(Effect.result, Effect.forkChild);
    while (executing.pollUnsafe() === undefined) {
      yield* TestClock.withLive(Effect.sleep("2 millis"));
      yield* TestClock.adjust("1 second");
    }
    const result = yield* Fiber.join(executing);
    const saved = yield* apps.db.findFirst("workflowRuns", {
      where: (b) => b("id", "=", run.id),
    });
    return {
      ok: Result.isSuccess(result),
      status: saved?.status,
      failure: saved?.failure ?? null,
      reads,
      tries,
    };
  }).pipe(Effect.provide(backgroundDatabase));
