import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import type { GithubOidcClaims } from "../src/contracts/proof-store.ts";
import { productStorePolicy } from "../src/contracts/product-store.ts";
import {
  candidateCadences,
  candidateDue,
  channelMayMove,
  channelMove,
  danglingAfter,
  decisionRefusals,
  publicationResumeLimit,
  publishOrder,
  releasePath,
  storePermissionProblems,
  publicationClaim,
  type CandidateCadence,
} from "../src/contracts/release-rules.ts";
import { candidateCadence } from "../src/contracts/release.ts";
import {
  exportProblems,
  privateDetailExamples,
  privateDetailProblems,
  publicExportAllowed,
  stampExport,
  stampedVersions,
} from "../src/contracts/public-export.ts";
import declarations from "./release-rules.verifies.ts";

const refs = [...productStorePolicy.writeRefs, "refs/heads/feature", "refs/pull/7/merge"] as const;
const workflows = [
  ...productStorePolicy.writeWorkflows,
  ".github/workflows/ci.yml",
  ".github/workflows/proof.yml",
] as const;
const events = [
  "push",
  "pull_request",
  "pull_request_target",
  "workflow_dispatch",
  "schedule",
] as const;
const repositories = [
  [productStorePolicy.repository, productStorePolicy.repositoryId],
  ["someone/else", "9"],
] as const;

const claimsOf = (choice: {
  readonly repository: number;
  readonly ref: number;
  readonly workflow: number;
  readonly workflowRef: number;
  readonly event: number;
}): GithubOidcClaims => {
  const [repository, repositoryId] = repositories[choice.repository]!;
  const ref = refs[choice.ref]!;
  const workflow = workflows[choice.workflow]!;
  return {
    repository,
    repository_id: repositoryId,
    repository_owner_id: productStorePolicy.repositoryOwnerId,
    ref,
    sha: "a".repeat(40),
    run_id: "1",
    run_attempt: "1",
    event_name: events[choice.event]!,
    job_workflow_ref: `${productStorePolicy.workflowPrefix}${workflow.slice(".github/workflows/".length)}@${refs[choice.workflowRef]!}`,
    workflow_ref: "",
    runner_environment: "self-hosted",
  };
};

const index = (size: number) =>
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: size - 1 }));

const versions = [
  "2.0.0-beta.7",
  "2.0.0-beta.8",
  "2.0.0-beta.10",
  "2.0.0",
  "2.1.0-beta.1",
  "next",
  "v2",
] as const;

const privateTops = ["notes/", ".github/", ".agents/", "secrets/", "e2e/"] as const;
const tops = [...publicExportAllowed.directories, ...privateTops, ""] as const;
const middles = ["", "src/", "deep/nested/", "x/.local/", "y/.reference/z/", "home/.ssh/"] as const;
const plainNames = ["index.ts", "README.md", "package.json", "token.ts", "keys.md"] as const;
const secretNames = [
  ".env",
  ".env.production",
  "server.pem",
  "deploy.key",
  "id_ed25519",
  "id_rsa.pub",
  "credentials.json",
  ".npmrc",
  "isrg-root-x1.pem",
] as const;
const names = [...plainNames, ...secretNames] as const;
const modes = ["100644", "100755", "120000", "160000"] as const;
const exception = publicExportAllowed.publicExceptions[0].path;

const privateFragments = [
  "https://store.someone-123.workers.dev/list",
  "see docs.pages.dev",
  "ssh to builder.tail1234.ts.net",
  "cd /home/alice/work",
  "open /Users/bob/project/",
] as const;
const publicFragments = [
  "Tailscale names it my-host.tail1234.ts.net",
  "the runner works in /home/runner/work",
  "https://products.executor.engineering",
  "workers.dev is Cloudflare's own domain",
  "the home page",
  "/home is a directory",
  "executor.sh/docs",
] as const;

const cadences = Object.keys(candidateCadences) as ReadonlyArray<CandidateCadence>;
const decisionVersions = [
  "2.0.0-beta.7",
  "2.0.0-beta.8",
  "2.0.0-beta.10",
  "2.0.0-beta.11",
  "v2",
] as const;
const decisionBetas = 4;
const decisionBranches = [undefined, "main", "release/2.0.1", "feature"] as const;
const hours = [undefined, 0, 1, 1.9, 2, 5.9, 6, 30] as const;
const publications = [
  undefined,
  { run: "101", url: "https://github.com/o/r/actions/runs/101", attempts: 1 },
  {
    run: "102",
    url: "https://github.com/o/r/actions/runs/102",
    attempts: publicationResumeLimit - 1,
  },
  {
    run: "103",
    url: "https://github.com/o/r/actions/runs/103",
    attempts: publicationResumeLimit,
  },
] as const;
const releaseVersions = ["2.0.0-beta.80", "2.0.0-beta.1001", "2.1.0", "3.0.0-beta.7"] as const;

tests(declarations, {
  "store-writes-only-from-the-pipeline": property(
    {
      repository: index(repositories.length),
      ref: index(refs.length),
      workflow: index(workflows.length),
      workflowRef: index(refs.length),
      event: index(events.length),
    },
    (choice) =>
      Effect.sync(() => {
        const claims = claimsOf(choice);
        const ours = choice.repository === 0;
        const writer =
          ours &&
          choice.event !== 1 &&
          choice.event !== 2 &&
          productStorePolicy.writeRefs.some((ref) => ref === claims.ref) &&
          choice.workflowRef === choice.ref &&
          productStorePolicy.writeWorkflows.some((file) => file === workflows[choice.workflow]);
        expect(storePermissionProblems(claims, "read").length === 0).toBe(ours);
        expect(storePermissionProblems(claims, "write").length === 0).toBe(writer);
      }),
  ),
  "path-by-what-must-be-built": property(
    { missing: Schema.Array(Schema.Boolean).check(Schema.isBetweenLength(0, 12)) },
    ({ missing }) =>
      Effect.sync(() => {
        const path = releasePath(missing.map((versioned) => ({ versioned })));
        expect(path).toBe(
          missing.length === 0 ? "promotion" : missing.every(Boolean) ? "restamped" : "inline",
        );
      }),
  ),
  "channels-never-move-back": property(
    { current: index(versions.length + 1), next: index(versions.length) },
    ({ current, next }) =>
      Effect.sync(() => {
        const from = current === versions.length ? undefined : versions[current]!;
        const to = versions[next]!;
        const rank = (version: string) => versions.indexOf(version as (typeof versions)[number]);
        const ordered = (version: string) => rank(version) <= 4;
        const allowed =
          from === undefined || (ordered(from) && ordered(to) && rank(from) <= rank(to));
        expect(channelMayMove(channelMove(from, to))).toBe(allowed);
      }),
  ),
  "publish-order-leaves-nothing-dangling": property(
    { finished: index(publishOrder.length + 1) },
    ({ finished }) =>
      Effect.sync(() => {
        expect(danglingAfter(publishOrder, finished)).toEqual([]);
        expect(publishOrder[0]?.step).toBe("preflight");
      }),
  ),
  "export-only-allowed-files": property(
    {
      top: index(tops.length),
      middle: index(middles.length),
      name: index(names.length),
      mode: index(modes.length),
      exact: index(publicExportAllowed.files.length + 2),
    },
    ({ top, middle, name, mode, exact }) =>
      Effect.sync(() => {
        const chosenMode = modes[mode]!;
        const path =
          exact === publicExportAllowed.files.length
            ? exception
            : exact === publicExportAllowed.files.length + 1
              ? `${tops[top]}${middles[middle]}${names[name]}`
              : publicExportAllowed.files[exact]!;
        const leaves = exportProblems([{ path, mode: chosenMode }]).length === 0;
        const plain = chosenMode === "100644" || chosenMode === "100755";
        if (!plain) expect(leaves).toBe(false);
        if (privateTops.some((directory) => path.startsWith(directory))) expect(leaves).toBe(false);
        if (/(?:^|\/)\.(?:local|reference|ssh)\//u.test(path)) expect(leaves).toBe(false);
        const secret = secretNames.some(
          (secretName) => path.endsWith(`/${secretName}`) || path === secretName,
        );
        if (secret && path !== exception) expect(leaves).toBe(false);
        if (path === exception || publicExportAllowed.files.some((file) => file === path))
          expect(leaves).toBe(plain);
        const inAllowedDirectory = publicExportAllowed.directories.some((directory) =>
          path.startsWith(directory),
        );
        if (inAllowedDirectory && plain && !secret && !/\.(?:local|reference|ssh)\//u.test(path))
          expect(leaves).toBe(true);
        if (!inAllowedDirectory && !publicExportAllowed.files.some((file) => file === path))
          expect(leaves).toBe(false);
      }),
  ),
  "export-names-its-version": property(
    {
      version: index(releaseVersions.length),
      before: index(4),
      neighbours: index(3),
    },
    ({ version, before, neighbours }) =>
      Effect.sync(() => {
        const wanted = releaseVersions[version]!;
        const packageJson = [
          "{",
          '  "name": "executor",',
          ...Array.from({ length: before }, (_, at) => `  "key${at}": "value ${at}",`),
          '  "version": "2.0.0-beta.79",',
          '  "engines": {',
          '    "version": "9.9.9"',
          "  },",
          '  "private": true',
          "}",
          "",
        ].join("\n");
        const workspace = (name: string, path: string, at: string) => [
          `    "${path}": {`,
          `      "name": "${name}",`,
          `      "version": "${at}",`,
          "    },",
        ];
        const lock = [
          "{",
          '  "workspaces": {',
          ...Array.from({ length: neighbours }, (_, at) =>
            workspace(`neighbour-${at}`, `packages/n${at}`, "2.0.0-beta.79"),
          ).flat(),
          ...workspace("executor", "apps/cli", "2.0.0-beta.79"),
          ...workspace("@executor-js/desktop", "apps/local/desktop", "2.0.0-beta.79"),
          "  },",
          "}",
          "",
        ].join("\n");
        const stamped = stampExport({ packageJson, lock }, wanted);
        expect(stamped.problems).toEqual([]);
        const value = stamped.value!;
        expect(stampedVersions(value)).toEqual({ packageJson: wanted, lock: wanted });
        const changed = (left: string, right: string) => {
          const a = left.split("\n");
          const b = right.split("\n");
          expect(a.length).toBe(b.length);
          return a.flatMap((line, at) => (line === b[at] ? [] : [[line, b[at]]]));
        };
        expect(changed(packageJson, value.packageJson)).toEqual([
          ['  "version": "2.0.0-beta.79",', `  "version": "${wanted}",`],
        ]);
        expect(changed(lock, value.lock)).toEqual([
          ['      "version": "2.0.0-beta.79",', `      "version": "${wanted}",`],
        ]);
        expect(value.lock.indexOf(`"version": "${wanted}"`)).toBeGreaterThan(
          value.lock.indexOf('"apps/cli"'),
        );
      }),
  ),
  "due-release-starts-on-push": property(
    {
      sinceRelease: index(hours.length),
      headIsCandidate: Schema.Boolean,
    },
    (choice) =>
      Effect.sync(() => {
        const rule = candidateCadences[candidateCadence];
        const elapsed = hours[choice.sinceRelease];
        const decision = candidateDue(candidateCadence, {
          event: "push",
          hoursSinceRelease: elapsed,
          hoursSinceCandidate: elapsed,
          headIsCandidate: choice.headIsCandidate,
          headIsReleased: false,
          releaseRunning: false,
          unfinishedPublication: undefined,
        });
        const due = elapsed === undefined || elapsed >= rule.everyHours;
        expect(decision.release).toBe(due);
        expect(decision.build).toBe(due && !choice.headIsCandidate);
      }),
  ),
  "candidate-cadence": property(
    {
      cadence: index(cadences.length),
      event: index(2),
      sinceRelease: index(hours.length),
      sinceCandidate: index(hours.length),
      headIsCandidate: Schema.Boolean,
      headIsReleased: Schema.Boolean,
      releaseRunning: Schema.Boolean,
      unfinished: index(publications.length),
    },
    (choice) =>
      Effect.sync(() => {
        const cadence = cadences[choice.cadence]!;
        const rule = candidateCadences[cadence];
        const event = choice.event === 0 ? "push" : "schedule";
        const unfinishedPublication = publications[choice.unfinished];
        const facts = {
          event,
          hoursSinceRelease: hours[choice.sinceRelease],
          hoursSinceCandidate: hours[choice.sinceCandidate],
          headIsCandidate: choice.headIsCandidate,
          headIsReleased: choice.headIsReleased,
          releaseRunning: choice.releaseRunning,
          unfinishedPublication,
        } as const;
        const decision = candidateDue(cadence, facts);
        const elapsed =
          rule.since === "release" ? facts.hoursSinceRelease : facts.hoursSinceCandidate;
        const triggers: ReadonlyArray<string> = rule.triggers;
        const acting = triggers.includes(event) && !facts.releaseRunning;
        const resumable =
          unfinishedPublication !== undefined &&
          unfinishedPublication.attempts < publicationResumeLimit;
        const due =
          acting &&
          unfinishedPublication === undefined &&
          !facts.headIsReleased &&
          (elapsed === undefined || elapsed >= rule.everyHours);
        expect({
          build: decision.build,
          release: decision.release,
          resume: decision.resume,
          stalled: decision.stalled,
        }).toEqual({
          build: due && !facts.headIsCandidate,
          release: due && rule.releaseWhenReady,
          resume: acting && resumable ? unfinishedPublication.run : undefined,
          stalled: acting && unfinishedPublication !== undefined && !resumable,
        });
        expect(cadences).toContain(candidateCadence);
      }),
  ),
  "publication-held-by-one-run": property({ held: index(4), run: index(3) }, ({ held, run }) =>
    Effect.sync(() => {
      const runs = ["701", "702", "by hand"] as const;
      const holder = held === 3 ? undefined : { run: runs[held]! };
      const claim = publicationClaim(holder, runs[run]!);
      expect(claim).toBe(
        holder === undefined ? "take" : holder.run === runs[run] ? "hold" : "refuse",
      );
    }),
  ),
  "decided-before-building": property(
    {
      version: index(decisionVersions.length),
      released: Schema.Array(index(decisionVersions.length)).check(Schema.isBetweenLength(0, 5)),
    },
    (choice) =>
      Effect.sync(() => {
        const version = decisionVersions[choice.version]!;
        const released = choice.released.map((at) => decisionVersions[at]!);
        const rank = (value: string) => decisionVersions.indexOf(value as never);
        const orderable = rank(version) < decisionBetas;
        const takenOrPassed = released.some(
          (value) => rank(value) < decisionBetas && rank(value) >= rank(version),
        );
        const free = orderable && !takenOrPassed && !released.includes(version);
        for (const mode of ["candidate", "release"] as const)
          for (const commitReleased of [false, true])
            for (const publicationHeld of [false, true])
              for (const workflowsAreTheCommits of [false, true])
                for (const branch of decisionBranches) {
                  const refusals = decisionRefusals({
                    mode,
                    version,
                    released,
                    commitReleasedAs: commitReleased ? "2.0.0-beta.7" : undefined,
                    workflowsAreTheCommits,
                    publicationHeldBy: publicationHeld
                      ? "https://github.com/o/r/actions/runs/701"
                      : undefined,
                    branch,
                    fromBeta: undefined,
                    stable: undefined,
                  });
                  const allowed =
                    free &&
                    !(mode === "release" && commitReleased) &&
                    !(mode === "release" && publicationHeld) &&
                    workflowsAreTheCommits &&
                    (branch === undefined || branch === "main");
                  expect(refusals.length === 0).toBe(allowed);
                }
      }),
  ),
  "export-no-private-details": property(
    {
      fragments: Schema.Array(index(privateFragments.length + publicFragments.length)).check(
        Schema.isBetweenLength(1, 4),
      ),
    },
    ({ fragments }) =>
      Effect.sync(() => {
        const chosen = fragments.map((at) => [...privateFragments, ...publicFragments][at]!);
        const text = chosen.join(" and ");
        const problems = privateDetailProblems([{ path: "README.md", line: 3, text }]);
        const inExamples = privateDetailProblems([
          { path: privateDetailExamples[0].path, line: 3, text },
        ]);
        expect(inExamples).toEqual([]);
        expect(privateDetailExamples.map((example) => example.path)).toEqual([
          "ci/test/release-rules.test.ts",
          "ci/test/public-export-check.test.ts",
        ]);
        const anyPrivate = chosen.some((fragment) =>
          privateFragments.some((candidate) => candidate === fragment),
        );
        expect(problems.length > 0).toBe(anyPrivate);
        for (const problem of problems) expect(problem.startsWith("README.md:3 holds ")).toBe(true);
      }),
  ),
});
