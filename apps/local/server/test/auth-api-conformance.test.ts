import { expect } from "@effect/vitest";
import { conformance, localHost, tests } from "@executor-js/lab";
import { LocalAuthApi, PairingLink } from "@executor-js/local-server/auth";
import { Effect, Redacted } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";
import declarations from "./auth-api-conformance.verifies.ts";

const seed = 20261125;

tests(declarations, {
  "declared-responses-only": () =>
    Effect.gen(function* () {
      const host = yield* localHost;
      const administrator = yield* host.http();
      const paired = yield* host.http({ credential: "none" });
      const link = yield* administrator.execute(HttpClientRequest.post("/auth/pair"));
      const { url } = yield* HttpClientResponse.schemaBodyJson(PairingLink)(link);
      const token = new URL(Redacted.value(url)).hash.replace("#pair=", "");
      yield* paired.execute(
        HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post("/auth/exchange"), { token }),
      );
      const report = yield* conformance({
        api: LocalAuthApi,
        seed,
        samples: 40,
        callers: [
          { name: "administrator", client: administrator },
          { name: "anonymous", client: yield* host.http({ credential: "none" }) },
          { name: "paired browser", client: paired },
          {
            name: "unpaired browser",
            client: yield* host.http({ credential: "none", origin: host.baseUrl }),
          },
          {
            name: "foreign origin",
            client: yield* host.http({ origin: "https://elsewhere.example" }),
          },
        ],
      });
      expect(report.undeclared).toEqual([]);
      expect(report.outcomes).toMatchInlineSnapshot(`
        {
          "DELETE /auth/session": {
            "administrator → 200 success": 6,
            "anonymous → 200 success": 10,
            "foreign origin → 403 AuthForbidden": 11,
            "paired browser → 200 success": 9,
            "unpaired browser → 200 success": 4,
          },
          "GET /auth/session": {
            "administrator → 200 success": 6,
            "anonymous → 200 success": 13,
            "foreign origin → 403 AuthForbidden": 8,
            "paired browser → 200 success": 7,
            "unpaired browser → 200 success": 6,
          },
          "POST /auth/exchange": {
            "administrator → 400 schema rejected the request": 1,
            "administrator → 401 PairingRejected": 3,
            "anonymous → 400 schema rejected the request": 2,
            "anonymous → 401 PairingRejected": 8,
            "foreign origin → 400 schema rejected the request": 1,
            "foreign origin → 403 AuthForbidden": 8,
            "paired browser → 400 schema rejected the request": 1,
            "paired browser → 401 PairingRejected": 6,
            "unpaired browser → 400 schema rejected the request": 1,
            "unpaired browser → 401 PairingRejected": 9,
          },
          "POST /auth/pair": {
            "administrator → 200 success": 7,
            "anonymous → 401 PairingUnauthorized": 6,
            "foreign origin → 403 AuthForbidden": 7,
            "paired browser → 401 PairingUnauthorized": 10,
            "unpaired browser → 403 AuthForbidden": 10,
          },
        }
      `);
    }),
});
