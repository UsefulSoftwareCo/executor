import {
  checkWorkflowAccountsAs,
  pinnedWorkflowRun,
  requireWorkflowAccess,
  requireWorkflowReplayAccess,
  workflowAccessReads,
  workflowRunVisibleTo,
} from "./workflow-access.ts";
import { Effect } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedApi } from "../contracts/api.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { requireCurrentAppAccess } from "./resource-policy.ts";
import { actorManagerOwner, currentOwner, selectedApp } from "./access.ts";

export const hostedWorkflowHandlers = HttpApiBuilder.group(HostedApi, "workflows", (handlers) =>
  handlers
    .handle("definitions", ({ params, query }) =>
      Effect.gen(function* () {
        const owner = yield* currentOwner,
          executor = yield* Effect.flatten(HostedExecutor);
        const { accounts } = yield* selectedApp(executor, owner, params.app);
        return yield* executor.apps.workflows.list({ ...params, ...query, accounts });
      }),
    )
    .handle("start", ({ params, payload }) =>
      Effect.gen(function* () {
        const owner = yield* currentOwner,
          executor = yield* Effect.flatten(HostedExecutor);
        const { accounts } = yield* selectedApp(executor, owner, params.app);
        yield* requireWorkflowReplayAccess(executor, owner, params.app, payload);
        const run = yield* executor.apps.workflowRuns.start({ ...params, ...payload, accounts });
        yield* requireWorkflowAccess(executor, owner, params.app, run.id);
        return run;
      }),
    )
    .handle("get", ({ params }) =>
      Effect.gen(function* () {
        const owner = yield* currentOwner,
          executor = yield* Effect.flatten(HostedExecutor);
        yield* requireWorkflowAccess(executor, owner, params.app, params.run);
        return yield* executor.apps.workflowRuns.get(params);
      }),
    )
    .handle("list", ({ params, query }) =>
      Effect.gen(function* () {
        const owner = yield* currentOwner,
          executor = yield* Effect.flatten(HostedExecutor);
        const { actor } = yield* requireCurrentAppAccess(params.app, "use");
        const page = yield* executor.apps.workflowRuns.list({ ...params, ...query });
        const pinned = yield* Effect.forEach(
          page.items,
          (run) => pinnedWorkflowRun(executor, owner, params.app, run.id),
          { concurrency: 8 },
        );
        const visible = pinned.filter((saved) => workflowRunVisibleTo(actor, saved));
        const reads = yield* workflowAccessReads(
          params.app,
          actor,
          visible.map((saved) => saved.accounts),
        );
        const items = yield* Effect.filter(
          page.items.flatMap((run, index) => {
            const saved = pinned[index];
            return saved === undefined ? [] : [{ run, saved }];
          }),
          ({ saved }) =>
            workflowRunVisibleTo(actor, saved)
              ? checkWorkflowAccountsAs(owner, actor, reads, saved.accounts).pipe(
                  Effect.as(true),
                  Effect.catchTags({
                    OrganizationForbidden: () => Effect.succeed(false),
                    AccountNotFound: () => Effect.succeed(false),
                  }),
                )
              : Effect.succeed(false),
        );
        return { ...page, items: items.map(({ run }) => run) };
      }),
    )
    .handle("terminate", ({ params }) =>
      Effect.gen(function* () {
        const executor = yield* Effect.flatten(HostedExecutor),
          owner = yield* currentOwner;
        const saved = yield* requireWorkflowAccess(executor, owner, params.app, params.run);
        yield* actorManagerOwner(params.app, saved.actor);
        return yield* executor.apps.workflowRuns.terminate(params);
      }),
    ),
);
