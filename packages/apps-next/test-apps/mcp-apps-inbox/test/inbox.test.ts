import { expect, it } from "@effect/vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import * as Testing from "apps/testing";
import { Effect } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { app } from "../index.ts";
import { inboxUri, mcpAppMimeType } from "../page.ts";

const gmailApi = "https://gmail.googleapis.com/gmail/v1/users/me";

const mail = [
  {
    id: "m1",
    from: "Ada <ada@example.com>",
    subject: "Lunch?",
    snippet: "Thursday works",
    unread: true,
  },
  {
    id: "m2",
    from: "Bob <bob@example.com>",
    subject: "Invoice",
    snippet: "Attached",
    unread: false,
  },
];

const fakeGmail = (token: string) =>
  HttpClient.make((request, url) =>
    Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        (() => {
          if (request.headers["authorization"] !== `Bearer ${token}`)
            return new Response("unauthorized", { status: 401 });
          if (url.href.startsWith(`${gmailApi}/messages?`))
            return Response.json({ messages: mail.map(({ id }) => ({ id, threadId: id })) });
          const found = mail.find((message) => url.pathname.endsWith(`/messages/${message.id}`));
          if (found === undefined) return new Response("not found", { status: 404 });
          return Response.json({
            id: found.id,
            threadId: found.id,
            snippet: found.snippet,
            labelIds: found.unread ? ["INBOX", "UNREAD"] : ["INBOX"],
            payload: {
              headers: [
                { name: "From", value: found.from },
                { name: "Subject", value: found.subject },
                { name: "Date", value: "Thu, 26 Nov 2026 12:00:00 +0000" },
              ],
            },
          });
        })(),
      ),
    ),
  );

const connect = Effect.gen(function* () {
  const inbox = yield* Testing.make(app, {
    http: fakeGmail("gmail-token-u1"),
    tokens: { "gmail:u1": "gmail-token-u1" },
  });
  const context = yield* Effect.context<never>();
  const fetch = (input: string | URL | Request, init?: RequestInit) =>
    Effect.runPromiseWith(context)(
      inbox.fetch(input instanceof Request ? input : new Request(input, init), { as: "u1" }),
    );
  const client = new Client(
    { name: "mcp-apps-inbox-test", version: "1" },
    {
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      capabilities: {
        extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [mcpAppMimeType] } },
      },
    },
  );
  yield* Effect.acquireRelease(
    Effect.promise(() =>
      client.connect(new StreamableHTTPClientTransport(new URL("http://app.test/mcp"), { fetch })),
    ),
    () => Effect.promise(() => client.close()),
  );
  return client;
});

it.effect(
  "an official MCP client sees the tool's MCP Apps UI, reads it, and gets what a host renders",
  () =>
    Effect.gen(function* () {
      const client = yield* connect;
      const listed = yield* Effect.promise(() => client.listTools());
      const tool = listed.tools.find((entry) => entry.name === "list_inbox");
      expect(tool?._meta).toEqual({ ui: { resourceUri: inboxUri } });
      expect(tool?.annotations?.readOnlyHint).toBe(true);

      const resources = yield* Effect.promise(() => client.listResources());
      expect(resources.resources.map((resource) => [resource.uri, resource.mimeType])).toEqual([
        [inboxUri, mcpAppMimeType],
      ]);
      const read = yield* Effect.promise(() => client.readResource({ uri: inboxUri }));
      const content = read.contents[0]!;
      expect(content.uri).toBe(inboxUri);
      expect(content.mimeType).toBe(mcpAppMimeType);
      expect(content._meta).toEqual({
        ui: { prefersBorder: true, csp: { connectDomains: [], resourceDomains: [] } },
      });
      const html = "text" in content ? content.text : "";
      expect(html).toContain("ui/initialize");
      expect(html).toContain("ui/notifications/tool-result");

      const called = yield* Effect.promise(() =>
        client.callTool({ name: "list_inbox", arguments: { max: 5 } }),
      );
      expect(called.isError ?? false, JSON.stringify(called.content)).toBe(false);
      expect(called.structuredContent).toEqual({
        messages: mail.map((message) => ({
          id: message.id,
          from: message.from,
          subject: message.subject,
          date: "Thu, 26 Nov 2026 12:00:00 +0000",
          snippet: message.snippet,
          unread: message.unread,
        })),
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "a member who has not linked Gmail is told to link it, by the tool's declared failure",
  () =>
    Effect.gen(function* () {
      const inbox = yield* Testing.make(app, {
        http: fakeGmail("gmail-token-u1"),
        tokens: { "gmail:u1": "gmail-token-u1" },
      });
      const called = yield* inbox.callTool("list_inbox", {}, { as: "u2" });
      expect(called.isError).toBe(true);
      expect(called.text).toContain("gmail");
    }).pipe(Effect.scoped),
);
