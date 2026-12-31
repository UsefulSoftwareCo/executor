import { expect } from "@effect/vitest";
import { hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import declarations from "./context.verifies.ts";

tests(declarations, {
  "api-key-identity": () =>
    Effect.gen(function* () {
      const host = yield* hostedTestHost;
      const owner = yield* (yield* host.api(HostedApi)).viewer.get();
      const anonymous = yield* host.http({ credential: "none" });
      const apiKey = anonymous.pipe(
        HttpClient.mapRequest(
          HttpClientRequest.bearerToken(Redacted.value(host.administratorCredential)),
        ),
      );
      const response = yield* apiKey.execute(HttpClientRequest.get("/api/context/identity"));
      expect(response.status).toBe(200);
      expect(yield* response.json).toMatchObject({
        userId: owner.userId,
        organization: host.organization.id,
      });
    }),
});
