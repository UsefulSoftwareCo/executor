import { expect } from "@effect/vitest";
import { Effect } from "effect";
import { journey } from "../src/implementation/harness.ts";
import { hostUnreachable, serveHost } from "../src/journeys/stdio.ts";
import { addNotebook } from "./support/notebook.ts";

const served = ["call", "describe", "execute", "notebook", "resume", "search", "skills"];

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

journey(hostUnreachable, ({ cli }) =>
  Effect.gen(function* () {
    const agent = yield* cli.mcp(["mcp", "--host", "http://127.0.0.1:1"]);
    expect(agent.connected).toBe(false);
    const ended = yield* agent.close;
    expect(ended.stderr).toContain("Executor did not answer.");
  }),
);
