import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { hostUnreachable, otherVersion, serveHost } from "../src/journeys/stdio.ts";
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

journey(hostUnreachable, ({ cli }) =>
  Effect.gen(function* () {
    const agent = yield* cli.mcp(["mcp", "--host", "http://127.0.0.1:1"]);
    expect(agent.connected).toBe(false);
    const ended = yield* agent.close;
    expect(ended.stderr).toContain("Executor did not answer.");
  }),
);
