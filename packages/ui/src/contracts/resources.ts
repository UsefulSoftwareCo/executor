import type {
  AccountId,
  AppId,
  ConfigureWebhookSource,
  HostedWorkflow,
  Json,
  VersionId,
  WebhookId,
  WebhookSource,
  WebhookSourceSummary,
  WebhookSubscription,
  WorkflowRun,
  WorkflowRunId,
  WorkflowRunPage,
} from "@executor-js/sdk";
import { Effect, type Cause } from "effect";
import { Atom, type AsyncResult } from "effect/reactivity";
import type { Query } from "./dashboard.ts";
import { hydrated } from "./http.ts";
import { acknowledge, acknowledgedQuery } from "./mutations.ts";
import { pollingQuery, type PollingOptions } from "./polling.ts";

const pageSize = 20;
type Version = { readonly version: VersionId | undefined };
type Start = { readonly workflow: string; readonly input: Json; readonly key: string };
type Page = { readonly workflow: string | undefined; readonly cursor: WorkflowRunId | undefined };

interface ResourceClient<T, E> {
  readonly workflows: {
    readonly start: (request: {
      params: T;
      payload: Start & Version;
    }) => Effect.Effect<WorkflowRun, E>;
    readonly terminate: (request: {
      params: T & { run: WorkflowRunId };
    }) => Effect.Effect<WorkflowRun, E>;
  };
  readonly webhooks: {
    readonly reconcile: (request: {
      params: T & { subscription: WebhookId };
    }) => Effect.Effect<WebhookSubscription, E>;
    readonly configureSource: (request: {
      params: T & { account: AccountId };
      payload: typeof ConfigureWebhookSource.Type;
    }) => Effect.Effect<WebhookSource, E>;
  };
}

export const makeResourceAtoms = <R, E, T extends { readonly app: AppId }>(
  client: Effect.Effect<ResourceClient<T, E>, never, R> & { readonly runtime: Atom.AtomRuntime<R> },
  options: {
    readonly definitions: (request: {
      params: T;
      query: Version;
    }) => Query<readonly HostedWorkflow[], E>;
    readonly runs: (request: {
      params: T;
      query: Page & { limit: number };
    }) => Query<WorkflowRunPage, E>;
    readonly webhooks: (request: { params: T }) => Query<readonly WebhookSubscription[], E>;
    readonly sources: (request: { params: T }) => Query<readonly WebhookSourceSummary[], E>;
    readonly retainFailure?: (cause: Cause.Cause<E>) => boolean;
    readonly pollRuns: PollingOptions<AsyncResult.AsyncResult<WorkflowRunPage, E>>;
    readonly pollWebhooks: PollingOptions<
      AsyncResult.AsyncResult<readonly WebhookSubscription[], E>
    >;
  },
) => {
  type DefinitionKey = { readonly target: T } & Version;
  type StartKey = { readonly definition: DefinitionKey; readonly workflow: string };
  type PageKey = { readonly target: T } & Page;
  type RunKey = { readonly page: PageKey; readonly run: WorkflowRunId };
  type HookKey = { readonly target: T; readonly subscription: WebhookId };
  type SourceKey = { readonly target: T; readonly account: AccountId };

  const read = <A>(query: Query<A, E>) => acknowledgedQuery(query, options.retainFailure);
  const definitions = Atom.family(({ target, version }: DefinitionKey) =>
    read(options.definitions(hydrated({ params: target, query: { version } }))),
  );
  const runsSource = Atom.family(({ target, cursor, workflow }: PageKey) =>
    read(options.runs(hydrated({ params: target, query: { limit: pageSize, cursor, workflow } }))),
  );
  const runs = Atom.family((page: PageKey) => pollingQuery(runsSource(page), options.pollRuns));
  const starts = Atom.family(({ definition: { target, version } }: StartKey) =>
    client.runtime.fn((input: Start, get) =>
      Effect.gen(function* () {
        const api = yield* client;
        const payload = { ...input, version };
        const saved = yield* api.workflows.start({ params: target, payload });
        for (const workflow of [undefined, saved.workflow]) {
          const page = { target, workflow, cursor: undefined };
          acknowledge(get, runsSource(page), (current) => ({
            ...current,
            items: [saved, ...current.items.filter((run) => run.id !== saved.id)].slice(
              0,
              pageSize,
            ),
          }));
        }
        return saved;
      }),
    ),
  );
  const terminate = Atom.family(({ page, run }: RunKey) =>
    client.runtime.fn((_: void, get) =>
      Effect.gen(function* () {
        const api = yield* client;
        const saved = yield* api.workflows.terminate({ params: { ...page.target, run } });
        acknowledge(get, runsSource(page), (current) => ({
          ...current,
          items: current.items.map((item) => (item.id === saved.id ? saved : item)),
        }));
        return saved;
      }),
    ),
  );

  const hooksSource = Atom.family((params: T) => read(options.webhooks(hydrated({ params }))));
  const hooks = Atom.family((target: T) => pollingQuery(hooksSource(target), options.pollWebhooks));
  const reconcile = Atom.family(({ target, subscription }: HookKey) =>
    client.runtime.fn((_: void, get) =>
      Effect.gen(function* () {
        const api = yield* client;
        const saved = yield* api.webhooks.reconcile({ params: { ...target, subscription } });
        acknowledge(get, hooksSource(target), (rows) =>
          rows.map((row) => (row.id === saved.id ? saved : row)),
        );
        return saved;
      }),
    ),
  );
  const sources = Atom.family((params: T) => read(options.sources(hydrated({ params }))));
  const configure = Atom.family(({ target, account }: SourceKey) =>
    client.runtime.fn((payload: typeof ConfigureWebhookSource.Type, get) =>
      Effect.gen(function* () {
        const api = yield* client;
        const saved = yield* api.webhooks.configureSource({
          params: { ...target, account },
          payload,
        });
        acknowledge(get, sources(target), (rows) =>
          rows.map((row) => (row.account === saved.account ? { ...row, ...saved } : row)),
        );
        get.refresh(hooksSource(target));
        return saved;
      }),
    ),
  );

  const refreshResourceDiscovery = (
    get: Atom.FnContext,
    target: T,
    version: VersionId | undefined,
  ) => {
    get.refresh(definitions({ target, version }));
    get.refresh(hooksSource(target));
    get.refresh(sources(target));
  };
  const workflowBindings = (target: T, version: VersionId | undefined) => {
    const definition = { target, version };
    return {
      workflows: definitions(definition),
      start: (workflow: string) => starts({ definition, workflow }),
      runs: (workflow: string | undefined, cursor: WorkflowRunId | undefined) =>
        runs({ target, workflow, cursor }),
      terminate: (
        run: WorkflowRunId,
        workflow: string | undefined,
        cursor: WorkflowRunId | undefined,
      ) => terminate({ page: { target, workflow, cursor }, run }),
    };
  };
  const webhookBindings = (target: T) => ({
    query: hooks(target),
    retry: (subscription: WebhookId) => reconcile({ target, subscription }),
    sources: sources(target),
    configure: (account: AccountId) => configure({ target, account }),
  });
  return { workflowBindings, webhookBindings, refreshResourceDiscovery };
};
