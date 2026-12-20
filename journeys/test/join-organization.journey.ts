import { builtInAppInstalling } from "./support/device.ts";
import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  acceptCloud,
  alreadyMember,
  incomplete,
  registerSelfHost,
} from "../src/journeys/join-organization.ts";
import { openSignedIn } from "./support/hosted.ts";

const memberPassword = "member-password-1";

journey(acceptCloud, ({ web, hosted }) =>
  Effect.gen(function* () {
    const invitation = yield* hosted.invite("member");
    const invitee = yield* hosted.invitee(invitation, { join: false });
    yield* openSignedIn(web, invitee, `/invite?invitation=${invitation.id}`);
    yield* web.act("see the invitation", (page) =>
      page.getByRole("button", { name: "Accept invitation" }).waitFor(),
    );
    yield* web.checkpoint("invited");
    yield* web.act("accept it", (page) =>
      page.getByRole("button", { name: "Accept invitation" }).click(),
    );
    yield* web.act("see the answer", (page) =>
      page
        .getByRole("heading", { level: 1, name: /^Apps/u })
        .or(page.getByRole("alert"))
        .first()
        .waitFor(),
    );
    const address = yield* web.read("read the address", async (page) => new URL(page.url()));
    yield* web.act("open the team's Groups, which lists nothing provisioned", async (page) => {
      await page.goto(`${hosted.url}/org/${hosted.organization?.slug ?? ""}/groups`);
      await page
        .getByRole("heading", { level: 1, name: "Groups" })
        .or(page.getByRole("heading", { name: "Organization unavailable" }))
        .first()
        .waitFor();
    });
    const joined = yield* web.checkpoint("joined");
    expect(joined).toContain('button "Organization: <team>"');
    expect(address.pathname).toBe(`/org/${hosted.organization?.slug ?? ""}/apps`);
  }),
);

journey(registerSelfHost, ({ web, hosted }) =>
  Effect.gen(function* () {
    const invitation = yield* hosted.invite("member");
    const groups = `/org/${hosted.organization?.slug ?? ""}/groups`;
    yield* web.act("open the invitation link", (page) =>
      page.goto(`${hosted.url}/invite?invitation=${invitation.id}`),
    );
    yield* web.act("choose to join with the invitation", async (page) => {
      await page.getByRole("button", { name: "Join with this invitation" }).click();
      await page.getByRole("textbox", { name: "Your name" }).waitFor();
    });
    yield* web.checkpoint("join-form");
    yield* web.act("create the account", async (page) => {
      await page.getByRole("textbox", { name: "Your name" }).fill("Lab Member");
      await page.getByRole("textbox", { name: "Email" }).fill(hosted.inviteeEmail);
      await page.getByLabel("Password").fill(memberPassword);
      await page.getByRole("button", { name: "Accept invitation" }).click();
      await page.waitForURL(/\/org\/[^/]+\/apps$/u);
      await page.getByRole("heading", { level: 1, name: /^Apps/u }).waitFor();
    });
    yield* web.actWhileLoading(
      "leave the dashboard and forget this browser's session",
      builtInAppInstalling,
      async (page) => {
        await page.goto("about:blank");
        await page.context().clearCookies();
      },
    );
    yield* web.act("open the sign-in page for Groups", (page) =>
      page.goto(`${hosted.url}/login?redirect=${encodeURIComponent(groups)}`),
    );
    yield* web.act("sign in again with the new password", async (page) => {
      await page.getByRole("textbox", { name: "Email" }).fill(hosted.inviteeEmail);
      await page.getByLabel("Password").fill(memberPassword);
      await page.getByRole("button", { name: "Sign in" }).click();
      await page.waitForURL(/\/org\/[^/]+\/groups$/u);
      await page.getByRole("heading", { level: 1, name: "Groups" }).waitFor();
    });
    const signedIn = yield* web.checkpoint("signed-in");
    expect(signedIn).toContain('button "Account: Lab Member"');
    expect(signedIn).toContain('button "Organization: Lab"');
  }),
);

for (const declaration of [alreadyMember.selfHost, alreadyMember.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      const invitation = yield* hosted.invite("member");
      const invitee = yield* hosted.invitee(invitation, { join: true });
      yield* openSignedIn(web, invitee, `/invite?invitation=${invitation.id}`);
      yield* web.act("accept the invitation again", (page) =>
        page.getByRole("button", { name: "Accept invitation" }).click(),
      );
      yield* web.act("see the answer", (page) =>
        page
          .getByRole("heading", { name: "You're already in this organization" })
          .or(page.getByRole("alert"))
          .first()
          .waitFor(),
      );
      const already = yield* web.checkpoint("already");
      expect(already).toContain("You're already in this organization");
    }),
  );

for (const declaration of [incomplete.selfHost, incomplete.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, "/invite");
      yield* web.act("see the invitation page", (page) =>
        page.getByRole("button", { name: "Accept invitation" }).waitFor(),
      );
      const shown = yield* web.checkpoint("incomplete");
      expect(shown).toContain("This invitation link is incomplete. Ask for a new link.");
      expect(shown).toContain('button "Accept invitation" [disabled]');
    }),
  );
