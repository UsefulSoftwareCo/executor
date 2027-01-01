import { Effect, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { StorageError } from "@executor-js/sdk/core";
import type { Broker } from "./accounts.ts";
import type { Settings } from "./settings.ts";
import type { AccountEvents } from "./account-events.ts";
import {
  ACCOUNT_LINE_HEADER,
  type RemovalAnswer,
  readAccountLine,
} from "../contracts/capability-paths.ts";
import { AppEventsCall, type RecordAppEvents } from "../contracts/app-events.ts";

const Owner = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user"), userId: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("app") }),
]);
const Ref = Schema.Struct({
  name: Schema.String,
  owner: Owner,
  accountId: Schema.optionalKey(Schema.String),
});
const TokenCall = Schema.Struct({
  account: Ref,
  use: Schema.Struct({
    caller: Schema.NullOr(Schema.String),
    hostCaller: Schema.optionalKey(Schema.NullOr(Schema.String)),
    hostCall: Schema.optionalKey(Schema.String),
    delivering: Schema.optionalKey(Schema.NullOr(Schema.String)),
    checking: Schema.optionalKey(Schema.Boolean),
    pins: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ by: Schema.String, accounts: Schema.Array(Schema.String) })),
    ),
  }),
});
const OwnersCall = Schema.Struct({ name: Schema.String });
const ListCall = Schema.Struct({ name: Schema.String, owner: Owner });
const RejectedCall = Schema.Struct({ account: Ref, token: Schema.String });
const StartCall = Schema.Struct({ owner: Schema.NullOr(Schema.String) });
const EventStart = Schema.Struct({ id: Schema.String });
const EventRelease = Schema.Struct({ id: Schema.String, claim: Schema.String });
const Profile = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ok"),
    info: Schema.Record(Schema.String, Schema.String),
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    kind: Schema.Literals([
      "unauthorized",
      "forbidden",
      "rate_limited",
      "unavailable",
      "rejected",
      "unverified",
    ]),
    message: Schema.String,
  }),
  Schema.Struct({ status: Schema.Literal("unchecked") }),
]);
const EventResult = Schema.Struct({
  id: Schema.String,
  claim: Schema.String,
  result: Schema.Union([
    Schema.Struct({ ok: Schema.Literal(true), profile: Schema.optionalKey(Profile) }),
    Schema.Struct({
      ok: Schema.Literal(false),
      error: Schema.Struct({ reason: Schema.String, message: Schema.String }),
      profile: Schema.optionalKey(Profile),
    }),
  ]),
});

const route =
  /^\/apps\/([^/]+)\/(accounts\/(token|owners|list|rejected)|settings\/read|events\/(due|start|release|result)|app-events\/(record)|starts\/(allowed)|removal\/(begin|finish|late))$/u;

const LateRemoval = Schema.Struct({
  failures: Schema.Int,
  since: Schema.Int,
  step: Schema.String,
});
export type LateRemoval = typeof LateRemoval.Type;

export interface Removals {
  readonly begin: (app: string) => Effect.Effect<Pick<RemovalAnswer, "keep">, unknown>;
  readonly finish: (app: string) => Effect.Effect<void, unknown>;
  readonly late: (app: string, details: LateRemoval) => Effect.Effect<void>;
}

const SaysItsRestorePoint = Schema.Struct({ restorePoint: Schema.NullOr(Schema.String) });

// external: an app host of an earlier version doesn't say its restore point and would delete what it is asked to keep.
const beginRemoval = (removals: Removals, app: string, body: unknown) =>
  Effect.gen(function* () {
    const { keep } = yield* removals.begin(app);
    if (keep) yield* Schema.decodeUnknownEffect(SaysItsRestorePoint)(body);
    return { keep };
  });

const takeStep = (
  removals: Removals,
  app: string,
  step: string,
  body: unknown,
): Effect.Effect<RemovalAnswer | null, unknown> =>
  step === "begin"
    ? beginRemoval(removals, app, body)
    : step === "finish"
      ? Effect.as(removals.finish(app), null)
      : Effect.flatMap(Schema.decodeUnknownEffect(LateRemoval)(body), (details) =>
          Effect.as(removals.late(app, details), null),
        );

const removalAnswer = (removals: Removals, app: string, step: string, body: unknown) =>
  takeStep(removals, app, step, body).pipe(
    Effect.map((value) => HttpServerResponse.jsonUnsafe({ ok: true, value })),
    Effect.catch((error) =>
      Effect.as(
        Effect.logWarning("A step of an app's removal failed; the app host tries it again", {
          app,
          step,
          error: String(error),
        }),
        HttpServerResponse.empty({ status: 503 }),
      ),
    ),
    Effect.withSpan("apps-host.removal", {
      attributes: { app, "executor.app.removal.step": step },
    }),
  );

export const removalRoute = (removals: Removals) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const match = route.exec(new URL(request.url, "http://control.internal").pathname);
    if (match?.[1] === undefined || match[7] === undefined) return undefined;
    return yield* removalAnswer(
      removals,
      decodeURIComponent(match[1]),
      match[7],
      yield* request.json,
    );
  });

export type MayStart = (app: string, owner: string | null) => Effect.Effect<boolean, StorageError>;

const startAnswer = (allowed: boolean) => HttpServerResponse.jsonUnsafe({ allowed });

const notRecorded = (message: string) =>
  HttpServerResponse.jsonUnsafe({ ok: false, error: { reason: "Unavailable", message } });

const appEventsAnswer = (record: RecordAppEvents | undefined, app: string, body: unknown) =>
  Effect.gen(function* () {
    if (record === undefined) return notRecorded("This Executor does not record app events yet.");
    const call = yield* Schema.decodeUnknownEffect(AppEventsCall)(body);
    return yield* record(app, call.events).pipe(
      Effect.map((recorded) => HttpServerResponse.jsonUnsafe({ ok: true, value: recorded })),
      Effect.catchTag("AppEventsNotRecorded", (error) =>
        Effect.succeed(notRecorded(error.message)),
      ),
    );
  });

export const capabilityRoute = (options: {
  readonly broker: Broker;
  readonly settings: Settings;
  readonly events: AccountEvents;
  readonly mayStart: MayStart;
  readonly appEvents?: RecordAppEvents | undefined;
}) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://control.internal");
    const match = route.exec(url.pathname);
    if (match === null || match[1] === undefined || match[7] !== undefined) return undefined;
    const app = decodeURIComponent(match[1]);
    const body = yield* request.json;
    if (match[5] !== undefined)
      return yield* appEventsAnswer(options.appEvents, app, body).pipe(
        Effect.catchTag("SchemaError", () =>
          Effect.succeed(HttpServerResponse.empty({ status: 400 })),
        ),
      );
    if (match[6] !== undefined)
      return yield* Schema.decodeUnknownEffect(StartCall)(body).pipe(
        Effect.flatMap(({ owner }) => options.mayStart(app, owner)),
        Effect.map(startAnswer),
        Effect.catchTag("SchemaError", () =>
          Effect.succeed(HttpServerResponse.empty({ status: 400 })),
        ),
        Effect.catchTag("StorageError", () =>
          Effect.succeed(HttpServerResponse.empty({ status: 503 })),
        ),
      );
    const operation = match[3];
    const line = readAccountLine(request.headers[ACCOUNT_LINE_HEADER]);
    const traced = <A, E, R>(work: Effect.Effect<A, E, R>) =>
      operation === undefined
        ? work
        : Effect.withSpan(work, "apps-host.accounts.request", {
            attributes: {
              app,
              "executor.account.operation": operation,
              ...(line === undefined
                ? {}
                : {
                    "executor.account.line.waited_ms": line.waitedMs,
                    "executor.account.line.open": line.open,
                    "executor.account.line.waiting": line.waiting,
                    "executor.account.line.refused": line.refused,
                  }),
            },
          });
    const answer = yield* Effect.gen(function* () {
      switch (operation) {
        case "token": {
          const call = yield* Schema.decodeUnknownEffect(TokenCall)(body);
          return yield* options.broker.token(app, call.account, call.use);
        }
        case "owners": {
          const call = yield* Schema.decodeUnknownEffect(OwnersCall)(body);
          return yield* options.broker.owners(app, call.name);
        }
        case "list": {
          const call = yield* Schema.decodeUnknownEffect(ListCall)(body);
          return yield* options.broker.list(app, call.name, call.owner);
        }
        case "rejected": {
          const call = yield* Schema.decodeUnknownEffect(RejectedCall)(body);
          return yield* options.broker.rejected(app, call.account, call.token);
        }
        default:
          if (match[4] === "due") return yield* options.events.due(app);
          if (match[4] === "start") {
            const call = yield* Schema.decodeUnknownEffect(EventStart)(body);
            return yield* options.events.start(app, call.id);
          }
          if (match[4] === "release") {
            const call = yield* Schema.decodeUnknownEffect(EventRelease)(body);
            return yield* options.events.release(app, call.id, call.claim);
          }
          if (match[4] === "result") {
            const call = yield* Schema.decodeUnknownEffect(EventResult)(body);
            return yield* options.events.result(app, call.id, call.result, call.claim);
          }
          return yield* options.settings.read(app);
      }
    }).pipe(
      traced,
      Effect.map((result) => HttpServerResponse.jsonUnsafe(result)),
      Effect.catchTag("SchemaError", () =>
        Effect.succeed(HttpServerResponse.empty({ status: 400 })),
      ),
      Effect.catchTag("StorageError", () =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe({
            ok: false,
            error: { reason: "Unavailable", message: "Executor could not read its saved data" },
          }),
        ),
      ),
    );
    return answer;
  });

const notHere = {
  ok: false,
  error: {
    reason: "Unavailable",
    message: "Accounts are not available on this Executor yet.",
  },
} as const;

export const withoutAccountsRoute = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const match = route.exec(new URL(request.url, "http://control.internal").pathname);
  if (match === null || match[7] !== undefined) return undefined;
  if (match[5] !== undefined) return notRecorded("This Executor does not record app events yet.");
  if (match[6] !== undefined) return startAnswer(true);
  if (match[3] !== undefined) return HttpServerResponse.jsonUnsafe(notHere);
  if (match[4] === "due") return HttpServerResponse.jsonUnsafe({ events: [], next: null });
  if (match[4] === "start") return HttpServerResponse.jsonUnsafe({ deliver: false });
  if (match[4] === "release") return HttpServerResponse.jsonUnsafe({ released: false });
  if (match[4] === "result") return HttpServerResponse.jsonUnsafe({ next: null });
  return HttpServerResponse.jsonUnsafe({
    ok: true,
    value: { values: {}, version: "none", url: null },
  });
});
