import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./mcp-browser-visit.verifies.ts";

const browserAccept = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

tests(declarations, {
  "browser-visit-links-to-dashboard": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const visitor = yield* host.http({ credential: "none" });
      const get = (accept: string) =>
        visitor.execute(
          HttpClientRequest.get("/mcp").pipe(HttpClientRequest.setHeaders({ accept })),
        );

      const page = yield* get(browserAccept);
      expect(page.status).toBe(401);
      expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(page.headers["cache-control"]).toBe("no-store");
      const html = yield* page.text;
      expect(html).toContain("This address is for AI assistants");
      expect(html).toMatch(/<a href="https?:\/\/[^"]+">open Executor<\/a>/);

      const assistant = yield* get("application/json, text/event-stream");
      expect(assistant.status).toBe(401);
      expect(yield* assistant.text).toBe("");
      expect(assistant.headers["www-authenticate"]).toContain("resource_metadata=");
      expect(page.headers["www-authenticate"]).toBe(assistant.headers["www-authenticate"]);
    }),
});
