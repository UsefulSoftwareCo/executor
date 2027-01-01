import type { DesktopWindow, Page } from "@executor-js/lab";
import { Effect } from "effect";
import type { JourneyDesktop } from "../../src/implementation/harness.ts";
import type { Journey } from "../../src/contracts/journey.ts";

export const appsHeading = (page: Page) => page.getByRole("heading", { level: 1, name: /^Apps/ });

export const recoveryHeading = (page: Page) =>
  page.getByRole("alert").getByRole("heading", { level: 1 });

const appsOrRecovery = (page: Page) => appsHeading(page).or(recoveryHeading(page)).first();

const localServerDidNotStart =
  "the desktop showed its recovery page: the local server did not start";

export const seeAppsNotRecovery = async (page: Page) => {
  await appsOrRecovery(page).waitFor();
  if (await recoveryHeading(page).isVisible())
    throw new Error(
      `${localServerDidNotStart} (it says "${await recoveryHeading(page).innerText()}")`,
    );
};

export const runLocally = <J extends Journey>(desktop: JourneyDesktop<J>, welcome: DesktopWindow) =>
  Effect.gen(function* () {
    yield* welcome.act("see the welcome window", (page) =>
      page.getByRole("button", { name: "Run locally" }).waitFor(),
    );
    const window = yield* desktop.opens(
      "choose Run locally",
      welcome.act("choose Run locally", (page) =>
        page.getByRole("button", { name: "Run locally" }).click(),
      ),
    );
    yield* window.act("see the Apps page", seeAppsNotRecovery);
    return window;
  });

export const startLocally = <J extends Journey>(desktop: JourneyDesktop<J>) =>
  desktop.start().pipe(Effect.flatMap((welcome) => runLocally(desktop, welcome)));
