import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { HttpClientRequest } from "effect/http";
import declarations from "./api-reconnect-reasons.verifies.ts";

tests(declarations, {
  "only-what-hosted-can-return": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const http = yield* host.http({ credential: "none" });
      const response = yield* http.execute(HttpClientRequest.get("/openapi.json"));
      const document = yield* response.text;
      for (const reason of ["client_rejected", "address_gone"])
        expect(document).toContain(`"${reason}"`);
      expect(document).not.toContain('"one_password"');
    }),
});
