import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppUiBaseUrl } from "@executor-js/hosted-server/app-ui";
import { Effect, Ref, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { refuseRetiredTestAddresses } from "../src/infrastructure/retired-test-addresses.ts";
import declarations from "./retired-test-addresses.verifies.ts";

const production = "https://executor.website";

const visit = (host: string, base = production) =>
  Effect.gen(function* () {
    const handled = yield* Ref.make(0);
    const baseUrl = yield* Schema.decodeUnknownEffect(AppUiBaseUrl)(base).pipe(Effect.orDie);
    const response = yield* Ref.update(handled, (count) => count + 1).pipe(
      Effect.as(HttpServerResponse.empty({ status: 200 })),
      refuseRetiredTestAddresses(baseUrl),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request(`https://${host}/.env`, { headers: { host } })),
      ),
    );
    return { status: response.status, handled: yield* Ref.get(handled) };
  });

const refused = { status: 404, handled: 0 };
const served = { status: 200, handled: 1 };

const text = (pattern: RegExp) => Schema.String.check(Schema.isPattern(pattern));

tests(declarations, {
  "answered-before-any-lookup": property(
    {
      app: text(/^[a-z][a-z0-9]{0,20}$/u),
      digit: text(/^[0-9]$/u),
      id: text(/^[a-z0-9]{10,12}$/u),
      word: text(/^[a-z]{1,20}$/u),
      run: text(/^[a-z0-9]{8}-[a-f0-9]{8}$/u),
    },
    ({ app, digit, id, word, run }) =>
      Effect.gen(function* () {
        const stage = `e2e-${id}${digit}`;
        for (const host of [
          `${app}.${stage}.executor.website`,
          `deeper.${app}.${stage}.executor.website`,
          `${app}.${stage}.executor.website:443`.toUpperCase(),
        ])
          expect(yield* visit(host), host).toEqual(refused);

        for (const host of [
          `${app}.${word}.executor.website`,
          `${app}.e2e-${word}.executor.website`,
          `${app}.e2e-ci-${run}.executor.website`,
          `${stage}.${word}.executor.website`,
          `${app}.${stage}.example.com`,
        ])
          expect(yield* visit(host), host).toEqual(served);

        expect(
          yield* visit(
            `${app}.${word}.${stage}.executor.website`,
            `https://${stage}.executor.website`,
          ),
        ).toEqual(served);
      }),
  ),
});
