/**
 * A fixture for whose a run is: a workflow that names its member with `Session.RunsFor`, a run it
 * starts, a run a member's call starts without naming anyone, and a run an account hook starts.
 */
import { Accounts, Provider, Session } from "apps";
import { Effect, Layer, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Workflow } from "effect/workflow";

const Service = Provider.apiKey({ name: "Service", label: "API key", hosts: ["service.example"] });
export const accounts = Accounts.declare({ user: { service: Service }, app: {} });

const Child = Workflow.make("Child", {
  payload: { id: Schema.String },
  idempotencyKey: ({ id }) => id,
});

const Owned = Workflow.make("Owned", {
  payload: { id: Schema.String, userId: Schema.optionalKey(Schema.String) },
  idempotencyKey: ({ id }) => id,
}).annotate(Session.RunsFor, "userId");

export const hooks = Accounts.hooks(accounts, {
  onLink: (event) => Child.execute({ id: `hook-${event.id}` }, { discard: true }),
});

const body = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) => request.json);

export const app = Layer.mergeAll(
  Child.toLayer(() => Effect.void),
  Owned.toLayer(({ id }) => Effect.asVoid(Child.execute({ id: `child-${id}` }, { discard: true }))),
  HttpRouter.add(
    "POST",
    "/start-owned",
    Effect.gen(function* () {
      const payload = (yield* body) as { readonly id: string; readonly userId?: string };
      const executionId = yield* Owned.execute(payload, { discard: true });
      return HttpServerResponse.jsonUnsafe({ executionId });
    }).pipe(Effect.orDie),
  ),
  HttpRouter.add(
    "POST",
    "/start-child",
    Effect.gen(function* () {
      const { id } = (yield* body) as { readonly id: string };
      const executionId = yield* Child.execute({ id }, { discard: true });
      return HttpServerResponse.jsonUnsafe({ executionId });
    }).pipe(Effect.orDie),
  ),
);
