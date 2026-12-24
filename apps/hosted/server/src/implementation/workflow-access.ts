import {
  WorkflowFailure,
  WorkflowRunId,
  AccountNotFound,
  type AccountId,
  type AppAccounts,
  type Executor,
  type PinnedWorkflowRun,
  type StartWorkflow,
  type OwnerId,
  type AppId,
} from "@executor-js/sdk/core";
import { Effect } from "effect";
import { CurrentUserId } from "../contracts/auth.ts";
import { OrganizationForbidden, organizationOwner } from "../contracts/organization.ts";
import {
  ownedAccountIds,
  policyDatabase,
  requireCurrentAppAccess,
  type LinkedAccount,
  type ResourceAuthority,
} from "./resource-policy.ts";
import { appLinkedAccounts } from "./app-accounts.ts";

export interface WorkflowAccessReads {
  readonly appLinks: ReadonlyArray<LinkedAccount>;
  readonly owned: ReadonlySet<AccountId>;
}
export const workflowAccessReads = (
  app: AppId,
  actor: ResourceAuthority,
  accounts: readonly AppAccounts[],
) =>
  Effect.gen(function* () {
    const user = [...new Set(accounts.flatMap((each) => Object.values(each.user ?? {}).flat()))];
    const appScoped = accounts.some((each) =>
      Object.values(each.app).some((ids) => ids.length > 0),
    );
    const [appLinks, owned] = yield* Effect.all(
      [
        appScoped ? appLinkedAccounts(yield* policyDatabase, [app]) : Effect.succeed([]),
        ownedAccountIds(user, actor),
      ],
      { concurrency: "unbounded" },
    );
    return { appLinks, owned } satisfies WorkflowAccessReads;
  });
export const checkWorkflowAccountsAs = (
  owner: OwnerId,
  actor: ResourceAuthority,
  reads: WorkflowAccessReads,
  accounts: AppAccounts,
) =>
  Effect.gen(function* () {
    for (const ids of Object.values(accounts.user ?? {}))
      for (const account of ids) {
        if (!reads.owned.has(account)) return yield* new OrganizationForbidden();
        if (owner !== organizationOwner(actor.organization))
          return yield* new AccountNotFound({ account });
      }
    for (const [requirement, ids] of Object.entries(accounts.app))
      for (const account of ids)
        if (!reads.appLinks.some((link) => link.requirement === requirement && link.id === account))
          return yield* new OrganizationForbidden();
  });
const runNotFound = () => new WorkflowFailure({ reason: "not_found", retryable: false });
export const pinnedWorkflowRun = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  run: WorkflowRunId,
) =>
  executor.apps.workflowRuns
    .pinned({ owner, app, run })
    .pipe(Effect.catchTag("AppNotFound", () => Effect.fail(runNotFound())));
export const readableWorkflowRuns = <Run extends { readonly id: WorkflowRunId }>(
  executor: Pick<Executor, "apps">,
  owner: OwnerId,
  app: AppId,
  actor: ResourceAuthority,
  runs: ReadonlyArray<Run>,
) =>
  Effect.gen(function* () {
    const pinned = yield* executor.apps
      .pinnedWorkflowRuns({ owner, app, runs: runs.map((run) => run.id) })
      .pipe(Effect.catchTag("AppNotFound", () => Effect.fail(runNotFound())));
    const visible = pinned.filter((saved) => workflowRunVisibleTo(actor, saved));
    const reads = yield* workflowAccessReads(
      app,
      actor,
      visible.map((saved) => saved.accounts),
    );
    const items = yield* Effect.filter(
      runs.flatMap((run, index) => {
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
    return items.map(({ run }) => run);
  });
export const requireWorkflowAccess = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  run: string,
) =>
  Effect.gen(function* () {
    const { actor } = yield* requireCurrentAppAccess(app, "use");
    return yield* workflowRunAccessAs(executor, owner, app, actor, run);
  });
export const workflowRunAccessAs = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  actor: ResourceAuthority,
  run: string,
) =>
  Effect.gen(function* () {
    const saved = yield* pinnedWorkflowRun(executor, owner, app, WorkflowRunId.make(run));
    if (!workflowRunVisibleTo(actor, saved)) return yield* new OrganizationForbidden();
    const reads = yield* workflowAccessReads(app, actor, [saved.accounts]);
    yield* checkWorkflowAccountsAs(owner, actor, reads, saved.accounts);
    return saved;
  });
export const workflowRunVisibleTo = (
  actor: ResourceAuthority,
  saved: Pick<PinnedWorkflowRun, "actor">,
) => saved.actor === null || saved.actor === actor.user;

export const requireWorkflowReplayAccess = (
  executor: Executor,
  owner: OwnerId,
  app: AppId,
  input: Pick<typeof StartWorkflow.Type, "key">,
) =>
  Effect.gen(function* () {
    if (input.key === undefined) return;
    const actor = (yield* CurrentUserId) ?? null;
    const page = yield* executor.apps.workflowRuns.list({ app, key: input.key, limit: 100 });
    for (const item of page.items) {
      const pinned = yield* executor.apps.workflowRuns.pinned({ owner, app, run: item.id });
      if (pinned.actor !== actor) continue;
      yield* requireWorkflowAccess(executor, owner, app, item.id);
      return;
    }
  });
