import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Redacted, Result, Schema } from "effect";
import { SecureRandom, Signature } from "effect/crypto";
import { Jwk, Jwt } from "effect/jose";
import {
  CommitSha,
  EvidenceId,
  countsOf,
  contractRelation,
  manifestProblems,
  manifestVerdictOf,
  verdictOf,
  type EvidenceItem,
  type ProofManifest,
} from "../src/contracts/proof-manifest.ts";
import {
  GithubOidcClaims,
  githubOidcIssuer,
  proofOidcAudience,
  proofUploadPolicy,
} from "../src/contracts/proof-store.ts";
import {
  continuationProblems,
  creationProblems,
  verifyGithubOidcToken,
} from "../src/implementation/proof-upload-authorization.ts";
import {
  notStoredLocation,
  proofCommentBounds,
  proofStatus,
  renderProofComment,
  storedLocation,
} from "../src/implementation/proof-comment.ts";
import type { BundleToken } from "../src/contracts/proof-store.ts";
import type { GateReport } from "../src/contracts/gate.ts";
import { manifestGateOf } from "../src/implementation/gate/report.ts";
import { refusalReading } from "../src/implementation/proof-publish.ts";
import declarations from "./proof-trust.verifies.ts";

const sha = (digit: string) => Schema.decodeUnknownSync(CommitSha)(digit.repeat(40));
const hash = "a".repeat(64);
const statuses = ["passed", "failed", "skipped", "not-run", "evidence-missing"] as const;
const verdicts = ["pass", "fail", "inconclusive"] as const;

const item = (index: number, status: EvidenceItem["status"], emptyAfter: boolean): EvidenceItem => {
  const name = `item-${index}`;
  return {
    id: Schema.decodeUnknownSync(EvidenceId)(name),
    feature: "feature",
    type: "screenshot-pair",
    surface: "web",
    caption: name,
    pair: { expected: "changed" },
    status,
    files: [
      {
        role: "before",
        path: `evidence/${name}/before.png`,
        sha256: hash,
        bytes: 10,
        mediaType: "image/png",
      },
      {
        role: "after",
        path: `evidence/${name}/after.png`,
        sha256: hash,
        bytes: emptyAfter ? 0 : 10,
        mediaType: "image/png",
      },
    ],
  };
};

const manifestOf = (
  evidence: ReadonlyArray<EvidenceItem>,
  subject: ProofManifest["subject"] = { _tag: "PullRequest", number: 42 },
): ProofManifest => {
  const rehearsal = subject._tag !== "PullRequest";
  const ref =
    subject._tag === "PullRequest"
      ? `refs/pull/${subject.number}/merge`
      : `refs/heads/${subject.branch}`;
  return {
    schema: "executor-proof/v1",
    repository: proofUploadPolicy.repository,
    subject,
    commits: { head: rehearsal ? sha("3") : sha("1"), base: sha("2"), tested: sha("3") },
    run: {
      id: "9001",
      attempt: 1,
      event: rehearsal ? "push" : "pull_request",
      ref,
      workflowRef: `${proofUploadPolicy.workflowPrefix}proof.yml@${ref}`,
      url: "https://github.com/UsefulSoftwareCo/executor-next/actions/runs/9001",
    },
    builtAt: "2026-11-25T00:00:00.000Z",
    features: [{ id: "feature", title: "Feature", plannedBecause: [] }],
    evidence,
    contractDiff: { root: "surface", base: sha("2"), head: sha("1"), surfaces: [] },
    checks: [],
    timings: [],
    sizes: [],
    counts: countsOf(evidence),
    verdict: verdictOf(evidence, []),
    viewer: { path: "index.html", sha256: hash, bytes: 10 },
  };
};

const claimsFor = (manifest: ProofManifest): GithubOidcClaims => {
  const workflow = "proof.yml";
  return {
    repository: proofUploadPolicy.repository,
    repository_id: proofUploadPolicy.repositoryId,
    repository_owner_id: proofUploadPolicy.repositoryOwnerId,
    ref: manifest.run.ref,
    sha: manifest.commits.tested,
    run_id: manifest.run.id,
    run_attempt: String(manifest.run.attempt),
    event_name: manifest.run.event,
    job_workflow_ref: `${proofUploadPolicy.workflowPrefix}${workflow}@${manifest.run.ref}`,
    workflow_ref: `${proofUploadPolicy.workflowPrefix}${workflow}@${manifest.run.ref}`,
    runner_environment: "github-hosted",
  };
};

const changes = {
  repository: (claims: GithubOidcClaims) => ({ ...claims, repository: "someone/fork" }),
  "repository id": (claims: GithubOidcClaims) => ({ ...claims, repository_id: "1" }),
  "repository owner": (claims: GithubOidcClaims) => ({ ...claims, repository_owner_id: "2" }),
  commit: (claims: GithubOidcClaims) => ({ ...claims, sha: "f".repeat(40) }),
  ref: (claims: GithubOidcClaims) => ({ ...claims, ref: "refs/pull/43/merge" }),
  run: (claims: GithubOidcClaims) => ({ ...claims, run_id: "9002" }),
  attempt: (claims: GithubOidcClaims) => ({ ...claims, run_attempt: "2" }),
  event: (claims: GithubOidcClaims) => ({ ...claims, event_name: "workflow_dispatch" }),
  workflow: (claims: GithubOidcClaims) => ({
    ...claims,
    job_workflow_ref: `${proofUploadPolicy.workflowPrefix}other.yml@${claims.ref}`,
  }),
  runner: (claims: GithubOidcClaims) => ({ ...claims, runner_environment: "self-hosted" }),
} as const;
const changeNames = Object.keys(changes) as Array<keyof typeof changes>;

const crypto = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));
const SignedClaims = Schema.Struct({
  ...GithubOidcClaims.fields,
  iss: Schema.String,
  aud: Schema.String,
  iat: Schema.Number,
  exp: Schema.Number,
});

tests(declarations, {
  "comment-bounded-for-any-plan": property(
    {
      size: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600 })),
      text: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_000 })),
      stored: Schema.Boolean,
      touched: Schema.Boolean,
    },
    ({ size, text, stored, touched }) =>
      Effect.sync(() => {
        const long = (seed: string) => `${seed} ${"x".repeat(text)}`;
        const many = <A>(make: (index: number) => A) =>
          Array.from({ length: size }, (_, index) => make(index));
        const evidence = many((index) => ({
          ...item(index, statuses[index % statuses.length]!, false),
          caption: long(`item ${index}`),
          detail: long(`detail ${index}`),
          files: [
            ...item(index, "passed", false).files,
            {
              role: "video",
              path: `evidence/item-${index}/${"v".repeat(Math.min(text, 200))}.webm`,
              sha256: hash,
              bytes: 10,
              mediaType: "video/webm",
            },
            {
              role: "poster",
              path: `evidence/item-${index}/poster.png`,
              sha256: hash,
              bytes: 10,
              mediaType: "image/png",
            },
          ],
        })) as ReadonlyArray<EvidenceItem>;
        const steps = many((index) => ({
          id: `step-${index}`,
          title: long(`step ${index}`),
          group: "checks",
          outcome: index % 2 === 0 ? "failed" : "passed",
          startedAtMs: 0,
          durationMs: 1_000,
          inputs: { key: "k", fineKey: "k", fineWouldReuse: false },
          reproduce: long("bun run"),
          next: long("next"),
          log: long("log"),
        }));
        const gate = {
          schema: "executor-gate-report/v1",
          commits: { head: sha("1"), base: sha("2"), tested: sha("3") },
          tree: sha("4"),
          platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
          startedAt: "2026-11-26T00:00:00.000Z",
          totalMs: 1_000,
          steps,
          tests: {
            passed: size,
            failed: size,
            seed: 1,
            replay: long("replay"),
            files: many((index) => ({
              file: long(`file ${index}`),
              passed: 1,
              failed: 1,
              durationMs: 1,
            })),
            failures: many((index) => ({
              file: long(`file ${index}`),
              name: long(`test ${index}`),
              errors: [long("error"), long("error")],
              replay: long("replay"),
            })),
            breaches: many((index) => long(`breach ${index}`)),
          },
          admissions: many((index) => ({
            kind: "journeys",
            file: long(`journeys/test/f${index}.journey.ts`),
            journey: long(`journey ${index}`),
            key: "k",
            state: (["pending", "failed", "unfinishable", "admitted"] as const)[index % 4],
            units: 6,
            done: 1,
            ranHere: 1,
            runningLater: 1,
            failedRuns: 1,
            reproduce: long("reproduce"),
            detail: long("detail"),
          })),
          journeys: many((index) => ({
            side: index % 2 === 0 ? "after" : "before",
            commit: sha("1"),
            shard: index,
            outcomes: [{ journey: `j${index}`, status: "passed" }],
            buildMs: 1,
            runMs: 1,
            isolation: long("isolation"),
            overlays: [],
          })),
          proofCode: { touched, paths: many((index) => long(`path ${index}`)) },
          verdict: "fail",
        };
        const manifest = {
          ...manifestOf(evidence),
          checks: many((index) => ({ name: long(`check ${index}`), status: "failed" })),
          timings: many((index) => ({ name: long(`timing ${index}`), headMs: index + 1 })),
          sizes: many((index) => ({ name: long(`size ${index}`), headBytes: index + 1 })),
          contractDiff: {
            root: "surface",
            base: sha("2"),
            head: sha("1"),
            surfaces: many((index) => ({
              surface: long(`surface ${index}`),
              added: many((line) => long(`added ${line}`)),
              removed: many((line) => long(`removed ${line}`)),
            })),
          },
          plan: {
            considered: size,
            planned: many((index) => ({
              journey: long(`journey ${index}`),
              because: [long("because")],
              expectedChanged: [long("checkpoint")],
            })),
            notAffected: 0,
            proofCode: { touched, paths: [], pathCount: 0 },
          },
          gate: manifestGateOf(gate as unknown as GateReport),
        } as unknown as ProofManifest;
        const location = stored
          ? storedLocation("t".repeat(43) as BundleToken)
          : notStoredLocation("https://github.com/o/r/actions/runs/1", long("refused"));
        const body = renderProofComment({ manifest, location, pullRequestHead: sha("1") });
        expect(body.length).toBeLessThanOrEqual(proofCommentBounds.characters);
      }),
  ),
  "one-verdict-everywhere": property(
    {
      gateVerdict: Schema.Literals(["pass", "fail"]),
      statuses: Schema.Array(Schema.Literals(statuses)).check(Schema.isBetweenLength(0, 8)),
      touched: Schema.Boolean,
      openAdmissions: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 400 })),
    },
    ({ gateVerdict, statuses: chosen, touched, openAdmissions }) =>
      Effect.sync(() => {
        const evidence = chosen.map((status, index) => item(index, status, false));
        const base = manifestOf(evidence);
        const gate = {
          ...manifestGateOf({
            schema: "executor-gate-report/v1",
            commits: base.commits,
            tree: "4".repeat(40),
            platform: { os: "linux", arch: "x64", node: "24", bun: "1", cpus: 16 },
            startedAt: "2026-11-26T00:00:00.000Z",
            totalMs: 1_000,
            steps: [],
            admissions: Array.from({ length: openAdmissions }, (_, index) => ({
              kind: "journeys",
              file: `journeys/test/f${index}.journey.ts`,
              key: "k",
              state: "pending",
              units: 6,
              done: 0,
              ranHere: 0,
              runningLater: 0,
              failedRuns: 0,
              reproduce: "bun run ci gate admission",
            })),
            proofCode: { touched, paths: touched ? ["ci/src/commands/gate.ts"] : [] },
            verdict: gateVerdict,
          } as unknown as GateReport),
        };
        const plan = {
          considered: evidence.length,
          planned: [],
          notAffected: 0,
          proofCode: { touched, paths: [], pathCount: 0 },
        };
        const decided = manifestVerdictOf({
          gate,
          evidence,
          checks: [],
          plan,
          proofCodeTouched: touched,
        });
        const manifest = { ...base, gate, plan, ...decided } as unknown as ProofManifest;
        expect(manifest.verdict).toBe(gateVerdict);
        expect(manifestProblems(manifest).filter((problem) => problem.includes("verdict"))).toEqual(
          [],
        );
        const status = proofStatus(manifest);
        expect(status.state).toBe(gateVerdict === "pass" ? "success" : "failure");
        expect(status.description.startsWith(gateVerdict === "pass" ? "Passed" : "Failed")).toBe(
          true,
        );
        const heading = renderProofComment({
          manifest,
          location: storedLocation("t".repeat(43) as BundleToken),
          pullRequestHead: manifest.commits.head,
        })
          .split("\n")
          .find((line) => line.startsWith("### "))!;
        expect(heading).toContain(gateVerdict === "pass" ? "Proof passed" : "Proof failed");
        expect(heading.includes("needs its owner's review")).toBe(touched);
        const own = verdictOf(evidence, [], plan, touched);
        const { verdictFrom: _decidedBy, ...unmarked } = manifest;
        expect(
          manifestProblems({ ...unmarked, verdict: own } as ProofManifest).filter((problem) =>
            problem.includes("verdict"),
          ),
        ).toEqual([]);
        if (own !== gateVerdict)
          expect(
            manifestProblems({ ...manifest, verdict: own }).some((problem) =>
              problem.includes("the gate decided"),
            ),
          ).toBe(true);
      }),
  ),
  "refused-only-when-the-store-refuses": property(
    {
      store: Schema.Literals(["same", "earlier", "unknown", "unreachable"]),
      history: Schema.Array(Schema.String.check(Schema.isPattern(/^[0-9a-f]{16}$/u))).check(
        Schema.isBetweenLength(0, 5),
      ),
    },
    ({ store, history }) =>
      Effect.sync(() => {
        const record = {
          version: "executor-proof/v1",
          fingerprint: "a".repeat(16),
          previous: history,
        };
        const earlier = history[0];
        const fingerprint =
          store === "same"
            ? record.fingerprint
            : store === "earlier" && earlier !== undefined
              ? earlier
              : "f".repeat(16);
        const relation = contractRelation({ version: record.version, fingerprint }, record);
        const expected =
          store === "same"
            ? "same"
            : store === "earlier" && earlier !== undefined
              ? "behind"
              : "newer-or-other";
        if (store !== "unreachable") expect(relation).toBe(expected);
        const reading = refusalReading({
          refusal: "Creating the bundle was refused (400): The manifest does not match",
          store: store === "unreachable" ? undefined : { version: record.version, fingerprint },
          record,
        });
        expect(reading.includes("is behind")).toBe(
          store !== "unreachable" && expected === "behind",
        );
        expect(reading).toContain("Creating the bundle was refused (400)");
      }),
  ),
  "verdict-follows-evidence": property(
    {
      items: Schema.Array(
        Schema.Struct({ status: Schema.Literals(statuses), emptyAfter: Schema.Boolean }),
      ).check(Schema.isBetweenLength(0, 5)),
    },
    ({ items }) =>
      Effect.sync(() => {
        const evidence = items.map((entry, index) => item(index, entry.status, entry.emptyAfter));
        const expected = items.some((entry) => entry.status === "failed")
          ? "fail"
          : items.length > 0 &&
              items.every((entry) => entry.status === "passed" && !entry.emptyAfter)
            ? "pass"
            : "inconclusive";
        expect(verdictOf(evidence, [])).toBe(expected);
        const manifest = manifestOf(evidence);
        expect(manifestProblems({ ...manifest, verdict: expected })).not.toContain(
          `the verdict says ${expected} but the evidence gives ${expected}`,
        );
        for (const stated of verdicts.filter((verdict) => verdict !== expected))
          expect(manifestProblems({ ...manifest, verdict: stated })).toContain(
            `the verdict says ${stated} but the evidence gives ${expected}`,
          );
      }),
  ),
  "upload-only-from-its-run": property(
    {
      change: Schema.Literals(["none", ...changeNames]),
      subject: Schema.Literals(["pull request", "gate-rehearsal", "main"]),
    },
    ({ change, subject }) =>
      Effect.sync(() => {
        const manifest = manifestOf(
          [item(0, "passed", false)],
          subject === "pull request"
            ? { _tag: "PullRequest", number: 42 }
            : { _tag: "Rehearsal", branch: subject, postedOn: 42 },
        );
        const honest = claimsFor(manifest);
        const claims = change === "none" ? honest : changes[change](honest);
        const allowedSubject = subject === "pull request";
        expect(creationProblems(claims, manifest).length === 0).toBe(
          change === "none" && allowedSubject,
        );
        const pending = { runId: "9001", runAttempt: "1", createdAt: "", manifest: "" };
        const continuing = ["none", "commit", "ref", "event", "workflow"].includes(change);
        expect(continuationProblems(claims, pending).length === 0).toBe(continuing);
      }),
  ),
  "token-only-for-proof-audience": property(
    {
      audience: Schema.Literals([proofOidcAudience, "https://example.test", "executor-proof"]),
      issuer: Schema.Literals([githubOidcIssuer, "https://token.elsewhere.example"]),
      signer: Schema.Literals(["in the key set", "another key"]),
    },
    ({ audience, issuer, signer }) =>
      Effect.gen(function* () {
        const listed = yield* Jwk.generateKeyPair({ algorithm: "RS256", kid: "listed" });
        const other = yield* Jwk.generateKeyPair({ algorithm: "RS256", kid: "listed" });
        const signing = signer === "in the key set" ? listed : other;
        const privateKey = yield* Jwk.importPrivate(signing.privateKey, "RS256");
        const claims = claimsFor(manifestOf([item(0, "passed", false)]));
        const token = yield* Jwt.sign(
          SignedClaims,
          { ...claims, iss: issuer, aud: audience, iat: 0, exp: 300 },
          privateKey,
          { kid: "listed" },
        );
        const result = yield* verifyGithubOidcToken(Redacted.value(token), {
          keys: [listed.publicKey],
        }).pipe(Effect.result);
        const accepted =
          audience === proofOidcAudience &&
          issuer === githubOidcIssuer &&
          signer === "in the key set";
        expect(Result.isSuccess(result)).toBe(accepted);
        if (Result.isSuccess(result)) expect(result.success.run_id).toBe(claims.run_id);
      }).pipe(Effect.provide(crypto)),
    { runs: 12 },
  ),
});
