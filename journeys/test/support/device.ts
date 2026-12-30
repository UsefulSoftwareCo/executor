import type { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly actWhileLoading: (
    step: string,
    because: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const builtInAppInstalling =
  "the Apps page counts as loading while the organization's built-in app installs, and a person uses the dashboard meanwhile; on a self-host with no package registry that install never finishes";

export const printedLink = /To sign in, open (\S+)\n/u;

export const openRequest = (web: Web, link: string) =>
  web.actWhileLoading("open the link the command printed", builtInAppInstalling, async (page) => {
    await page.goto(link);
    await page.getByRole("button", { name: "Connect" }).waitFor();
  });
