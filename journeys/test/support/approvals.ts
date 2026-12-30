import type { LocalInstance, McpDriver } from "@executor-js/lab";
import { Effect, type Redacted, Schema } from "effect";
import type { Page } from "playwright";

export const Linked = Schema.Struct({
  status: Schema.Literal("approval-required"),
  requestId: Schema.String,
  approvalUrl: Schema.String,
});
export const Completed = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Unknown,
});

export const Ran = Schema.Struct({
  status: Schema.Literal("completed"),
  execution: Schema.Struct({ value: Schema.Unknown }),
});
export const recording = (message: string) =>
  `return await tools.notebook.record({ message: ${JSON.stringify(message)} });`;

interface Person {
  readonly act: (
    step: string,
    action: (page: Page) => Promise<unknown>,
  ) => Effect.Effect<void, unknown>;
  readonly signIn: (link: Redacted.Redacted<string>) => Effect.Effect<void, unknown>;
}

export const note = (message: string) => ({
  calls: [{ path: "tools.notebook.record", input: { message } }],
});

export const askToRecord = (mcp: McpDriver, message: string) =>
  mcp
    .call("call", note(message))
    .pipe(Effect.flatMap((made) => Schema.decodeUnknownEffect(Linked)(made.raw)));

export const openLink = (web: Person, local: LocalInstance, url: string) =>
  Effect.gen(function* () {
    yield* web.signIn(yield* local.signInLink);
    yield* web.act("see the Apps page", (page) =>
      page.getByRole("heading", { level: 1, name: /^Apps/ }).waitFor(),
    );
    yield* web.act("open the link the agent shows", (page) => page.goto(url));
    yield* web.act("see the request to review", (page) =>
      page.getByRole("heading", { name: "Review tool request" }).waitFor(),
    );
  });

export const answer = (web: Person, button: "Approve" | "Decline") =>
  web.act(`choose ${button}`, async (page) => {
    await page.getByRole("button", { name: button }).click();
    await page
      .getByRole("heading", { name: "Response saved" })
      .or(page.getByRole("alert"))
      .first()
      .waitFor();
  });

export const notes = (mcp: McpDriver) =>
  mcp
    .call("call", { calls: [{ path: "tools.notebook.list", input: {} }] })
    .pipe(Effect.map((made) => JSON.stringify(made.raw)));
