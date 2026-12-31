import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { compareReleaseVersions } from "@executor-js/utils/release-version";
import { Effect, Schema } from "effect";
import { releaseChannels, type Channel } from "../src/contracts/release-channels.ts";
import {
  channelsMoved,
  checksNotPassed,
  continuesStable,
  decisionRefusals,
  newestOf,
  otherVersionsOfRun,
  previousOnChannel,
  verifiedPlatforms,
  type ReleaseStart,
  type RunJob,
  type StableFacts,
} from "../src/contracts/release-rules.ts";
import { feedNamesOf, formulaPath, homebrewFormula } from "../src/implementation/publication.ts";
import { nextBeta } from "../src/implementation/version.ts";
import declarations from "./release-channels.verifies.ts";

const upTo = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }));

const commit = "a".repeat(40);
const beta = "2.0.0-beta.120";
const byHand = { event: "workflow_dispatch", attempt: "1", actor: "someone" } as const;

const checksPassed = [
  "split",
  "build / decide",
  "publish",
  ...verifiedPlatforms.map((platform) => `verify / verify (${platform}, a-runner, *.tgz)`),
  "verify / proof",
].map((name) => ({ name, conclusion: "success" }));

const runUrl = "https://github.com/owner/repository/actions/runs";
const recorded = (version: string, run: string) => ({ version, run: `${runUrl}/${run}` });

const proven: StableFacts = {
  switchedOn: true,
  start: byHand,
  commit,
  betaCommit: commit,
  betaChecksNotPassed: checksNotPassed(checksPassed, []),
  newestStable: undefined,
  holdsNewestStable: true,
  newestBeta: beta,
  holdsNewestBeta: true,
};

const decided = (version: string, released: ReadonlyArray<string>) =>
  decisionRefusals({
    mode: "release",
    version,
    released,
    commitReleasedAs: undefined,
    workflowsAreTheCommits: true,
    publicationHeldBy: undefined,
    branch: "main",
    fromBeta: version.includes("-beta.") ? undefined : beta,
    stable: version.includes("-beta.") ? undefined : proven,
  });

const formulaClass = (formula: string | undefined) => /^class (\w+)/mu.exec(formula ?? "")?.[1];

tests(declarations, {
  "next-beta-passes-every-release": property(
    {
      line: upTo(3),
      betas: Schema.Array(upTo(300)).check(Schema.isBetweenLength(1, 5)),
      stable: Schema.UndefinedOr(Schema.Struct({ minor: upTo(4), patch: upTo(9) })),
    },
    ({ line, betas, stable }) =>
      Effect.sync(() => {
        const versions = [
          ...betas.map((beta) => `executor@2.${line}.0-beta.${beta}`),
          "2.0.0",
          "2.0.0-linux-x64",
          "1.6.13",
          ...(stable === undefined || (stable.minor === 0 && stable.patch === 0)
            ? []
            : [`2.${stable.minor}.${stable.patch}`]),
        ];
        const passed =
          stable !== undefined &&
          (stable.minor > line || (stable.minor === line && (line > 0 || stable.patch > 0)));
        const next = nextBeta(versions);
        expect(next).toBe(
          passed ? `2.${stable.minor + 1}.0-beta.1` : `2.${line}.0-beta.${Math.max(...betas) + 1}`,
        );
        expect(nextBeta(["2.0.0", "1.6.13"])).toBeUndefined();
      }),
  ),
  "each-channel-moves-only-its-own-names": property(
    {
      releases: Schema.Array(Schema.Literals(["beta", "stable", "raise"])).check(
        Schema.isBetweenLength(1, 12),
      ),
    },
    ({ releases }) =>
      Effect.sync(() => {
        const released = ["2.0.0", "2.0.0-beta.120"];
        const names = new Map<string, string>([
          ["image:latest", "1.6.13"],
          ["npm:latest", "1.6.13"],
          ["npm:beta", "2.0.0-beta.120"],
          ["image:beta", "2.0.0-beta.120"],
          [formulaPath("2.0.0-beta.120"), "2.0.0-beta.120"],
          ...[...feedNamesOf("beta")].map((name) => [name, "2.0.0-beta.120"] as const),
        ]);
        const namesOf = (channel: Channel, version: string) => [
          `npm:${releaseChannels[channel].npm}`,
          `image:${releaseChannels[channel].image}`,
          formulaPath(version, channel),
          ...feedNamesOf(channel),
        ];
        for (const kind of releases) {
          const newestStable = newestOf("latest", released);
          const next = nextBeta(released)!;
          const version =
            kind === "beta"
              ? next
              : kind === "raise"
                ? next.replace(
                    /^2\.(\d+)\.0-beta\.\d+$/u,
                    (_, minor: string) => `2.${Number(minor) + 1}.0-beta.1`,
                  )
                : newestStable === undefined
                  ? "2.0.1"
                  : newestStable.replace(/\d+$/u, (patch) => String(Number(patch) + 1));
          const beta = version.includes("-beta.");
          if (kind === "raise" && newestStable === undefined) {
            expect(decided(version, released).join("; ")).toContain(
              "until the first stable release",
            );
            continue;
          }
          expect(decided(version, released)).toEqual([]);

          const before = new Map(names);
          const betaNames = namesOf("beta", version).map((name) => before.get(name));
          const moved = channelsMoved(version, betaNames);
          const betaWasNewer = betaNames.some(
            (current) => current !== undefined && compareReleaseVersions(current, version) > 0,
          );
          expect(moved).toEqual(beta ? ["beta"] : betaWasNewer ? ["latest"] : ["latest", "beta"]);
          for (const channel of moved)
            for (const name of namesOf(channel, version)) names.set(name, version);
          for (const [name, current] of names) {
            const previous = before.get(name);
            if (previous === current) continue;
            expect(name).not.toBe("image:latest");
            expect(previous === undefined || compareReleaseVersions(previous, current) < 0).toBe(
              true,
            );
          }
          expect(names.get(`npm:${beta ? "beta" : "latest"}`)).toBe(version);
          expect(names.get("image:latest")).toBe("1.6.13");

          const stables = released.filter(
            (other) => other !== "2.0.0" && !other.includes("-beta."),
          );
          const betas = released.filter((other) => other.includes("-beta."));
          expect(previousOnChannel(version, released)).toBe(
            beta ? betas.at(-1) : (stables.at(-1) ?? (betaWasNewer ? undefined : betas.at(-1))),
          );
          released.push(version);
        }
        const sums = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"]
          .map((target) => `${"a".repeat(64)}  ./executor-2.0.1-${target}.tgz`)
          .join("\n");
        expect(formulaClass(homebrewFormula("2.0.1", sums).value)).toBe("Executor");
        expect(formulaClass(homebrewFormula("2.0.1", sums, "beta").value)).toBe("ExecutorBeta");
      }),
  ),
  "stable-only-from-a-proven-commit": property(
    {
      onStable: Schema.Literals(["none", "holds", "lacks"]),
      newestBeta: Schema.Literals([beta, "2.1.0-beta.1"]),
      holdsNewestBeta: Schema.Boolean,
      attempts: Schema.Literals([1, 2, 5]),
      brokenCheck: upTo(verifiedPlatforms.length),
      brokenAs: Schema.Literals(["failure", "cancelled", "skipped", "running", "missing"]),
    },
    (choice) =>
      Effect.sync(() => {
        const attempts = Array.from({ length: choice.attempts }, (_, index) =>
          recorded(beta, `7/attempts/${index + 1}`),
        );
        const refusals = (facts: {
          readonly switchedOn?: boolean;
          readonly start?: ReleaseStart | undefined;
          readonly branch?: string;
          readonly fromBeta?: string | undefined;
          readonly betaCommit?: string | undefined;
          readonly jobs?: ReadonlyArray<RunJob>;
          readonly alsoPublished?: ReadonlyArray<ReturnType<typeof recorded>>;
        }) => {
          const given = {
            switchedOn: true,
            start: byHand,
            branch: "main",
            fromBeta: beta,
            betaCommit: commit,
            jobs: checksPassed,
            alsoPublished: [],
            ...facts,
          };
          return decisionRefusals({
            mode: "release",
            version: "2.0.2",
            released: [
              "2.0.0",
              choice.newestBeta,
              ...(choice.onStable === "none" ? [] : ["2.0.1"]),
            ],
            commitReleasedAs: undefined,
            workflowsAreTheCommits: true,
            publicationHeldBy: undefined,
            branch: given.branch,
            fromBeta: given.fromBeta,
            stable: {
              switchedOn: given.switchedOn,
              start: given.start,
              commit,
              betaCommit: given.betaCommit,
              betaChecksNotPassed: checksNotPassed(
                given.jobs,
                otherVersionsOfRun([...attempts, ...given.alsoPublished], attempts.at(-1)),
              ),
              newestStable: choice.onStable === "none" ? undefined : "2.0.1",
              holdsNewestStable: choice.onStable === "holds",
              newestBeta: choice.newestBeta,
              holdsNewestBeta: choice.holdsNewestBeta,
            },
          });
        };
        const allowed =
          choice.newestBeta === "2.1.0-beta.1"
            ? choice.onStable === "holds"
            : choice.onStable !== "lacks" && choice.holdsNewestBeta;
        const ofAnotherRun = recorded("2.0.0-beta.121", "77/attempts/1");
        expect(refusals({}).length === 0).toBe(allowed);
        expect(refusals({ alsoPublished: [ofAnotherRun] })).toEqual(refusals({}));

        const checks = [...verifiedPlatforms.map((name) => `verify (${name},`), "proof"];
        const isBroken = (name: string) =>
          name.startsWith(`verify / ${checks[choice.brokenCheck]}`);
        const oneBroken = checksPassed.flatMap((job): ReadonlyArray<RunJob> =>
          !isBroken(job.name)
            ? [job]
            : choice.brokenAs === "missing"
              ? []
              : [{ ...job, conclusion: choice.brokenAs === "running" ? null : choice.brokenAs }],
        );
        for (const [fact, why] of [
          [{ switchedOn: false }, "stable releases are off"],
          [{ branch: "release/2.0.2" }, "a release is started from main"],
          [{ start: undefined }, "started by hand"],
          [{ start: { ...byHand, event: "push" } }, "started by hand"],
          [{ start: { ...byHand, event: "schedule" } }, "started by hand"],
          [{ start: { ...byHand, actor: "github-actions[bot]" } }, "started by hand"],
          [{ start: { ...byHand, actor: "" } }, "started by hand"],
          [{ start: { ...byHand, attempt: "2" } }, "started by hand"],
          [{ fromBeta: undefined }, "names the beta it is built from"],
          [{ fromBeta: "2.0.1" }, "names the beta it is built from"],
          [{ betaCommit: undefined }, "was published"],
          [{ betaCommit: "b".repeat(40) }, "was built from"],
          [{ jobs: oneBroken }, "did not pass its checks"],
          [{ jobs: [] }, "did not pass its checks"],
          [
            { alsoPublished: [recorded("2.0.0-beta.121", "7/attempts/2")] },
            "also published 2.0.0-beta.121",
          ],
        ] as const)
          expect(refusals(fact).join("; ")).toContain(why);
      }),
  ),
  "re-run-begins-no-stable-release": property(
    {
      version: Schema.Literals(["2.0.1", "2.1.0-beta.1"]),
      claim: Schema.Literals(["take", "hold", "refuse"]),
      attempt: Schema.Literals(["1", "2", "3", "no run"]),
    },
    ({ version, claim, attempt }) =>
      Effect.sync(() => {
        const given = { version, claim, attempt: attempt === "no run" ? undefined : attempt };
        expect(continuesStable(given)).toBe(
          version !== "2.0.1" || claim !== "take" || attempt === "1",
        );
      }),
  ),
});
