import { builtInAppInstalling } from "./support/device.ts";
import { expect } from "@effect/vitest";
import { Effect, Redacted } from "effect";
import { journey, type JourneyWeb } from "../src/implementation/harness.ts";
import {
  switchSelfHost,
  switchCloud,
  emailCodeCloud,
  cancelledCloud,
  socialCloud,
  passkeyCloud,
  otherAddressSelfHost,
  passwordSelfHost,
  signOutSelfHost,
} from "../src/journeys/web-sign-in.ts";
import { appsPath, openSignedIn, saveSignIn } from "./support/hosted.ts";
import { signInInBrowser, virtualAuthenticator } from "./support/people.ts";
import { denyAtGoogle, signUpAsGoogleStandInUser } from "./support/google-stand-in.ts";

type JourneyAct = JourneyWeb<typeof signOutSelfHost>["act"];

const codeIn = (text: string) => text.match(/\b(\d{6})\b/u)?.[1] ?? "";

journey(passwordSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* web.act("open the sign-in page", (page) => page.goto(hosted.url));
    yield* web.act("enter the email and a wrong password", async (page) => {
      await page.getByRole("textbox", { name: "Email" }).fill(hosted.email);
      await page.getByLabel("Password").fill("not-the-password");
      await page.getByRole("button", { name: "Sign in" }).click();
    });
    yield* web.act("see the answer", (page) => page.getByRole("alert").first().waitFor());
    const refused = yield* web.checkpoint("wrong-password");
    expect(refused).toContain('button "Sign in"');
    yield* web.act("enter the right password", async (page) => {
      await page.getByLabel("Password").fill(Redacted.value(hosted.password));
      await page.getByRole("button", { name: "Sign in" }).click();
    });
    yield* web.actWhileLoading(
      "see the dashboard and open Groups",
      builtInAppInstalling,
      async (page) => {
        await page.waitForURL(/\/org\/[^/]+\/apps$/u);
        const navigation = page.getByRole("navigation", { name: "Main navigation" });
        await navigation.getByRole("link", { name: "Groups" }).click();
        await page.getByRole("heading", { level: 1, name: "Groups" }).waitFor();
      },
    );
    const signedIn = yield* web.checkpoint("signed-in");
    expect(signedIn).toContain('button "Account: Lab Administrator"');
  }),
);

journey(otherAddressSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    const configured = new URL(hosted.url);
    const other = new URL("/login?redirect=%2Faccount%2Fsecurity", configured);
    other.hostname = "127.0.0.1";
    const signIn = async (page: Parameters<Parameters<JourneyAct>[1]>[0]) => {
      await page.getByRole("textbox", { name: "Email" }).fill(hosted.email);
      await page.getByLabel("Password").fill(Redacted.value(hosted.password));
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
    };
    yield* web.act("open the sign-in page at another address", (page) => page.goto(other.href));
    yield* web.act("sign in there", signIn);
    yield* web.act("see the answer", (page) => page.getByRole("alert").first().waitFor());
    yield* web.act("clear the password", (page) => page.getByLabel("Password").clear());
    const refused = yield* web.checkpoint("refused");
    expect(refused).toContain("only accepts sign-in at another address");
    expect(refused).toContain('button "Sign in"');
    yield* web.act("follow the link to the configured address", async (page) => {
      await page.getByRole("link", { name: /^Continue at / }).click();
      await page.waitForURL(`${configured.origin}/login?redirect=%2Faccount%2Fsecurity`);
    });
    yield* web.act("sign in with the same password", signIn);
    yield* web.actWhileLoading("see the page asked for", builtInAppInstalling, async (page) => {
      await page.waitForURL(`${configured.origin}/account/security`);
      await page.getByRole("heading", { level: 1 }).first().waitFor();
    });
    yield* web.checkpoint("signed-in");
  }),
);

journey(emailCodeCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* web.act("open the sign-in page", (page) => page.goto(`${hosted.url}/login`));
    yield* web.act("enter the email", async (page) => {
      await page.getByRole("textbox", { name: "Email" }).fill(hosted.email);
      await page.getByRole("button", { name: "Continue", exact: true }).click();
    });
    yield* web.act("see the code requested", (page) =>
      page.getByRole("textbox", { name: "Sign-in code" }).waitFor(),
    );
    yield* web.checkpoint("code-sent");
    const mail = yield* hosted.nextMail(0);
    const code = codeIn(`${mail.subject}\n${mail.text ?? ""}\n${mail.html ?? ""}`);
    expect(code).toMatch(/^\d{6}$/u);
    yield* web.act("enter the code", async (page) => {
      await page.getByRole("textbox", { name: "Sign-in code" }).fill(code);
      await page.getByRole("button", { name: "Sign in", exact: true }).click();
    });
    yield* web.act("see the person signed in", (page) =>
      page.getByRole("button", { name: "Not now" }).waitFor(),
    );
    yield* web.act("skip creating a passkey", (page) =>
      page.getByRole("button", { name: "Not now" }).click(),
    );
    yield* web.act("see the next step", (page) =>
      page.getByRole("button", { name: "Not now" }).waitFor({ state: "detached" }),
    );
    yield* web.checkpoint("signed-in");
  }),
);

const signInOrDashboard = (page: Parameters<Parameters<JourneyAct>[1]>[0]) =>
  page
    .getByRole("button", { name: "Sign in" })
    .or(page.getByRole("navigation", { name: "Main navigation" }))
    .waitFor();

journey(signOutSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted);
    yield* web.actWhileLoading(
      "sign out from the account menu",
      builtInAppInstalling,
      async (page) => {
        await page.getByRole("button", { name: /^Account: / }).click();
        await Promise.all([
          page.waitForEvent("framenavigated"),
          page.getByRole("menuitem", { name: "Sign out" }).click(),
        ]);
      },
    );
    yield* web.act("see where sign-out leads", signInOrDashboard);
    const out = yield* web.checkpoint("signed-out");
    expect(out).not.toContain("Main navigation");
    yield* web.act("open the dashboard again", (page) =>
      page.goto(`${hosted.url}${appsPath(hosted)}`),
    );
    yield* web.act("see where the dashboard leads", signInOrDashboard);
    const still = yield* web.checkpoint("still-out");
    expect(still).not.toContain("Main navigation");
  }),
);

journey(passkeyCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    yield* virtualAuthenticator(web, true);
    yield* openSignedIn(web, hosted, "/account/security");
    yield* web.act("add a passkey", async (page) => {
      await page.getByRole("button", { name: "Add passkey" }).click();
      await page.getByRole("button", { name: "Remove Passkey" }).waitFor();
    });
    yield* web.act("leave the dashboard and forget this browser's session", async (page) => {
      await page.goto("about:blank");
      await page.context().clearCookies();
    });
    const groups = `/org/${hosted.organization?.slug ?? ""}/groups`;
    yield* web.act("open the sign-in page, returning to the team's Groups", (page) =>
      page.goto(`${hosted.url}/login?redirect=${encodeURIComponent(groups)}`),
    );
    yield* web.act("sign in with the passkey", async (page) => {
      await page.getByRole("button", { name: "Sign in with a passkey" }).click();
      await page
        .getByRole("navigation", { name: "Main navigation" })
        .or(page.getByRole("alert"))
        .first()
        .waitFor();
    });
    const signedIn = yield* web.checkpoint("signed-in");
    expect(signedIn).toContain('button "Organization: <team>"');
  }),
);

journey(socialCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    const origin = new URL(hosted.url).origin;
    yield* web.act("open the sign-in page", (page) => page.goto(`${hosted.url}/login`));
    yield* signUpAsGoogleStandInUser(web, socialCloud.id, origin);
    const signedIn = yield* web.checkpoint("signed-in");
    expect(signedIn).toContain("Create your team");
  }),
);

journey(cancelledCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    const origin = new URL(hosted.url).origin;
    yield* web.act("open the sign-in page", (page) => page.goto(`${hosted.url}/login`));
    yield* denyAtGoogle(web, origin);
    const cancelled = yield* web.checkpoint("cancelled");
    expect(cancelled).toContain("Sign-in was canceled. You can try again.");
    yield* web.act("open the dashboard", (page) => page.goto(`${hosted.url}/create`));
    yield* web.act("see where the dashboard leads", signInOrDashboard);
    const still = yield* web.checkpoint("still-out");
    expect(still).not.toContain("Main navigation");
    expect(still).toContain('button "Continue with Google"');
  }),
);

for (const declaration of [switchSelfHost, switchCloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
      yield* saveSignIn(web, hosted);
      yield* signInInBrowser(web, member, 2, appsPath(hosted));
      yield* web.act("switch back to the original person", async (page) => {
        await page.getByRole("button", { name: /^Account: /u }).click();
        await Promise.all([
          page.waitForEvent("domcontentloaded"),
          page.getByRole("menuitem", { name: hosted.email, exact: true }).click(),
        ]);
      });
      yield* web.act("open the account menu", async (page) => {
        await page.getByRole("button", { name: /^Account: /u }).click();
        await page.getByRole("menuitem", { name: member.email, exact: true }).waitFor();
      });
      const switched = yield* web.checkpoint("switched");
      expect(switched).toContain("Sign out of all accounts");
      yield* web.act("sign out of only this account", (page) =>
        Promise.all([
          page.waitForEvent("domcontentloaded"),
          page.getByRole("menuitem", { name: "Sign out", exact: true }).click(),
        ]),
      );
      yield* web.act("choose the second person", (page) =>
        Promise.all([
          page.waitForEvent("domcontentloaded"),
          page.getByRole("button", { name: member.email, exact: true }).click(),
        ]),
      );
      yield* web.act("open the second person's account menu", async (page) => {
        await page.getByRole("button", { name: /^Account: /u }).click();
        await page.getByRole("menuitem", { name: "Sign out", exact: true }).waitFor();
      });
      const remaining = yield* web.checkpoint("remaining");
      expect(remaining).not.toContain("Sign out of all accounts");
      expect(remaining).not.toContain("Sign in to Executor");
    }),
  );
