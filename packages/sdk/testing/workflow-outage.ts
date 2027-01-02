import type { WorkflowDriver, WorkflowExecution } from "apps/contracts";
import { WorkflowFailure } from "apps/contracts";
import { Effect, Fiber, Redacted, Result } from "effect";
import { TestClock } from "effect/testing";
import { AccountNotFound } from "../src/contracts/account.ts";
import { OAuthReconnectRequired, OAuthRenewalFailed } from "../src/contracts/oauth.ts";
import { StorageError } from "../src/contracts/shared.ts";
import type { AppInvocation } from "../src/implementation/app-runner.ts";
import { aesGcmCredentials } from "../src/implementation/credentials.ts";
import { hostCrypto } from "../src/implementation/host-crypto.ts";
import { AccountUseRefused, keepingSignIn } from "../src/implementation/oauth.ts";
import {
  remoteAppRunner,
  type RemoteCapabilities,
  serveAppRunner,
} from "../src/implementation/remote-app-runner.ts";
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
  "renewal timed out": () => new OAuthRenewalFailed({ account, reason: "service_unavailable" }),
  "service limits requests": () => new OAuthRenewalFailed({ account, reason: "rate_limited" }),
  "renewal refused, sign-in kept": () =>
    keepingSignIn(new OAuthReconnectRequired({ account, refused: "client_rejected" }), true),
  "storage down": () => new StorageError(),
  "something unknown": () => new Error("synthetic"),
  "sign-in ended": () => new OAuthReconnectRequired({ account }),
  "account missing": () => new AccountNotFound({ account }),
  "use refused": () => new AccountUseRefused(),
};
const auth = { key: { type: "secrets", label: "Key", fields: {} } };
const engineDefault = { limit: 5 };
export interface Outage {
  readonly failure: keyof typeof failures;
  readonly at:
    | "opening the run"
    | "a step with retries"
    | "a step without retries"
    | "a step that calls the app";
  readonly lasts: "a moment" | "for good";
}

interface AppCommand {
  readonly operation: string;
  readonly input: unknown;
  readonly name: string;
}

const openOutageRuns = Effect.gen(function* () {
  const storage = yield* openBackgroundStorage;
  const apps = yield* backgroundApps({ owner: "owner_acme", storage });
  yield* apps.connect("desk");
  let reads = 0;
  let failing: { readonly outage: Outage; readonly from: number } | undefined;
  let done: Array<string> = [];
  const readAccounts = () =>
    Effect.suspend(() => {
      reads += 1;
      return failing !== undefined &&
        (reads === failing.from || (failing.outage.lasts === "for good" && reads > failing.from))
        ? Effect.fail(failures[failing.outage.failure]())
        : Effect.succeed([
            () => ({ id: account, provider: { name: "Desk", auth }, method: "key", fields: {} }),
          ]);
    });
  const appCode = (command: AppCommand, workflow: WorkflowExecution) => {
    const at = failing?.outage.at;
    const options = at === "a step without retries" ? {} : { retries: { limit: 2, delay: 1 } };
    const step = (name: string) =>
      workflow.driver.do(name, options, () =>
        at === "a step that calls the app"
          ? workflow.invoke({ kind: "query", name, input: {}, stepId: name, timeout: 60_000 })
          : Effect.andThen(
              workflow.resolve(),
              Effect.sync(() => {
                done.push(name);
                return name;
              }),
            ),
      );
    return Effect.andThen(step("fetch"), step("send"));
  };
  const appProcess = serveAppRunner(
    {
      invoke: ({ command }, { workflow }) =>
        workflow === undefined
          ? Effect.die("no workflow")
          : appCode(command as unknown as AppCommand, workflow).pipe(
              Effect.match({
                onSuccess: (value) => ({ ok: true, value }),
                onFailure: ({ reason, retryable }) => ({ ok: false, reason, retryable }),
              }),
            ),
      declare: () => Effect.die("unused"),
    },
    () => Effect.die("unused"),
  );
  const hosted = remoteAppRunner({
    invoke: (encoded: string, capabilities: RemoteCapabilities) =>
      appProcess.invoke(encoded, capabilities),
    declare: () => Effect.die("unused"),
  } as unknown as Parameters<typeof remoteAppRunner>[0]);
  const { runs, host } = makeWorkflowRuns(
    storage,
    {
      workflow: ({
        command,
        workflow,
      }: {
        readonly command: AppCommand;
        readonly workflow: WorkflowExecution;
      }) =>
        command.operation !== "workflow-run"
          ? Effect.succeed(command.input)
          : hosted
              .invoke(
                {
                  app: backgroundApp,
                  build: "bld_any",
                  database: false,
                  accounts: { app: {}, user: {} },
                  headers: {},
                  command,
                } as unknown as AppInvocation,
                {
                  load: () => Promise.reject(new Error("unused")),
                  elicit: null,
                  controls: null,
                  workflow,
                },
              )
              .pipe(
                Effect.flatMap((answer) => {
                  const ended = answer as
                    | { readonly ok: true; readonly value: string }
                    | ({ readonly ok: false } & Pick<WorkflowFailure, "reason" | "retryable">);
                  return ended.ok
                    ? Effect.succeed(ended.value)
                    : Effect.fail(
                        new WorkflowFailure({ reason: ended.reason, retryable: ended.retryable }),
                      );
                }),
              ),
      call: ({ tool }: { readonly tool: string }) =>
        Effect.sync(() => {
          done.push(tool);
          return tool;
        }),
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
  const engine = {
    do: (_name, { retries = engineDefault }, work) =>
      Effect.suspend(work).pipe(
        Effect.retry({ times: retries.limit, while: (error) => error.retryable }),
      ),
    sleep: () => Effect.void,
    sleepUntil: () => Effect.void,
  } as WorkflowDriver;
  return (outage: Outage) =>
    Effect.gen(function* () {
      failing = undefined;
      const run = yield* runs.start({
        app: backgroundApp,
        accounts: { app: { team: [account] } },
        workflow: "nightly",
        input: {},
        key: `${outage.failure} at ${outage.at}, ${outage.lasts}`,
      });
      reads = 0;
      done = [];
      failing = { outage, from: outage.at === "opening the run" ? 1 : 3 };
      const executing = yield* host.execute(run.id, engine).pipe(Effect.result, Effect.forkChild);
      let seconds = 0;
      while (executing.pollUnsafe() === undefined) {
        yield* TestClock.withLive(Effect.sleep("2 millis"));
        if (executing.pollUnsafe() !== undefined) break;
        yield* TestClock.adjust("1 second");
        seconds += 1;
      }
      const result = yield* Fiber.join(executing);
      const saved = yield* apps.db.findFirst("workflowRuns", {
        where: (b) => b("id", "=", run.id),
      });
      return {
        ok: Result.isSuccess(result),
        status: saved?.status,
        failure: saved?.failure ?? null,
        done,
        reads,
        seconds,
      };
    });
});

type OutageRuns = Effect.Success<typeof openOutageRuns>;

export const withOutageRuns = <A, E, R>(use: (through: OutageRuns) => Effect.Effect<A, E, R>) =>
  openOutageRuns.pipe(Effect.flatMap(use), Effect.provide(backgroundDatabase));
