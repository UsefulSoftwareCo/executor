import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Option, Schema } from "effect";
import { findPublishedRelease } from "../src/implementation/published-releases.ts";
import declarations from "./published-releases.verifies.ts";

const feed = "executor-v2-desktop-updates";
const release = (tag_name: string, id: number) => ({ id, draft: false, tag_name, assets: [] });

const github = (tags: ReadonlyArray<string>) => (args: ReadonlyArray<string>) =>
  Effect.sync(() => {
    const size = Number(/[?&]per_page=(\d+)/u.exec(args[0] ?? "")?.[1] ?? 30);
    const listed = tags.map(release);
    const pages = Array.from({ length: Math.max(1, Math.ceil(listed.length / size)) }, (_, page) =>
      listed.slice(page * size, (page + 1) * size),
    );
    const read = args.includes("--paginate") ? pages : pages.slice(0, 1);
    return args.includes("--slurp") ? read : read.flat();
  });

const Count = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 350 }));

tests(declarations, {
  "found-however-many-are-newer": property({ newer: Count, older: Count }, ({ newer, older }) =>
    Effect.gen(function* () {
      const versions = (count: number, name: string) =>
        Array.from({ length: count }, (_, index) => `executor@${name}.${index}`);
      const others = [...versions(newer, "newer"), ...versions(older, "older")];
      const withFeed = [...others.slice(0, newer), feed, ...others.slice(newer)];

      const found = yield* findPublishedRelease(github(withFeed), "owner/repository", feed);
      expect(Option.map(found, ({ id, tag_name }) => ({ id, tag_name }))).toEqual(
        Option.some({ id: newer, tag_name: feed }),
      );
      expect(yield* findPublishedRelease(github(others), "owner/repository", feed)).toEqual(
        Option.none(),
      );
    }),
  ),
});
