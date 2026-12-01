import { expect } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { createHmac, randomUUID } from "node:crypto";
import { body } from "./api.ts";
import { readAppDirectory } from "./app-source.ts";
import { emulatorRequest } from "./emulators.ts";
import { Evidence } from "./evidence.ts";
import { Target } from "./platform.ts";
import { appAddress, selfHostAppsHostSetup } from "./self-host-apps.ts";

const pages = "/dashboard/api/apps-host/apps";

const Instance = Schema.Struct({ providerBaseUrl: Schema.String });
const Issued = Schema.Struct({ credential: Schema.Struct({ token: Schema.String }) });
const Hooks = Schema.Array(
  Schema.Struct({ id: Schema.Number, config: Schema.Struct({ url: Schema.String }) }),
);
const Pull = Schema.Struct({ number: Schema.Number, html_url: Schema.String });
const Logged = Schema.Struct({
  webhooks: Schema.Array(
    Schema.Struct({
      hook_id: Schema.Number,
      event: Schema.String,
      url: Schema.optional(Schema.String),
      status_code: Schema.NullOr(Schema.Number),
      request: Schema.optional(
        Schema.Struct({
          headers: Schema.Record(Schema.String, Schema.String),
          body: Schema.String,
        }),
      ),
    }),
  ),
});
const Seen = Schema.Array(
  Schema.Struct({ title: Schema.String, url: Schema.String, action: Schema.String }),
);
const Called = Schema.Struct({
  execution: Schema.Struct({
    ok: Schema.Literal(true),
    value: Schema.Struct({ ok: Schema.Literal(true), value: Schema.Unknown }),
  }),
});
const HostedConnection = Schema.Struct({ connection: Schema.String });

export const standIn = (github: string) => `import { Provider } from "apps"
import { GitHub as GitHubCom } from "apps/providers/github"

export const GitHub = Provider.make({
  name: GitHubCom.description.name,
  auth: GitHubCom.description.auth,
  hosts: [${JSON.stringify(new URL(github).host)}]
})
`;

export const until = <A, E, R>(check: Effect.Effect<A, E, R>, seconds = 90) =>
  check.pipe(
    Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: Math.ceil(seconds / 2) }),
  );

export const theGitHub = Effect.gen(function* () {
  const instance = `executor-pulls-${randomUUID()}`;
  const github = (yield* Effect.flatMap(
    emulatorRequest("https://github.emulators.dev", "/_emulate/instances", { instance }),
    Schema.decodeUnknownEffect(Instance),
  )).providerBaseUrl;
  yield* emulatorRequest(github, "/_emulate/seed", {
    users: [
      { login: "asha", name: "Asha" },
      { login: "bo", name: "Bo" },
    ],
    repos: [
      { owner: "asha", name: "web" },
      { owner: "bo", name: "web" },
    ],
  });
  const tokenOf = (login: string) =>
    Effect.map(
      Effect.flatMap(
        emulatorRequest(github, "/_emulate/credentials", { type: "api-key", login }),
        Schema.decodeUnknownEffect(Issued),
      ),
      (issued) => issued.credential.token,
    );
  const tokens = { asha: yield* tokenOf("asha"), bo: yield* tokenOf("bo") };
  const hooksOf = (login: "asha" | "bo") =>
    Effect.flatMap(
      emulatorRequest(github, `/repos/${login}/web/hooks`, undefined, tokens[login]),
      Schema.decodeUnknownEffect(Hooks),
    );
  const open = (login: "asha" | "bo", title: string) =>
    Effect.flatMap(
      emulatorRequest(
        github,
        `/repos/${login}/web/pulls`,
        { title, head: `branch-${randomUUID().slice(0, 8)}`, base: "main", body: title },
        tokens[login],
      ),
      Schema.decodeUnknownEffect(Pull),
    );
  const deliveries = Effect.map(
    Effect.flatMap(emulatorRequest(github, "/_emulate/logs"), Schema.decodeUnknownEffect(Logged)),
    (logged) => logged.webhooks.filter((entry) => entry.event === "pull_request"),
  );
  return { github, tokens, hooksOf, open, deliveries };
});

export const hostedPullRequests = (kind: "self-host" | "cloud") =>
  Effect.gen(function* () {
    const setup = yield* selfHostAppsHostSetup;
    const { api, actors, prefix, deploy, redeploy, startConnection, setSetting, setAudience } =
      setup;
    const evidence = yield* Evidence;
    const target = yield* Target;
    const gh = yield* theGitHub;
    const files = (yield* readAppDirectory("packages/apps-next/test-apps/pull-requests")).map(
      (file) => (file.path === "providers.ts" ? { ...file, content: standIn(gh.github) } : file),
    );
    const app = yield* deploy(actors.owner, `Pull requests ${randomUUID().slice(0, 8)}`, files);
    yield* setAudience(app.id, { kind: "everyone" });
    yield* setSetting(actors.owner, app.id, "GITHUB_API_URL", gh.github);
    const link = (actor: typeof actors.owner, token: string) =>
      Effect.gen(function* () {
        const started = yield* startConnection(actor, app.id, "github");
        const connection = (yield* Schema.decodeUnknownEffect(HostedConnection)(started))
          .connection;
        const linked = yield* api.request(
          actor,
          "POST",
          `${prefix}/connections/${connection}/submit`,
          {
            method: "token",
            label: "GitHub",
            fields: { token },
          },
        );
        expect(linked.status, JSON.stringify(linked.body)).toBe(200);
      });
    yield* link(actors.owner, gh.tokens.asha);
    yield* link(actors.member, gh.tokens.bo);

    const registered = yield* until(
      Effect.flatMap(Effect.all([gh.hooksOf("asha"), gh.hooksOf("bo")]), ([asha, bo]) =>
        asha.length > 0 && bo.length > 0
          ? Effect.succeed({ asha, bo })
          : Effect.fail("the link hooks have not registered yet" as const),
      ),
    );
    yield* redeploy(actors.owner, app.id, [...files, { path: "redeploy.txt", content: "1" }]);
    yield* redeploy(actors.owner, app.id, [...files, { path: "redeploy.txt", content: "2" }]);
    yield* Effect.sleep("5 seconds");
    const afterDeploys = { asha: yield* gh.hooksOf("asha"), bo: yield* gh.hooksOf("bo") };
    yield* evidence.json("hooks-after-two-deploys.json", { registered, afterDeploys });
    expect(
      afterDeploys.asha.map((hook) => hook.id),
      "one hook for Asha across two deploys",
    ).toEqual(registered.asha.map((hook) => hook.id));
    expect(
      afterDeploys.bo.map((hook) => hook.id),
      "one hook for Bo across two deploys",
    ).toEqual(registered.bo.map((hook) => hook.id));
    expect(
      afterDeploys.asha[0]!.config.url,
      "each member's subscription has its own address",
    ).not.toBe(afterDeploys.bo[0]!.config.url);

    const host = yield* setup.appHost(app);
    const replay = (url: string, headers: Record<string, string>, text: string) =>
      appAddress(
        target.metadata.origin,
        host,
        new URL(url).pathname,
        { ...headers, "content-length": String(Buffer.byteLength(text)) },
        { method: "POST", body: text },
      );
    const delivered = (login: "asha" | "bo", hook: number) =>
      until(
        Effect.flatMap(gh.deliveries, (all) => {
          const mine = all.filter((entry) => entry.hook_id === hook);
          return mine.length > 0
            ? Effect.succeed(mine[mine.length - 1]!)
            : Effect.fail(`no pull_request delivery for ${login} yet` as const);
        }),
      );
    const deliverTo = (
      login: "asha" | "bo",
      hook: { readonly id: number; readonly config: { readonly url: string } },
    ) =>
      Effect.gen(function* () {
        const delivery = yield* delivered(login, hook.id);
        if (kind === "cloud") {
          expect(delivery.status_code, `the emulator's delivery to ${login}'s address`).toBe(204);
          return delivery;
        }
        const request = delivery.request!;
        const answered = yield* replay(hook.config.url, request.headers, request.body);
        expect(answered.status, `${login}'s signed delivery: ${answered.text}`).toBe(204);
        return { ...delivery, url: hook.config.url };
      });

    const asks = (actor: typeof actors.owner, label: string) =>
      Effect.gen(function* () {
        const who = yield* setup.agent(actor, label);
        return Effect.map(
          who.tool(
            `${label} lists their pull requests`,
            "call",
            { calls: { path: `tools[${JSON.stringify(app.slug)}].my_pull_requests`, input: {} } },
            Called,
          ),
          (called) => Schema.decodeUnknownSync(Seen)(called.execution.value.value),
        );
      });
    const ashaSees = yield* asks(actors.owner, "asha");
    const boSees = yield* asks(actors.member, "bo");

    const ashas = yield* gh.open("asha", "Faster search");
    const ashaDelivery = yield* deliverTo("asha", afterDeploys.asha[0]!);
    const bos = yield* gh.open("bo", "Dark mode");
    yield* deliverTo("bo", afterDeploys.bo[0]!);
    const seenByAsha = yield* until(
      Effect.flatMap(ashaSees, (rows) =>
        rows.some((row) => row.url === ashas.html_url)
          ? Effect.succeed(rows)
          : Effect.fail("Asha's pull request has not arrived" as const),
      ),
    );
    const seenByBo = yield* until(
      Effect.flatMap(boSees, (rows) =>
        rows.some((row) => row.url === bos.html_url)
          ? Effect.succeed(rows)
          : Effect.fail("Bo's pull request has not arrived" as const),
      ),
    );
    yield* evidence.json("what-each-member-sees.json", { seenByAsha, seenByBo });
    expect(
      seenByAsha.map((row) => row.title),
      "Asha sees her own pull request only",
    ).toEqual(["Faster search"]);
    expect(
      seenByBo.map((row) => row.title),
      "Bo sees his own pull request only",
    ).toEqual(["Dark mode"]);

    if (kind === "self-host") {
      const request = ashaDelivery.request!;
      const forged = yield* replay(
        ashaDelivery.url!,
        {
          ...request.headers,
          "X-Hub-Signature-256": `sha256=${createHmac("sha256", "a guessed secret").update("not JSON").digest("hex")}`,
        },
        "not JSON",
      );
      expect(forged.status, "a wrongly signed delivery is refused before it is parsed").toBe(401);
    }

    const unlinked = yield* api.request(
      actors.owner,
      "DELETE",
      `${pages}/${app.id}/accounts/github/link`,
    );
    expect(unlinked.status, JSON.stringify(unlinked.body)).toBe(200);
    const gone = yield* until(
      Effect.flatMap(gh.hooksOf("asha"), (hooks) =>
        hooks.length === 0
          ? Effect.succeed(hooks)
          : Effect.fail("Asha's hook is still there" as const),
      ),
    );
    expect(gone, "unlinking removed Asha's hook at GitHub").toEqual([]);
    expect(
      (yield* gh.hooksOf("bo")).map((hook) => hook.id),
      "Bo's subscription is untouched",
    ).toEqual(afterDeploys.bo.map((hook) => hook.id));
    if (kind === "self-host") {
      const request = ashaDelivery.request!;
      const after = yield* replay(ashaDelivery.url!, request.headers, request.body);
      expect(after.status, "Asha's old address answers nothing after unlinking").toBe(404);
    }
    yield* body(Schema.Unknown, unlinked);
  });
