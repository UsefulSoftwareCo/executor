import { expect } from "@effect/vitest";
import { pushTree, readCommitBlobs } from "@executor-js/app-source/git-client";
import { fixedAnswer, property, startFixedServer, tests } from "@executor-js/lab";
import { Effect, Redacted, Schema } from "effect";
import declarations from "./git-redirects.verifies.ts";

tests(declarations, {
  "git-headers-stop-at-redirects": property(
    { status: Schema.Literals([301, 302, 303, 307, 308]) },
    ({ status }) =>
      Effect.gen(function* () {
        const elsewhere = yield* startFixedServer({}, { otherwise: fixedAnswer(200, {}) });
        const remote = yield* startFixedServer({});
        for (const path of ["/app/info/refs", "/app/git-receive-pack"])
          yield* remote.answer(
            path,
            fixedAnswer(status, {}, { location: `${elsewhere.url}${path}` }),
          );
        const headers = Redacted.make({
          authorization: "Bearer access",
          "CF-Access-Client-Secret": "client-secret-value",
        });
        const commit = "a".repeat(40);
        const read = yield* readCommitBlobs({
          url: `${remote.url}/app`,
          headers,
          commit,
          objects: [],
          write: () => Effect.void,
        }).pipe(Effect.exit);
        const pushed = yield* pushTree({
          url: `${remote.url}/app`,
          headers,
          expected: commit,
          present: new Set(),
          files: [],
          message: "Save",
        }).pipe(Effect.exit);
        expect([read._tag, pushed._tag]).toEqual(["Failure", "Failure"]);
        expect(yield* remote.requested).toEqual([
          "GET /app/info/refs",
          "POST /app/git-receive-pack",
        ]);
        expect(yield* elsewhere.requested).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 5 },
  ),
});
