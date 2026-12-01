import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { request as httpRequest } from "node:http";
import { scenarios } from "../test-plan.ts";
import { Api, body } from "../support/api.ts";
import { Target } from "../support/platform.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Browser } from "../support/browser.ts";
import { failingLinkHookApp, unlinkHookProbeApp } from "../support/account-state-app.ts";

const Deployed = Schema.Struct({ app: Schema.Struct({ id: Schema.String, slug: Schema.String }) });
const Connection = Schema.Struct({ id: Schema.String });
const failuresRegion = "The app's account hooks that failed";
const waitingRegion = "The app's account hooks that have not run yet";

const postAtApp = (origin: string, app: string, path: string) =>
  Effect.callback<number, Error>((resume) => {
    const server = new URL(origin);
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "POST",
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
      },
      (response) => {
        response.resume();
        response.on("end", () => resume(Effect.succeed(response.statusCode ?? 0)));
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

const getAtApp = (origin: string, app: string, path: string) =>
  Effect.callback<string, Error>((resume) => {
    const server = new URL(origin);
    const sent = httpRequest(
      {
        host: server.hostname,
        port: server.port,
        path,
        method: "GET",
        headers: { host: `${app.replace(/^app_/u, "app-")}.localhost:${server.port}` },
      },
      (response) => {
        let text = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => (text += chunk));
        response.on("end", () => resume(Effect.succeed(text)));
      },
    );
    sent.on("error", (error) => resume(Effect.fail(error)));
    sent.end();
  });

const HookCalls = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      hook: Schema.String,
      cause: Schema.String,
      token: Schema.String,
    }),
  ),
});
const HookRecords = Schema.Struct({
  calls: Schema.Array(
    Schema.Struct({ name: Schema.NullOr(Schema.String), outcome: Schema.String }),
  ),
});
const AccountsRead = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      links: Schema.Array(Schema.Struct({ state: Schema.String })),
    }),
  ),
  hookFailures: Schema.Array(
    Schema.Struct({ hook: Schema.String, error: Schema.NullOr(Schema.String) }),
  ),
});

const linkedProbe = (options: { readonly allowFirst?: boolean } = {}) =>
  Effect.gen(function* () {
    const api = yield* Api,
      target = yield* Target,
      browser = yield* Browser;
    const session = yield* api.session();
    const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
    const post = (path: string, payload: unknown) => session.send("POST", path, payload, headers);
    const deployed = yield* post("/v1/apps/deploy", {
      owner: "local",
      name: "Hook probe",
      files: failingLinkHookApp("hook-probe"),
    });
    expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
    const { app } = yield* body(Deployed, deployed);
    yield* Effect.addFinalizer(() =>
      session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
    );
    const allow = postAtApp(target.metadata.origin, app.id, "/allow");
    if (options.allowFirst === true) expect(yield* allow).toBe(200);

    const connection = yield* body(
      Connection,
      yield* post("/v1/account-connections", {
        owner: "local",
        target: { app: app.id, requirement: "key", scope: "user" },
      }),
    );
    const submitted = yield* post("/v1/account-connections/submit", {
      connection: connection.id,
      owner: "local",
      method: "key",
      label: "Work",
      fields: { api_key: "hook-probe-key" },
    });
    expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);

    const pairing = yield* body(
      Schema.Struct({ url: Schema.String }),
      yield* post("/auth/pair", undefined),
    );
    yield* browser.use("Pair the browser", (page) => page.goto(pairing.url));
    yield* browser.use("Pairing finished", (page) =>
      page.getByRole("heading", { name: /^Apps/u }).waitFor(),
    );
    yield* browser.use("Open the app's Accounts panel", (page) =>
      page.goto(`/apps/${app.id}?view=accounts`),
    );
    const failureShown = browser
      .use("The Accounts panel says the link hook failed", (page) =>
        page
          .reload()
          .then(() => page.getByRole("region", { name: failuresRegion, exact: true }))
          .then((region) => region.waitFor({ timeout: 5000 }).then(() => region.innerText())),
      )
      .pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }));
    const clean = browser
      .use("The panel is clean", (page) =>
        page
          .reload()
          .then(() => page.getByRole("region", { name: failuresRegion, exact: true }).count()),
      )
      .pipe(
        Effect.flatMap((count) =>
          count === 0 ? Effect.void : Effect.fail(new Error("the failure is still shown")),
        ),
        Effect.retry({ schedule: Schedule.spaced("3 seconds"), times: 30 }),
      );
    const deliveredHooks = session
      .send(
        "GET",
        `/api/apps/${app.id}/records/calls?kind=hook&outcome=ok&limit=50`,
        undefined,
        headers,
      )
      .pipe(
        Effect.flatMap((reply) =>
          body(
            Schema.Struct({ calls: Schema.Array(Schema.Struct({ kind: Schema.String })) }),
            reply,
          ),
        ),
        Effect.map((page) => page.calls.length),
      );
    return { browser, failureShown, allow, clean, deliveredHooks };
  });

layer(TestLive, { excludeTestServices: true })("Local account hook failures", (it) => {
  it.effect(scenarios.localAppsAccountHookFailures.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { browser, failureShown, allow, clean } = yield* linkedProbe();
        const shown = yield* failureShown;
        expect(shown).toContain("link hook for Work (key)");
        expect(shown).toMatch(/The hook failed with Error; its call is [0-9a-f-]{36}\./);
        expect(shown).not.toContain("The probe's set-up is not allowed yet");
        expect(shown).toContain("Executor will try again at");
        expect(shown).not.toContain("Run it again");
        const linked = yield* browser.use("The link itself still shows as linked", (page) =>
          page.getByRole("region", { name: "Account key", exact: true }).innerText(),
        );
        expect(linked).toContain("Linked");
        const banner = yield* browser.use("The Accounts tab shows no failure banner", (page) =>
          page.getByText("App no longer available", { exact: true }).count(),
        );
        expect(banner).toBe(0);
        expect(yield* allow).toBe(200);
        yield* clean;
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountHookRetry.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const { browser, failureShown, allow, clean } = yield* linkedProbe();
        const given = yield* failureShown.pipe(
          Effect.filterOrFail(
            (text) => text.includes("Executor has stopped trying."),
            () => new Error("the hook has not given up yet"),
          ),
          Effect.retry({ schedule: Schedule.spaced("2 seconds"), times: 15 }),
        );
        expect(given).toMatch(/The hook failed with Error; its call is [0-9a-f-]{36}\./);
        expect(given).not.toContain("The probe's set-up is not allowed yet");
        expect(yield* allow).toBe(200);
        yield* browser.use("Run the hook again from the panel", (page) =>
          page
            .getByRole("region", { name: failuresRegion, exact: true })
            .getByRole("button", { name: "Run it again", exact: true })
            .click(),
        );
        yield* clean;
      }),
    ),
  );

  it.effect(scenarios.localAppsAccountHookRingLost.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const linkedAt = Date.now();
        const { browser, clean, deliveredHooks } = yield* linkedProbe({ allowFirst: true });
        const waiting = yield* browser
          .use("The Accounts panel says the link hook has not run yet", (page) =>
            page
              .reload()
              .then(() => page.getByRole("region", { name: waitingRegion, exact: true }))
              .then((region) => region.waitFor({ timeout: 3000 }).then(() => region.innerText())),
          )
          .pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 20 }));
        expect(waiting).toContain("link hook for Work (key)");
        expect(waiting).toContain("has not been tried yet");
        expect(yield* deliveredHooks, "the lost ring delivered nothing").toBe(0);
        yield* deliveredHooks.pipe(
          Effect.filterOrFail(
            (count) => count > 0,
            () => new Error("the overdue sweep has not delivered the link hook yet"),
          ),
          Effect.retry({ schedule: Schedule.spaced("1 second"), times: 40 }),
        );
        const deliveredWithinMs = Date.now() - linkedAt;
        expect(
          deliveredWithinMs,
          "the sweep runs every 6 s and rings events 6 s past due; with the link's ring and two sweep rings lost, the fourth ring delivers the hook well within a minute",
        ).toBeLessThan(60_000);
        yield* clean;
        const waitingAfter = yield* browser.use("Nothing is waiting any more", (page) =>
          page.getByRole("region", { name: waitingRegion, exact: true }).count(),
        );
        expect(waitingAfter).toBe(0);
      }),
    ),
  );
  it.effect(
    scenarios.localAppsAccountUnlinkHookAfterLostRings.title,
    (context) =>
      withCase(
        context,
        Effect.gen(function* () {
          const api = yield* Api,
            target = yield* Target;
          const session = yield* api.session();
          const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
          const send = (method: "GET" | "POST" | "DELETE", path: string, payload?: unknown) =>
            session.send(method, path, payload, headers);
          const deployed = yield* send("POST", "/v1/apps/deploy", {
            owner: "local",
            name: "Unlink probe",
            files: unlinkHookProbeApp("unlink-probe"),
          });
          expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
          const { app } = yield* body(Deployed, deployed);
          yield* Effect.addFinalizer(() =>
            send("DELETE", `/v1/apps/${app.id}`).pipe(Effect.ignore),
          );
          const connection = yield* body(
            Connection,
            yield* send("POST", "/v1/account-connections", {
              owner: "local",
              target: { app: app.id, requirement: "key", scope: "user" },
            }),
          );
          const submitted = yield* send("POST", "/v1/account-connections/submit", {
            connection: connection.id,
            owner: "local",
            method: "key",
            label: "Work",
            fields: { api_key: "unlink-probe-key" },
          });
          expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
          const calls = getAtApp(target.metadata.origin, app.id, "/hooks").pipe(
            Effect.flatMap((text) =>
              Schema.decodeUnknownEffect(Schema.fromJsonString(HookCalls))(text),
            ),
            Effect.map((read) => read.calls),
          );
          const hookRecords = (prefixOf: string) =>
            send("GET", `/api/apps/${app.id}/records/calls?kind=hook&limit=50`).pipe(
              Effect.flatMap((reply) => body(HookRecords, reply)),
              Effect.map((read) =>
                read.calls.filter((call) => call.name?.startsWith(prefixOf) === true),
              ),
            );
          yield* hookRecords("linked:").pipe(
            Effect.filterOrFail(
              (rows) => rows.some((row) => row.outcome === "ok"),
              () => new Error("not yet: the link hook"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 60 }),
          );
          yield* Effect.sleep("10 seconds");

          const unlinkedAt = Date.now();
          const ended = yield* send("POST", "/dashboard/api/apps-host/members/local/end-links", {
            owner: "local",
            app: app.id,
          });
          expect(ended.status, JSON.stringify(ended.body)).toBe(200);
          expect(ended.body, "the operator's link to the app is ended").toMatchObject({ ended: 1 });
          const recorded = yield* hookRecords("unlinking:").pipe(
            Effect.filterOrFail(
              (rows) => rows.length > 0,
              () => new Error("not yet: the unlink hook after its first four rings were lost"),
            ),
            Effect.retry({ schedule: Schedule.spaced("1 second"), times: 240 }),
          );
          expect(
            recorded.map((row) => row.outcome),
            "the unlink hook ran once, and ran well",
          ).toEqual(["ok"]);
          const after = yield* calls;
          const ranAfterMs = Date.now() - unlinkedAt;
          expect(
            ranAfterMs,
            "the unlink's ring and three sweeps' rings were lost, so the hook ran past the old 60 s bound",
          ).toBeGreaterThan(60_000);
          const unlinks = after.filter((row) => row.hook === "unlink");
          expect(unlinks, "the unlink hook ran once").toHaveLength(1);
          expect(
            unlinks[0],
            "the hook ran with the account's credential still working",
          ).toMatchObject({
            cause: "unlink",
            token: "works",
          });
          const read = yield* body(
            AccountsRead,
            yield* send("GET", `/dashboard/api/apps-host/apps/${app.id}/accounts`),
          );
          expect(
            read.accounts.find((account) => account.name === "key")?.links,
            "the link ended after the hook",
          ).toEqual([]);
          expect(
            read.hookFailures.filter((failure) => failure.hook === "unlink"),
            "no unlink hook is listed as failed or waiting",
          ).toEqual([]);
          yield* Effect.sleep("3 seconds");
          expect(
            (yield* calls).filter((row) => row.hook === "unlink"),
            "the unlink hook still ran only once",
          ).toHaveLength(1);
        }),
      ),
    300_000,
  );
});
