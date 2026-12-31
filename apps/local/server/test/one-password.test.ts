import { expect } from "@effect/vitest";
import {
  endpointShapes,
  failLookups,
  localHostWith,
  localInstallation,
  mendLookups,
  scheduledRunsEnded,
  spoilCredentials,
  standInOp,
  standInOpState,
  tests,
  textsHolding,
} from "@executor-js/lab";
import { AccountConnectApi } from "@executor-js/local-server/account-connections";
import { LocalAppManagementApi } from "@executor-js/local-server/app-management";
import { LocalAppPagesApi } from "@executor-js/local-server/app-pages";
import { LocalAuthApi } from "@executor-js/local-server/auth";
import { DashboardApi } from "@executor-js/local-server/contracts";
import { LocalExecutorApi } from "@executor-js/local-server/management";
import { LocalRecordsApi } from "@executor-js/local-server/records";
import { LocalWebhookSetupApi } from "@executor-js/local-server/webhook-setup";
import { Effect, Fiber, Option, Schema, Stream } from "effect";
import { type HttpClient, HttpClientRequest as Request } from "effect/http";
import declarations from "./one-password.verifies.ts";

const first = "key-FIRST-5d1c7a90";
const second = "key-SECOND-e2b84f16";
const other = "key-OTHER-90ab33d7";
const backwards = (text: string) => [...text].reverse().join("");

const work = "account:USERACME00000000000000WORK";
const pointer = (connection: string, reference: string) => ({
  source: "1password",
  connection,
  reference,
});
const notebook = pointer(
  work,
  "op://vaultwork00000000000000000/itemnotebook00000000000000/credential",
);
const bank = pointer(work, "op://vaultwork00000000000000000/itembank000000000000000000/password");

const source = `import {
  defineApp, defineProvider, mutation, object, plain, ProviderError, query, router, secrets, string, userInterval,
} from "apps";
const service = defineProvider({
  name: "Library",
  auth: { key: secrets({ label: "Key", fields: object({ key: string(), region: plain(string()) }) }) },
});
const written = "op://vaultwork00000000000000000/itembank000000000000000000/password";
const backwards = (text) => [...text].reverse().join("");
const show = query({ input: object({}) }, async ({ user }) => ({
  key: backwards(user.accounts.service.fields.key),
  region: user.accounts.service.fields.region,
  written,
}));
const ask = query({ input: object({ takes: string() }) }, async ({ user }, { takes }) => {
  const { id, fields } = user.accounts.service;
  if (backwards(fields.key) !== takes)
    throw new ProviderError({ reason: "unauthorized", status: 401, accountId: id });
  return { answered: true };
});
const sync = mutation({ input: object({}) }, async ({ user }) => ({ region: user.accounts.service.fields.region }));
export default defineApp({ user: { accounts: { service } } }, {
  tools: router({ show, ask, sync }),
  schedules: { hourly: userInterval({ minutes: 60 }, sync, {}) },
});`;

const shelf = `import {
  defineApp, defineProvider, object, plain, ProviderError, query, router, secrets, string,
} from "apps";
const shelf = defineProvider({
  name: "Shelf",
  auth: { key: secrets({ label: "Key", fields: object({ key: string(), region: plain(string()) }) }) },
});
const backwards = (text) => [...text].reverse().join("");
const accounts = query({ input: object({}) }, async ({ user }) => JSON.stringify(user.accounts));
const ask = query({ input: object({ takes: string() }) }, async ({ user }, { takes }) => {
  const { id, fields } = user.accounts.service;
  if (backwards(fields.key) !== takes)
    throw new ProviderError({ reason: "unauthorized", status: 401, accountId: id });
  return { answered: true };
});
export default defineApp({ user: { accounts: { service: shelf } } }, { tools: router({ accounts, ask }) });`;

const Id = Schema.Struct({ id: Schema.String });
const decode = <S extends Schema.Top>(schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(schema)(value);

const sent = (
  client: HttpClient.HttpClient,
  method: "GET" | "POST" | "PATCH",
  path: string,
  body?: object,
) => {
  const request =
    method === "GET"
      ? Request.get(path)
      : method === "POST"
        ? Request.post(path)
        : Request.patch(path);
  return client.execute(body === undefined ? request : Request.bodyJsonUnsafe(request, body)).pipe(
    Effect.flatMap((response) =>
      Effect.map(response.text, (text) => ({
        status: response.status,
        text,
        body: (text === "" ? undefined : JSON.parse(text)) as unknown,
      })),
    ),
    Effect.scoped,
  );
};

const startedWith = (options: { readonly record?: true }, start = localHostWith) =>
  Effect.gen(function* () {
    const op = yield* standInOp(standInOpState({ key: first, other }));
    const host = yield* start({ ...options, opPath: op.path });
    const administrator = yield* host.http();
    const origin = `http://127.0.0.1:${new URL(host.baseUrl).port}`;
    const browser = (link: string) =>
      Effect.gen(function* () {
        const client = yield* host.http({ credential: "none", origin });
        const token = new URL(link).hash.replace("#pair=", "");
        expect((yield* sent(client, "POST", "/auth/exchange", { token })).status).toBe(200);
        return client;
      });
    const { version } = yield* decode(
      Schema.Struct({ version: Schema.String }),
      (yield* sent(administrator, "GET", "/api/framework/release")).body,
    );
    const deployed = (name: string, code: string = source) =>
      Effect.gen(function* () {
        const answer = yield* sent(administrator, "POST", "/v1/apps/deploy", {
          owner: "local",
          name,
          files: [
            { path: "index.ts", content: code },
            {
              path: "package.json",
              content: JSON.stringify({
                name: "app",
                type: "module",
                dependencies: { apps: version },
              }),
            },
          ],
        });
        expect(answer.status, answer.text).toBe(200);
        return (yield* decode(Schema.Struct({ app: Id }), answer.body)).app.id;
      });
    const connect = (client: HttpClient.HttpClient, app: string, body: object) =>
      sent(client, "POST", `/dashboard/api/apps/${app}/accounts/user/service/connections`, {
        method: "key",
        ...body,
      });
    const mcp = yield* host.mcp;
    const call = (path: string, input: object = {}) =>
      Effect.map(mcp.callTool("call", { calls: { path: `tools.${path}`, input } }), (answer) =>
        JSON.stringify(answer),
      );
    return {
      op,
      host,
      administrator,
      browser,
      person: yield* browser(yield* host.personLink),
      deployed,
      connect,
      call,
    };
  });

const started = startedWith({});

const lookedUpNowhere = {
  keyProblem: {
    problem: "Executor could not look up where this account's key is kept.",
    action:
      "Reload this page. If it stays like this, enter the credentials again under Update credentials.",
  },
};

const keysShown = (
  { op, person }: Effect.Success<typeof started>,
  { ids, opened }: { readonly ids: ReadonlyArray<string>; readonly opened: ReadonlyArray<string> },
) =>
  Effect.gen(function* () {
    const Shown = Schema.Struct({
      id: Schema.String,
      keptIn: Schema.optionalKey(Schema.Json),
      keyProblem: Schema.optionalKey(Schema.Json),
    });
    const before = yield* op.commands;
    const overview = yield* sent(person, "GET", "/dashboard/api/overview");
    expect(overview.status, overview.text).toBe(200);
    const { accounts } = yield* decode(
      Schema.Struct({ accounts: Schema.Array(Shown) }),
      overview.body,
    );
    for (const wanted of opened) {
      const detail = yield* sent(person, "GET", `/dashboard/api/accounts/${wanted}`);
      expect(detail.status, detail.text).toBe(200);
      const { account } = yield* decode(Schema.Struct({ account: Shown }), detail.body);
      expect(accounts.find(({ id }) => id === wanted)).toEqual(account);
    }
    expect(yield* op.commands).toEqual(before);
    return ids.map((wanted) => accounts.flatMap(({ id, ...key }) => (id === wanted ? [key] : [])));
  });

const connected = (bodies: ReadonlyArray<object>) =>
  Effect.gen(function* () {
    const start = yield* localInstallation;
    const first = yield* Effect.scoped(
      Effect.gen(function* () {
        const { host, person, deployed, connect } = yield* startedWith({}, start);
        const app = yield* deployed("Library");
        const ids = yield* Effect.forEach(bodies, (body) =>
          Effect.gen(function* () {
            const saved = yield* connect(person, app, body);
            expect(saved.status, saved.text).toBe(200);
            return (yield* decode(Id, saved.body)).id;
          }),
        );
        return { directory: host.dataDirectory, ids };
      }),
    );
    return {
      ...first,
      shown: (opened: ReadonlyArray<string> = first.ids) =>
        Effect.scoped(
          Effect.flatMap(startedWith({}, start), (context) =>
            keysShown(context, { ids: first.ids, opened }),
          ),
        ),
    };
  });

const shapes = [
  ...endpointShapes(DashboardApi),
  ...endpointShapes(AccountConnectApi),
  ...endpointShapes(LocalExecutorApi),
  ...endpointShapes(LocalAppManagementApi),
  ...endpointShapes(LocalRecordsApi),
  ...endpointShapes(LocalAppPagesApi),
  ...endpointShapes(LocalWebhookSetupApi),
  ...endpointShapes(LocalAuthApi),
];

const withAddress = textsHolding([
  notebook.reference,
  "itemnotebook00000000000000",
  "USERACME00000000000000WORK",
]);

const usedInEveryWay = Effect.gen(function* () {
  const context = yield* startedWith({ record: true });
  const { op, host, administrator, person, deployed, connect, call } = context;
  const app = yield* deployed("Shelf", shelf);
  const saved = yield* connect(person, app, {
    fields: { region: "north" },
    references: { key: notebook },
  });
  expect(saved.status, saved.text).toBe(200);
  const accounts = yield* call("shelf.accounts");
  expect(accounts).toContain(first);
  yield* op.setValue("itemnotebook00000000000000", "credential", second);
  const renewed = yield* call("shelf.ask", { takes: backwards(second) });
  expect(renewed).toContain("answered");
  const whole = standInOpState({ key: second, other });
  const errors: Array<string> = [];
  for (const change of [
    { app: "locked" as const },
    { app: "declines" as const },
    { vaults: [] },
    { accounts: [] },
  ]) {
    yield* host.clock.advance("11 minutes");
    yield* op.change(() => ({ ...whole, ...change }));
    const answer = yield* call("shelf.accounts");
    expect(answer).toContain("1Password");
    errors.push(answer);
  }
  yield* op.change(() => whole);
  yield* host.clock.advance("11 minutes");
  for (const [client, references] of [
    [administrator, { key: notebook }],
    [person, { key: { ...notebook, reference: `${notebook.reference}?attribute=otp` } }],
    [person, { key: { ...notebook, source: "another" } }],
    [person, { region: notebook }],
    [person, { key: notebook, unknown: notebook }],
  ] as const) {
    const refused = yield* connect(client, app, { fields: { region: "north" }, references });
    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
    errors.push(refused.text);
  }
  const afterwards = yield* call("shelf.accounts");
  expect(afterwards).toContain(second);
  const { id: account } = yield* decode(Id, saved.body);
  const answers = [saved.text, accounts, renewed, afterwards];
  return { ...context, app, account, answers, errors };
});

tests(declarations, {
  "value-is-read-for-a-call-and-kept-nowhere": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      expect(yield* op.commands).toEqual([]);
      const saved = yield* connect(person, app, {
        fields: { region: "north" },
        references: { key: notebook },
      });
      expect(saved.status, saved.text).toBe(200);
      const answer = yield* call("library.show");
      expect(answer).toContain(backwards(first));
      expect(answer).toContain("north");
      yield* host.clock.advance("2 minutes");
      expect(yield* call("library.show")).toContain(backwards(first));
      const commands = yield* op.commands;
      expect(commands.filter(({ args }) => args?.[0] === "read").length).toBe(2);
      expect(commands.flatMap(({ leaked = [] }) => leaked)).toEqual([]);
      for (const text of [saved.text, answer, host.logs().join("\n"), yield* host.savedText])
        expect(text.includes(first)).toBe(false);
    }),
  "a-changed-value-is-used": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      yield* connect(person, app, { fields: { region: "north" }, references: { key: notebook } });
      const takes = (key: string) => call("library.ask", { takes: backwards(key) });
      expect(yield* takes(first)).toContain("answered");
      yield* op.setValue("itemnotebook00000000000000", "credential", second);
      expect(yield* takes(second)).toContain("answered");
      yield* op.setValue("itemnotebook00000000000000", "credential", first);
      yield* host.clock.advance("61 seconds");
      expect(yield* call("library.show")).toContain(backwards(first));

      const before = (yield* op.commands).length;
      const refusals = yield* Effect.replicateEffect(takes("another key"), 5);
      expect(refusals.filter((answer) => answer.includes("answered"))).toEqual([]);
      expect((yield* op.commands).length - before).toBe(1);
    }),
  "waiting-calls-cause-one-question": () =>
    Effect.gen(function* () {
      const { op, host, administrator, person, deployed, connect, call } = yield* started;
      const library = yield* deployed("Library");
      const archive = yield* deployed("Archive");
      yield* connect(person, library, { fields: { region: "n" }, references: { key: notebook } });
      yield* connect(person, archive, { fields: { region: "s" }, references: { key: bank } });
      yield* host.clock.advance("2 minutes");
      expect(yield* op.questions).toBe(0);

      const before = (yield* op.commands).length;
      yield* op.change((state) => ({ ...state, app: "asks" }));
      const calls = yield* Effect.forEach(
        Array.from({ length: 8 }, (_, index) => (index % 2 === 0 ? "library" : "archive")),
        (app) => host.clock.fork(call(`${app}.show`)),
      );
      yield* op.asked;
      const renamed = yield* sent(administrator, "PATCH", `/v1/apps/${archive}/name`, {
        name: "Old archive",
      });
      expect(renamed.status, renamed.text).toBe(200);
      expect(calls.every((fiber) => fiber.pollUnsafe() === undefined)).toBe(true);
      yield* op.change((state) => ({ ...state, app: "unlocked" }));
      const answers = yield* Effect.forEach(calls, Fiber.join);
      expect(answers.filter((text) => text.includes(backwards(first))).length).toBe(4);
      expect(answers.filter((text) => text.includes(backwards(other))).length).toBe(4);
      expect(yield* op.questions).toBeLessThanOrEqual(2);
      // external: 1Password can ask a program without a terminal for every command it starts.
      const reads = (yield* op.commands)
        .slice(before)
        .filter(({ args }) => args?.[0] === "read" || args?.[0] === "inject");
      expect(reads.length).toBeLessThanOrEqual(2);
    }),
  "failures-say-what-to-do": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      yield* connect(person, app, { fields: { region: "north" }, references: { key: notebook } });
      const whole = standInOpState({ key: first, other });
      const failures: ReadonlyArray<readonly [Partial<typeof whole>, string, string]> = [
        [{ app: "locked" }, "1Password is locked.", "Unlock 1Password"],
        [{ app: "declines" }, "it was not given", "approve 1Password's request"],
        [{ vaults: [] }, "no longer in 1Password", "choose another item"],
        [{ accounts: [] }, "is not connected to this 1Password account", "Settings, Developer"],
      ];
      for (const [change, problem, action] of failures) {
        yield* host.clock.advance("2 minutes");
        yield* op.change(() => ({ ...whole, ...change }));
        const answer = yield* call("library.show");
        expect(answer).toContain(problem);
        expect(answer).toContain(action);
        expect(answer).not.toContain("credential storage");
        yield* op.change(() => whole);
        yield* host.clock.advance("31 seconds");
        expect(yield* call("library.show")).toContain(backwards(first));
      }
      const outdated = yield* standInOp({ ...whole, version: "2.10.0" });
      for (const [opPath, problem] of [
        [outdated.path, "is too old"],
        ["/nonexistent/op", "was not found on this computer"],
      ] as const) {
        const elsewhere = yield* localHostWith({ opPath });
        const administrator = yield* elsewhere.http();
        const status = yield* sent(administrator, "GET", "/auth/session");
        expect(status.status).toBe(200);
        const origin = `http://127.0.0.1:${new URL(elsewhere.baseUrl).port}`;
        const client = yield* elsewhere.http({ credential: "none", origin });
        const token = new URL(yield* elsewhere.personLink).hash.replace("#pair=", "");
        yield* sent(client, "POST", "/auth/exchange", { token });
        const answer = yield* sent(client, "POST", "/dashboard/api/one-password/items", {
          connection: work,
        });
        expect(answer.text).toContain(problem);
      }
    }),
  "repeated-failures-pause-nothing": () =>
    Effect.gen(function* () {
      const { op, host, administrator, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      const saved = yield* connect(person, app, {
        fields: { region: "north" },
        references: { key: notebook },
      });
      expect(saved.status, saved.text).toBe(200);
      const { id: account } = yield* decode(Id, saved.body);
      const whole = standInOpState({ key: first, other });
      const repeatedly = (path: string, input: object, answer: string) =>
        Effect.forEach(Array.from({ length: 4 }), () =>
          Effect.gen(function* () {
            yield* host.clock.advance("61 seconds");
            const before = (yield* op.commands).length;
            expect(yield* call(path, input)).toContain(answer);
            expect((yield* op.commands).length).toBeGreaterThan(before);
          }),
        );
      const connected = Effect.gen(function* () {
        const { body } = yield* sent(administrator, "GET", `/dashboard/api/accounts/${account}`);
        expect(body).toMatchObject({
          account: { signIn: { state: "saved", reconnectAt: null } },
        });
      });
      for (const [change, problem] of [
        [{ app: "locked" }, "1Password is locked."],
        [{ app: "declines" }, "it was not given"],
        [{ app: "closed" }, "is not connected to this 1Password account"],
        [{ vaults: [] }, "no longer in 1Password"],
      ] as const) {
        yield* op.change(() => ({ ...whole, ...change }));
        yield* repeatedly("library.show", {}, problem);
        yield* connected;
      }
      yield* op.change(() => whole);
      yield* repeatedly("library.ask", { takes: backwards(second) }, "rejected the credentials");
      yield* connected;
      yield* op.setValue("itemnotebook00000000000000", "credential", second);
      yield* host.clock.advance("31 seconds");
      expect(yield* call("library.ask", { takes: backwards(second) })).toContain("answered");
      expect(yield* call("library.show")).toContain(backwards(second));
      yield* connected;
    }),
  "only-the-person-chooses": () =>
    Effect.gen(function* () {
      const { op, administrator, browser, person, deployed, connect } = yield* started;
      const app = yield* deployed("Library");
      const pointing = { fields: { region: "north" }, references: { key: bank } };
      const paired = Effect.gen(function* () {
        const link = yield* sent(administrator, "POST", "/auth/pair");
        return yield* browser(
          (yield* decode(Schema.Struct({ url: Schema.String }), link.body)).url,
        );
      });
      const withKey = yield* paired;
      const again = yield* sent(withKey, "POST", "/auth/pair");
      const fromThere = yield* browser(
        (yield* decode(Schema.Struct({ url: Schema.String }), again.body)).url,
      );
      const items = "/dashboard/api/one-password/items";
      for (const client of [administrator, withKey, fromThere]) {
        expect((yield* sent(client, "POST", items, { connection: work })).status).toBe(403);
        expect((yield* connect(client, app, pointing)).status).toBe(403);
      }
      expect((yield* sent(withKey, "GET", "/dashboard/api/one-password")).body).toEqual({
        available: true,
        usable: false,
      });

      const issued = yield* sent(administrator, "POST", "/account-connect/api/requests", {
        target: { app, requirement: "service", scope: "user" },
      });
      const link = yield* decode(
        Schema.Struct({ connection: Schema.String, url: Schema.String }),
        issued.body,
      );
      const token = new URLSearchParams(new URL(link.url).hash.slice(1)).values().next().value;
      const submission = { connection: link.connection, token, method: "key", ...pointing };
      const submit = "/account-connect/api/submit";
      for (const client of [administrator, withKey])
        expect((yield* sent(client, "POST", submit, submission)).status).toBe(403);
      const plain = yield* sent(
        administrator,
        "POST",
        "/v1/account-connections/submit",
        submission,
      );
      expect(plain.status).not.toBe(200);

      expect(yield* op.commands).toEqual([]);
      const mine = yield* sent(person, "GET", "/dashboard/api/one-password");
      expect(mine.body).toEqual({ available: true, usable: true });
      const done = yield* sent(person, "POST", submit, submission);
      expect(done.status, done.text).toBe(200);
    }),
  "an-account-says-where-its-key-is": () =>
    Effect.gen(function* () {
      const { op, person, deployed, connect } = yield* started;
      const app = yield* deployed("Library");
      const added = (body: object) =>
        Effect.gen(function* () {
          const saved = yield* connect(person, app, body);
          expect(saved.status, saved.text).toBe(200);
          return (yield* decode(Id, saved.body)).id;
        });
      const pointing = yield* added({ fields: { region: "north" }, references: { key: notebook } });
      const pasted = yield* added({ fields: { region: "south", key: first } });
      yield* op.change((state) => ({ ...state, app: "locked" }));
      const before = (yield* op.commands).length;
      const Shown = Schema.Struct({ id: Schema.String, keptIn: Schema.optionalKey(Schema.Json) });
      const overview = yield* sent(person, "GET", "/dashboard/api/overview");
      const { accounts } = yield* decode(
        Schema.Struct({ accounts: Schema.Array(Shown) }),
        overview.body,
      );
      const listed = new Map(accounts.map(({ id, keptIn }) => [id, keptIn]));
      expect(listed.get(pointing)).toBe("1Password");
      expect(listed.has(pasted)).toBe(true);
      expect(listed.get(pasted)).toBeUndefined();
      for (const [account, keptIn] of [
        [pointing, "1Password"],
        [pasted, undefined],
      ] as const) {
        const detail = yield* sent(person, "GET", `/dashboard/api/accounts/${account}`);
        const shown = yield* decode(Schema.Struct({ account: Shown }), detail.body);
        expect(shown.account.keptIn).toBe(keptIn);
        expect(withAddress([detail.text])).toEqual([]);
      }
      expect(withAddress([overview.text])).toEqual([]);
      expect((yield* op.commands).length).toBe(before);
    }),
  "an-unknown-place-is-said-on-the-account": () =>
    Effect.gen(function* () {
      const { directory, ids, shown } = yield* connected([
        { fields: { region: "north" }, references: { key: notebook } },
        { fields: { region: "south" }, references: { key: bank } },
        { fields: { region: "west", key: first } },
      ]);
      const [spoiled = "", failing = "", pasted = ""] = ids;
      yield* spoilCredentials(directory, spoiled);
      yield* failLookups(directory, failing);
      expect(yield* shown([spoiled, pasted])).toEqual([[lookedUpNowhere], [lookedUpNowhere], [{}]]);
      yield* mendLookups(directory, failing);
      expect(yield* shown()).toEqual([[lookedUpNowhere], [{ keptIn: "1Password" }], [{}]]);
    }),
  "a-failed-lookup-names-no-1password-account": () =>
    Effect.gen(function* () {
      const { directory, ids, shown } = yield* connected([
        { fields: { region: "north", key: first } },
        { fields: { region: "south", key: second } },
      ]);
      const [failing = "", pasted = ""] = ids;
      yield* failLookups(directory, failing);
      expect(yield* shown([pasted])).toEqual([[lookedUpNowhere], [{}]]);
      yield* mendLookups(directory, failing);
      expect(yield* shown()).toEqual([[{}], [{}]]);
    }),
  "an-unread-key-is-shown-without-asking": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      const saved = yield* connect(person, app, {
        fields: { region: "north" },
        references: { key: notebook },
      });
      const { id } = yield* decode(Id, saved.body);
      const Problem = Schema.Struct({ problem: Schema.String, action: Schema.String });
      const Shown = Schema.Struct({ id: Schema.String, keyProblem: Schema.optionalKey(Problem) });
      const shown = Effect.gen(function* () {
        const before = (yield* op.commands).length;
        const overview = yield* sent(person, "GET", "/dashboard/api/overview");
        const detail = yield* sent(person, "GET", `/dashboard/api/accounts/${id}`);
        const { accounts } = yield* decode(
          Schema.Struct({ accounts: Schema.Array(Shown) }),
          overview.body,
        );
        const { account } = yield* decode(Schema.Struct({ account: Shown }), detail.body);
        expect(accounts.find((each) => each.id === id)?.keyProblem).toEqual(account.keyProblem);
        expect(withAddress([overview.text, detail.text])).toEqual([]);
        expect((yield* op.commands).length).toBe(before);
        return account.keyProblem;
      });
      expect(yield* shown).toBeUndefined();
      yield* host.clock.advance("2 minutes");
      yield* op.change((state) => ({ ...state, app: "locked" }));
      expect(yield* call("library.show")).toContain("1Password is locked.");
      expect(yield* shown).toEqual({
        problem: "1Password is locked.",
        action: "Unlock 1Password, then try again.",
      });
      yield* op.change((state) => ({ ...state, app: "unlocked" }));
      expect(yield* shown).toBeDefined();
      yield* host.clock.advance("31 seconds");
      expect(yield* call("library.show")).toContain(backwards(first));
      expect(yield* shown).toBeUndefined();
    }),
  "each-unread-key-is-shown-until-it-is-read": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      const added = (name: string, key: ReturnType<typeof pointer>) =>
        Effect.gen(function* () {
          const saved = yield* connect(person, yield* deployed(name), {
            fields: { region: "north" },
            references: { key },
          });
          return (yield* decode(Id, saved.body)).id;
        });
      const library = yield* added("Library", notebook);
      const archive = yield* added("Archive", bank);
      const problem = (id: string) =>
        sent(person, "GET", `/dashboard/api/accounts/${id}`).pipe(
          Effect.flatMap(({ body }) =>
            decode(
              Schema.Struct({
                account: Schema.Struct({
                  keyProblem: Schema.optionalKey(Schema.Struct({ problem: Schema.String })),
                }),
              }),
              body,
            ),
          ),
          Effect.map(({ account }) => account.keyProblem?.problem),
        );
      const locked = "1Password is locked.";
      yield* op.change((state) => ({ ...state, app: "locked" }));
      yield* host.clock.advance("2 minutes");
      expect(yield* call("library.show")).toContain(locked);
      expect(yield* problem(archive)).toBeUndefined();
      const before = (yield* op.commands).length;
      expect(yield* call("archive.show")).toContain(locked);
      expect((yield* op.commands).length).toBe(before);
      expect(yield* problem(archive)).toBe(locked);
      yield* op.change((state) => ({ ...state, app: "unlocked" }));
      yield* host.clock.advance("31 seconds");
      expect(yield* call("archive.show")).toContain(backwards(other));
      expect(yield* problem(archive)).toBeUndefined();
      expect(yield* problem(library)).toBe(locked);

      const service = yield* sent(person, "POST", "/dashboard/api/one-password/services", {
        name: "Servers",
        token: "ops_stand-in-token",
      });
      const { connection } = yield* decode(
        Schema.Struct({ connection: Schema.String }),
        service.body,
      );
      const deploy = yield* added(
        "Deploys",
        pointer(
          connection,
          "op://vaultservers00000000000000/itemdeploy0000000000000000/credential",
        ),
      );
      expect(yield* call("deploys.show")).toContain(backwards(first));
      expect(yield* problem(deploy)).toBeUndefined();
      yield* sent(person, "POST", "/dashboard/api/one-password/services/remove", { connection });
      expect(yield* problem(deploy)).toContain("was removed from Executor");
      expect(yield* call("deploys.show")).toContain("Choose the item again");
    }),
  "looking-at-an-app-asks-nothing": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect } = yield* started;
      const app = yield* deployed("Library");
      yield* connect(person, app, { fields: { region: "north" }, references: { key: notebook } });
      const looked = person.execute(Request.get(`/dashboard/api/live/apps/${app}/tools`)).pipe(
        Effect.flatMap((response) =>
          response.stream.pipe(
            Stream.decodeText(),
            Stream.scan(
              () => "",
              (text, next) => text + next,
            ),
            Stream.filter((text) => text.includes('"revision"') && text.endsWith("\n\n")),
            Stream.runHead,
          ),
        ),
        Effect.map(Option.getOrElse(() => "")),
        Effect.scoped,
      );
      const pages = Effect.forEach(
        ["tools", "tools/show", "skill-bundle", "schedules/definitions", "workflows"],
        (page) =>
          Effect.map(
            sent(person, "GET", `/dashboard/api/apps/${app}/${page}`),
            ({ status }) => status,
          ),
      );
      expect(yield* looked).toContain('"show"');
      expect(yield* pages).toEqual([200, 200, 200, 200, 200]);
      yield* host.clock.advance("2 minutes");
      const before = (yield* op.commands).length;
      expect(before).toBeGreaterThan(0);
      expect(yield* looked).toContain('"show"');
      expect(yield* pages).toEqual([200, 200, 200, 200, 200]);
      yield* host.clock.advance("1 minute");
      expect((yield* op.commands).length).toBe(before);
    }),
  "a-page-says-when-it-would-have-to-ask": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      yield* connect(person, app, { fields: { region: "north" }, references: { key: notebook } });
      yield* host.clock.advance("11 minutes");
      const before = (yield* op.commands).length;
      const tools = sent(person, "GET", `/dashboard/api/apps/${app}/tools`);
      const refused = yield* tools;
      expect(refused.text).toContain("opening a page never asks for it");
      expect(refused.status, refused.text).toBe(500);
      const workflows = yield* sent(person, "GET", `/dashboard/api/apps/${app}/workflows`);
      expect(workflows.text).toContain("opening a page never asks for it");
      yield* host.clock.advance("1 minute");
      expect((yield* op.commands).length).toBe(before);
      expect(yield* call("library.show")).toContain(backwards(first));
      expect((yield* tools).text).toContain('"show"');
    }),
  "no-route-takes-a-pointer-with-the-key-alone": () =>
    Effect.gen(function* () {
      const { op, administrator, deployed } = yield* started;
      const app = yield* deployed("Library");
      const carriers = shapes.filter(
        ({ payload }) =>
          payload !== undefined &&
          /"connection":\{[^}]*\},"reference":\{/u.test(
            JSON.stringify(Schema.toJsonSchemaDocument(payload)),
          ),
      );
      expect(carriers.map(({ method, path }) => `${method} ${path}`).toSorted()).toEqual([
        "POST /account-connect/api/submit",
        "POST /dashboard/api/apps/:app/accounts/app/:requirement/connections",
        "POST /dashboard/api/apps/:app/accounts/user/:requirement/connections",
        "POST /dashboard/api/apps/:app/credential-checks",
      ]);
      const issued = yield* sent(administrator, "POST", "/account-connect/api/requests", {
        target: { app, requirement: "service", scope: "user" },
      });
      const link = yield* decode(
        Schema.Struct({ connection: Schema.String, url: Schema.String }),
        issued.body,
      );
      const token = new URLSearchParams(new URL(link.url).hash.slice(1)).values().next().value;
      for (const { path } of carriers) {
        const answer = yield* sent(
          administrator,
          "POST",
          path.replace(":app", app).replace(":requirement", "service"),
          {
            connection: link.connection,
            token,
            provider: "prv_any",
            method: "key",
            fields: { region: "north" },
            references: { key: bank },
          },
        );
        expect([path, answer.status]).toEqual([path, 403]);
      }
      expect(yield* op.commands).toEqual([]);
    }),
  "an-address-is-in-no-log-or-trace": () =>
    Effect.gen(function* () {
      const { host } = yield* usedInEveryWay;
      const traces = host.recording.traces();
      const logs = host.recording.logs();
      expect(traces.filter((text) => text.includes("onepassword.command")).length).toBeGreaterThan(
        5,
      );
      expect(logs.length).toBeGreaterThan(0);
      expect(withAddress([...traces, ...logs, yield* host.savedText])).toEqual([]);
    }),
  "an-address-is-not-sent-out": () =>
    Effect.gen(function* () {
      const { host } = yield* usedInEveryWay;
      yield* host.clock.advance("1 minute");
      const sentOut = host.recording.sent();
      expect(sentOut.join("\n")).toContain("tool_execution_completed");
      expect(withAddress(sentOut)).toEqual([]);
    }),
  "an-address-is-in-no-error": () =>
    Effect.gen(function* () {
      const { errors } = yield* usedInEveryWay;
      expect(errors.length).toBe(9);
      const wrapped = ["", "a", "ab"].map((before) => btoa(`${before}${notebook.reference} after`));
      expect(withAddress([...wrapped, encodeURIComponent(notebook.reference)]).length).toBe(4);
      expect(withAddress(errors)).toEqual([]);
    }),
  "an-address-is-in-no-answer-or-export": () =>
    Effect.gen(function* () {
      const { host, administrator, app, account, answers } = yield* usedInEveryWay;
      const copied = yield* sent(administrator, "POST", "/v1/apps/copies", {
        from: app,
        owner: "local",
        name: "Shelf copy",
      });
      expect(copied.status, copied.text).toBe(200);
      const copy = (yield* decode(Id, copied.body)).id;
      const newest = <Entry extends Schema.Top>(path: string, entry: Entry) =>
        sent(administrator, "GET", path).pipe(
          Effect.flatMap(({ body }) => decode(Schema.NonEmptyArray(entry), body)),
          Effect.map(([entry]) => entry),
        );
      const targets = yield* Effect.forEach([app, copy], (id) =>
        Effect.all({
          app: Effect.succeed(id),
          version: Effect.map(newest(`/v1/apps/${id}/versions?owner=local`, Id), ({ id }) => id),
          commit: Effect.map(
            newest(`/v1/apps/${id}/history?owner=local`, Schema.Struct({ commit: Schema.String })),
            ({ commit }) => commit,
          ),
        }),
      );
      const reads = shapes
        .filter(
          ({ method, streams, path }) => method === "GET" && !streams && !path.includes("/live/"),
        )
        .flatMap(({ path }) => targets.map((target) => ({ path, target })));
      const read = yield* Effect.forEach(reads, ({ path, target }) => {
        const parameters: Readonly<Record<string, string>> = {
          ...target,
          account,
          requirement: "service",
        };
        const filled = path.replaceAll(
          /:([a-z]+)/giu,
          (_all, name: string) => parameters[name] ?? "none",
        );
        return administrator
          .execute(
            Request.get(`${filled}?app=${target.app}&owner=local&actor=local&account=${account}`),
          )
          .pipe(
            Effect.flatMap((response) =>
              Effect.map(response.text, (text) => ({
                read: `${path} of ${target.app}`,
                status: response.status,
                text,
              })),
            ),
            Effect.scoped,
          );
      });
      const answered = read.filter(({ status }) => status === 200);
      for (const path of [
        "/v1/accounts",
        "/v1/accounts/:account",
        "/v1/apps/:app",
        "/v1/apps/:app/history",
        "/v1/apps/:app/source",
        "/v1/apps/:app/versions",
        "/v1/apps/:app/revisions/:commit",
        "/dashboard/api/accounts/:account",
        "/dashboard/api/apps/:app/accounts/user",
        "/dashboard/api/apps/:app/versions/:version",
        "/dashboard/api/tool-calls",
      ])
        for (const id of [app, copy])
          expect(answered.map(({ read }) => read)).toContain(`${path} of ${id}`);
      const sources = answered.filter(({ read }) => /source|revisions|:version /u.test(read));
      const withSource = textsHolding(["const shelf = defineProvider"]);
      expect(withSource(sources.map(({ text }) => text)).length).toBeGreaterThanOrEqual(6);
      expect(withAddress([...answers, copied.text, ...read.map(({ text }) => text)])).toEqual([]);
      yield* host.clock.advance("1 minute");
      const sentOut = host.recording.sent();
      expect(sentOut.filter((text) => text.includes("api.executor.sh")).length).toBeGreaterThan(0);
      expect(sentOut.filter((text) => text.includes("analytics.invalid")).length).toBeGreaterThan(
        0,
      );
      expect(withAddress(sentOut)).toEqual([]);
    }),
  "a-written-address-is-only-text": () =>
    Effect.gen(function* () {
      const { op, administrator, person, deployed, connect, call } = yield* started;
      const app = yield* deployed("Library");
      for (const client of [person, administrator]) {
        const saved = yield* connect(client, app, {
          fields: { region: bank.reference, key: bank.reference },
        });
        expect(saved.status, saved.text).toBe(200);
        const answer = yield* call("library.show");
        expect(answer).toContain(backwards(bank.reference));
        expect(answer.split(bank.reference).length).toBeGreaterThanOrEqual(3);
      }
      expect(yield* call("library.ask", { takes: bank.reference })).not.toContain(other);
      expect(yield* op.commands).toEqual([]);
    }),
  "a-schedule-fails-and-runs-next-time": () =>
    Effect.gen(function* () {
      const { op, host, administrator, person, deployed, connect } = yield* started;
      const app = yield* deployed("Library");
      yield* connect(person, app, { fields: { region: "north" }, references: { key: notebook } });
      const enabled = yield* sent(
        administrator,
        "PATCH",
        `/dashboard/api/apps/${app}/schedules/hourly`,
        { enabled: true, scope: "user" },
      );
      expect(enabled.status, enabled.text).toBe(200);
      const nextRun = (count: number) =>
        host.clock.advance("3610 seconds").pipe(
          Effect.andThen(scheduledRunsEnded(administrator, app, count)),
          Effect.map((runs) => runs[0]),
        );
      yield* op.change((state) => ({ ...state, app: "locked" }));
      expect(yield* nextRun(1)).toEqual({
        status: "failed",
        failure: "CredentialSourceUnavailable",
      });
      yield* op.change((state) => ({ ...state, app: "unlocked" }));
      expect(yield* nextRun(2)).toEqual({ status: "succeeded", failure: null });
    }),
  "a-service-account-works-without-the-app": () =>
    Effect.gen(function* () {
      const { op, host, person, deployed, connect, call } = yield* started;
      yield* op.change((state) => ({ ...state, app: "locked", accounts: [] }));
      const add = (token: string) =>
        sent(person, "POST", "/dashboard/api/one-password/services", { name: "Servers", token });
      const refused = yield* add("ops_not-a-token");
      expect(refused.status).toBe(500);
      expect(refused.text).toContain("does not accept");
      expect(refused.text).not.toContain("ops_");
      const added = yield* add("ops_stand-in-token");
      expect(added.status, added.text).toBe(200);
      const { connection } = yield* decode(
        Schema.Struct({ connection: Schema.String }),
        added.body,
      );
      const app = yield* deployed("Library");
      const items = yield* sent(person, "POST", "/dashboard/api/one-password/items", {
        connection,
      });
      expect(items.text).toContain("Deploy key");
      expect(items.text).not.toContain("Bank");
      const saved = yield* connect(person, app, {
        fields: { region: "north" },
        references: {
          key: pointer(
            connection,
            "op://vaultservers00000000000000/itemdeploy0000000000000000/credential",
          ),
        },
      });
      expect(saved.status, saved.text).toBe(200);
      expect(yield* call("library.show")).toContain(backwards(first));
      expect(yield* op.questions).toBe(0);
      expect((yield* host.savedText).includes("ops_stand-in-token")).toBe(false);
    }),
});
