import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { AppSlug } from "@executor-js/sdk/core";
import { Arbitrary, Effect, Option, Schema } from "effect";
import { AppUiBaseUrl, AppUiHostFormat } from "../src/contracts/app-ui.ts";
import { OrganizationSlug, organizationSlugMaxLength } from "../src/contracts/organization.ts";
import { appAddresses } from "../src/implementation/app-addresses.ts";
import declarations from "./app-addresses.verifies.ts";

const dashboard = "https://executor.example.test";

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));
const parts = Arbitrary.array(
  Arbitrary.schema(Schema.Literals(["a", "7", "crm", "acme", "inc", "executor", "my2"])),
  { minLength: 1, maxLength: 12 },
);
const cut = (slug: string, length: number) => slug.slice(0, length).replace(/-+$/u, "");

const organization = parts.pipe(
  Arbitrary.map((words) => cut(words.join("-"), organizationSlugMaxLength)),
);
const appWithRepeatedHyphens = Arbitrary.all({ words: parts, hyphens: between(1, 3) }).pipe(
  Arbitrary.map(({ words, hyphens }) => cut(words.join("-".repeat(hyphens)), 63)),
);
const base = Arbitrary.schema(
  Schema.Literals(["https://apps.test", "https://example.test", "http://localhost:4400"]),
);

tests(declarations, {
  "round-trip-in-each-format": property(
    { app: appWithRepeatedHyphens, organization, base, format: AppUiHostFormat },
    ({ app, organization, base, format }, context) =>
      Effect.gen(function* () {
        const slug = OrganizationSlug.make(organization);
        const find = { slug: AppSlug.make(app) };
        const baseUrl = AppUiBaseUrl.make(base);
        const addresses = appAddresses(dashboard, baseUrl, format);
        const other = appAddresses(dashboard, baseUrl, format === "flat" ? "nested" : "flat");
        const { protocol, host: baseHost } = new URL(base);
        const name = format === "flat" ? `${app}--${organization}` : `${app}.${organization}`;
        const host = `${name}.${baseHost}`;

        expect(addresses.fromHost(new URL(dashboard).host)).toEqual(Option.none());
        expect(addresses.ownsHost(new URL(dashboard).host)).toBe(false);
        expect(addresses.fromHost(baseHost)).toEqual(Option.none());
        expect(addresses.fromHost(`${app}.${baseHost}`)).toEqual(
          format === "flat" && app.includes("--") ? expect.anything() : Option.none(),
        );
        expect(addresses.fromHost(`extra.${host}`)).toEqual(Option.none());

        if (format === "flat" && name.length > 63) {
          context.reached("flat label too long");
          const refused = yield* Effect.flip(addresses.origin(find, slug));
          expect(refused).toMatchObject({ _tag: "AppUiAddressInvalid", reason: "too_long" });
          return;
        }
        context.reached(`${format} address`);
        if (format === "flat" && name.length === 63) context.reached("longest flat label");
        if (format === "flat" && app.includes("--")) context.reached("app slug has the separator");
        const origin = yield* addresses.origin(find, slug);
        expect(origin).toBe(`${protocol}//${host}`);
        expect(addresses.fromHost(host)).toEqual(Option.some({ find, slug, origin }));
        expect(addresses.ownsHost(host)).toBe(true);
        expect(other.fromHost(host)).toEqual(Option.none());
        if (format === "nested")
          expect(yield* appAddresses(dashboard, baseUrl).origin(find, slug)).toBe(origin);
      }),
    {
      seed: 20261224,
      runs: 500,
      regressions: {
        "hyphens in both names": {
          app: "my-crm",
          organization: "acme-inc",
          base: "https://apps.test",
          format: "flat",
        },
        "separator in the app slug": {
          app: "my--crm",
          organization: "acme",
          base: "https://apps.test",
          format: "flat",
        },
        "longest flat label": {
          app: "a".repeat(53),
          organization: "executor",
          base: "https://apps.test",
          format: "flat",
        },
        "one character too long": {
          app: "a".repeat(54),
          organization: "executor",
          base: "https://apps.test",
          format: "flat",
        },
      },
      mustReach: [
        "flat address",
        "nested address",
        "flat label too long",
        "longest flat label",
        "app slug has the separator",
      ],
    },
  ),
});
