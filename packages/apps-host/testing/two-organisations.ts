import { Effect, Layer, Redacted, Result, Stream } from "effect";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SqlClient } from "effect/sql";
import {
  CurrentActor,
  createExecutor,
  makeExecutorStorage,
  runtimeAdapter,
  type OwnerId,
} from "@executor-js/sdk/core";
import { markdownRefusals } from "@executor-js/sdk/markdown";
import { memoryRegistry, memoryRepositories } from "@executor-js/sdk/testing";
import { appRuntime } from "../../sdk/src/implementation/app-runtime.ts";
import { memoryBlobStore } from "../../sdk/src/implementation/memory-blobs.ts";
import { pgliteLayer } from "../../fumadb-effect/src/implementation/pglite.ts";
import { migrateAppsHost } from "../src/node/storage-migrations.ts";
import { makeNewFormatAccounts, type AccountMembers } from "../src/node/accounts.ts";
import {
  beginUnlink,
  departedCredentialWithheld,
  makeAccountEvents,
  recordEvent,
  type Doorbell,
} from "../src/node/account-events.ts";
import { makeSettings } from "../src/node/settings.ts";
import {
  accountCapabilitiesFetch,
  accountCapabilityParts,
} from "../src/node/account-capabilities.ts";
import { pagesPrefix, pagesRoutes } from "../src/node/pages.ts";
import type { PagesAccess } from "../src/contracts/pages-access.ts";
import { HttpRouter } from "effect/http";
import { makeAccountLink, recordStart } from "../src/node/account-link.ts";
import type { AppDescription } from "../../apps-next/src/contract.ts";

const provider = {
  name: "Ledger",
  auth: {
    key: {
      type: "secrets",
      label: "API key",
      fields: {
        type: "object",
        properties: { api_key: { type: "string" } },
        required: ["api_key"],
      },
    },
  },
} as const;

const description: AppDescription = {
  contractVersion: 1,
  appsVersion: "2.0.0",
  effectVersion: "4.1.4",
  mcp: null,
  accounts: [
    { name: "ledger", owner: "user", provider: provider as never },
    { name: "shared", owner: "app", provider: provider as never },
  ],
  settings: [
    {
      name: "TOKEN",
      kind: "secret",
      label: null,
      description: null,
      default: null,
      checked: false,
    },
  ],
  scheduledJobs: [],
  unknownReason: null,
  startFailure: null,
  publicPaths: [],
} as never;

const transport = {
  name: "runtime.stub",
  loadBuild: () => Effect.die(new Error("The stub runtime keeps no builds")),
  build: () => Effect.die(new Error("The stub runtime builds nothing")),
  asset: () => Effect.succeed(undefined),
  changes: () => Stream.empty,
  invoke: () => Effect.die(new Error("The stub runtime runs nothing")),
};

const rung: Array<{ app: string; events: ReadonlyArray<string> }> = [];
const doorbell: Doorbell = {
  ring: (app, events) => Effect.sync(() => void rung.push({ app, events: events ?? [] })),
  connect: () => Effect.void,
  background: () => Effect.void,
};

const program = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const storage = yield* makeExecutorStorage({ provider: "postgresql" }).pipe(
    Effect.provideService(SqlClient.SqlClient, sql),
  );
  yield* storage.migrate;
  const links = yield* makeNewFormatAccounts({
    sql,
    doorbell,
    subject: Effect.succeed("unused"),
    authorize: () => Effect.void,
  });
  const runtime = yield* appRuntime(transport as never);
  const executor = yield* createExecutor({
    database: storage,
    secret: Redacted.make("0".repeat(64)),
    git: memoryRepositories(),
    markdown: markdownRefusals,
    blobs: memoryBlobStore(),
    runtime: runtimeAdapter(runtime as never),
    registry: memoryRegistry(),
    hooks: {
      userLinks: () => Effect.succeed([]),
      appLinks: () => Effect.succeed([]),
      sourceActorLost: () => Effect.void,
      appResolving: () => Effect.succeed(new Set()),
      appsResolving: (_owner: unknown, apps: ReadonlyArray<unknown>) =>
        Effect.succeed(apps.map(() => Result.succeed(new Set()))),
      removalResolving: () => Effect.succeed(new Set()),
      accountsResolving: () => Effect.succeed(new Set()),
      connectionCompleting: () => Effect.void,
      appCreated: () => Effect.void,
      appRemoving: () => Effect.void,
      appAccountConnected: () => Effect.void,
      accountCreated: () => Effect.void,
      accountRemoving: () => Effect.void,
      newFormatAccounts: links,
    },
  } as never);
  yield* migrateAppsHost.pipe(Effect.provideService(SqlClient.SqlClient, sql));
  const encryptionKey = Redacted.make("1".repeat(64));
  const settings = makeSettings({ sql, encryptionKey, settingsUrl: () => Effect.succeed("") });

  const files = [
    { path: "index.ts", content: "export default {}" },
    {
      path: "package.json",
      content: JSON.stringify({ type: "module", dependencies: { apps: "2.0.0" } }),
    },
  ];
  const organisation = (owner: string, member: string, secret: string) =>
    Effect.gen(function* () {
      const app = yield* executor.apps.create({
        owner: owner as OwnerId,
        name: `Ledger ${owner}`,
        files,
      } as never);
      const deployment = `dpl_${owner}`;
      yield* sql`insert into apps_host_deployments
        (id, app, owner, build, description, tools, skills, status)
        values (${deployment}, ${app.id}, ${owner}, ${`bld_${owner}`},
          ${JSON.stringify(description)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'active')`;
      yield* sql`insert into apps_host_active (app, deployment) values (${app.id}, ${deployment})`;
      const requirement = yield* links.requirement({ id: app.id, owner: app.owner }, "ledger");
      if (requirement === undefined || requirement === null)
        return yield* Effect.die(new Error("no requirement"));
      const account = (label: string, key: string) =>
        executor.managedAccounts.add({
          owner: owner as OwnerId,
          provider: requirement.provider,
          method: "key",
          label,
          fields: Redacted.make({ api_key: key }),
        } as never);
      const user = yield* account(`${owner} member`, `${secret}-user`);
      const shared = yield* account(`${owner} shared`, `${secret}-app`);
      yield* links.linkExisting({
        app: { id: app.id, owner: app.owner },
        requirement: "ledger",
        account: user.id,
        subject: member,
      });
      yield* links.linkExisting({
        app: { id: app.id, owner: app.owner },
        requirement: "shared",
        account: shared.id,
        subject: member,
      });
      yield* settings.set(app.id, "TOKEN", `${secret}-setting`, member);
      const event = yield* recordEvent(sql, {
        app: app.id,
        kind: "linked",
        cause: "link",
        name: "ledger",
        owner: { kind: "user", userId: member },
        account: user.id,
      });
      return {
        app: app.id,
        member,
        user: user.id,
        shared: shared.id,
        event,
        secret,
        provider: requirement.provider,
      };
    });

  const a = yield* organisation("org_a", "user_a", "alpha");
  const b = yield* organisation("org_b", "user_b", "bravo");

  const memberOf: Readonly<Record<string, string>> = { org_a: a.member, org_b: b.member };
  const members: AccountMembers = (owner, users) =>
    Effect.succeed(new Set(users.filter((user) => memberOf[owner] === user)));
  const handler = accountCapabilitiesFetch({
    sql,
    executor,
    encryptionKey,
    accountsUrl: (app) => Effect.succeed(`https://executor.test/apps/${app}/accounts`),
    members,
    mayUse: (app, user) => Effect.succeed(memberOf[app.owner] === user),
  });
  const call = (app: string, path: string, body: unknown) =>
    Effect.promise(async () => {
      const response = await handler(
        new Request(`http://control.internal/apps/${encodeURIComponent(app)}/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
      if (response === undefined) return { status: "passed on", body: null };
      return {
        status: response.status,
        body: response.status === 200 ? ((await response.json()) as unknown) : null,
      };
    });
  const reason = (answer: { readonly body: unknown }) => {
    const body = answer.body as { ok?: boolean; error?: { reason?: string } } | null;
    return body?.ok === false ? (body.error?.reason ?? "unknown") : body?.ok === true ? "ok" : null;
  };
  const tokenOf = (answer: { readonly body: unknown }) =>
    (answer.body as { ok?: boolean; value?: { token?: string } } | null)?.value?.token;
  const holds = (answer: { readonly body: unknown }, secret: string) =>
    JSON.stringify(answer.body).includes(secret);
  const use = { caller: "user_b", hostCaller: "user_b" };

  const forged = {
    tokenByMember: yield* call(a.app, "accounts/token", {
      account: { name: "ledger", owner: { kind: "user", userId: b.member } },
      use,
    }),
    tokenByAccountId: yield* call(a.app, "accounts/token", {
      account: { name: "ledger", owner: { kind: "user", userId: b.member }, accountId: b.user },
      use,
    }),
    tokenByAccountIdAsOwnMember: yield* call(a.app, "accounts/token", {
      account: { name: "ledger", owner: { kind: "user", userId: a.member }, accountId: b.user },
      use,
    }),
    tokenOfAppAccount: yield* call(a.app, "accounts/token", {
      account: { name: "shared", owner: { kind: "app" }, accountId: b.shared },
      use,
    }),
    tokenByOtherAppName: yield* call(a.app, "accounts/token", {
      account: { name: b.app, owner: { kind: "app" } },
      use,
    }),
    rejected: yield* call(a.app, "accounts/rejected", {
      account: { name: "ledger", owner: { kind: "user", userId: b.member }, accountId: b.user },
      token: `${b.secret}-user`,
    }),
    rejectedAsOwnMember: yield* call(a.app, "accounts/rejected", {
      account: { name: "ledger", owner: { kind: "user", userId: a.member }, accountId: b.user },
      token: `${b.secret}-user`,
    }),
    otherPath: yield* call(a.app, "files/read", {}),
    owners: yield* call(a.app, "accounts/owners", { name: "ledger" }),
    settings: yield* call(a.app, "settings/read", {}),
    start: yield* call(a.app, "events/start", { id: b.event }),
    result: yield* call(a.app, "events/result", {
      id: b.event,
      claim: "2000-01-01 00:00:00+00",
      result: { ok: true },
    }),
    due: yield* call(a.app, "events/due", {}),
    traversal: yield* call(`${a.app}/../${b.app}`, "accounts/token", {
      account: { name: "ledger", owner: { kind: "user", userId: b.member } },
      use,
    }),
  };

  yield* sql`insert into apps_host_account_links (app, name, owner_kind, user_id, account, linked_by)
    values (${a.app}, 'ledger', 'user', 'user_planted', ${b.user}, 'user_planted')`;
  const planted = yield* call(a.app, "accounts/token", {
    account: { name: "ledger", owner: { kind: "user", userId: "user_planted" } },
    use,
  });

  const own = {
    a: yield* call(a.app, "accounts/token", {
      account: { name: "ledger", owner: { kind: "user", userId: a.member } },
      use: { caller: a.member, hostCaller: a.member },
    }),
    b: yield* call(b.app, "accounts/token", {
      account: { name: "ledger", owner: { kind: "user", userId: b.member } },
      use: { caller: b.member, hostCaller: b.member },
    }),
    bShared: yield* call(b.app, "accounts/token", {
      account: { name: "shared", owner: { kind: "app" } },
      use: { caller: null },
    }),
    bSettings: yield* call(b.app, "settings/read", {}),
    bDue: yield* call(b.app, "events/due", {}),
    bStart: yield* call(b.app, "events/start", { id: b.event }),
  };

  const accountLink = makeAccountLink({
    sql,
    executor,
    appUrl: () => Effect.succeed("https://a.apps.test"),
    startConnection: () => Effect.die(new Error("not started here")),
    mayManage: () => Effect.succeed(false),
    connectionToken: (connection: string, token: string) =>
      Effect.succeed(token === `signed-${connection}`),
  } as never);
  const memberOfB: PagesAccess = (request) => {
    const owner =
      request.action === "accounts.uses"
        ? request.account.owner
        : request.action === "members.endLinks"
          ? request.owner
          : request.app.owner;
    return owner === "org_b"
      ? Effect.succeed({
          userId: b.member,
          seesEveryMember: true,
          usableAccounts: (accounts) => Effect.succeed(new Set(accounts)),
        })
      : Effect.fail("not a member");
  };
  const parts = accountCapabilityParts({
    sql,
    executor,
    encryptionKey,
    accountsUrl: () => Effect.succeed(""),
    members,
    mayUse: (app, user) => Effect.succeed(memberOf[app.owner] === user),
  });
  const pages = HttpRouter.toWebHandler(
    pagesRoutes({
      sql,
      executor,
      ...parts,
      links,
      host: Effect.succeed({ events: () => Effect.void }),
      accountLink,
      endMemberLinks: () => Effect.succeed(0),
      settingsChanged: () => Effect.void,
      access: memberOfB,
    } as never),
    { disableLogger: true },
  );
  const page = (method: string, path: string, body?: unknown) =>
    Effect.promise(async () => {
      const response = await pages.handler(
        new Request(`http://executor.test${path}`, {
          method,
          headers: { "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
      );
      return { status: response.status, body: (await response.json()) as unknown };
    });
  const pagesAcross = {
    readAccounts: yield* page("GET", `${pagesPrefix}/${a.app}/accounts`),
    linkAppAccount: yield* page("PUT", `${pagesPrefix}/${a.app}/accounts/shared/link`, {
      account: b.shared,
    }),
    linkUserAccount: yield* page("PUT", `${pagesPrefix}/${a.app}/accounts/ledger/link`, {
      account: b.user,
    }),
    unlinkMember: yield* page(
      "DELETE",
      `${pagesPrefix}/${a.app}/accounts/ledger/link?userId=${a.member}`,
    ),
    readSettings: yield* page("GET", `${pagesPrefix}/${a.app}/settings`),
    writeSetting: yield* page("PUT", `${pagesPrefix}/${a.app}/settings/TOKEN`, { value: "x" }),
    uses: yield* page("GET", `/dashboard/api/apps-host/accounts/${a.user}/uses`),
    endLinks: yield* page("POST", `/dashboard/api/apps-host/members/${a.member}/end-links`, {
      owner: "org_a",
    }),
    endLinksNamingOwnOrganisation: yield* page(
      "POST",
      `/dashboard/api/apps-host/members/${a.member}/end-links`,
      { owner: "org_b", app: a.app },
    ),
    noApp: yield* page("GET", `${pagesPrefix}/app_missing/accounts`),
  };
  const started = (connection: string, app: string, startedBy: string, back: string) =>
    Effect.gen(function* () {
      yield* recordStart(sql, { connection, app, startedBy });
      yield* sql`insert into apps_host_link_returns (connection, app, return_to)
        values (${connection}, ${app}, ${back})`;
    });
  yield* started("con_a", a.app, a.member, "https://a.apps.test/done");
  yield* started("con_b_other", b.app, "user_other", "https://b.apps.test/other");
  yield* started("con_b", b.app, b.member, "https://b.apps.test/done");
  const back = (connection: string, token = `signed-${connection}`) =>
    Effect.map(
      page("POST", `/dashboard/api/apps-host/connections/${connection}/return`, { token }),
      (answer) => answer.body,
    );
  const linkReturn = {
    otherOrganisation: yield* back("con_a"),
    startedBySomeoneElse: yield* back("con_b_other"),
    wrongToken: yield* back("con_b", "signed-con_a"),
    starter: yield* back("con_b"),
    again: yield* back("con_b"),
  };
  yield* sql`update apps_host_account_events set state = 'failed', last_error = 'on purpose'
    where id in (${a.event}, ${b.event})`;
  const hookRetry = {
    otherOrganisation: yield* page(
      "POST",
      `${pagesPrefix}/${a.app}/accounts/hooks/${a.event}/retry`,
    ),
    eventOfAnotherApp: yield* page(
      "POST",
      `${pagesPrefix}/${b.app}/accounts/hooks/${a.event}/retry`,
    ),
    own: yield* page("POST", `${pagesPrefix}/${b.app}/accounts/hooks/${b.event}/retry`),
    again: yield* page("POST", `${pagesPrefix}/${b.app}/accounts/hooks/${b.event}/retry`),
  };
  const retried = yield* sql`select id, state from apps_host_account_events
    where id in (${a.event}, ${b.event})`;
  const failOnce = (events: ReturnType<typeof makeAccountEvents>, id: string) =>
    Effect.gen(function* () {
      const started = yield* events.start(a.app, id);
      yield* events.result(
        a.app,
        id,
        { ok: false, error: { reason: "Failed", message: "on purpose" } },
        started.deliver ? started.claim : "",
      );
      const rows = yield* sql`select state, next_at <= now() + interval '1 second' as soon
        from apps_host_account_events where id = ${id}`;
      return `${String(rows[0]?.["state"])}${rows[0]?.["soon"] === true ? " now" : " later"}`;
    });
  const freshEvent = recordEvent(sql, {
    app: a.app,
    kind: "linked",
    cause: "link",
    name: "ledger",
    owner: { kind: "user", userId: a.member },
    account: a.user,
  });
  const quick = makeAccountEvents({
    sql,
    recordProfile: parts.broker.recordProfile,
    retryAfterMs: [0],
  });
  const quickEvent = yield* freshEvent;
  const attemptedAt = (id: string) =>
    Effect.map(
      sql`select last_attempt_at is not null as attempted from apps_host_account_events
        where id = ${id}`,
      (rows) => rows[0]?.["attempted"] === true,
    );
  const attemptedBefore = yield* attemptedAt(quickEvent);
  const standardEvent = yield* freshEvent;
  const hookSchedule = {
    oneRetryFirst: yield* failOnce(quick, quickEvent),
    oneRetrySecond: yield* failOnce(quick, quickEvent),
    standardFirst: yield* failOnce(parts.events, standardEvent),
    attemptedBefore,
    attemptedAfter: yield* attemptedAt(quickEvent),
  };
  const ownPages = yield* page("GET", `${pagesPrefix}/${b.app}/accounts`);
  const aLinks = yield* sql`select name, state from apps_host_account_links
    where app = ${a.app} and user_id is distinct from 'user_planted' order by name`;
  const aSetting = yield* settings.read(a.app);

  const usesOfB = yield* sql`select app, account from apps_host_account_uses
    where account in (${b.user}, ${b.shared})`;
  const bEvent = yield* sql`select state from apps_host_account_events where id = ${b.event}`;
  const dueIds = (answer: { readonly body: unknown }) =>
    ((answer.body as { events?: ReadonlyArray<{ id: string }> } | null)?.events ?? []).map(
      (event) => event.id,
    );

  const left = "user_a_left";
  const leftAccount = yield* executor.managedAccounts.add({
    owner: "org_a",
    provider: a.provider,
    method: "key",
    label: "org_a left",
    fields: Redacted.make({ api_key: "alpha-left" }),
  } as never);
  yield* links.linkExisting({
    app: { id: a.app, owner: "org_a" as never },
    requirement: "ledger",
    account: leftAccount.id,
    subject: left,
  });
  const leftLinkEvent = yield* recordEvent(sql, {
    app: a.app,
    kind: "linked",
    cause: "link",
    name: "ledger",
    owner: { kind: "user", userId: left },
    account: leftAccount.id,
  });
  const leaving = yield* beginUnlink(sql, {
    app: a.app,
    name: "ledger",
    owner: { kind: "user", userId: left },
    account: leftAccount.id,
    cause: "unlink",
  });
  const otherUnlink = yield* beginUnlink(sql, {
    app: a.app,
    name: "shared",
    owner: { kind: "app" },
    account: a.shared,
    cause: "unlink",
  });
  if (leaving === undefined || otherUnlink === undefined)
    return yield* Effect.die(new Error("no unlink event"));
  const leftStart = yield* call(a.app, "events/start", { id: leaving });
  yield* call(a.app, "events/start", { id: otherUnlink });
  const leftRef = {
    name: "ledger",
    owner: { kind: "user", userId: left },
    accountId: leftAccount.id,
  };
  const departedToken = (app: string, account: unknown, delivering: string | undefined) =>
    call(app, "accounts/token", {
      account,
      use: delivering === undefined ? { caller: null } : { caller: null, delivering },
    });
  const departure = {
    handedToItsHook: yield* departedToken(a.app, leftRef, leaving),
    withoutTheDelivery: yield* departedToken(a.app, leftRef, undefined),
    withItsLinkEvent: yield* departedToken(a.app, leftRef, leftLinkEvent),
    withAnotherAccountsUnlink: yield* departedToken(a.app, leftRef, otherUnlink),
    withoutAccountId: yield* departedToken(
      a.app,
      { name: "ledger", owner: { kind: "user", userId: left } },
      leaving,
    ),
    fromTheOtherOrganisation: yield* departedToken(b.app, leftRef, leaving),
  };
  yield* sql`update apps_host_account_events set created_at = now() - interval '11 minutes'
    where id = ${leaving}`;
  const afterTheWindow = yield* departedToken(a.app, leftRef, leaving);
  const noted = yield* sql`select last_error from apps_host_account_events where id = ${leaving}`;
  yield* call(a.app, "events/result", { id: leaving, result: { ok: true } });
  const ended = yield* sql`select state, last_error from apps_host_account_events
    where id = ${leaving}`;

  const accountNames = new Map<string, string>([
    [a.user, "org_a ledger account"],
    [a.shared, "org_a shared account"],
    [b.user, "org_b ledger account"],
    [b.shared, "org_b shared account"],
  ]);
  const namedAccounts = (answer: unknown): unknown =>
    JSON.parse(
      JSON.stringify(answer).replace(/"(acc_[^"]+)"/gu, (found, id: string) =>
        JSON.stringify(accountNames.get(id) ?? `unknown account ${id}`),
      ),
    );

  const anyHolds = (secret: string) =>
    Object.values(forged).some((answer) => holds(answer, secret)) || holds(planted, secret);

  return {
    forged: {
      tokenByMember: reason(forged.tokenByMember),
      tokenByAccountId: reason(forged.tokenByAccountId),
      tokenByAccountIdAsOwnMember: reason(forged.tokenByAccountIdAsOwnMember),
      tokenOfAppAccount: reason(forged.tokenOfAppAccount),
      tokenByOtherAppName: reason(forged.tokenByOtherAppName),
      rejected: reason(forged.rejected),
      rejectedAsOwnMember: reason(forged.rejectedAsOwnMember),
      otherPath: forged.otherPath.status,
      owners: namedAccounts(forged.owners.body),
      settingsHoldsB: holds(forged.settings, `${b.secret}-setting`),
      settingsHoldsA: holds(forged.settings, `${a.secret}-setting`),
      start: forged.start.body,
      resultStatus: forged.result.status,
      dueHoldsB: dueIds(forged.due).includes(b.event),
      dueHoldsA: dueIds(forged.due).includes(a.event),
      traversal: reason(forged.traversal),
      planted: reason(planted),
      anyAnswerHoldsBSecret: anyHolds(b.secret),
    },
    own: {
      a: tokenOf(own.a) === `${a.secret}-user`,
      b: tokenOf(own.b) === `${b.secret}-user`,
      bShared: tokenOf(own.bShared) === `${b.secret}-app`,
      bSettings: holds(own.bSettings, `${b.secret}-setting`),
      bDue: dueIds(own.bDue).includes(b.event),
      bStart: own.bStart.body,
    },
    usesOfB: usesOfB.map((row) => ({
      app: row["app"] === b.app ? "b" : row["app"] === a.app ? "a" : "other",
      account: row["account"] === b.user ? "user" : "shared",
    })),
    bEventAfterForgedResult: bEvent[0]?.["state"],
    pagesAcross,
    ownPagesStatus: ownPages.status,
    aLinksAfter: aLinks.map((row) => `${String(row["name"])} ${String(row["state"])}`),
    linkReturn,
    hookSchedule,
    hookRetry: Object.fromEntries(
      Object.entries(hookRetry).map(([key, answer]) => [key, answer.status]),
    ),
    eventsAfterRetry: Object.fromEntries(
      retried.map((row) => [row["id"] === a.event ? "a" : "b", String(row["state"])]),
    ),
    aSettingKept: JSON.stringify(aSetting).includes(`${a.secret}-setting`),
    departure: {
      started: leftStart.body,
      handedToItsHook: tokenOf(departure.handedToItsHook) === "alpha-left",
      withoutTheDelivery: reason(departure.withoutTheDelivery),
      withItsLinkEvent: reason(departure.withItsLinkEvent),
      withAnotherAccountsUnlink: reason(departure.withAnotherAccountsUnlink),
      withoutAccountId: reason(departure.withoutAccountId),
      fromTheOtherOrganisation: reason(departure.fromTheOtherOrganisation),
      afterTheWindow: reason(afterTheWindow),
      recordedAfterTheWindow: noted[0]?.["last_error"] === departedCredentialWithheld,
      endedAs: ended[0]?.["state"],
      endedWithTheRecord: ended[0]?.["last_error"] === departedCredentialWithheld,
      anyRefusedAnswerHoldsItsKey: Object.entries(departure)
        .filter(([key]) => key !== "handedToItsHook")
        .some(([, answer]) => holds(answer, "alpha-left")),
    },
  };
}).pipe(Effect.provideService(CurrentActor, "user_a" as never));

Effect.runPromise(
  Effect.scoped(program).pipe(
    Effect.provide(
      Layer.mergeAll(pgliteLayer({}), NodeCrypto.layerSecureRandom, NodeCrypto.layerDigest),
    ),
    Effect.timeout("90 seconds"),
  ) as never,
).then(
  (result) => {
    console.log(JSON.stringify(result));
    process.exit(0);
  },
  (error) => {
    console.error(String((error as Error)?.stack ?? error).slice(0, 4000));
    process.exit(1);
  },
);
