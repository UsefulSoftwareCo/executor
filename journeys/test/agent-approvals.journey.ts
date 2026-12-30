import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { journey } from "../src/implementation/harness.ts";
import {
  answerCli,
  answerMcp,
  approveInBrowser,
  approveInBrowserMcp,
  cannotOpen,
  clientConfirms,
  declineInBrowser,
  resumeUnavailableCli,
  resumeUnavailableMcp,
} from "../src/journeys/agent-approvals.ts";
import {
  answer,
  askToRecord,
  Completed,
  Linked,
  notes,
  openLink,
  Ran,
  recording,
} from "./support/approvals.ts";
import { addNotebook } from "./support/notebook.ts";

const Unavailable = Schema.Struct({
  status: Schema.Literal("unavailable"),
  reason: Schema.String,
  pending: Schema.Array(Schema.Struct({ requestId: Schema.String })),
});
const Paused = Schema.Struct({ requestId: Schema.String });
const unknownRequest = "apr_00000000-0000-4000-8000-000000000000";

journey(resumeUnavailableCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const paused = Schema.decodeUnknownSync(Schema.fromJsonString(Paused))(
      (yield* cli.run([
        "call",
        "tools.notebook.record",
        "--input",
        '{"message":"Water the plants"}',
      ])).rawStdout,
    );
    const unknown = yield* cli.run(["resume", unknownRequest, "--action", "accept"]);
    const refused = Schema.decodeUnknownSync(Schema.fromJsonString(Unavailable))(unknown.rawStdout);
    expect(refused.reason).toBe("not-found");
    expect(refused.pending.map((request) => request.requestId)).toEqual([paused.requestId]);
    const mistyped = yield* cli.run(["resume", "apr_short", "--action", "accept"]);
    expect(
      Schema.decodeUnknownSync(Schema.fromJsonString(Unavailable))(mistyped.rawStdout).reason,
    ).toBe("malformed");
  }),
);

journey(resumeUnavailableMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const paused = Schema.decodeUnknownSync(Paused)(
      (yield* mcp.call("call", {
        calls: [{ path: "tools.notebook.record", input: { message: "Water the plants" } }],
      })).raw,
    );
    const unknown = yield* mcp.call("resume", {
      requestId: unknownRequest,
      response: { action: "accept", content: {} },
    });
    const refused = Schema.decodeUnknownSync(Unavailable)(unknown.raw);
    expect(refused.reason).toBe("not-found");
    expect(refused.pending.map((request) => request.requestId)).toEqual([paused.requestId]);
    const notes = yield* cli.run(["call", "tools.notebook.list"]);
    expect(notes.rawStdout).toContain('"value": []');
  }),
);

journey(cannotOpen, ({ local, web }) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor(),
    );
    yield* web.act("open an approval link for no request", (page) =>
      page.goto(`${local.origin}/mcp/approve/${unknownRequest}`),
    );
    yield* web.act("see the link refused", (page) =>
      page.getByRole("heading", { level: 1, name: /approval link/ }).waitFor(),
    );
    const tree = yield* web.checkpoint("refused");
    expect(tree).not.toContain('button "Approve"');
  }),
);

const Answered = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Struct({
    value: Schema.Struct({
      ok: Schema.Boolean,
      value: Schema.optionalKey(Schema.Unknown),
      error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
    }),
  }),
});
const note = (message: string) => ({ path: "tools.notebook.record", input: { message } });

journey(answerMcp, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const first = Schema.decodeUnknownSync(Paused)(
      (yield* mcp.call("call", { calls: [note("Buy bread")] })).raw,
    );
    const declined = yield* mcp.call("resume", {
      requestId: first.requestId,
      response: { action: "decline" },
    });
    expect(JSON.stringify(declined.raw)).toContain("ApprovalDenied");
    const second = Schema.decodeUnknownSync(Paused)(
      (yield* mcp.call("call", { calls: [note("Water the plants")] })).raw,
    );
    const accepted = yield* mcp.call("resume", {
      requestId: second.requestId,
      response: { action: "accept", content: {} },
    });
    expect(JSON.stringify(accepted.raw)).toContain('"saved":"Water the plants"');
    const notes = yield* mcp.call("call", { calls: [{ path: "tools.notebook.list", input: {} }] });
    expect(JSON.stringify(notes.raw)).toContain('[{"message":"Water the plants"}]');
  }),
);

journey(answerCli, ({ cli }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const pause = (message: string) =>
      cli
        .run(["call", "tools.notebook.record", "--input", JSON.stringify({ message })])
        .pipe(
          Effect.map(
            (result) =>
              Schema.decodeUnknownSync(Schema.fromJsonString(Paused))(result.rawStdout).requestId,
          ),
        );
    const declined = Schema.decodeUnknownSync(Answered)(
      yield* cli.json(yield* cli.run(["resume", yield* pause("Buy bread"), "--action", "decline"])),
    );
    expect(declined.execution.value.error?.message).toBe("ApprovalDenied");
    const accepted = Schema.decodeUnknownSync(Answered)(
      yield* cli.json(
        yield* cli.run(["resume", yield* pause("Water the plants"), "--action", "accept"]),
      ),
    );
    expect(accepted.execution.value.value).toEqual({ saved: "Water the plants" });
    const notes = yield* cli.json(yield* cli.run(["call", "tools.notebook.list"]));
    expect(JSON.stringify(notes)).toContain('[{"message":"Water the plants"}]');
  }),
);

journey(approveInBrowser, ({ cli, local, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const asked = yield* askToRecord(mcp, "Water the plants");
    yield* openLink(web, local, asked.approvalUrl);
    yield* web.checkpoint("review");
    yield* answer(web, "Approve");
    yield* web.checkpoint("approved");
    const resumed = yield* mcp.call("resume", { requestId: asked.requestId });
    expect(JSON.stringify(Schema.decodeUnknownSync(Completed)(resumed.raw).execution)).toContain(
      '"saved":"Water the plants"',
    );
    expect(yield* notes(mcp)).toContain('[{"message":"Water the plants"}]');
  }),
);

journey(declineInBrowser, ({ cli, local, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const asked = yield* askToRecord(mcp, "Buy bread");
    yield* openLink(web, local, asked.approvalUrl);
    yield* web.checkpoint("review");
    yield* answer(web, "Decline");
    yield* web.checkpoint("declined");
    const resumed = yield* mcp.call("resume", { requestId: asked.requestId });
    expect(JSON.stringify(Schema.decodeUnknownSync(Completed)(resumed.raw).execution)).toContain(
      "ApprovalDenied",
    );
    expect(yield* notes(mcp)).toContain('"value":[]');
  }),
);

journey(approveInBrowserMcp, ({ cli, local, mcp, web }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const asked = yield* askToRecord(mcp, "Water the plants");
    yield* openLink(web, local, asked.approvalUrl);
    yield* answer(web, "Approve");
    const resumed = yield* mcp.call("resume", { requestId: asked.requestId });
    expect(Schema.is(Completed)(resumed.raw)).toBe(true);
    yield* notes(mcp);
  }),
);

journey(clientConfirms, ({ cli, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(cli, { name: "Notebook", deploy: true, account: false });
    const confirmed = yield* mcp.call(
      "execute",
      { code: recording("Water the plants") },
      { elicitation: { action: "accept", content: {} } },
    );
    expect(confirmed.elicitations).toHaveLength(1);
    expect(Schema.decodeUnknownSync(Ran)(confirmed.raw).execution.value).toEqual({
      saved: "Water the plants",
    });
    const refused = yield* mcp.call(
      "execute",
      { code: recording("Buy bread") },
      { elicitation: { action: "decline" } },
    );
    expect(refused.elicitations).toHaveLength(1);
    expect(Schema.is(Linked)(refused.raw)).toBe(false);
    expect(yield* notes(mcp)).toContain('[{"message":"Water the plants"}]');
  }),
);
