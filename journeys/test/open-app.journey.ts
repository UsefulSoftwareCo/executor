import { expect } from "@effect/vitest";
import type { CliDriver, LocalInstance } from "@executor-js/lab";
import { Effect } from "effect";
import { journey, type HostedPerson, type JourneyWeb } from "../src/implementation/harness.ts";
import type { Journey } from "../src/contracts/journey.ts";
import {
  endedSignIn,
  endedSignInLocal,
  notAvailable,
  notAvailableLocal,
  open,
  openLocal,
} from "../src/journeys/open-app.ts";
import { connectionLink } from "./support/accounts.ts";
import { addAppWithPage, addLocalAppWithPage } from "./support/app-page.ts";
import { accountLink } from "./support/hosted-account-links.ts";
import { appsPath, openSignedIn, saveSignIn } from "./support/hosted.ts";

interface Dashboard {
  readonly origin: string;
  readonly open: (path: string) => Effect.Effect<void, unknown>;
  readonly appPath: (app: string) => string;
}

const localDashboard = <J extends Journey>(web: JourneyWeb<J>, local: LocalInstance) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    return {
      origin: local.origin,
      open: (path: string) =>
        web.act(`open ${path}`, (page) => page.goto(`${local.origin}${path}`)),
      appPath: (app: string) => `/apps/${app}`,
    } satisfies Dashboard;
  });

const hostedDashboard = <J extends Journey>(web: JourneyWeb<J>, hosted: HostedPerson) =>
  ({
    origin: new URL(hosted.url).origin,
    open: (path: string) => openSignedIn(web, hosted, path),
    appPath: (app: string) => `${appsPath(hosted)}/${app}`,
  }) satisfies Dashboard;

const linkKitchen = <J extends Journey>(web: JourneyWeb<J>, dashboard: Dashboard, link: string) =>
  Effect.gen(function* () {
    const address = new URL(link);
    yield* dashboard.open(`${address.pathname}${address.search}${address.hash}`);
    yield* web.act("link the Kitchen notebook", async (page) => {
      await page.getByRole("textbox", { name: /^Token/u }).fill("good-token");
      await page.getByRole("textbox", { name: /^Notebook/u }).fill("Kitchen");
      await page.getByRole("button", { name: /^(Add|Connect) account$/u }).click();
      await page
        .getByRole("heading", { level: 1, name: "Account connected" })
        .or(page.getByRole("dialog", { name: "Name this account" }))
        .waitFor();
    });
  });

const openApp = <J extends Journey>(web: JourneyWeb<J>, dashboard: Dashboard, app: string) =>
  Effect.gen(function* () {
    yield* dashboard.open(dashboard.appPath(app));
    yield* web.followTab("choose Open app", (page) =>
      page.getByRole("link", { name: /^Open app/u }).click(),
    );
    yield* web.act("follow the sign-in to the app's own origin", (page) =>
      page.waitForURL((url) => url.protocol === "http:" && url.origin !== dashboard.origin),
    );
  });

const opensSignedIn = <J extends Journey & { readonly checkpoints: typeof open.cloud.checkpoints }>(
  web: JourneyWeb<J>,
  dashboard: Dashboard,
  app: string,
) =>
  Effect.gen(function* () {
    yield* openApp(web, dashboard, app);
    const opened = yield* web.checkpoint("opened");
    expect(opened).toContain("Kitchen: Water the plants");
    expect(opened).toContain("status: Signed in");
  });

journey(openLocal, ({ cli, local, web }) =>
  Effect.gen(function* () {
    const app = yield* addLocalAppWithPage(cli, "Notes", { account: true });
    const dashboard = yield* localDashboard(web, local);
    yield* linkKitchen(web, dashboard, yield* connectionLink(cli, app.id));
    yield* opensSignedIn(web, dashboard, app.id);
  }),
);

for (const declaration of [open.selfHost, open.cloud])
  journey(declaration, ({ hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addAppWithPage(hosted, "Notes", { account: true });
      const dashboard = hostedDashboard(web, hosted);
      yield* linkKitchen(web, dashboard, yield* accountLink(hosted, app.id, "notebook"));
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* saveSignIn(web, hosted);
      yield* openSignedIn(web, member, appsPath(hosted));
      yield* web.act("switch back to the notebook owner", async (page) => {
        await page.getByRole("button", { name: /^Account: /u }).click();
        await Promise.all([
          page.waitForEvent("domcontentloaded"),
          page.getByRole("menuitem", { name: hosted.email, exact: true }).click(),
        ]);
      });
      yield* opensSignedIn(
        web,
        {
          ...dashboard,
          open: (path) =>
            web.act("visit the app with the selected sign-in", (page) =>
              page.goto(hosted.url + path),
            ),
        },
        app.id,
      );
    }),
  );

const endedRequest = "0".repeat(64);

const endedThenReopened = <
  J extends Journey & { readonly checkpoints: typeof endedSignIn.cloud.checkpoints },
>(
  web: JourneyWeb<J>,
  dashboard: Dashboard,
  app: string,
) =>
  Effect.gen(function* () {
    yield* dashboard.open(`/app-auth?request=${endedRequest}`);
    yield* web.act("see that the sign-in attempt ended", (page) =>
      page.getByRole("heading", { level: 1, name: "Could not open app" }).waitFor(),
    );
    const ended = yield* web.checkpoint("ended");
    expect(ended).toContain("Open the app URL again.");
    yield* openApp(web, dashboard, app);
    const reopened = yield* web.checkpoint("reopened");
    expect(reopened).toContain("status: Signed in");
  });

const localApp = (cli: CliDriver) => addLocalAppWithPage(cli, "Notes");

journey(endedSignInLocal, ({ cli, local, web }) =>
  Effect.gen(function* () {
    const app = yield* localApp(cli);
    yield* endedThenReopened(web, yield* localDashboard(web, local), app.id);
  }),
);

for (const declaration of [endedSignIn.selfHost, endedSignIn.cloud])
  journey(declaration, ({ hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addAppWithPage(hosted, "Notes");
      yield* endedThenReopened(web, hostedDashboard(web, hosted), app.id);
    }),
  );

const missingApp = (address: string) => {
  const url = new URL(address);
  const [app = "", ...rest] = url.hostname.split(".");
  url.hostname = [
    app.startsWith("app-") ? "app-00000000-0000-4000-8000-000000000000" : "no-such-app",
    ...rest,
  ].join(".");
  return url.href;
};

const saysNotAvailable = <
  J extends Journey & { readonly checkpoints: typeof notAvailable.cloud.checkpoints },
>(
  web: JourneyWeb<J>,
  dashboard: Dashboard,
  app: string,
) =>
  Effect.gen(function* () {
    yield* openApp(web, dashboard, app);
    yield* web.act("open the address of an app that is not there", (page) =>
      page.goto(missingApp(page.url())),
    );
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("This app isn’t available");
  });

journey(notAvailableLocal, ({ cli, local, web }) =>
  Effect.gen(function* () {
    const app = yield* localApp(cli);
    yield* saysNotAvailable(web, yield* localDashboard(web, local), app.id);
  }),
);

for (const declaration of [notAvailable.selfHost, notAvailable.cloud])
  journey(declaration, ({ hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addAppWithPage(hosted, "Notes");
      yield* saysNotAvailable(web, hostedDashboard(web, hosted), app.id);
    }),
  );
