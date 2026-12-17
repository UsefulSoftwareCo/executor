import {
  ConnectionAccessInvalid,
  ConnectionNotFound,
  type Connection,
  type ConnectionApp,
} from "@executor-js/mcp-auth/connections";
import { mcpResource } from "@executor-js/mcp-auth";
import { appsHostAgentAccounts } from "@executor-js/apps-host/portable";
import {
  NewFormatAppAccounts,
  accountNeeds,
  hasDeclaredAccounts,
  type App,
  StorageError,
  type Executor,
  type OwnerId,
} from "@executor-js/sdk/core";
import { Effect, Schema } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { HostedApi } from "../contracts/api.ts";
import { CurrentUserId } from "../contracts/auth.ts";
import { HostedExecutor } from "../contracts/executor.ts";
import { McpAuthentication, McpOAuthServer } from "../contracts/mcp.ts";
import { CurrentOrganization, OrganizationForbidden } from "../contracts/organization.ts";
import { ScheduleWakeup } from "../contracts/schedules.ts";
import { checkAccounts, currentOwner, usableApp } from "./access.ts";
import { addLink, linkedAccounts, lockedChange } from "./app-accounts.ts";
import { policyDatabase, requireAccountOwner, requireAccountOwnerAs } from "./resource-policy.ts";
import { audited } from "./security-audit.ts";

const owner = Effect.gen(function* () {
  const organization = yield* CurrentOrganization;
  const userId = yield* CurrentUserId;
  if (userId === undefined) return yield* new OrganizationForbidden();
  return { userId, resource: organization.organization };
});

const Archived = Schema.Array(Schema.Struct({ name: Schema.String }));

const refuseArchived = Effect.gen(function* () {
  const { resource } = yield* owner;
  const sql = yield* policyDatabase;
  const rows = yield* sql`select name from organization
    where id = ${resource} and "archivedAt" is not null`;
  const archived = (yield* Schema.decodeUnknownEffect(Archived)(rows))[0];
  if (archived !== undefined) return yield* new OrganizationForbidden({ archived: archived.name });
}).pipe(
  Effect.catchTags({ SqlError: () => new StorageError(), SchemaError: () => new StorageError() }),
);

const resolveApp = (
  executor: Executor,
  organizationOwner: OwnerId,
  userId: string,
  input: ConnectionApp,
) =>
  Effect.gen(function* () {
    const invalid = (reason: ConnectionAccessInvalid["reason"]) =>
      new ConnectionAccessInvalid({ app: input.app, reason });
    const app: App = yield* usableApp(executor, organizationOwner, input.app).pipe(
      Effect.catchTags({
        AppNotFound: () => Effect.fail(invalid("app")),
        OrganizationForbidden: () => Effect.fail(invalid("app")),
      }),
    );
    if (hasDeclaredAccounts(app)) {
      const links = appsHostAgentAccounts(executor);
      if (links === undefined) {
        if (input.runsAs.some((target) => target.kind !== "app"))
          return yield* new NewFormatAppAccounts({ app: app.id });
        return input;
      }
      const needs = accountNeeds(app).filter((need) => need.scope === "user");
      yield* Effect.forEach(input.runsAs, (target) =>
        Effect.gen(function* () {
          if (target.kind === "app") return;
          const account = yield* executor.accounts
            .get({ owner: organizationOwner, account: target.id })
            .pipe(Effect.catchTag("AccountNotFound", () => Effect.fail(invalid("account"))));
          const matching = needs.filter((need) => need.provider === account.provider);
          if (matching.length === 0) return yield* invalid("account");
          yield* checkAccounts(organizationOwner, { account: account.id }).pipe(
            Effect.catchTags({
              OrganizationForbidden: () => Effect.fail(invalid("account")),
              AccountNotFound: () => Effect.fail(invalid("account")),
            }),
          );
          yield* requireAccountOwner(account.id).pipe(
            Effect.catchTag("OrganizationForbidden", () => Effect.fail(invalid("account"))),
          );
          yield* Effect.forEach(matching, (need) =>
            Effect.gen(function* () {
              const current = yield* links.links({
                app: app.id,
                owner: { kind: "user", userId },
                requirement: need.name,
              });
              if (current.some((link) => link.account === account.id)) return;
              yield* links
                .link({
                  app: { id: app.id, owner: app.owner },
                  requirement: need.name,
                  account: account.id,
                  subject: userId,
                })
                .pipe(
                  Effect.catchTags({
                    AccountCheckRefused: () => Effect.fail(invalid("account")),
                    AccountConnectionRefused: () => Effect.fail(invalid("account")),
                  }),
                );
            }),
          );
        }),
      );
      return input;
    }
    const requirements = Object.entries(app.requirements.accounts)
      .filter(([, requirement]) => requirement.scope === "user")
      .map(([slot, requirement]) => ({ slot, ...requirement }));
    const sql = yield* policyDatabase;
    const linked = yield* Effect.forEach(input.runsAs, (target) =>
      Effect.gen(function* () {
        if (target.kind === "app") {
          if (requirements.length > 0) return yield* invalid("target");
          return false;
        }
        const account = yield* executor.accounts
          .get({ owner: organizationOwner, account: target.id })
          .pipe(Effect.catchTag("AccountNotFound", () => Effect.fail(invalid("account"))));
        if (!requirements.some((requirement) => requirement.provider === account.provider))
          return yield* invalid("account");
        yield* checkAccounts(organizationOwner, { account: account.id }).pipe(
          Effect.catchTags({
            OrganizationForbidden: () => Effect.fail(invalid("account")),
            AccountNotFound: () => Effect.fail(invalid("account")),
          }),
        );
        const linked = yield* linkedAccounts(sql, { subject: userId, apps: [app.id] });
        if (linked.some((link) => link.id === account.id)) return false;
        return yield* lockedChange(executor, { app: app.id, access: "use" }, (locked, actor) =>
          Effect.gen(function* () {
            yield* requireAccountOwnerAs(actor, account.id).pipe(
              Effect.catchTag("OrganizationForbidden", () => Effect.fail(invalid("account"))),
            );
            return yield* Effect.forEach(
              requirements.filter((requirement) => requirement.provider === account.provider),
              (requirement) =>
                addLink(locked, executor.webhooks, {
                  app: app.id,
                  requirement: requirement.slot,
                  account: account.id,
                  subject: userId,
                  linkedBy: userId,
                }),
            );
          }),
        ).pipe(
          Effect.map((changed) => changed.some(Boolean)),
          Effect.catchTags({
            OrganizationForbidden: () => Effect.fail(invalid("app")),
            RequirementMismatch: () => Effect.fail(invalid("account")),
            AccountNotFound: () => Effect.fail(invalid("account")),
          }),
        );
      }),
    );
    if (linked.some(Boolean)) yield* Effect.flatten(ScheduleWakeup);
    return input;
  });

const resolvePolicy = (apps: readonly ConnectionApp[]) =>
  Effect.gen(function* () {
    const { userId } = yield* owner;
    const organizationOwner = yield* currentOwner;
    const executor = yield* Effect.flatten(HostedExecutor);
    return {
      apps: yield* Effect.forEach(apps, (app) =>
        resolveApp(executor, organizationOwner, userId, app),
      ),
    };
  });

export const hostedMcpConnectionHandlers = HttpApiBuilder.group(
  HostedApi,
  "mcpConnections",
  (handlers) =>
    Effect.gen(function* () {
      const auth = yield* McpAuthentication;
      const { connections } = yield* McpOAuthServer;
      const view = (connection: Connection) => ({
        ...connection,
        url: mcpResource(auth.resourceOrigins.mcp[0], { mode: "model", connection: connection.id }),
      });
      return handlers
        .handle("list", () =>
          Effect.flatMap(owner, (current) => connections.list(current)).pipe(
            Effect.map((connections) => connections.map(view)),
          ),
        )
        .handle("create", ({ payload }) =>
          Effect.gen(function* () {
            yield* refuseArchived;
            const policy = yield* resolvePolicy(payload.apps);
            return view(
              yield* connections.create(yield* owner, {
                id: payload.id,
                name: payload.name,
                policy,
                ...(payload.toolMode === undefined ? {} : { toolMode: payload.toolMode }),
              }),
            );
          }),
        )
        .handle("update", ({ params, payload }) =>
          Effect.gen(function* () {
            const existing = yield* connections.list(yield* owner);
            if (!existing.some((connection) => connection.id === params.connection))
              return yield* new ConnectionNotFound({ connection: params.connection });
            const policy = yield* resolvePolicy(payload.apps);
            return view(
              yield* connections.update(yield* owner, {
                id: params.connection,
                name: payload.name,
                policy,
                ...(payload.toolMode === undefined ? {} : { toolMode: payload.toolMode }),
              }),
            );
          }),
        )
        .handle("revoke", ({ params }) =>
          Effect.flatMap(owner, (current) => connections.revoke(current, params.connection)).pipe(
            audited("mcp_connection.revoke", { kind: "mcp_connection", id: (revoked) => revoked }),
            Effect.asVoid,
          ),
        )
        .handle("agents", () => Effect.flatMap(owner, (current) => connections.agents(current)))
        .handle("revokeAgent", ({ params }) =>
          Effect.flatMap(owner, (current) => connections.revokeAgent(current, params.agent)).pipe(
            audited("mcp_agent.revoke", { kind: "mcp_agent", id: (revoked) => revoked }),
            Effect.asVoid,
          ),
        );
    }),
);
