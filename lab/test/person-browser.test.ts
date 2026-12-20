import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { personUserAgent } from "../src/implementation/person-browser.ts";
import declarations from "./person-browser.verifies.ts";

const part = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9999 }));
const platform = Schema.Literals([
  "X11; Linux x86_64",
  "X11; Linux aarch64",
  "Macintosh; Intel Mac OS X 10_15_7",
  "Windows NT 10.0; Win64; x64",
]);

tests(declarations, {
  "presents-as-a-person": property(
    { major: part, minor: part, build: part, patch: part, platform },
    ({ major, minor, build, patch, platform }) =>
      Effect.sync(() => {
        const version = `${major}.${minor}.${build}.${patch}`;
        const own = `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/${version} Safari/537.36`;
        const shown = personUserAgent(own);
        expect(shown).not.toMatch(/headless/iu);
        expect(shown).toContain(`Chrome/${version} `);
        expect(shown.replace(`Chrome/${version}`, `HeadlessChrome/${version}`)).toBe(own);
      }),
  ),
});
