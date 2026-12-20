import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import {
  AccountId,
  AppId,
  VersionId,
  WebhookId,
  WorkflowRunId,
  type WebhookSubscription,
  type WorkflowRun,
} from "@executor-js/sdk";
import { makeResourceAtoms } from "@executor-js/ui/contracts/resources";
import { Cause, Effect, Layer, Option } from "effect";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import declarations from "./resource-atoms.verifies.ts";

const app = AppId.make("app_resource");
const target = { organization: "first", app };
const other = { organization: "second", app };
const version = VersionId.make("dpl_current");
const saved: WorkflowRun = {
  app,
  version,
  workflow: "publish",
  createdAt: "2026-12-17T00:00:00.000Z",
  id: WorkflowRunId.make("wfr_started"),
  status: "queued",
};
type Failure = "denied" | "offline";

const fixture = () => {
  const starts: object[] = [];
  const api = {
    workflows: {
      start: (request: object) =>
        Effect.sync(() => {
          starts.push(request);
          return saved;
        }),
      terminate: () => Effect.die("unexpected termination"),
    },
    webhooks: {
      reconcile: () => Effect.die("unexpected retry"),
      configureSource: () => Effect.die("unexpected configuration"),
    },
  };
  const subscriptions = Atom.make<AsyncResult.AsyncResult<readonly WebhookSubscription[], Failure>>(
    AsyncResult.success([]),
  );
  const resources = makeResourceAtoms<never, Failure, typeof target>(
    Object.assign(Effect.succeed(api), { runtime: Atom.runtime(Layer.empty) }),
    {
      definitions: () => Atom.make(AsyncResult.success([])),
      runs: () => Atom.make(AsyncResult.success({ items: [] })),
      webhooks: () => Atom.readable((get) => get(subscriptions)),
      sources: () => Atom.make(AsyncResult.success([])),
      retainFailure: (cause) => !Option.contains(Cause.findErrorOption(cause), "denied"),
      pollRuns: {},
      pollWebhooks: {},
    },
  );
  return { resources, subscriptions, starts };
};

tests(declarations, {
  "scoped-first-pages": property(
    {},
    () =>
      Effect.gen(function* () {
        const { resources, starts } = fixture();
        const registry = AtomRegistry.make();
        yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()));
        const workflows = resources.workflowBindings(target, version);
        const all = workflows.runs(undefined, undefined);
        const selected = workflows.runs(saved.workflow, undefined);
        const unrelated = [
          workflows.runs("archive", undefined),
          workflows.runs(saved.workflow, WorkflowRunId.make("wfr_previous")),
          resources.workflowBindings(other, version).runs(undefined, undefined),
        ];
        for (const page of [all, selected, ...unrelated]) registry.mount(page);
        const start = workflows.start(saved.workflow);
        expect(resources.workflowBindings({ ...target }, version).start(saved.workflow)).toBe(
          start,
        );
        expect(resources.workflowBindings(target, undefined).start(saved.workflow)).not.toBe(start);
        expect(resources.workflowBindings(other, version).start(saved.workflow)).not.toBe(start);
        const input = { workflow: saved.workflow, input: {}, key: "once" };
        registry.set(start, input);
        yield* AtomRegistry.getResult(registry, start, { suspendOnWaiting: true });
        expect(starts).toEqual([{ params: target, payload: { ...input, version } }]);
        for (const page of [all, selected])
          expect(yield* AtomRegistry.getResult(registry, page)).toEqual({ items: [saved] });
        for (const page of unrelated)
          expect(yield* AtomRegistry.getResult(registry, page)).toEqual({ items: [] });
      }).pipe(Effect.scoped, Effect.orDie),
    { runs: 1 },
  ),
  "scoped-webhooks": property(
    {},
    () =>
      Effect.sync(() => {
        const { resources, subscriptions } = fixture();
        const registry = AtomRegistry.make();
        const hooks = resources.webhookBindings(target);
        const second = resources.webhookBindings(other);
        const id = WebhookId.make("whk_test");
        const account = AccountId.make("acc_source");
        expect(resources.webhookBindings({ ...target }).query).toBe(hooks.query);
        expect(second.query).not.toBe(hooks.query);
        expect(second.retry(id)).not.toBe(hooks.retry(id));
        expect(second.sources).not.toBe(hooks.sources);
        expect(second.configure(account)).not.toBe(hooks.configure(account));
        registry.mount(hooks.query);
        registry.set(subscriptions, AsyncResult.fail("offline"));
        expect(AsyncResult.isFailure(registry.get(hooks.query))).toBe(true);
        expect(AsyncResult.value(registry.get(hooks.query))).toEqual(Option.some([]));
        registry.set(subscriptions, AsyncResult.fail("denied"));
        expect(AsyncResult.isFailure(registry.get(hooks.query))).toBe(true);
        expect(AsyncResult.value(registry.get(hooks.query))).toEqual(Option.none());
        registry.dispose();
      }),
    { runs: 1 },
  ),
});
