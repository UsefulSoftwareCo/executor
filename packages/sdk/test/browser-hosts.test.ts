import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Result } from "effect";
import { declaredGrant } from "../../browser/src/policy.ts";
import { refusedBrowserHost } from "../src/implementation/browser-hosts.ts";
import declarations from "./browser-hosts.verifies.ts";

const accepted = [
  "https://api.example.com",
  "https://github.io",
  "https://xn--bcher-kva.example",
  "https://*.example.com",
  "https://*.api.example.co.uk",
  "https://*.my-app.vercel.app",
  "https://*.x.xn--p1ai",
];
const refused = [
  "https://*.github.io",
  "https://*.cloudfront.net",
  "https://*.vercel.app",
  "https://*.co.uk",
  "https://*.com",
  "https://cdn.localhost",
  "https://*.cdn.localhost",
  `https://*.${"a".repeat(64)}.com`,
];

const browserAccepts = (host: string) =>
  Result.isSuccess(
    Result.try(() =>
      declaredGrant(
        { organization: "one", snapshotKey: "0".repeat(64) },
        "app_one",
        `https://example.com/ ${host}`,
      ),
    ),
  );

tests(declarations, {
  agreement: property(
    {},
    () =>
      Effect.gen(function* () {
        for (const host of [...accepted, ...refused]) {
          const expected = accepted.includes(host);
          expect([host, (yield* refusedBrowserHost([host])) === undefined]).toEqual([
            host,
            expected,
          ]);
          expect([host, browserAccepts(host)]).toEqual([host, expected]);
        }
        expect(yield* refusedBrowserHost([...accepted, "https://*.co.uk"])).toBe("https://*.co.uk");
      }),
    { runs: 1 },
  ),
});
