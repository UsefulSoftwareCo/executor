import { expect } from "@effect/vitest";
import { Effect, type Redacted } from "effect";
import { randomUUID } from "node:crypto";
import type { Session } from "./api.ts";
import { readAppDirectory } from "./app-source.ts";
import { appsManifest } from "./apps-release.ts";
import { type AppsHost, testApps } from "./google-apps.ts";
import { McpClient } from "./mcp-client.ts";
import { consentTo, revokeClientGrants } from "./mcp-connections.ts";

type Mode = "model" | "native" | "browser" | "automatic";

const modes: ReadonlyArray<Mode> = ["model", "native", "browser", "automatic"];

const grantSettings = "x-executor-grant-settings";

const answer = { confirm: true };

const todaysProbe = (name: string) => [
  {
    path: "index.ts",
    content: `import { defineApp, query, mutation, object, string, router } from "apps";
const ask = async (ctx) => {
  const answer = await ctx.elicit({ mode: "form", message: "Send the note?", requestedSchema: { type: "object", properties: { confirm: { type: "boolean" } }, required: ["confirm"] } });
  return answer.action === "accept" && answer.content?.confirm === true ? "confirmed" : "declined";
};
export default defineApp({}, async () => ({ tools: router({
  read_note: query({ description: "Read a note; changes nothing", input: object({}) }, async () => "read"),
  send_note: mutation({ description: ${JSON.stringify(`Send a note from ${name}; this acts on the person's behalf`)}, input: object({ text: string() }) }, async (_, input) => "sent " + input.text),
  send_approved: mutation({ description: "Send a note, with the author asking for the person's approval", input: object({ text: string() }), approval: async () => "user-approval" }, async (_, input) => "sent " + input.text),
  ask_first: mutation({ description: "Ask the person to confirm, then act", input: object({}) }, async (ctx) => ask(ctx)),
}) }));
`,
  },
  appsManifest,
];

interface Call {
  readonly tool: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly kind: string;
}

const todaysCalls: ReadonlyArray<Call> = [
  { tool: "read_note", input: {}, kind: "a read-only tool" },
  { tool: "send_note", input: { text: "probe" }, kind: "a tool that is not read-only" },
  {
    tool: "send_approved",
    input: { text: "probe" },
    kind: "a tool that is not read-only and declares approval",
  },
  { tool: "ask_first", input: {}, kind: "a tool that is not read-only and asks a question" },
];

const newCalls: ReadonlyArray<Call> = [
  { tool: "read_note", input: {}, kind: "a read-only tool" },
  { tool: "send_note", input: { text: "probe" }, kind: "a tool that is not read-only" },
  { tool: "ask_first", input: {}, kind: "a tool that is not read-only and asks a question" },
  { tool: "ask_only", input: {}, kind: "a read-only tool that asks a question" },
];

export interface Step {
  readonly status: string | null;
  readonly approvalUrl: boolean;
  readonly prompts: ReadonlyArray<string>;
  readonly ran: boolean;
  readonly raw: string;
}

export interface Cell {
  readonly host: string;
  readonly credential: "API key" | "signed-in person";
  readonly connection: string;
  readonly format: "today's format" | "new format";
  readonly call: string;
  readonly whoami: unknown;
  readonly first: Step;
  readonly afterResume: Step | null;
  readonly outcome: string;
}

const failure = (step: Step) =>
  /"ok":false,"error":\{"kind":"[A-Za-z]+","message":"([^"]{0,160})/u.exec(step.raw)?.[1];

const said = (step: Step) => {
  const failed = failure(step);
  if (step.prompts.length > 0) {
    if (step.ran) return "asks the person in the agent's own MCP client, then runs";
    return failed === undefined
      ? "asks the person in the agent's own MCP client, and does not run"
      : `asks the person in the agent's own MCP client, then the tool fails: ${failed}`;
  }
  if (step.status === "approval-required")
    return step.approvalUrl
      ? "returns a link for the person to approve in a browser, then resume"
      : "returns an approval for the agent to show the person and answer with resume";
  if (step.status === "input-required")
    return "returns the app's question for the agent to show the person and answer with resume";
  if (step.ran) return "runs without asking anyone";
  if (step.status === "completed" && failed !== undefined)
    return `runs, and the tool fails: ${failed}`;
  return `answers status ${step.status ?? "none"} and does not run`;
};

const outcomeOf = (first: Step, afterResume: Step | null) =>
  afterResume === null ? said(first) : `${said(first)}; after resume it ${said(afterResume)}`;

const safe = (text: string) => text.replaceAll(/[^A-Za-z0-9 ,'-]+/gu, " ").trim();

export const approvalModes = (host: AppsHost) =>
  Effect.gen(function* () {
    const mcp = yield* McpClient;
    const person: Session = yield* host.person;
    const organization = host.organization;
    const orgHeaders: Record<string, string> =
      organization === undefined ? {} : { "x-executor-organization": organization };
    const id = randomUUID().slice(0, 8);
    const todays = yield* host.deploy("Deploy the today's-format probe", {
      name: `Approval probe ${id}`,
      files: todaysProbe(`Approval probe ${id}`),
    });
    yield* Effect.addFinalizer(() => host.removeApp(todays).pipe(Effect.orDie));
    const fresh = yield* host.deploy("Deploy the new-format probe", {
      name: `Approval probe next ${id}`,
      files: yield* readAppDirectory(`${testApps}/approval-probe`),
    });
    yield* Effect.addFinalizer(() => host.removeApp(fresh).pipe(Effect.orDie));
    const apps = [
      { format: "today's format" as const, slug: todays.slug, calls: todaysCalls },
      { format: "new format" as const, slug: fresh.slug, calls: newCalls },
    ];
    const clients: string[] = [];
    yield* revokeClientGrants(person, () => clients);
    const connections: Array<{
      readonly credential: Cell["credential"];
      readonly connection: string;
      readonly token: Redacted.Redacted<string>;
      readonly mode: Mode | undefined;
    }> = [{ credential: "API key", connection: "plain /mcp", token: host.apiKey, mode: undefined }];
    for (const mode of modes)
      connections.push({
        credential: "API key",
        connection: `/mcp?elicitation_mode=${mode}`,
        token: host.apiKey,
        mode,
      });
    for (const mode of modes) {
      const consent = yield* consentTo(person, `${host.origin}/mcp`, {
        ...orgHeaders,
        [grantSettings]: JSON.stringify({ mode }),
      });
      clients.push(consent.clientId);
      expect(consent.status, `consent to ${mode}`).toBe(200);
      connections.push({
        credential: "signed-in person",
        connection: `grant chosen as ${mode}`,
        token: yield* consent.tokens,
        mode,
      });
    }
    const cells: Array<Cell> = [];
    for (const connection of connections) {
      const label = safe(`${connection.credential} ${connection.connection}`);
      const client = yield* mcp.connect(connection.token, label, {
        ...(organization === undefined ? {} : { organization }),
        ...(connection.mode === undefined ? {} : { mode: connection.mode }),
        answer,
      });
      const whoamiPath =
        connection.mode === undefined || connection.credential === "signed-in person"
          ? "/mcp/whoami"
          : `/mcp/whoami?elicitation_mode=${connection.mode}`;
      const whoami = yield* host.whoami(connection.token, whoamiPath);
      const step = (name: string, tool: string, input: Readonly<Record<string, unknown>>) =>
        Effect.gen(function* () {
          const before = (yield* client.prompts).length;
          const result = yield* client.use(safe(name), (session, signal) =>
            session.callTool({ name: tool, arguments: input }, undefined, { signal }),
          );
          const content = (result.structuredContent ?? {}) as {
            readonly status?: string;
            readonly approvalUrl?: string;
            readonly requestId?: string;
          };
          const raw = JSON.stringify(result.structuredContent ?? result);
          return {
            step: {
              status: content.status ?? null,
              approvalUrl: content.approvalUrl !== undefined,
              prompts: (yield* client.prompts).slice(before),
              ran: /"(sent probe|confirmed|read)"/u.test(raw),
              raw: raw.slice(0, 1_500),
            },
            requestId: content.requestId,
          };
        });
      for (const app of apps)
        for (const call of app.calls) {
          const name = `${label} ${app.format} ${call.tool}`;
          const first = yield* step(name, "call", {
            calls: { path: `tools[${JSON.stringify(app.slug)}].${call.tool}`, input: call.input },
          });
          const resumable =
            first.requestId !== undefined &&
            !first.step.approvalUrl &&
            (first.step.status === "approval-required" || first.step.status === "input-required");
          const afterResume = resumable
            ? (yield* step(`${name} resumed`, "resume", {
                requestId: first.requestId,
                response: {
                  action: "accept",
                  content: first.step.status === "input-required" ? answer : {},
                },
              })).step
            : null;
          cells.push({
            host: host.name,
            credential: connection.credential,
            connection: connection.connection,
            format: app.format,
            call: call.kind,
            whoami,
            first: first.step,
            afterResume,
            outcome: outcomeOf(first.step, afterResume),
          });
        }
    }
    yield* host.evidence.json(`approval-modes-${host.name}.json`, cells);
    return cells;
  });
