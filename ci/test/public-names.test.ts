import { NodeServices } from "@effect/platform-node";
import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { publicNames } from "../testing/public-names.ts";
import declarations from "./public-names.verifies.ts";

const today = {
  npm: { latest: "1.6.14", beta: "2.0.0-beta.120" },
  image: { latest: "1.6.14", beta: "2.0.0-beta.120" },
  formula: { "executor-beta": "2.0.0-beta.120" },
  githubLatest: "v1.6.14",
};
const feedFiles = (channel: string) =>
  ["-linux-arm64", "-linux", "-mac", ""].map(
    (system) => `feed executor-v2-${channel}${system}.yml`,
  );
const namesOf = {
  beta: ["npm beta", "image beta", "formula executor-beta", ...feedFiles("beta")],
  next: ["npm next", "image next", "formula executor-next", ...feedFiles("next")],
  stable: ["npm latest", "image 2", "formula executor", ...feedFiles("latest")],
};
const stableMoves = [...namesOf.stable, ...namesOf.beta];

const publishInTurn = (
  releases: ReadonlyArray<{ readonly version: string; readonly moves: ReadonlyArray<string> }>,
) =>
  Effect.gen(function* () {
    const names = yield* publicNames(today);
    for (const { version, moves } of releases) {
      const before = names.all();
      expect(yield* names.publish(version)).toBe("published");
      expect(names.all()).toEqual({
        ...before,
        ...Object.fromEntries(moves.map((name) => [name, version])),
      });
      expect(names.all()).toMatchObject({
        "image latest": "1.6.14",
        "GitHub latest release": "v1.6.14",
      });
    }
    expect(names.fullReleases()).toEqual(
      releases.flatMap(({ version }) =>
        version.includes("-beta.") ? [] : [`executor@${version}`],
      ),
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie);

tests(declarations, {
  "preview-moves-only-preview-names": property(
    {},
    () =>
      publishInTurn([
        { version: "2.0.0-beta.121", moves: namesOf.beta },
        { version: "2.0.1", moves: stableMoves },
        { version: "2.1.0-beta.1", moves: namesOf.next },
        { version: "2.1.0-beta.2", moves: namesOf.next },
      ]),
    { runs: 1 },
  ),
  "stable-leaves-executor-1-its-names": property(
    {},
    () =>
      publishInTurn([
        { version: "2.0.1", moves: stableMoves },
        { version: "2.1.0-beta.1", moves: namesOf.next },
        { version: "2.0.2", moves: stableMoves },
        { version: "2.1.0", moves: [...stableMoves, ...namesOf.next] },
      ]),
    { runs: 1 },
  ),
});
