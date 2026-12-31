import { expect } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { type HostedPerson, journey, type JourneyWeb } from "../src/implementation/harness.ts";
import {
  approveCloud,
  approveSelfHost,
  nativeSelfHost,
  declineCloud,
  declineSelfHost,
  unknown,
} from "../src/journeys/hosted-agent-approvals.ts";
import { answer, askToRecord, Completed, Ran, recording } from "./support/approvals.ts";
import { addNotebook } from "./support/hosted-notebook.ts";
import { openSignedIn } from "./support/hosted.ts";

for (const declaration of [unknown.selfHost, unknown.cloud])
  journey(declaration, ({ web, hosted }) =>
    Effect.gen(function* () {
      yield* openSignedIn(
        web,
        hosted,
        "/mcp/approve/apr_00000000-0000-4000-8000-000000000000?sessionId=session-gone&grantId=grant-gone",
      );
      yield* web.act("see the answer", (page) =>
        page
          .getByText("Cannot open this request")
          .or(page.getByRole("button", { name: /Approve|Just this once/u }))
          .or(page.getByRole("heading", { level: 1 }))
          .first()
          .waitFor(),
      );
      const refused = yield* web.checkpoint("refused");
      expect(refused).toContain("Cannot open this request");
    }),
  );

const review = (
  web: Pick<JourneyWeb<typeof approveCloud>, "act">,
  hosted: HostedPerson,
  url: string,
) =>
  Effect.gen(function* () {
    const link = new URL(url);
    yield* openSignedIn(web, hosted, `${link.pathname}${link.search}`);
    yield* web.act("see the request to review", (page) =>
      page
        .getByRole("heading", { name: "Review tool request" })
        .or(page.getByText("Cannot open this request"))
        .first()
        .waitFor(),
    );
  });

for (const declaration of [approveSelfHost, approveCloud])
  journey(declaration, ({ web, hosted, mcp }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
      const asked = yield* askToRecord(mcp, "Water the plants");
      yield* review(web, hosted, asked.approvalUrl);
      yield* web.checkpoint("review");
      yield* answer(web, "Approve");
      yield* web.checkpoint("approved");
      const resumed = yield* mcp.call("resume", { requestId: asked.requestId });
      expect(JSON.stringify(Schema.decodeUnknownSync(Completed)(resumed.raw).execution)).toContain(
        '"saved":"Water the plants"',
      );
    }),
  );

for (const declaration of [declineSelfHost, declineCloud])
  journey(declaration, ({ web, hosted, mcp }) =>
    Effect.gen(function* () {
      yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
      const asked = yield* askToRecord(mcp, "Buy bread");
      yield* review(web, hosted, asked.approvalUrl);
      yield* web.checkpoint("review");
      yield* answer(web, "Decline");
      yield* web.checkpoint("declined");
      const resumed = yield* mcp.call("resume", { requestId: asked.requestId });
      expect(JSON.stringify(Schema.decodeUnknownSync(Completed)(resumed.raw).execution)).toContain(
        "ApprovalDenied",
      );
    }),
  );

journey(nativeSelfHost, ({ hosted, mcp }) =>
  Effect.gen(function* () {
    yield* addNotebook(hosted, { name: "Notebook", deploy: true, accounts: "none" });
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
    expect(JSON.stringify(refused.raw)).toContain("ApprovalDenied");
  }),
);
