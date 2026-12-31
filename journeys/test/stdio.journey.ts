import { expect } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  flagAsks,
  hostUnreachable,
  looseSignIn,
  otherVersion,
  serveHost,
} from "../src/journeys/stdio.ts";
import { note } from "./support/approvals.ts";
import { openRequest, printedLink } from "./support/device.ts";
import { addNotebook as addHostedNotebook } from "./support/hosted-notebook.ts";
import { openSignedIn } from "./support/hosted.ts";
import { addNotebook } from "./support/notebook.ts";

const served = ["call", "describe", "execute", "resume", "search", "skills"];

journey(serveHost, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const agent = yield* cli.mcp(["mcp"]);
    expect(agent.connected).toBe(true);
    expect((yield* agent.tools).toSorted()).toEqual(served);
    const doubled = yield* agent.call("call", {
      calls: [{ path: "tools.notebook.double", input: { value: 21 } }],
    });
    expect(JSON.stringify(doubled.raw)).toContain('"value":{"value":42}');
    const ended = yield* agent.close;
    expect(ended.exitCode).toBe(0);
  }),
);

journey(otherVersion, ({ cli }) =>
  Effect.gen(function* () {
    const notice = "This computer also has an Executor 1 setup.";
    const usual = yield* cli.mcp(["mcp"]);
    expect(usual.instructions).toMatch(/^# Executor\n/u);
    expect((yield* usual.tools).toSorted()).toEqual(served);
    yield* usual.close;
    const unchosen = yield* cli.mcp(["mcp"], { environment: { EXECUTOR_AGENT_NOTICE: notice } });
    expect(unchosen.instructions).toBe(`${notice}\n\n${usual.instructions}`);
    expect((yield* unchosen.tools).toSorted()).toEqual(served);
    yield* unchosen.close;
  }),
);

const executor1Entries = [
  { flags: ["--elicitation-mode", "model"], browser: false },
  { flags: ["--elicitation-mode=browser"], browser: true },
  { flags: ["--mode", "passthrough"], browser: false },
  { flags: ["--scope", "/projects/garden"], browser: false },
  {
    flags: [
      "--scope",
      "/projects/garden",
      "--mode=passthrough",
      "--no-artifacts",
      "--search-tools",
      "--elicitation-mode",
      "browser",
    ],
    browser: true,
  },
];
const Waiting = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
  approvalUrl: Schema.optionalKey(Schema.String),
});
const recorded = (raw: unknown) => JSON.stringify(raw);

journey(flagAsks, ({ cli, hosted }) =>
  Effect.gen(function* () {
    yield* addHostedNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
    const token = {
      environment: { EXECUTOR_ACCESS_TOKEN: Redacted.value(hosted.apiKey ?? Redacted.make("")) },
    };
    const loose = yield* cli.mcp(["mcp"], token);
    const once = yield* loose.call("call", note("No flag"));
    expect(recorded(once.raw)).toContain('"saved":"No flag"');
    expect(loose.instructions).toContain("`executor` CLI");
    for (const { browser, flags } of executor1Entries) {
      const agent = yield* cli.mcp(["mcp", ...flags], token);
      expect(agent.instructions).not.toContain("`executor` CLI");
      const asked = yield* agent.call("call", note("Asked first"));
      expect(recorded(asked.raw)).not.toContain('"saved"');
      const { approvalUrl, requestId } = Schema.decodeUnknownSync(Waiting)(asked.raw);
      expect(approvalUrl === undefined).toBe(!browser);
      if (!browser) {
        const response = { action: "accept", content: {} };
        const resumed = yield* agent.call("resume", { requestId, response });
        expect(recorded(resumed.raw)).toContain('"saved":"Asked first"');
      }
      expect((yield* agent.close).exitCode).toBe(0);
    }
    yield* loose.close;
  }),
);

journey(looseSignIn, ({ cli, hosted, web }) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted);
    const login = yield* cli.start(["login"]);
    const link = (yield* login.stderrUntil(printedLink))?.[1] ?? "";
    yield* openRequest(web, link);
    yield* web.act("let Executor accept approvals itself", async (page) => {
      await page.getByRole("combobox", { name: "Approvals" }).click();
      await page.getByRole("option", { name: /^Automatic/u }).click();
      await page.getByRole("button", { name: "Connect" }).click();
      await page.getByText("Your device is connected.").waitFor();
    });
    expect((yield* login.result).exitCode).toBe(0);
    for (const flags of [
      ["--elicitation-mode", "model"],
      ["--elicitation-mode=browser"],
      ["--mode", "passthrough"],
      ["--scope", "/projects/garden"],
    ]) {
      const agent = yield* cli.mcp(["mcp", ...flags]);
      expect(agent.connected).toBe(false);
      const ended = yield* agent.close;
      expect(ended.exitCode).toBe(1);
      expect(ended.stderr).toContain('has them set to "Automatic"');
      expect(ended.stderr).toContain("executor login --host");
    }
    const unflagged = yield* cli.mcp(["mcp"]);
    expect((yield* unflagged.tools).toSorted()).toEqual(served);
    yield* unflagged.close;
  }),
);

journey(hostUnreachable, ({ cli }) =>
  Effect.gen(function* () {
    const agent = yield* cli.mcp(["mcp", "--host", "http://127.0.0.1:1"]);
    expect(agent.connected).toBe(false);
    const ended = yield* agent.close;
    expect(ended.stderr).toContain("Executor did not answer.");
  }),
);
