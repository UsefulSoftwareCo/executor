import { expect } from "@effect/vitest";
import type { Page } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { journey } from "../src/implementation/harness.ts";
import {
  cliOpens,
  cliOpensBrowser,
  connect,
  manyTabs,
  pageFails,
  pairWithoutServer,
  serverDown,
  servicePair,
  servicePairBrowser,
  unconnected,
} from "../src/journeys/open-dashboard.ts";
import { addBlank } from "./support/notebook.ts";
import { showTab } from "./support/tabs.ts";

const Session = Schema.Struct({ authenticated: Schema.Boolean });

const appsPage = (page: Page) => page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor();

const appsOrConnect = (page: Page) =>
  page
    .getByRole("heading", { level: 1, name: /^Apps/ })
    .or(page.getByRole("heading", { level: 1, name: /Executor locally|Server unavailable/ }))
    .waitFor();

journey(connect, ({ local, web }) =>
  Effect.gen(function* () {
    const link = yield* local.signInLink;
    yield* web.signIn(link);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor(),
    );
    yield* web.checkpoint("connected");
    yield* web.act("reload the dashboard", (page) => page.reload());
    yield* web.act("see the Apps page again", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor(),
    );
    yield* web.checkpoint("reloaded");
    yield* web.act("disconnect this browser", (page) => page.context().clearCookies());
    yield* web.signIn(link);
    yield* web.act("see the link refused, or the dashboard", (page) =>
      page
        .getByText("This connection link has expired or was already used.")
        .or(page.getByRole("heading", { level: 1, name: /^Apps/ }))
        .waitFor(),
    );
    const tree = yield* web.checkpoint("link-reused");
    expect(tree).not.toContain("Main navigation");
  }),
);

journey(unconnected, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.act("open the dashboard without a link", (page) => page.goto(local.origin));
    const tree = yield* web.checkpoint("told-how");
    expect(tree).toContain('heading "Open Executor locally"');
    const status = yield* web.read("ask for the apps without a session", (page) =>
      page.evaluate(() => fetch("/dashboard/api/overview").then((response) => response.status)),
    );
    expect(status).toBe(401);
  }),
);

journey(pairWithoutServer, ({ cli }) =>
  Effect.gen(function* () {
    const paired = yield* cli.run(["service", "pair"], { host: "none" });
    expect(paired.exitCode).toBe(1);
    expect(paired.stdout).toBe("");
    expect(paired.stderr).toContain("No background Executor is running");
    expect(paired.stderr).toContain("Nothing was changed.");
  }),
);

journey(cliOpens, ({ cli, service }) =>
  Effect.gen(function* () {
    const first = yield* cli.run([]);
    expect(first.exitCode).toBe(0);
    const registration = yield* service.registration;
    const link = first.rawStdout.trim().split("\n").at(-1) ?? "";
    expect(link.startsWith(`${registration.url}/#pair=`)).toBe(true);
    expect(first.stderr).toContain("Starting background Executor...");
    const joined = yield* cli.run([]);
    expect(joined.exitCode).toBe(0);
    expect(joined.stderr).not.toContain("Starting background Executor");
    expect((yield* service.registration).pid).toBe(registration.pid);
    const second = joined.rawStdout.trim().split("\n").at(-1) ?? "";
    expect(yield* cli.browserLaunches).toEqual([link, second]);
    expect(second).not.toBe(link);
  }),
);

journey(cliOpensBrowser, ({ cli, web }) =>
  Effect.gen(function* () {
    const opened = yield* cli.run([]);
    expect(opened.exitCode).toBe(0);
    const [launched] = yield* cli.browserLaunches;
    expect(launched).toBeDefined();
    yield* web.signIn(Redacted.make(launched ?? ""));
    yield* web.act("see the Apps page, or a connection prompt", appsOrConnect);
    const tree = yield* web.checkpoint("opened");
    expect(tree).not.toContain("Open Executor locally");
  }),
);

const exchange = (url: string, token: string) =>
  HttpClient.execute(
    HttpClientRequest.post(`${url}/auth/exchange`).pipe(
      HttpClientRequest.bodyJsonUnsafe({ token }),
    ),
  );

journey(servicePair, ({ cli, service }) =>
  Effect.gen(function* () {
    yield* cli.run(["service", "start"]);
    const { url } = yield* service.registration;
    const paired = yield* cli.run(["service", "pair"]);
    expect(paired.exitCode).toBe(0);
    const link = paired.rawStdout.trim();
    expect(link.startsWith(`${url}/#pair=`)).toBe(true);
    const again = yield* cli.run(["service", "pair"]);
    expect(again.rawStdout.trim()).not.toBe(link);
    const token = new URL(link).hash.replace("#pair=", "");
    const used = yield* exchange(url, token);
    expect(used.status).toBe(200);
    const session = yield* used.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(Session)));
    expect(session.authenticated).toBe(true);
    const reused = yield* exchange(url, token);
    expect(reused.status).toBeGreaterThanOrEqual(400);
  }),
);

journey(servicePairBrowser, ({ cli, web }) =>
  Effect.gen(function* () {
    yield* cli.run(["service", "start"]);
    const paired = yield* cli.run(["service", "pair"]);
    yield* web.signIn(Redacted.make(paired.rawStdout.trim()));
    yield* web.act("see the Apps page, or a connection prompt", appsOrConnect);
    yield* web.checkpoint("paired");
    yield* web.act("reload the dashboard", (page) => page.reload());
    yield* web.act("see the Apps page again", appsPage);
    const tree = yield* web.checkpoint("reloaded");
    expect(tree).toContain("Main navigation");
  }),
);

journey(serverDown, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", appsPage);
    yield* local.down;
    yield* web.act("return to the tab, which checks the session again", (page) =>
      page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true }))),
    );
    yield* web.act("see that the server is unavailable, or a connection prompt", (page) =>
      page
        .getByRole("heading", { level: 1, name: /Server unavailable|Executor locally/ })
        .waitFor(),
    );
    const down = yield* web.checkpoint("unavailable");
    expect(down).toContain('button "Retry"');
    yield* local.up;
    yield* web.act("press Retry", (page) => page.getByRole("button", { name: "Retry" }).click());
    yield* web.act("see the Apps page again", appsPage);
    const back = yield* web.checkpoint("retried");
    expect(back).not.toContain("Server unavailable");
  }),
);

const titled = (page: Page, name: string) =>
  page.locator(`xpath=//title[contains(., "${name}")]`).waitFor({ state: "attached" });

journey(manyTabs, ({ local, cli, web }) =>
  Effect.gen(function* () {
    const app = yield* addBlank(cli, "Pantry");
    const background: Array<Page> = [];
    const inBackground = "The first tab is in the background, where it waits to be shown again";
    const open = (tab: string, path: string, ready: (page: Page) => Promise<unknown>) =>
      web.actWhileLoading(
        `open the ${tab} tab and leave it in the background`,
        inBackground,
        async (page) => {
          const opened = await page.context().newPage();
          const loaded = await opened.goto(`${local.origin}${path}`).then(
            () => true,
            (error: unknown) => {
              if (error instanceof Error && error.name === "TimeoutError") return false;
              throw error;
            },
          );
          if (loaded) {
            await ready(opened);
            await showTab(opened, "hidden");
            background.push(opened);
          }
        },
      );
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", appsPage);
    yield* web.checkpoint("first-tab");
    yield* web.act("leave the tab in the background", (page) => showTab(page, "hidden"));
    const pantry = (page: Page) => titled(page, "Pantry");
    const tabs = ["third", "fourth", "fifth", "sixth", "seventh", "eighth"];
    for (const [tab, path, ready] of [
      ["second", `/apps/${app.id}`, pantry] as const,
      ...tabs.map((name) => [name, "", appsPage] as const),
    ]) {
      const before = background.length;
      yield* open(tab, path, ready);
      expect(background.length - before, `the ${tab} tab loads`).toBe(1);
    }
    const rename = (name: string) =>
      Effect.gen(function* () {
        const renamed = yield* HttpClient.execute(
          HttpClientRequest.patch(`${local.origin}/v1/apps/${app.id}/name`).pipe(
            HttpClientRequest.bearerToken(yield* local.apiKey),
            HttpClientRequest.bodyJsonUnsafe({ name }),
          ),
        );
        expect(renamed.status).toBe(200);
      });
    yield* rename("Larder");
    yield* web.actWhileLoading("see the app's background tab take the new name", inBackground, () =>
      Promise.all(background.slice(0, 1).map((page) => titled(page, "Larder"))),
    );
    yield* web.actWhileLoading(
      "return to the first tab, which shows the new name",
      inBackground,
      async (page) => {
        await showTab(page, "visible");
        await page.getByRole("link", { name: "Open Larder" }).waitFor();
      },
    );
    yield* rename("Cellar");
    yield* web.act("see the next new name without doing anything", (page) =>
      page.getByRole("link", { name: "Open Cellar" }).waitFor(),
    );
    yield* web.checkpoint("returned");
  }),
);

const activityFiles = "**/assets/_dashboard.activity-*.js";
const loadsTheView = /import\([^)]*_dashboard\.activity-/u;

journey(pageFails, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", appsPage);
    yield* web.act("lose the file with the view of the Activity page", (page) =>
      page.route(activityFiles, async (route) => {
        const response = await route.fetch();
        return loadsTheView.test(await response.text())
          ? route.fulfill({ response })
          : route.abort();
      }),
    );
    yield* web.act("open Activity by its address", (page) => page.goto(`${local.origin}/activity`));
    yield* web.act("see that something is wrong", (page) =>
      page.getByText(/couldn’t load|went wrong/).waitFor(),
    );
    const failed = yield* web.checkpoint("failed");
    expect(failed).toContain('button "Reload page"');
    yield* web.act("let the file load again", (page) => page.unroute(activityFiles));
    yield* web.act("press Reload page", (page) =>
      page.getByRole("button", { name: "Reload page" }).click(),
    );
    yield* web.act("see Activity", (page) =>
      page.getByRole("heading", { level: 1, name: "Activity" }).waitFor(),
    );
    yield* web.checkpoint("reloaded");
  }),
);
