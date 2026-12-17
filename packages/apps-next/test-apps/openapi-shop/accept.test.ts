import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";
import { HttpClient, HttpClientResponse } from "effect/http";

const origin = "https://api.accept.example.test";
const object = { type: "object" };
const text = { type: "string" };

/**
 * `getCommit` declares GitHub's `repos/get-commit` answers: the commit as JSON, or its diff, patch
 * or SHA. `getPolicyFile` is Tailscale's: JSON, or HuJSON with comments when its declared Accept
 * header asks for it.
 */
const document = {
  openapi: "3.1.0",
  info: { title: "Accept", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    "/commits/{ref}": {
      get: {
        operationId: "getCommit",
        parameters: [{ name: "ref", in: "path", required: true, schema: text }],
        responses: {
          "200": {
            description: "The commit",
            content: {
              "application/json": { schema: object },
              "application/vnd.github.diff": { schema: text },
              "application/vnd.github.patch": { schema: text },
              "application/vnd.github.sha": { schema: text },
            },
          },
        },
      },
    },
    "/policy": {
      get: {
        operationId: "getPolicyFile",
        parameters: [
          {
            name: "Accept",
            in: "header",
            schema: { type: "string", enum: ["application/json", "application/hujson"] },
          },
        ],
        responses: {
          "200": {
            description: "The policy file",
            content: {
              "application/json": { schema: object },
              "application/hujson": { schema: text },
            },
          },
        },
      },
    },
  },
};

const commit = { sha: "b240a3e", commit: { message: "Fix it" }, files: [] };
const diff = "diff --git a/x b/x\n";
const policy = { grants: [{ src: ["group:eng"], dst: ["tag:ci"], ip: ["*"] }] };
const hujson = '// Engineers reach CI runners.\n{\n  "grants": [],\n}\n';

/**
 * Answers as GitHub and Tailscale do: any Accept that names the diff gets the diff, under a
 * Content-Type that echoes the whole list; the policy is HuJSON only when asked for exactly that.
 */
const upstream = () => {
  const accepts: Array<string | undefined> = [];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      const accept = request.headers["accept"];
      accepts.push(accept);
      const path = new URL(request.url).pathname;
      if (path === "/policy")
        return HttpClientResponse.fromWeb(
          request,
          accept === "application/hujson"
            ? new Response(hujson, { headers: { "content-type": "application/hujson" } })
            : Response.json(policy),
        );
      return HttpClientResponse.fromWeb(
        request,
        accept?.includes("application/vnd.github.diff") === true
          ? new Response(diff, { headers: { "content-type": `${accept}; charset=utf-8` } })
          : Response.json(commit),
      );
    }),
  );
  return { accepts, http };
};

const app = OpenApi.tools({
  prefix: "accept",
  description: "GitHub- and Tailscale-shaped operations with several answer types.",
  source: { document },
  allowedOrigin: origin,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "accept-tools",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

it.effect(
  "an operation with several answer types asks for its JSON one, so a GitHub-style getCommit returns the commit and not its diff",
  () =>
    Effect.gen(function* () {
      const { accepts, http } = upstream();
      const test = yield* Testing.make(app, { http, print: "none" });
      yield* test.listTools({ as: "ada" });
      const answer = yield* test.callTool(
        "accept.getCommit",
        { path: { ref: "b240a3e" } },
        { as: "ada" },
      );
      expect(answer.isError).toBe(false);
      expect(answer.structured).toEqual(commit);
      expect(accepts).toEqual(["application/json"]);
    }),
);

it.effect(
  "a declared Accept header is sent as given, so a Tailscale-style policy file comes back as HuJSON text, and without it as JSON",
  () =>
    Effect.gen(function* () {
      const { accepts, http } = upstream();
      const test = yield* Testing.make(app, { http, print: "none" });
      yield* test.listTools({ as: "ada" });
      const json = yield* test.callTool("accept.getPolicyFile", {}, { as: "ada" });
      expect(json.isError).toBe(false);
      expect(json.structured).toEqual(policy);
      const text = yield* test.callTool(
        "accept.getPolicyFile",
        { headers: { Accept: "application/hujson" } },
        { as: "ada" },
      );
      expect(text.isError).toBe(false);
      expect(text.text).toBe(hujson);
      expect(accepts).toEqual(["application/json", "application/hujson"]);
    }),
);
