import { expect } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { Api, body, type Session } from "./api.ts";
import { Actors } from "./actors.ts";
import { Target } from "./platform.ts";
import { Browser } from "./browser.ts";
import { Evidence } from "./evidence.ts";
import { recordAppOpening } from "./app-open-timeline.ts";

const AppLocation = Schema.Union([
  Schema.Struct({ status: Schema.Literal("ready"), url: Schema.String }),
  Schema.Struct({
    status: Schema.Literals(["pending", "failed", "unavailable"]),
    url: Schema.Null,
  }),
]);
const DeployedApp = Schema.Struct({ id: Schema.String, slug: Schema.String });
class DomainPending extends Schema.TaggedError<DomainPending>()("DomainPending", {}) {}

export const waitForAppUrl = (session: Session, path: string) =>
  Effect.gen(function* () {
    const api = yield* Api;
    const evidence = yield* Evidence;
    const statuses: string[] = [];
    const url = yield* Effect.gen(function* () {
      const response = yield* api.request(session, "GET", path);
      expect(response.status).toBe(200);
      const location = yield* body(AppLocation, response);
      if (statuses.at(-1) !== location.status) statuses.push(location.status);
      if (location.status === "pending") return yield* new DomainPending();
      if (location.status !== "ready")
        return yield* Effect.die(new Error(`App domain is ${location.status}`));
      return location.url;
    }).pipe(
      Effect.retry({
        while: Schema.is(DomainPending),
        schedule: Schedule.spaced("2 seconds"),
        times: 120,
      }),
      Effect.ensuring(
        Effect.suspend(() => evidence.json("app-domain-readiness.json", { statuses })),
      ),
    );
    return url;
  });

export const openPrivateApp = (url: string) =>
  Effect.gen(function* () {
    const browser = yield* Browser;
    const destination = new URL(url);
    const origin = destination.origin;
    yield* browser.use("A new app origin redirects through its sign-in callback", (page) =>
      Promise.all([
        page.waitForResponse((response) => {
          const value = new URL(response.url());
          return (
            response.request().isNavigationRequest() &&
            response.request().frame() === page.mainFrame() &&
            value.origin === origin &&
            value.pathname === "/_executor/auth/callback" &&
            response.status() === 302
          );
        }),
        page.url() === destination.href ? page.reload() : page.goto(destination.href),
      ]),
    );
    yield* browser.use("App sign-in returns to the requested page", (page) =>
      page.waitForURL(destination.href, { waitUntil: "domcontentloaded" }),
    );
  }).pipe(recordAppOpening, Effect.asVoid);

export const cloudPagesSetup = Effect.gen(function* () {
  const api = yield* Api,
    actors = yield* Actors;
  const prefix = `/api/organizations/${actors.organization.id}/apps`;
  const deploy = (actor: Session, name: string, files: ReadonlyArray<unknown>) =>
    Effect.gen(function* () {
      const deployed = yield* api.request(actor, "POST", `${prefix}/deploy`, { name, files });
      expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
      const app = yield* body(DeployedApp, deployed);
      yield* Effect.addFinalizer(() =>
        api.request(actors.owner, "DELETE", `${prefix}/${app.id}`).pipe(Effect.ignore),
      );
      return app;
    });
  const everyone = (app: string) =>
    Effect.gen(function* () {
      const access = yield* body(
        Schema.Struct({ revision: Schema.String }),
        yield* api.request(actors.owner, "GET", `${prefix}/${app}/access`),
      );
      const changed = yield* api.request(actors.owner, "PATCH", `${prefix}/${app}/access`, {
        revision: access.revision,
        audience: { kind: "everyone" },
      });
      expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    });
  const origin = new URL((yield* Target).metadata.origin);
  const appUiHost = origin.hostname.replace(/\.executor\.engineering$/u, ".executor.website");
  const addressOf = (app: { readonly slug: string }) =>
    `https://${app.slug}.${actors.organization.slug}.${appUiHost}`;
  const pageUrlOf = (app: { readonly id: string; readonly slug: string }) =>
    Effect.gen(function* () {
      expect(yield* waitForAppUrl(actors.owner, `${prefix}/${app.id}/ui`)).toBe(addressOf(app));
      return addressOf(app);
    });
  return { api, actors, deploy, everyone, addressOf, pageUrlOf };
});
