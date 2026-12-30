import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { seedStandIn } from "@executor-js/lab";
import { journey } from "../src/implementation/harness.ts";
import { fromUrl, invalidUrl, serverSignIn } from "../src/journeys/add-from-mcp-server.ts";
import { openMcpServerForm, submitMcpServer } from "./support/mcp-server.ts";
import { nameAccount } from "./support/oauth.ts";

journey(invalidUrl, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* openMcpServerForm(web);
    yield* submitMcpServer(web, "Broken", "ftp://files.example.com/mcp");
    yield* web.checkpoint("refused");
    yield* web.act("open Apps", async (page) => {
      await page.goto(`${local.origin}/apps`);
      await page.getByRole("heading", { level: 1, name: /^Apps/u }).waitFor();
    });
    const apps = yield* web.checkpoint("no-app");
    expect(apps).not.toContain("Broken");
  }),
);

const openTools = (web: Parameters<typeof openMcpServerForm>[0]) =>
  web.act("open the app's Tools tab", (page) =>
    page
      .getByRole("navigation", { name: "App navigation" })
      .getByRole("link", { name: "Tools" })
      .click(),
  );

const seeServerTools = (web: Parameters<typeof openMcpServerForm>[0]) =>
  web.act("see the server's tools", (page) =>
    page.getByRole("button", { name: "create_issue", exact: true }).waitFor(),
  );

journey(fromUrl, ({ local, provider, web }) =>
  Effect.gen(function* () {
    yield* seedStandIn(provider, { auth: "none" });
    yield* web.signIn(yield* local.signInLink);
    yield* openMcpServerForm(web);
    yield* submitMcpServer(web, "Repos", `${provider.url}/mcp`);
    yield* web.act("see the overview settle", (page) =>
      page.getByRole("status", { name: "Loading overview" }).waitFor({ state: "detached" }),
    );
    const created = yield* web.checkpoint("created");
    expect(created).toContain('heading "Repos overview"');
    yield* openTools(web);
    yield* seeServerTools(web);
    const tools = yield* web.checkpoint("tools");
    for (const tool of ["create_issue", "get_me", "list_repositories"])
      expect(tools).toContain(`button "${tool}"`);
  }),
);

journey(serverSignIn, ({ local, provider, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* openMcpServerForm(web);
    yield* submitMcpServer(web, "Repos", `${provider.url}/mcp`);
    yield* openTools(web);
    yield* web.act("see what Tools shows before signing in", (page) =>
      page.getByRole("heading", { level: 2, name: "Tools", exact: true }).waitFor(),
    );
    const needs = yield* web.checkpoint("needs-account");
    expect(needs).not.toContain("create_issue");
    yield* web.act("connect an account at the server", async (page) => {
      await page.getByRole("link", { name: "View accounts" }).click();
      await page.getByRole("button", { name: "Connect new account" }).click();
      await page
        .getByRole("dialog", { name: "Connect Repos" })
        .getByRole("button", { name: "Connect Repos" })
        .click();
      await page.getByRole("button", { name: /admin@localhost/u }).waitFor();
    });
    yield* web.act("approve there as admin", async (page) => {
      await page.getByRole("button", { name: /admin@localhost/u }).click();
      await page.getByRole("dialog", { name: "Name this account" }).waitFor();
    });
    yield* nameAccount(web, "Repos as admin");
    yield* openTools(web);
    yield* seeServerTools(web);
    const tools = yield* web.checkpoint("tools");
    expect(tools).toContain("Running as Repos as admin");
    for (const tool of ["create_issue", "get_me", "list_repositories"])
      expect(tools).toContain(`button "${tool}"`);
  }),
);
