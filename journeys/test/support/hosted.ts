import { Effect, Redacted } from "effect";
import type { JourneyStepFailed } from "@executor-js/lab";
import type { Page } from "playwright";
import type { HostedVisitor as HostedPerson } from "../../src/implementation/harness.ts";

interface Web {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, JourneyStepFailed>;
}

export const appsPath = (person: HostedPerson) =>
  person.organization === undefined ? "/" : `/org/${person.organization.slug}/apps`;

export const openSignedIn = (web: Web, person: HostedPerson, path = appsPath(person)) =>
  web.act("open the dashboard signed in as this journey's person", async (page) => {
    await page.goto("about:blank");
    await page
      .context()
      .addCookies(person.cookies.map((cookie) => ({ ...cookie, url: person.url })));
    await page.goto(`${person.url}${path}`);
  });

export const saveSignIn = (web: Web, person: HostedPerson) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, person);
    yield* web.act("save this sign-in and add another account", async (page) => {
      await page.getByRole("button", { name: /^Account: /u }).click();
      await page.getByRole("menuitem", { name: "Add account" }).click();
      await page.getByRole("button", { name: person.email, exact: true }).waitFor();
    });
  });

export const signInWithPassword = (web: Web, person: HostedPerson) =>
  Effect.gen(function* () {
    yield* web.act("open the sign-in page", (page) => page.goto(person.url));
    yield* web.act("enter the email and password", async (page) => {
      await page.getByRole("textbox", { name: "Email" }).fill(person.email);
      await page.getByLabel("Password").fill(Redacted.value(person.password));
    });
    yield* web.act("sign in", (page) => page.getByRole("button", { name: "Sign in" }).click());
  });

export const openAppTab = (
  web: Web,
  person: HostedPerson,
  app: { readonly id: string; readonly name: string },
  tab: string,
) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, person, `${appsPath(person)}/${app.id}?view=${tab.toLowerCase()}`);
    yield* web.act(`see ${app.name}'s ${tab} tab`, (page) =>
      page
        .getByRole("navigation", { name: "App navigation" })
        .getByRole("link", { name: tab })
        .waitFor(),
    );
  });

export const chooseAccess = (web: Web, option: string) =>
  web.act(`share the app with ${option}`, async (page) => {
    await page.getByRole("combobox", { name: "Who can use this app?" }).click();
    await page.getByRole("option", { name: option }).click();
  });

export const saveAccess = (web: Web) =>
  web.act("save the access", async (page) => {
    await page.getByRole("button", { name: "Save access" }).click();
    await page
      .getByRole("status")
      .filter({ hasText: "Saved" })
      .or(page.getByRole("main").getByRole("alert"))
      .first()
      .waitFor();
  });

export const seeApp = (web: Web) =>
  web.act("see the app or a refusal", (page) =>
    page
      .getByRole("heading", { level: 1, name: /overview$/u })
      .or(page.getByRole("main").getByRole("alert"))
      .first()
      .waitFor(),
  );

export const hoverDisabled = (web: Web, name: string) =>
  web.act(`hover the disabled ${name} button`, async (page) => {
    await page
      .getByRole("main")
      .getByRole("button", { name, exact: true })
      .first()
      .locator("xpath=..")
      .hover();
    await page.getByRole("tooltip").first().waitFor();
  });
