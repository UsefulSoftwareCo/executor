import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema } from "effect";
import {
  buildInstallPrompt,
  ExploreListing,
  exploreSkillFileUrl,
  exploreTier,
  exploreTiers,
  formatPublicationTitle,
  isSkillsOnlyListing,
  publicAppsLocation,
  publisherCountLabel,
  publisherDisplay,
  publisherRouteSegment,
  rankExplorePublications,
  rankPublisherListings,
  type ExploreSkill,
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
  readonly skills?: ReadonlyArray<ExploreSkill>;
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
    ...(input.skills === undefined ? {} : { skills: input.skills }),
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
  "publisher-routes-parse": property(
    {
      slug: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,18}[a-z0-9]$/u)),
      tld: Schema.Literals(["com", "dev", "sh"]),
      prefix: Schema.Literals(["/explore", "/apps"]),
    },
    ({ slug, tld, prefix }) =>
      Effect.sync(() => {
        const community = `${slug}.executor.community`;
        const custom = `${slug}.${tld}`;
        for (const spelling of [
          slug,
          `@${slug}`,
          `%40${slug}`,
          slug.toUpperCase(),
          community,
          `@${community.toUpperCase()}`,
        ]) {
          for (const tail of ["", "/"]) {
            expect(publicAppsLocation(`${prefix}/${spelling}${tail}`)).toEqual({
              kind: "publisher",
              handle: community,
            });
          }
        }
        for (const spelling of [custom, `@${custom}`, custom.toUpperCase()]) {
          expect(publicAppsLocation(`${prefix}/${spelling}`)).toEqual({
            kind: "publisher",
            handle: custom,
          });
        }
        expect(publicAppsLocation(`${prefix}/${custom}/notes`)).toEqual({
          kind: "app",
          name: `@${custom}/notes`,
        });
        for (const directory of [prefix, `${prefix}/`])
          expect(publicAppsLocation(directory)).toEqual({ kind: "directory" });
        for (const reserved of [
          "detail",
          "profile",
          "index.html",
          "DETAIL",
          "%69ndex.html",
          "%64etail",
          "Profil%65",
        ]) {
          expect(publisherRouteSegment(reserved)).toEqual(Option.none());
          expect(publicAppsLocation(`${prefix}/${reserved}`)).toEqual({ kind: "invalid" });
        }
        for (const invalid of [`@@${slug}`, `${slug}%2Fx`, `${slug}..dev`, `-${slug}`, "%E0%A4%A"])
          expect(publicAppsLocation(`${prefix}/${invalid}`)).toEqual({ kind: "invalid" });
        expect(publicAppsLocation(`${prefix}/detail/index.html`)).toEqual({ kind: "invalid" });
      }),
  ),
  "publisher-listings-ranked": property(
    { keys: Keys, query: Schema.Literals(["", "linear", " LINEAR "]) },
    ({ keys, query }) =>
      Effect.sync(() => {
        const replaced = published({
          name: "@executor.executor.community/notion",
          title: "Notion",
          publishedAt: "2026-05-01T00:00:00.000Z",
        });
        const all = shuffled([...listings, replaced], keys);
        const official = rankPublisherListings(all, "executor.sh", query).map((item) => item.name);
        const community = rankPublisherListings(all, "acme.executor.community", query).map(
          (item) => item.name,
        );
        const catalog = rankPublisherListings(all, "executor.executor.community", query).map(
          (item) => item.name,
        );
        if (query === "") {
          expect(official).toEqual(["@executor.sh/company-brain", "@executor.sh/flighty"]);
          expect(community).toEqual([
            "@acme.executor.community/linear-sync",
            "@acme.executor.community/executor",
          ]);
          expect(catalog).toEqual([
            "@executor.executor.community/notion",
            "@executor.executor.community/gmail",
            "@executor.executor.community/linear",
            "@executor.executor.community/alpha-tool",
            "@executor.executor.community/beta",
            "@executor.executor.community/zeta-crm",
          ]);
        } else {
          expect(official).toEqual(["@executor.sh/company-brain"]);
          expect(community).toEqual(["@acme.executor.community/linear-sync"]);
          expect(catalog).toEqual(["@executor.executor.community/linear"]);
        }
        expect(rankPublisherListings(all, "nobody.dev", query)).toEqual([]);
        expect(rankPublisherListings(all, "executor.community", query)).toEqual([]);
        expect(publisherDisplay("executor.sh")).toEqual({ name: "executor.sh", kind: "official" });
        expect(publisherDisplay("executor.executor.community")).toEqual({
          name: "executor.executor.community",
          kind: "catalog",
        });
        expect(publisherDisplay("acme.executor.community")).toEqual({
          name: "acme.executor.community",
          kind: "community",
        });
        expect(publisherDisplay("dan.dev")).toEqual({ name: "dan.dev", kind: "domain" });
        expect(publisherCountLabel("acme.executor.community", 1)).toBe("1 published app");
        expect(publisherCountLabel("executor.sh", 12)).toBe("12 published apps");
        expect(publisherCountLabel("executor.executor.community", 1845)).toBe(
          "1,845 catalog templates",
        );

        const skillPack = published({
          name: "@acme.executor.community/ops-skills",
          title: "Ops Skills",
          description: "Runbooks for on-call teams.",
          publishedAt: "2026-06-01T00:00:00.000Z",
          skills: [
            {
              name: "postmortem-writer",
              description: "Draft blameless incident postmortems.",
              files: ["SKILL.md", "templates/blameless.md"],
              url: "https://api.executor.sh/api/registry/skill/did%3Aweb%3Atest/bafkreitest/postmortem-writer/",
            },
          ],
        });
        expect(isSkillsOnlyListing(skillPack)).toBe(true);
        expect(
          exploreSkillFileUrl(
            skillPack.skills![0]!,
            "templates/blameless.md",
            "https://api.executor.sh",
          ),
        ).toBe(
          "https://api.executor.sh/api/registry/skill/did%3Aweb%3Atest/bafkreitest/postmortem-writer/templates/blameless.md",
        );
        expect(
          exploreSkillFileUrl(skillPack.skills![0]!, "index.ts", "https://api.executor.sh"),
        ).toBeUndefined();
        expect(
          exploreSkillFileUrl(skillPack.skills![0]!, "SKILL.md", "https://other.example"),
        ).toBeUndefined();
        expect(
          exploreSkillFileUrl(
            {
              ...skillPack.skills![0]!,
              url: "https://api.executor.sh//evil.example/postmortem-writer/",
            },
            "SKILL.md",
            "https://api.executor.sh",
          ),
        ).toBeUndefined();
        expect(
          exploreSkillFileUrl(
            {
              ...skillPack.skills![0]!,
              url: "https://api.executor.sh/other/path/",
            },
            "SKILL.md",
            "https://api.executor.sh",
          ),
        ).toBeUndefined();
        expect(
          rankExplorePublications([skillPack, ...listings], "postmortem").featured.map(
            (item) => item.name,
          ),
        ).toEqual(["@acme.executor.community/ops-skills"]);
      }),
  ),
});
