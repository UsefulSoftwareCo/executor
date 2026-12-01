import { expect, layer } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { scenarios } from "../test-plan.ts";
import { body, type Session } from "../support/api.ts";
import { HostedLive, TestLive, withCase, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import { appsManifest } from "../support/apps-release.ts";
import { appLinksFixture, keyProvider } from "../support/app-links.ts";
import { localAgent } from "../support/local-links.ts";
import { pinned } from "../support/todays-account-answers.ts";

const source = `import { defineApp, defineProvider, secrets, object, string, router } from "apps";
const team = ${keyProvider("Today's answers team fixture")};
const mail = ${keyProvider("Today's answers mail fixture")};
export default defineApp({ app: { accounts: { team } }, user: { accounts: { mail } } }, async () => ({ tools: router({}) }));`;

const isoDate = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/u;
const reference = /^[0-9a-f]{32}$/u;

const normalised = (value: unknown, names: ReadonlyMap<string, string>): unknown => {
  if (typeof value === "string") {
    const named = names.get(value);
    if (named !== undefined) return named;
    if (isoDate.test(value)) return "<date>";
    if (reference.test(value)) return "<reference>";
    let text = value;
    for (const [id, name] of names) text = text.replaceAll(id, name);
    return text;
  }
  if (Array.isArray(value)) return value.map((item) => normalised(item, names));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, normalised(item, names)]),
    );
  return value;
};

type Answer = { readonly status: number; readonly body: unknown };
const answer = (response: Answer) => ({ status: response.status, body: response.body });

const Created = Schema.Struct({ id: Schema.String });

const steps = (
  request: (method: "GET" | "PUT" | "DELETE", path: string) => Effect.Effect<Answer, unknown>,
  appPath: string,
  accounts: { readonly team: string; readonly spare: string; readonly mail: string },
) =>
  Effect.gen(function* () {
    const out: Record<string, unknown> = {};
    const record = (name: string, method: "GET" | "PUT" | "DELETE", path: string) =>
      Effect.map(request(method, `${appPath}${path}`), (response) => {
        out[name] = answer(response);
      });
    yield* record("app list", "GET", "/accounts/app");
    yield* record("user list", "GET", "/accounts/user");
    yield* record("app get", "GET", "/accounts/app/team");
    yield* record("link the spare", "PUT", `/accounts/app/team/${accounts.spare}`);
    yield* record("link it again", "PUT", `/accounts/app/team/${accounts.spare}`);
    yield* record("app list after the link", "GET", "/accounts/app");
    yield* record("link to no such requirement", "PUT", `/accounts/app/nothing/${accounts.spare}`);
    yield* record("link to the user requirement", "PUT", `/accounts/app/mail/${accounts.spare}`);
    yield* record("unlink the spare", "DELETE", `/accounts/app/team/${accounts.spare}`);
    yield* record("unlink it again", "DELETE", `/accounts/app/team/${accounts.spare}`);
    yield* record("app list after the unlink", "GET", "/accounts/app");
    yield* record("unlink the user account", "DELETE", `/accounts/user/mail/${accounts.mail}`);
    yield* record("user list after the unlink", "GET", "/accounts/user");
    return out;
  });

layer(TestLive)("Today's account answers on local", (it) => {
  it.effect(scenarios.localTodaysAccountAnswers.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { api, agent } = yield* localAgent;
        const evidence = yield* Evidence;
        const deployed = yield* api.request(agent, "POST", "/v1/apps/deploy", {
          owner: "local",
          name: `Today's answers ${randomUUID().slice(0, 8)}`,
          files: [{ path: "index.ts", content: source }, appsManifest],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = (yield* body(Schema.Struct({ app: Created }), deployed)).app.id;
        const save = (requirement: string, scope: "app" | "user", token: string) =>
          Effect.gen(function* () {
            const started = yield* body(
              Created,
              yield* api.request(agent, "POST", "/v1/account-connections", {
                owner: "local",
                target: { app, requirement, scope },
              }),
            );
            const saved = yield* api.request(agent, "POST", "/v1/account-connections/submit", {
              connection: started.id,
              owner: "local",
              method: "key",
              label: token,
              fields: { token },
            });
            expect(saved.status, JSON.stringify(saved.body)).toBe(200);
            return (yield* body(Created, saved)).id;
          });
        const spare = yield* save("team", "app", "pin-spare");
        const team = yield* save("team", "app", "pin-team");
        const mail = yield* save("mail", "user", "pin-mail");
        const out = yield* steps(
          (method, path) => agent.send(method, path),
          `/dashboard/api/apps/${app}`,
          { team, spare, mail },
        );
        const names = new Map([
          [app, "<app>"],
          [team, "<team>"],
          [spare, "<spare>"],
          [mail, "<mail>"],
        ]);
        const read = normalised(out, names);
        yield* evidence.json("todays-account-answers-local.json", read);
        expect(read, "today's answers on local are the base's").toEqual(pinned.local);
      }),
    ),
  );
});

layer(HostedLive, { excludeTestServices: true })("Today's account answers on self-host", (it) => {
  it.effect(scenarios.selfHostTodaysAccountAnswers.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const evidence = yield* Evidence;
        const fixture = yield* appLinksFixture([{ path: "index.ts", content: source }]);
        const { api, actors, path, app, connect } = fixture;
        const spare = yield* connect(actors.owner, "app", "team", "pin-spare");
        const team = yield* connect(actors.owner, "app", "team", "pin-team");
        const mail = yield* connect(actors.owner, "user", "mail", "pin-mail");
        const owner: Session = actors.owner;
        const out = yield* steps((method, at) => api.request(owner, method, at), path, {
          team,
          spare,
          mail,
        });
        const names = new Map([
          [app.id, "<app>"],
          [team, "<team>"],
          [spare, "<spare>"],
          [mail, "<mail>"],
          [actors.organization.id, "<organization>"],
        ]);
        const read = normalised(out, names);
        yield* evidence.json("todays-account-answers-self-host.json", read);
        expect(read, "today's answers on self-host are the base's").toEqual(pinned["self-host"]);
      }),
    ),
  );
});
