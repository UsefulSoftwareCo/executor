import { Effect } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

const standInUser = /testuser@gmail\.com/u;
const soleSignUp = "web-sign-in.social-cloud";

const continueWithGoogle = async (page: Page, origin: string) => {
  await page.getByRole("button", { name: "Continue with Google" }).click();
  await page.waitForURL((url) => url.origin !== origin);
  await page.getByRole("button", { name: standInUser }).waitFor();
};

export const signUpAsGoogleStandInUser = (web: Web, journey: string, origin: string) =>
  journey === soleSignUp
    ? web.act("continue with Google and sign in there as the test user", async (page) => {
        await continueWithGoogle(page, origin);
        await page.getByRole("button", { name: standInUser }).click();
        await page.waitForURL((url) => url.origin === origin);
        await page.getByRole("heading", { level: 1 }).first().waitFor();
      })
    : Effect.die(
        new Error(
          `${journey} cannot sign up as the Google stand-in's user: the stand-in has one fixed user (testuser@gmail.com), every Cloud journey in a run shares one Cloud, and ${soleSignUp} needs that user to be new there. Give the stand-in a user per journey before a second journey signs it up.`,
        ),
      );

export const denyAtGoogle = (web: Web, origin: string) =>
  web.act("continue with Google and deny there", async (page) => {
    await continueWithGoogle(page, origin);
    await page.getByRole("link", { name: "Deny" }).click();
    await page.waitForURL((url) => url.origin === origin);
    await page.getByRole("alert").waitFor();
  });
