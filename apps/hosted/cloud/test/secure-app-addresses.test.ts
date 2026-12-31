import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppUiBaseUrl } from "@executor-js/hosted-server/app-ui";
import { Effect, Ref, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { sendPlainHttpToHttps } from "../src/infrastructure/secure-app-addresses.ts";
import declarations from "./secure-app-addresses.verifies.ts";

const visit = (url: string, init: RequestInit = {}, base = "https://executor.website") =>
  Effect.gen(function* () {
    const handled = yield* Ref.make(0);
    const baseUrl = yield* Schema.decodeUnknownEffect(AppUiBaseUrl)(base).pipe(Effect.orDie);
    const response = yield* Ref.update(handled, (count) => count + 1).pipe(
      Effect.as(HttpServerResponse.empty({ status: 200 })),
      sendPlainHttpToHttps(baseUrl),
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(new Request(url, init)),
      ),
    );
    return {
      status: response.status,
      location: response.headers["location"],
      cached: response.headers["cache-control"],
      handled: yield* Ref.get(handled),
    };
  });

const sentTo = (location: string) => ({
  status: 308,
  location,
  cached: "no-store",
  handled: 0,
});
const served = { status: 200, location: undefined, cached: undefined, handled: 1 };

const label = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9]{0,20}$/u));
const path = Schema.String.check(Schema.isPattern(/^\/{1,2}[a-z.]{1,12}(\/[a-z.%0-9]{1,8})?$/u));

tests(declarations, {
  "plain-http-goes-to-https-first": property(
    {
      app: label,
      organization: label,
      path,
      method: Schema.Literals(["GET", "HEAD", "OPTIONS", "POST"]),
    },
    ({ app, organization, path, method }) =>
      Effect.gen(function* () {
        const host = `${app}.${organization}.executor.website`;
        const address = new URL(`https://${host}${path}?a=1&b=%2F`).href;
        const plain = address.replace("https:", "http:");
        for (const headers of [
          {},
          { "x-forwarded-proto": "https" },
          { "cf-visitor": '{"scheme":"https"}' },
          { host: "elsewhere.example" },
        ])
          expect(yield* visit(plain, { method, headers }), method).toEqual(sentTo(address));
        expect(yield* visit(plain.replace(host, `${host}:8080`), { method })).toEqual(
          sentTo(address),
        );
        expect(new URL(address).host).toBe(host);

        expect(yield* visit(address, { method })).toEqual(served);
        expect(yield* visit(plain.replace(host, "executor.website"), { method })).toEqual(served);
        expect(yield* visit(plain.replace(host, `${host}.example`), { method })).toEqual(served);
        expect(
          yield* visit(
            `http://${app}.${organization}.localhost:4413${path}`,
            { method },
            "http://localhost:4413",
          ),
        ).toEqual(served);
      }),
  ),
});
