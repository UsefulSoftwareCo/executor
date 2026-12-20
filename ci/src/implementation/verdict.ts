import { createHash } from "node:crypto";
import {
  Clock,
  Config,
  Console,
  DateTime,
  Effect,
  Option,
  Redacted,
  Ref,
  Result,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { inflateRawSync } from "node:zlib";
import { GateReportJson } from "../contracts/gate.ts";
import { ProofManifest } from "../contracts/proof-manifest.ts";
import {
  bundleOf,
  decide,
  gateCheckName,
  gateReportArtifact,
  gateWorkflowFile,
  afterFailure,
  noFacts,
  ofAskedRun,
  otherRunNotes,
  type Cause,
  outageNote,
  proofStatusContext,
  runIdOf,
  short,
  storedGateReport,
  verdictWaiting,
  type Annotation,
  type ArtifactReport,
  type GateCheck,
  type Outage,
  type RunEvent,
  type ProofStatus,
  type PullFacts,
  type RunFacts,
  type StoredReport,
  type Verdict,
  type VerdictFacts,
} from "../contracts/verdict.ts";

export class VerdictFailed extends Schema.TaggedError<VerdictFailed>()("VerdictFailed", {
  message: Schema.String,
}) {}

class GithubTrouble extends Schema.TaggedError<GithubTrouble>()("GithubTrouble", {
  status: Schema.optionalKey(Schema.Number),
  rateLimited: Schema.Boolean,
  detail: Schema.String,
}) {}

const troubleOf = (status: number, headers: Readonly<Record<string, string>>, text: string) =>
  new GithubTrouble({
    status,
    rateLimited: headers["x-ratelimit-remaining"] === "0",
    detail: text,
  });

const noAnswer = (error: unknown) =>
  new GithubTrouble({ rateLimited: false, detail: String(error).slice(0, 200) });

export type Patience = { readonly deadlineMs: number; readonly intervalMs: number };

const CheckRuns = Schema.Struct({
  check_runs: Schema.Array(
    Schema.Struct({
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
      started_at: Schema.NullOr(Schema.String),
      completed_at: Schema.NullOr(Schema.String),
      details_url: Schema.NullOr(Schema.String),
      html_url: Schema.NullOr(Schema.String),
      app: Schema.NullOr(Schema.Struct({ slug: Schema.String })),
    }),
  ),
});

const Statuses = Schema.Array(
  Schema.Struct({
    context: Schema.String,
    state: Schema.String,
    description: Schema.NullOr(Schema.String),
    target_url: Schema.NullOr(Schema.String),
    created_at: Schema.String,
  }),
);

const Pull = Schema.Struct({
  number: Schema.Number,
  state: Schema.String,
  merged: Schema.Boolean,
  draft: Schema.Boolean,
  mergeable: Schema.NullOr(Schema.Boolean),
  mergeable_state: Schema.String,
  head: Schema.Struct({ sha: Schema.String, ref: Schema.String }),
});

const CommitPulls = Schema.Array(
  Schema.Struct({
    number: Schema.Number,
    state: Schema.String,
    head: Schema.Struct({ sha: Schema.String }),
  }),
);

const Run = Schema.Struct({
  id: Schema.Number,
  run_attempt: Schema.Number,
  event: Schema.String,
  head_sha: Schema.String,
  status: Schema.NullOr(Schema.String),
  conclusion: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  run_started_at: Schema.optionalKey(Schema.String),
  html_url: Schema.String,
});

const Runs = Schema.Struct({ workflow_runs: Schema.Array(Run) });

const Annotations = Schema.Array(
  Schema.Struct({
    annotation_level: Schema.NullOr(Schema.String),
    title: Schema.NullOr(Schema.String),
    message: Schema.NullOr(Schema.String),
  }),
);

const Contents = Schema.Struct({ content: Schema.optionalKey(Schema.String) });

const Artifacts = Schema.Struct({
  artifacts: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      expired: Schema.Boolean,
      created_at: Schema.NullOr(Schema.String),
      archive_download_url: Schema.String,
    }),
  ),
});

const RateLimit = Schema.Struct({
  resources: Schema.Struct({
    core: Schema.Struct({ remaining: Schema.Number, reset: Schema.Number }),
  }),
});

const Commit = Schema.Struct({ sha: Schema.String });

export type Counts = {
  readonly requests: number;
  readonly notModified: number;
  readonly storeReads: number;
};

const describeRequest = (path: string) => `GET ${path.replace(/\?.*$/u, "")}`;

const makeGithub = (input: {
  readonly repository: string;
  readonly apiUrl: string;
  readonly token: Redacted.Redacted<string>;
  readonly patience: Patience;
}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const outage = yield* Ref.make<Outage | undefined>(undefined);
    const outages = yield* Ref.make<ReadonlyArray<string>>([]);
    const patiently = <A, R>(
      what: string,
      attempt: Effect.Effect<A, GithubTrouble | VerdictFailed, R>,
    ) =>
      Effect.gen(function* () {
        for (;;) {
          const answered = yield* attempt.pipe(
            Effect.timeoutOption(`${verdictWaiting.requestSeconds} seconds`),
            Effect.result,
          );
          const nowMs = yield* Clock.currentTimeMillis;
          if (Result.isSuccess(answered) && Option.isSome(answered.success)) {
            const was = yield* Ref.get(outage);
            if (was !== undefined) {
              const note = outageNote(was, nowMs);
              yield* Ref.set(outage, undefined);
              yield* Ref.update(outages, (list) => [...list, note]);
              yield* Console.error(`verdict: GitHub answers again; ${note}`);
            }
            return answered.success.value;
          }
          if (Result.isFailure(answered) && Schema.is(VerdictFailed)(answered.failure))
            return yield* answered.failure;
          const trouble = Result.isFailure(answered)
            ? answered.failure
            : new GithubTrouble({
                rateLimited: false,
                detail: `no answer within ${verdictWaiting.requestSeconds} s`,
              });
          const next = afterFailure({
            outage: yield* Ref.get(outage),
            answer: {
              status: Schema.is(GithubTrouble)(trouble) ? trouble.status : undefined,
              rateLimited: Schema.is(GithubTrouble)(trouble) ? trouble.rateLimited : false,
              detail: Schema.is(GithubTrouble)(trouble) ? trouble.detail : "",
            },
            what,
            nowMs,
            nowIso: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
            deadlineMs: input.patience.deadlineMs,
            intervalMs: input.patience.intervalMs,
          });
          if (next.next === "stop") return yield* new VerdictFailed({ message: next.message });
          yield* Ref.set(outage, next.outage);
          if (next.first)
            yield* Console.error(
              `verdict: GitHub is not answering since ${next.outage.sinceIso} (${next.outage.last}); trying again every ${Math.round(input.patience.intervalMs / 1000)} s within the wait`,
            );
          yield* Effect.sleep(`${input.patience.intervalMs} millis`);
        }
      });
    const counts = yield* Ref.make<Counts>({ requests: 0, notModified: 0, storeReads: 0 });
    const remembered = yield* Ref.make(
      new Map<string, { readonly etag: string; readonly body: unknown }>(),
    );
    const send = (url: string, etag: string | undefined) =>
      client.execute(
        HttpClientRequest.get(url).pipe(
          HttpClientRequest.bearerToken(Redacted.value(input.token)),
          HttpClientRequest.setHeaders({
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "executor-ci-verdict",
            ...(etag === undefined ? {} : { "if-none-match": etag }),
          }),
        ),
      );
    const get = <S extends Schema.Top>(
      schema: S,
      path: string,
      options: { readonly missing?: "allowed" } = {},
    ) =>
      patiently(
        describeRequest(path),
        Effect.gen(function* () {
          const url = path.startsWith("/") ? `${input.apiUrl}${path}` : path;
          const known = (yield* Ref.get(remembered)).get(url);
          const response = yield* send(url, known?.etag).pipe(Effect.mapError(noAnswer));
          yield* Ref.update(counts, (current) => ({
            ...current,
            requests: current.requests + 1,
            notModified: current.notModified + (response.status === 304 ? 1 : 0),
          }));
          const decoded = (body: unknown) =>
            Schema.decodeUnknownEffect(schema)(body).pipe(
              Effect.mapError(
                (error) =>
                  new VerdictFailed({
                    message: `${describeRequest(path)}: GitHub's answer is not what the tool reads: ${String(error).slice(0, 200)}`,
                  }),
              ),
            );
          if (response.status === 304 && known !== undefined)
            return Option.some(yield* decoded(known.body));
          if (response.status === 404 && options.missing === "allowed") return Option.none();
          if (response.status >= 300) {
            const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
            return yield* troubleOf(response.status, response.headers, text);
          }
          const body: unknown = yield* response.json.pipe(Effect.mapError(noAnswer));
          const etag = response.headers["etag"];
          if (etag !== undefined)
            yield* Ref.update(remembered, (map) => new Map(map).set(url, { etag, body }));
          return Option.some(yield* decoded(body));
        }),
      );
    const required = <S extends Schema.Top>(schema: S, path: string) =>
      get(schema, path).pipe(
        Effect.flatMap((found) =>
          Option.isSome(found)
            ? Effect.succeed(found.value)
            : Effect.fail(new VerdictFailed({ message: `${describeRequest(path)}: not found` })),
        ),
      );
    const repo = `/repos/${input.repository}`;
    const rateLimit = patiently(
      "GET /rate_limit",
      Effect.gen(function* () {
        const response = yield* client
          .execute(
            HttpClientRequest.get(`${input.apiUrl}/rate_limit`).pipe(
              HttpClientRequest.bearerToken(Redacted.value(input.token)),
              HttpClientRequest.setHeaders({ "user-agent": "executor-ci-verdict" }),
            ),
          )
          .pipe(Effect.mapError(noAnswer));
        if (response.status !== 200) {
          const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
          return yield* troubleOf(response.status, response.headers, text);
        }
        const body: unknown = yield* response.json.pipe(Effect.mapError(noAnswer));
        return yield* Schema.decodeUnknownEffect(RateLimit)(body).pipe(
          Effect.mapError(
            (error) =>
              new VerdictFailed({
                message: `GET /rate_limit: GitHub's answer is not what the tool reads: ${String(error).slice(0, 200)}`,
              }),
          ),
        );
      }),
    );
    return {
      outages: Ref.get(outages),
      counts: Ref.get(counts),
      countStoreRead: Ref.update(counts, (current) => ({
        ...current,
        storeReads: current.storeReads + 1,
      })),
      rateLimit,
      pull: (number: number) => required(Pull, `${repo}/pulls/${number}`),
      commit: (sha: string) => required(Commit, `${repo}/commits/${sha}`),
      pullsOf: (sha: string) => required(CommitPulls, `${repo}/commits/${sha}/pulls`),
      gateChecks: (sha: string) =>
        required(CheckRuns, `${repo}/commits/${sha}/check-runs?check_name=${gateCheckName}`),
      statuses: (sha: string) => required(Statuses, `${repo}/commits/${sha}/statuses?per_page=100`),
      runs: (sha: string) =>
        required(
          Runs,
          `${repo}/actions/workflows/${gateWorkflowFile}/runs?head_sha=${sha}&per_page=20`,
        ),
      run: (id: string) => required(Run, `${repo}/actions/runs/${id}`),
      annotations: (url: string) => required(Annotations, url),
      artifacts: (runId: string) =>
        required(
          Artifacts,
          `${repo}/actions/runs/${runId}/artifacts?name=${gateReportArtifact}&per_page=10`,
        ),
      archive: (url: string) =>
        patiently(
          `GET the ${gateReportArtifact} artifact`,
          Effect.gen(function* () {
            const response = yield* send(url, undefined).pipe(Effect.mapError(noAnswer));
            yield* Ref.update(counts, (current) => ({
              ...current,
              requests: current.requests + 1,
            }));
            if (response.status !== 200) {
              const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
              return yield* troubleOf(response.status, response.headers, text);
            }
            return new Uint8Array(yield* response.arrayBuffer.pipe(Effect.mapError(noAnswer)));
          }),
        ),
      workflowAt: (sha: string) =>
        get(Contents, `${repo}/contents/.github/workflows/${gateWorkflowFile}?ref=${sha}`, {
          missing: "allowed",
        }),
    };
  });

type Github = Effect.Success<ReturnType<typeof makeGithub>>;

const capture = (command: string, args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const output = yield* processes.string(
      ChildProcess.make(command, args, { stdin: "ignore", stderr: "ignore" }),
    );
    return output.trim();
  });

const optionalCapture = (command: string, args: ReadonlyArray<string>) =>
  capture(command, args).pipe(
    Effect.map((output) => (output === "" ? undefined : output)),
    Effect.orElseSucceed(() => undefined),
  );

const githubToken = Effect.gen(function* () {
  for (const name of ["GH_TOKEN", "GITHUB_TOKEN"])
    if (Option.isSome(yield* Config.Redacted(name).pipe(Config.option)))
      return Redacted.make(Redacted.value(yield* Config.Redacted(name)));
  const token = yield* optionalCapture("gh", ["auth", "token"]);
  if (token === undefined)
    return yield* new VerdictFailed({
      message:
        "no GitHub token: set GH_TOKEN, or sign in with gh (gh auth login); the tool reads gh auth token",
    });
  return Redacted.make(token);
});

const pullFactsOf = (pull: typeof Pull.Type): PullFacts => ({
  number: pull.number,
  head: pull.head.sha,
  state: pull.state,
  merged: pull.merged,
  draft: pull.draft,
  mergeable: pull.mergeable,
  mergeableState: pull.mergeable_state,
});

const runFactsOf = (run: typeof Run.Type): RunFacts => ({
  id: String(run.id),
  attempt: run.run_attempt,
  event: run.event,
  headSha: run.head_sha,
  status: run.status ?? "unknown",
  conclusion: run.conclusion,
  createdAt: run.created_at,
  ...(run.run_started_at === undefined ? {} : { startedAt: run.run_started_at }),
  url: run.html_url,
});

const gateChecksOf = (checks: typeof CheckRuns.Type): ReadonlyArray<GateCheck> =>
  checks.check_runs
    .filter((check) => check.app?.slug === "github-actions" && check.details_url !== null)
    .map((check) => {
      const url = check.details_url ?? check.html_url ?? "";
      return {
        status: check.status,
        conclusion: check.conclusion,
        startedAt: check.started_at,
        completedAt: check.completed_at,
        runId: runIdOf(url),
        url,
      };
    });

const proofStatusesOf = (statuses: typeof Statuses.Type): ReadonlyArray<ProofStatus> =>
  statuses
    .filter((candidate) => candidate.context === proofStatusContext)
    .map((status) => ({
      state: status.state,
      description: status.description ?? "",
      targetUrl: status.target_url ?? "",
      createdAt: status.created_at,
    }));

export const zipEntry = (archive: Uint8Array, name: string): Uint8Array | undefined => {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let end = archive.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  if (end < 0) return undefined;
  const entries = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  for (let entry = 0; entry < entries; entry += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) return undefined;
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const entryName = new TextDecoder().decode(archive.subarray(at + 46, at + 46 + nameLength));
    if (entryName === name) {
      const start =
        local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = archive.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method === 8) return new Uint8Array(inflateRawSync(data));
      return undefined;
    }
    at += 46 + nameLength + extraLength + commentLength;
  }
  return undefined;
};

export const artifactReportOf = (input: {
  readonly runId: string;
  readonly attempt: number | undefined;
  readonly text: string | undefined;
}): ArtifactReport => {
  if (input.text === undefined)
    return { read: "unusable", why: `the ${gateReportArtifact} artifact holds no report.json` };
  const decoded = Schema.decodeUnknownResult(GateReportJson)(input.text);
  if (Result.isFailure(decoded))
    return {
      read: "unusable",
      why: `the ${gateReportArtifact} artifact does not decode against this checkout's gate contract: ${String(decoded.failure).split("\n")[0]?.slice(0, 160) ?? ""}`,
    };
  const run = decoded.success.run;
  if (input.attempt !== undefined && run !== undefined && run.attempt !== input.attempt)
    return {
      read: "unusable",
      why: `run ${input.runId}'s newest ${gateReportArtifact} artifact is attempt ${run.attempt}'s, not attempt ${input.attempt}'s: GitHub removes some of an earlier attempt's artifacts each time every job is re-run, so this attempt's report is gone or was never made`,
    };
  return { read: "report", report: decoded.success };
};

const withOtherRun = (github: Github, facts: VerdictFacts, causes: ReadonlyArray<Cause>) =>
  Effect.gen(function* () {
    if (!causes.some((cause) => /^journey \S+ on head failed/u.test(cause.what))) return causes;
    const chosen = ofAskedRun(facts);
    const judged =
      facts.artifact?.read === "report"
        ? facts.artifact.report
        : facts.report?.read === "manifest"
          ? facts.report.report
          : undefined;
    const judgedRun = chosen.gate?.runId;
    const other = facts.runs.find(
      (run) => run.headSha === facts.asked && run.id !== judgedRun && run.status === "completed",
    );
    if (judged === undefined || other === undefined) return causes;
    const read = yield* readArtifactReport(github, other.id, other.attempt);
    if (read.read !== "report") return causes;
    return otherRunNotes({
      causes,
      judged,
      other: read.report,
      otherRun: { id: other.id, event: other.event, url: other.url },
      otherAt:
        read.report.timeline?.verdictPostedAt ?? read.report.timeline?.readAt ?? other.createdAt,
    });
  });

const readArtifactReport = (
  github: Github,
  runId: string | undefined,
  attempt: number | undefined,
) =>
  Effect.gen(function* () {
    if (runId === undefined)
      return { read: "unusable", why: "the gate job names no run" } satisfies ArtifactReport;
    const listed = (yield* github.artifacts(runId)).artifacts
      .filter((artifact) => artifact.name === gateReportArtifact && !artifact.expired)
      .toSorted((left, right) => (right.created_at ?? "").localeCompare(left.created_at ?? ""));
    const newest = listed[0];
    if (newest === undefined)
      return {
        read: "unusable",
        why: `run ${runId} has no ${gateReportArtifact} artifact: it expires after 90 days, and GitHub removes some of an earlier attempt's artifacts each time every job is re-run`,
      } satisfies ArtifactReport;
    const entry = zipEntry(yield* github.archive(newest.archive_download_url), "report.json");
    return artifactReportOf({
      runId,
      attempt,
      text: entry === undefined ? undefined : new TextDecoder().decode(entry),
    });
  });

export const fetchBundleFile = (url: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(HttpClientRequest.get(url));
    if (response.status !== 200) return { found: false, status: response.status } as const;
    const bytes = new Uint8Array(yield* response.arrayBuffer);
    return {
      found: true,
      status: 200,
      file: {
        text: new TextDecoder().decode(bytes),
        bytes: bytes.byteLength,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    } as const;
  });

const readStoredReport = (github: Github, targetUrl: string) =>
  Effect.gen(function* () {
    const bundle = bundleOf(targetUrl);
    if (bundle === undefined)
      return {
        read: "unusable",
        why: "the proof status does not point at a stored proof",
      } as const;
    const client = yield* HttpClient.HttpClient;
    yield* github.countStoreRead;
    const response = yield* client.execute(HttpClientRequest.get(bundle.manifest));
    if (response.status !== 200)
      return {
        read: "unusable",
        why: `the proof store answered ${response.status} for the stored report`,
      } as const;
    const decoded = Schema.decodeUnknownResult(ProofManifest)(yield* response.json);
    if (Result.isFailure(decoded))
      return {
        read: "unusable",
        why: `the stored report does not decode against this checkout's proof contract, so it predates or postdates a field the tool reads: ${String(decoded.failure).split("\n")[0]?.slice(0, 160) ?? ""}`,
      } as const;
    const manifest = decoded.success;
    const file = manifest.reports?.gate;
    if (file === undefined)
      return storedGateReport({ manifest, file: { text: "", bytes: 0, sha256: "" } });
    yield* github.countStoreRead;
    const fetched = yield* fetchBundleFile(`${bundle.viewer}${file.path}`);
    if (!fetched.found)
      return {
        read: "unusable",
        why: `the proof store answered ${fetched.status} for the gate's report (${file.path}) that the stored proof names`,
      } satisfies StoredReport;
    return storedGateReport({ manifest, file: fetched.file });
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({
        read: "unusable",
        why: `the proof store could not be read: ${String(error).slice(0, 160)}`,
      } as const),
    ),
  );

export type WaitOptions = {
  readonly sha: string | undefined;
  readonly pull: number | undefined;
  readonly repository: string;
  readonly apiUrl: string;
  readonly intervalSeconds: number;
  readonly maxSeconds: number;
  readonly event?: RunEvent | undefined;
};

export type WaitResult = {
  readonly verdict: Verdict;
  readonly facts: VerdictFacts;
  readonly counts: Counts;
  readonly waitedSeconds: number;
  readonly remaining: number;
};

const fullSha = /^[0-9a-f]{40}$/u;

const resolveCommit = (github: Github, sha: string) =>
  Effect.gen(function* () {
    if (fullSha.test(sha)) return sha;
    const local = yield* optionalCapture("git", [
      "rev-parse",
      "--verify",
      "--quiet",
      `${sha}^{commit}`,
    ]);
    if (local !== undefined && fullSha.test(local)) return local;
    return (yield* github.commit(sha)).sha;
  });

const choosePull = (github: Github, sha: string) =>
  Effect.gen(function* () {
    const open = (yield* github.pullsOf(sha)).filter((pull) => pull.state === "open");
    const headed = open.filter((pull) => pull.head.sha === sha);
    return (headed.length === 1 ? headed[0] : open.length === 1 ? open[0] : undefined)?.number;
  });

export const waitForVerdict = (options: WaitOptions) =>
  Effect.gen(function* () {
    const token = yield* githubToken;
    const startedMs = yield* Clock.currentTimeMillis;
    const github = yield* makeGithub({
      repository: options.repository,
      apiUrl: options.apiUrl,
      token,
      patience: {
        deadlineMs: startedMs + Math.max(options.maxSeconds, verdictWaiting.outageSeconds) * 1000,
        intervalMs: Math.max(1, options.intervalSeconds) * 1000,
      },
    });
    const limit = yield* github.rateLimit;
    if (limit.resources.core.remaining < verdictWaiting.reserveRequests)
      return yield* new VerdictFailed({
        message: `the shared GitHub limit has ${limit.resources.core.remaining} requests left, under the ${verdictWaiting.reserveRequests} kept for everyone else; it resets at ${new Date(limit.resources.core.reset * 1000).toISOString()}`,
      });
    const notes: Array<string> = [];
    let pull = options.pull === undefined ? undefined : yield* github.pull(options.pull);
    let asked: string;
    const olderHeads: Array<string> = [];
    if (options.sha !== undefined) asked = yield* resolveCommit(github, options.sha);
    else if (pull !== undefined) {
      asked = pull.head.sha;
      const local = yield* optionalCapture("git", ["rev-parse", "HEAD"]);
      const branch = yield* optionalCapture("git", ["rev-parse", "--abbrev-ref", "HEAD"]);
      const upstream = yield* optionalCapture("git", ["rev-parse", "@{upstream}"]);
      if (local !== undefined && branch === pull.head.ref && local !== pull.head.sha) {
        if (upstream === local) {
          olderHeads.push(pull.head.sha);
          asked = local;
          notes.push(
            `GitHub still shows ${short(pull.head.sha)} as the head of #${pull.number}; your checkout's HEAD ${short(local)} is pushed, so this waits for ${short(local)}`,
          );
        } else
          notes.push(
            `your checkout's HEAD ${short(local)} is not the head of #${pull.number} (${short(pull.head.sha)}) and is not pushed; this waits for ${short(pull.head.sha)}`,
          );
      }
    } else return yield* new VerdictFailed({ message: "give --sha SHA or --pr N" });
    if (options.event === "push" && options.pull !== undefined)
      return yield* new VerdictFailed({
        message:
          "--event push asks for the run a push to the branch started, which belongs to no pull request; drop --pr, or drop --event to ask for the pull request's run",
      });
    const pullNumber =
      options.pull ?? (options.event === "push" ? undefined : yield* choosePull(github, asked));
    if (pull === undefined && pullNumber !== undefined) pull = yield* github.pull(pullNumber);
    let facts: VerdictFacts = {
      ...noFacts(asked, pullNumber),
      wanted: options.event ?? (pullNumber === undefined ? "push" : "pull_request"),
      olderHeads,
      pull: pull === undefined ? undefined : pullFactsOf(pull),
    };
    const maxMs = options.maxSeconds * 1000;
    const poll = Effect.gen(function* () {
      const [checks, statuses, current, runs] = yield* Effect.all(
        [
          github.gateChecks(asked),
          github.statuses(asked),
          pullNumber === undefined ? Effect.succeed(undefined) : github.pull(pullNumber),
          facts.runs.some((run) => run.event === facts.wanted)
            ? Effect.succeed(undefined)
            : github.runs(asked),
        ],
        { concurrency: 4 },
      );
      facts = {
        ...facts,
        checks: gateChecksOf(checks),
        proofs: proofStatusesOf(statuses),
        pull: current === undefined ? facts.pull : pullFactsOf(current),
        runs:
          runs === undefined
            ? facts.runs
            : runs.workflow_runs
                .filter((run) => run.head_sha === asked)
                .map(runFactsOf)
                .toSorted((left, right) => right.createdAt.localeCompare(left.createdAt)),
      };
      if (facts.gateFinishedSeenMs === undefined && ofAskedRun(facts).gate?.status === "completed")
        facts = { ...facts, gateFinishedSeenMs: yield* Clock.currentTimeMillis };
    });
    const read = (what: "run" | "report" | "artifact" | "annotations" | "why-not-started") =>
      Effect.gen(function* () {
        const chosen = ofAskedRun(facts);
        if (what === "run") {
          const id = chosen.gate?.runId;
          if (id === undefined) return;
          facts = { ...facts, run: runFactsOf(yield* github.run(id)) };
        } else if (what === "report") {
          const target = chosen.proof?.targetUrl ?? "";
          const report: StoredReport = yield* readStoredReport(github, target);
          const viewer = bundleOf(target)?.viewer;
          if (
            report.read === "manifest" &&
            viewer !== undefined &&
            chosen.gate?.runId !== undefined &&
            report.manifest.run.id !== chosen.gate.runId
          )
            facts = { ...facts, otherBundles: [...facts.otherBundles, viewer] };
          else facts = { ...facts, report };
        } else if (what === "artifact") {
          const artifact = yield* readArtifactReport(
            github,
            chosen.gate?.runId,
            facts.run?.attempt,
          );
          facts = { ...facts, artifact };
        } else if (what === "annotations") {
          const id =
            chosen.gate?.url === undefined ? undefined : /\/job\/(\d+)/u.exec(chosen.gate.url)?.[1];
          const annotations: ReadonlyArray<Annotation> =
            id === undefined
              ? []
              : (yield* github.annotations(
                  `/repos/${options.repository}/check-runs/${id}/annotations?per_page=100`,
                )).map((annotation) => ({
                  level: annotation.annotation_level ?? "",
                  title: annotation.title ?? "",
                  message: annotation.message ?? "",
                }));
          facts = { ...facts, annotations };
        } else {
          const workflow = yield* github.workflowAt(asked);
          const text = Option.isSome(workflow)
            ? Buffer.from(workflow.value.content ?? "", "base64").toString("utf8")
            : "";
          facts = {
            ...facts,
            workflow: { present: Option.isSome(workflow), mentionsDrafts: /draft/u.test(text) },
          };
        }
      });
    for (;;) {
      yield* poll;
      for (;;) {
        const nowMs = yield* Clock.currentTimeMillis;
        const step = decide(
          facts,
          {
            startedMs,
            nowMs,
            maxMs,
            startMs: verdictWaiting.startSeconds * 1000,
            proofMs: verdictWaiting.proofSeconds * 1000,
          },
          options.maxSeconds,
        );
        if (step.step === "read") {
          yield* read(step.what);
          continue;
        }
        if (step.step === "decided") {
          const causes = yield* withOtherRun(github, facts, step.verdict.causes);
          const finishedMs = yield* Clock.currentTimeMillis;
          const after = yield* github.rateLimit;
          return {
            verdict: {
              ...step.verdict,
              causes,
              notes: [...notes, ...step.verdict.notes, ...(yield* github.outages)],
            },
            facts: ofAskedRun(facts),
            counts: yield* github.counts,
            waitedSeconds: Math.round((finishedMs - startedMs) / 1000),
            remaining: after.resources.core.remaining,
          } satisfies WaitResult;
        }
        const left = startedMs + maxMs - nowMs;
        yield* Effect.sleep(
          `${Math.max(0, Math.min(options.intervalSeconds * 1000, left))} millis`,
        );
        break;
      }
    }
  });
