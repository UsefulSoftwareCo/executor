import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { HttpClient } from "effect/http";
import { proxied, rpc } from "./proxy.ts";
import { upstream } from "./upstream.ts";

it.effect("an address one of two remote servers lists as a template is read from that server", () =>
  Effect.gen(function* () {
    const notes = upstream({ transport: "2026-07-28" });
    const files = upstream({
      transport: "2026-07-28",
      url: "https://files.example.test/mcp",
      refuse: { status: 404 },
    });
    const http = HttpClient.make((request) =>
      (new URL(request.url).hostname === "files.example.test" ? files : notes).http.execute(
        request,
      ),
    );
    const test = yield* Testing.make(
      Layer.mergeAll(
        proxied({ url: "https://files.example.test/mcp", prefix: "files" }),
        proxied(),
      ),
      { http, print: "none" },
    );
    const uri = "notes://pages/7";
    const read = yield* rpc(test, "resources/read", { uri }, uri);
    expect(read.result?.["contents"]).toEqual([
      { uri, mimeType: "text/plain", text: `contents of ${uri}` },
    ]);

    notes.received.length = 0;
    const nested = "notes://pages/7/history";
    const unknown = yield* rpc(test, "resources/read", { uri: nested }, nested);
    expect(unknown.error).toBeDefined();
    expect(notes.received.map((request) => request.rpc)).not.toContain("resources/read");
  }).pipe(Effect.scoped),
);
