import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  buildInstallPrompt,
  ExploreListing,
  exploreTier,
  exploreTiers,
  formatPublicationTitle,
  rankExplorePublications,
} from "../src/contracts/explore-listing.ts";
import declarations from "./explore-listing.verifies.ts";

const cid = "bafkreihdwdcefgh4dqkjv67uzcmw7ojee6xedzdetojuzjevtenxquvyku";
const integrity = "sha256-lYazu5O+SijIEcUJTyRii4CXDRVfGqKMGbRhw5Gq6qY=";
const siteOrigin = "https://executor.sh";

const published = (input: {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly publishedAt: string;
  readonly screenshots?: boolean;
}) =>
  Schema.decodeUnknownSync(ExploreListing)({
    name: input.name,
    handle: input.name.slice(1, input.name.indexOf("/")),
    did: "did:web:api.executor.sh:publishers:abc",
    version: "1.2.3",
    cid,
    integrity,
    ...(input.title === undefined ? {} : { title: input.title }),
    description: input.description ?? "",
    publishedAt: input.publishedAt,
    ...(input.screenshots === true
      ? {
          screenshots: [
            { cid, size: 10, mimeType: "image/png", url: "https://api.executor.sh/shot.png" },
          ],
        }
      : {}),
  });

const template = (entry: string, title: string, description = `${title} through its API.`) =>
  Schema.decodeUnknownSync(ExploreListing)({
    name: `@executor.executor.community/${entry}`,
    handle: "executor.executor.community",
    did: "did:web:catalog.executor.sh",
    version: "0.0.0",
    cid,
    integrity,
    title,
    description,
    publishedAt: "2026-12-07T18:57:27.000Z",
    catalog: { entry, source: `https://catalog.executor.sh/apps/${entry}.json` },
  });

const listings = [
  published({
    name: "@executor.sh/flighty",
    title: "Flighty",
    publishedAt: "2026-01-01T00:00:00.000Z",
  }),
  published({
    name: "@executor.sh/company-brain",
    title: "Company Brain",
    description: "Answers from linear issues and docs.",
    publishedAt: "2025-06-01T00:00:00.000Z",
    screenshots: true,
  }),
  published({
    name: "@acme.executor.community/linear-sync",
    title: "Linear Sync",
    publishedAt: "2026-03-01T00:00:00.000Z",
  }),
  published({ name: "@acme.executor.community/executor", publishedAt: "2026-04-01T00:00:00.000Z" }),
  template("linear", "Linear"),
  template("gmail", "Gmail"),
  template("zeta-crm", "Zeta CRM"),
  template("alpha-tool", "alpha Tool"),
  template("beta", "Beta"),
];

const shuffled = <A>(items: ReadonlyArray<A>, keys: ReadonlyArray<number>) =>
  items
    .map((item, index) => ({ item, key: keys[index] ?? index }))
    .toSorted((left, right) => left.key - right.key)
    .map(({ item }) => item);

const Keys = Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 })));

tests(declarations, {
  "flagship-community-then-templates": property({ keys: Keys }, ({ keys }) =>
    Effect.sync(() => {
      const { featured, rest } = rankExplorePublications(shuffled(listings, keys), "");
      const ordered = [...featured, ...rest].map((item) => item.name);
      expect(ordered).toEqual([
        "@executor.sh/company-brain",
        "@executor.sh/flighty",
        "@acme.executor.community/linear-sync",
        "@executor.executor.community/gmail",
        "@executor.executor.community/linear",
        "@acme.executor.community/executor",
        "@executor.executor.community/alpha-tool",
        "@executor.executor.community/beta",
        "@executor.executor.community/zeta-crm",
      ]);
      expect(featured.every((item) => exploreTier(item) <= exploreTiers.popularTemplate)).toBe(
        true,
      );
      expect(rest.every((item) => exploreTier(item) > exploreTiers.popularTemplate)).toBe(true);
    }),
  ),
  "search-boosts-exact-names": property(
    {
      keys: Keys,
      query: Schema.Literals(["linear", "  LINEAR ", "Linear"]),
    },
    ({ keys, query }) =>
      Effect.sync(() => {
        const { featured, rest } = rankExplorePublications(shuffled(listings, keys), query);
        expect(rest).toEqual([]);
        expect(featured.map((item) => item.name)).toEqual([
          "@executor.executor.community/linear",
          "@acme.executor.community/linear-sync",
          "@executor.sh/company-brain",
        ]);
        const byLabel = rankExplorePublications(shuffled(listings, keys), "zeta-crm");
        expect(byLabel.featured.map((item) => item.name)).toEqual([
          "@executor.executor.community/zeta-crm",
        ]);
      }),
  ),
  "install-prompt-names-the-source": property(
    { entry: Schema.Literals(["gmail", "linear", "alpha-tool"]) },
    ({ entry }) =>
      Effect.sync(() => {
        const catalog = template(entry, `Title ${entry}`);
        const prompt = buildInstallPrompt(catalog, siteOrigin);
        expect(prompt).toContain(`Title ${entry}`);
        expect(prompt).toContain(`apps.install with entry "${entry}"`);
        expect(prompt).toContain(`https://catalog.executor.sh/apps/${entry}.json`);
        expect(prompt).not.toContain("@0.0.0");
        const app = published({
          name: `@acme.executor.community/${entry}`,
          title: `Title ${entry}`,
          publishedAt: "2026-01-01T00:00:00.000Z",
        });
        expect(buildInstallPrompt(app, siteOrigin)).toBe(
          `Install the Executor app ${formatPublicationTitle(app)} (@acme.executor.community/${entry}@1.2.3) from https://executor.sh/explore/acme.executor.community/${entry}. Review it first before installing or connecting any accounts.`,
        );
      }),
  ),
});
