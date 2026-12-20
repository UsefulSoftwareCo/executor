import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { Linked } from "./support/approvals.ts";
import { journey } from "../src/implementation/harness.ts";
import {
  allApps,
  approvals,
  cancel,
  failedRequest,
  throughConnection,
} from "../src/journeys/authorize-client.ts";
import { answerConsent, openConnections, openConsent } from "./support/authorize.ts";
import { chooseTools, openNewConnection } from "./support/connections.ts";
import { addNotebook, addTally } from "./support/notebook.ts";

journey(allApps, ({ cli, client, local, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openConsent(web, yield* client.authorizationUrl());
    yield* web.checkpoint("consent");
    yield* answerConsent(web, "Connect");
    const agent = yield* client.connect;
    yield* addTally(cli);
    const found = yield* agent.call("search", { query: "tally notebook" });
    const paths = JSON.stringify(found.raw);
    expect(paths).toContain("notebook.");
    expect(paths).toContain("tally.");
    yield* openConnections(web, local.origin);
    const listed = yield* web.checkpoint("listed");
    expect(listed).toContain('listitem "Full access"');
    expect(listed).toContain("listitem: Tally");
  }),
);

journey(throughConnection, ({ cli, client, local, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openNewConnection(web);
    yield* web.act("name it", (page) =>
      page.getByRole("textbox", { name: "Name" }).fill("Doubling agent"),
    );
    yield* web.act("turn on Notebook", (page) =>
      page.getByRole("checkbox", { name: /^Notebook/u }).check(),
    );
    yield* chooseTools(web, "Notebook", "Specific tools");
    yield* web.act("pick double", (page) =>
      page.getByRole("checkbox", { name: /^double/u }).check(),
    );
    yield* web.act("create the connection", async (page) => {
      await page.getByRole("button", { name: "Create connection" }).click();
      await page.getByRole("heading", { level: 1, name: "Doubling agent" }).waitFor();
    });
    const connection = yield* web.read("note the connection's id", async (page) =>
      new URL(page.url()).pathname.split("/").at(-1),
    );
    yield* openConsent(
      web,
      yield* client.authorizationUrl(`${local.mcpUrl}?connection=${connection ?? ""}`),
    );
    yield* web.checkpoint("consent");
    yield* answerConsent(web, "Connect");
    const agent = yield* client.connect;
    const found = yield* agent.call("search", { query: "notebook" });
    const paths = JSON.stringify(found.raw).match(/tools\.[a-z]+\.[a-zA-Z]+/gu) ?? [];
    expect([...new Set(paths)]).toEqual(["tools.notebook.double"]);
  }),
);

journey(approvals, ({ cli, client, local, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    yield* web.signIn(yield* local.signInLink);
    yield* openConsent(web, yield* client.authorizationUrl());
    yield* web.act("choose In your browser for approvals", async (page) => {
      await page.getByRole("combobox", { name: "Approvals" }).click();
      await page.getByRole("option", { name: /In your browser/u }).click();
    });
    yield* web.checkpoint("chosen");
    yield* answerConsent(web, "Connect");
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

journey(cancel, ({ client, local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* openConsent(web, yield* client.authorizationUrl());
    yield* web.checkpoint("consent");
    yield* answerConsent(web, "Cancel");
    const came = yield* client.returned;
    expect(came.kind).toBe("refused");
    expect(yield* client.unauthorized).toBe(401);
    yield* openConnections(web, local.origin);
    const connections = yield* web.checkpoint("unchanged");
    expect(connections.match(/listitem "/gu)).toHaveLength(1);
  }),
);

journey(failedRequest, ({ client, local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* openConsent(web, yield* client.authorizationUrl());
    const consent = new URL(
      yield* web.read("note the sign-in page's address", async (page) => page.url()),
    );
    consent.searchParams.set("client_id", "a-client-executor-never-registered");
    yield* web.act("open the sign-in page with a request it cannot load", async (page) => {
      await page.goto(consent.href);
      await page
        .getByRole("alert")
        .or(page.getByRole("heading", { level: 1, name: "Connect to Executor" }))
        .first()
        .waitFor();
    });
    yield* web.checkpoint("failed");
    yield* openConnections(web, local.origin);
    const connections = yield* web.checkpoint("unchanged");
    expect(connections.match(/listitem "/gu)).toHaveLength(1);
  }),
);
