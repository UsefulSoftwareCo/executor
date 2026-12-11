/**
 * Who is calling. The caller arrives with each request, in a header that
 * Executor sets and strips from outside requests, so `current` works in a
 * route, a tool call and anything else handling a request. Background work
 * (a scheduled job, a workflow) has no caller: there `current` fails with
 * `NoSession`.
 */
import { Context, Effect, Option, Schema } from "effect";
import { HttpServerRequest } from "effect/http";
import { IDENTITY_HEADER } from "./contract.ts";

export const User = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
});
export type User = typeof User.Type;

export const Organization = Schema.Struct({ id: Schema.String });
export type Organization = typeof Organization.Type;

/** The signed-in caller of the current request. */
export class Session extends Schema.Class<Session>("apps/Session")({
  user: User,
  organization: Organization,
  /** The caller's role in the organization, where the host knows one. */
  role: Schema.optionalKey(Schema.Literals(["owner", "admin", "member"])),
}) {}

/** Nobody is signed in: there is no request, or the request has no caller. */
export class NoSession extends Schema.TaggedError<NoSession>()("NoSession", {
  message: Schema.String,
}) {}

const decodeIdentity = Schema.decodeUnknownOption(Schema.fromJsonString(Session));

/** The caller an identity header names, by the same rule as `current`, or none. */
export const fromHeader = (header: string | null | undefined): Option.Option<Session> =>
  header === null || header === undefined ? Option.none() : decodeIdentity(header);

/** The caller of the current request, from the request's identity header. */
export const current: Effect.Effect<Session, NoSession> = Effect.gen(function* () {
  const request = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
  if (Option.isNone(request)) {
    return yield* new NoSession({ message: "No request: background work has no caller" });
  }
  const header = request.value.headers[IDENTITY_HEADER];
  if (header === undefined) {
    return yield* new NoSession({ message: "Nobody is signed in" });
  }
  const session = decodeIdentity(header);
  if (Option.isNone(session)) {
    return yield* new NoSession({ message: "The request's identity could not be read" });
  }
  return session.value;
});

/**
 * Names the payload field that holds the member a workflow's runs are for:
 * `Workflow.make("Digest", { payload: { userId: Schema.String, ... } }).annotate(Session.RunsFor, "userId")`.
 * Every start of the workflow is recorded for that member, apart from who called it. A run started
 * from another run, or from an account hook, is recorded for that run's member or the hook account's
 * member without it. It labels the run's record only: `current` and an account's `mine` do not change.
 */
export const RunsFor = Context.Reference<string | undefined>("apps/Session/RunsFor", {
  defaultValue: () => undefined,
});
