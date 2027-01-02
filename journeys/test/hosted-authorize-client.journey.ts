import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { Exit, Schema } from "effect";
import {
  approvals,
  cancelCloud,
  cancelSelfHost,
  connectCloud,
  failedRequest,
  renameAgent,
  revokeAgentSelfHost,
  throughConnection,
} from "../src/journeys/hosted-authorize-client.ts";
import { Linked } from "./support/approvals.ts";
import { answerConsent } from "./support/authorize.ts";
import { chooseTools } from "./support/connections.ts";
import { storedConnections } from "./support/hosted-connections.ts";
import { openSignedIn, saveSignIn } from "./support/hosted.ts";
import { createOrganization } from "./support/people.ts";
import { addNotebook } from "./support/hosted-notebook.ts";

const pathOf = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

journey(connectCloud, ({ client, hosted, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
    yield* createOrganization(hosted, `Second ${hosted.unique}`, `second-${hosted.unique}`);
    const member = yield* hosted.invitee(yield* hosted.invite("member"), { join: true });
    yield* saveSignIn(web, hosted);
    yield* openSignedIn(web, member, pathOf(yield* client.authorizationUrl()));
    yield* web.act("choose the owner on the client's sign-in", async (page) => {
      await page.getByRole("button", { name: `Account: ${member.email}`, exact: true }).click();
      await page.getByRole("menuitem", { name: hosted.email, exact: true }).click();
      await page.getByRole("button", { name: `Account: ${hosted.email}`, exact: true }).waitFor();
    });
    yield* web.act("choose the team that has Notebook", async (page) => {
      await page.getByRole("combobox", { name: "Organization" }).click();
      await page.getByRole("option", { name: `Lab ${hosted.unique}` }).click();
      await page.getByRole("listbox").waitFor({ state: "detached" });
    });
    yield* web.act("open the organization choice again", async (page) => {
      await page.getByRole("combobox", { name: "Organization" }).click();
      await page.getByRole("listbox").waitFor();
    });
    const organizations = yield* web.checkpoint("organizations");
    expect(organizations).toContain('option "<team>" [selected]');
    expect(organizations).toContain('option "Second <unique>"');
    yield* web.act("close the choice", async (page) => {
      await page.keyboard.press("Escape");
      await page.getByRole("listbox").waitFor({ state: "detached" });
    });
    const consent = yield* web.checkpoint("consent");
    expect(consent).toContain('combobox "Organization": <team>');
    yield* answerConsent(web, "Connect");
    const agent = yield* client.connect;
    const found = yield* agent.call("search", { query: "notebook" });
    expect(JSON.stringify(found.raw)).toContain("notebook.");
  }),
);

for (const declaration of [cancelSelfHost, cancelCloud])
  journey(declaration, ({ client, hosted, web }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl()));
      yield* web.act("see the client's sign-in", (page) =>
        page.getByRole("heading", { level: 1, name: "Connect to Executor" }).waitFor(),
      );
      yield* web.checkpoint("consent");
      yield* answerConsent(web, "Cancel");
      const came = yield* client.returned;
      expect(came.kind).toBe("refused");
      expect(yield* client.unauthorized).toBe(401);
    }),
  );

const connectAndLeave = (web: Parameters<typeof answerConsent>[0]) =>
  web.act("choose Connect and leave the client's page", async (page) => {
    await page.getByRole("button", { name: "Connect", exact: true }).click();
    await page.getByRole("heading", { level: 1, name: "Back in the journey's agent" }).waitFor();
    await page.goto("about:blank");
  });

const seeConsent = (web: Parameters<typeof answerConsent>[0]) =>
  web.act("see the client's sign-in", (page) =>
    page.getByRole("heading", { level: 1, name: "Connect to Executor" }).waitFor(),
  );

for (const declaration of [throughConnection.selfHost, throughConnection.cloud])
  journey(declaration, ({ client, hosted, web }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
      yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/connect/new`);
      yield* web.act("name it and turn on Notebook", async (page) => {
        await page.getByRole("textbox", { name: "Name" }).fill("Listing agent");
        await page.getByRole("checkbox", { name: /^Notebook/u }).check();
      });
      yield* chooseTools(web, "Notebook", "Specific tools");
      yield* web.act("pick list", (page) => page.getByRole("checkbox", { name: /^list/u }).check());
      yield* web.act("create the connection", async (page) => {
        await page.getByRole("button", { name: "Create connection" }).click();
        await page.getByRole("heading", { level: 1, name: "Listing agent" }).waitFor();
      });
      const [connection] = yield* storedConnections(hosted);
      expect(connection?.name).toBe("Listing agent");
      yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl(connection?.url)));
      yield* seeConsent(web);
      const consent = yield* web.checkpoint("consent");
      expect(consent).toContain("Listing agent");
      yield* answerConsent(web, "Connect");
      const agent = yield* client.connect;
      const found = yield* agent.call("search", { query: "notebook" });
      const paths = JSON.stringify(found.raw).match(/tools\.[a-z]+\.[a-zA-Z]+/gu) ?? [];
      expect([...new Set(paths)]).toEqual(["tools.notebook.list"]);
    }),
  );

for (const declaration of [approvals.selfHost, approvals.cloud])
  journey(declaration, ({ client, hosted, web }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
      yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl()));
      yield* seeConsent(web);
      yield* web.act("choose In your browser for approvals", async (page) => {
        await page.getByRole("combobox", { name: "Approvals" }).click();
        await page.getByRole("option", { name: /In your browser/u }).click();
        await page.getByRole("listbox").waitFor({ state: "detached" });
      });
      const chosen = yield* web.checkpoint("chosen");
      expect(chosen).toContain("In your browser");
      yield* connectAndLeave(web);
      const agent = yield* client.connect;
      const paused = Schema.decodeUnknownSync(Linked)(
        (yield* agent.call("call", {
          calls: [{ path: "tools.notebook.record", input: { message: "Water the plants" } }],
        })).raw,
      );
      yield* web.act("open the approval link the client shows", async (page) => {
        await page.goto(paused.approvalUrl);
        await page.getByRole("heading", { name: "Review tool request" }).waitFor();
      });
      yield* web.checkpoint("review");
    }),
  );

for (const declaration of [failedRequest.selfHost, failedRequest.cloud])
  journey(declaration, ({ client, hosted, web }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl()));
      yield* seeConsent(web);
      const consent = new URL(
        yield* web.read("note the sign-in page's address", async (page) => page.url()),
      );
      consent.searchParams.set("client_id", "a-client-executor-never-registered");
      yield* web.act("open the sign-in page with a request it cannot load", async (page) => {
        await page.goto(consent.href);
      });
      yield* web.act("see the answer", (page) =>
        page
          .getByRole("alert")
          .or(page.getByRole("heading", { level: 1, name: "Connect to Executor" }))
          .first()
          .waitFor(),
      );
      const failed = yield* web.checkpoint("failed");
      expect(failed).not.toContain('button "Connect"');
      expect(yield* storedConnections(hosted)).toEqual([]);
    }),
  );

journey(revokeAgentSelfHost, ({ client, hosted, web }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl()));
    yield* seeConsent(web);
    yield* connectAndLeave(web);
    const agent = yield* client.connect;
    yield* agent.call("search", { query: "notebook" });
    yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/connect`);
    yield* web.act("see the connected agent", (page) =>
      page
        .getByRole("region", { name: "Connected agents" })
        .getByRole("listitem")
        .first()
        .waitFor(),
    );
    yield* web.checkpoint("connected");
    yield* web.act("revoke the agent", async (page) => {
      await page
        .getByRole("region", { name: "Connected agents" })
        .getByRole("button", { name: /^Revoke/u })
        .first()
        .click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("button", { name: "Revoke agent" }).click();
      await dialog.waitFor({ state: "detached" });
    });
    const revoked = yield* web.checkpoint("revoked");
    expect(revoked).toContain("No agent is connected.");
    const after = yield* Effect.exit(agent.call("search", { query: "notebook" }));
    expect(Exit.isFailure(after)).toBe(true);
  }),
);

for (const declaration of [renameAgent.cloud, renameAgent.selfHost])
  journey(declaration, ({ client, hosted, web }) =>
    Effect.gen(function* () {
      yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl()));
      yield* seeConsent(web);
      yield* connectAndLeave(web);
      const agent = yield* client.connect;
      yield* agent.call("search", { query: "notebook" });
      yield* openSignedIn(web, hosted, `/org/${hosted.organization?.slug ?? ""}/connect`);
      yield* web.act("rename the agent", async (page) => {
        await page.getByRole("button", { name: "Rename Journey agent" }).click();
        const name = page.getByRole("textbox", { name: "Agent name" });
        await name.fill("Work laptop");
      });
      yield* web.checkpoint("rename");
      const saveAndCheck = Effect.gen(function* () {
        yield* web.act("save the name", async (page) => {
          const dialog = page.getByRole("dialog");
          await dialog.getByRole("button", { name: "Save name" }).click();
          await dialog.waitFor({ state: "detached" });
        });
        yield* web.act("reload the connections page", (page) => page.reload());
        yield* web.act("check which agent would lose access", async (page) => {
          const dialog = page.getByRole("dialog");
          await page
            .getByRole("region", { name: "Connected agents" })
            .getByRole("button", { name: /^Revoke /u })
            .click();
          await dialog.waitFor();
        });
      });
      yield* saveAndCheck;
      const revoke = yield* web.checkpoint("revoke");
      expect(revoke).toContain("Revoke Work laptop?");
      expect(revoke).toContain("Journey agent");
      yield* web.act("cancel revoke and restore the reported name", async (page) => {
        await page.keyboard.press("Escape");
        await page.getByRole("dialog").waitFor({ state: "detached" });
        await page.getByRole("button", { name: "Rename Work laptop" }).click();
        await page.getByRole("button", { name: "Use original name" }).click();
      });
      yield* saveAndCheck;
      const restored = yield* web.checkpoint("restored");
      expect(restored).toContain("Revoke Journey agent?");
      expect(restored).not.toContain("Work laptop");
      yield* agent.call("search", { query: "notebook" });
    }),
  );
