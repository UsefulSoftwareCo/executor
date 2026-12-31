import {
  Config,
  DateTime,
  Effect,
  FileSystem,
  Option,
  Path,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
import {
  AncestryUnknown,
  bundleArtifactName,
  DeployRefused,
  ServiceCallFailed,
} from "../contracts/deploy.ts";
import { exitStatus, output, run } from "./run.ts";

const failed = (message: string) => new ServiceCallFailed({ service: "GitHub", message });

const github = Effect.gen(function* () {
  return {
    token: yield* Config.Redacted("GITHUB_TOKEN"),
    repository: yield* Config.NonEmptyString("GITHUB_REPOSITORY"),
    api: yield* Config.String("GITHUB_API_URL").pipe(Config.withDefault("https://api.github.com")),
  };
}).pipe(Effect.mapError(() => failed("GITHUB_TOKEN and GITHUB_REPOSITORY are required")));

const retries = { times: 2, secondsApart: 5 };

// external: GitHub answers 403 or 429 when the limit is used up. The hourly one names its end in x-ratelimit-reset, in
// seconds since 1970. The one against bursts may name a wait in retry-after, or only say so in the body, and then wants
// at least a minute. Asking again during a limit can make it longer.
const refusal = (path: string, response: HttpClientResponse.HttpClientResponse) =>
  Effect.gen(function* () {
    const said = `GET ${path} returned ${response.status}`;
    if (response.status !== 403 && response.status !== 429) return failed(said);
    const wait = /^\d+$/u.exec(response.headers["retry-after"] ?? "")?.[0];
    const used = response.headers["x-ratelimit-remaining"] === "0";
    const limited =
      response.status === 429 ||
      used ||
      wait !== undefined ||
      /rate limit/iu.test(
        yield* response.text.pipe(
          Effect.timeout("10 seconds"),
          Effect.orElseSucceed(() => ""),
        ),
      );
    if (!limited) return failed(said);
    const end = used
      ? DateTime.make(Number(response.headers["x-ratelimit-reset"]) * 1000)
      : Option.none();
    const askedToStayAway = used || wait === undefined || Number(wait) > retries.secondsApart;
    const message = `${said}: GitHub's request limit is used up${Option.match(end, {
      onNone: () => (wait === undefined ? "" : `, and it asks to wait ${wait} seconds`),
      onSome: (at) => ` until ${DateTime.formatIso(at)}`,
    })}`;
    return new ServiceCallFailed({ service: "GitHub", message, askedToStayAway });
  });

const get = <S extends Schema.Top>(schema: S, path: string) =>
  Effect.gen(function* () {
    const { token, repository, api } = yield* github;
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(
        HttpClientRequest.get(`${api}/repos/${repository}/${path}`).pipe(
          HttpClientRequest.bearerToken(Redacted.value(token)),
          HttpClientRequest.setHeaders({
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
          }),
        ),
      )
      .pipe(Effect.mapError(() => failed(`GET ${path} failed`)));
    if (response.status !== 200) return yield* yield* refusal(path, response);
    return yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(() => failed(`GET ${path} returned an unexpected body`)),
    );
  });

const Artifacts = Schema.Struct({
  artifacts: Schema.Array(
    Schema.Struct({
      id: Schema.Number,
      expired: Schema.Boolean,
      created_at: Schema.String,
      archive_download_url: Schema.String,
      workflow_run: Schema.Struct({ id: Schema.Number, head_sha: Schema.String }),
    }),
  ),
});

const Commit = Schema.Struct({ tree: Schema.Struct({ sha: Schema.String }) });

const Comparison = Schema.Struct({
  status: Schema.Literals(["ahead", "behind", "identical", "diverged"]),
});

export const treeOfCommit = (commit: string) =>
  Effect.map(get(Commit, `git/commits/${commit}`), (body) => body.tree.sha);

export const fetchBundles = (stage: string, tree: string, out: string) =>
  Effect.gen(function* () {
    const listed = yield* get(
      Artifacts,
      `actions/artifacts?name=${bundleArtifactName(stage, tree)}&per_page=20`,
    );
    const candidates = listed.artifacts
      .filter((artifact) => !artifact.expired)
      .toSorted((a, b) => b.created_at.localeCompare(a.created_at));
    for (const artifact of candidates) {
      if ((yield* treeOfCommit(artifact.workflow_run.head_sha)) !== tree) continue;
      const { token } = yield* github;
      const client = yield* HttpClient.HttpClient;
      const response = yield* client
        .execute(
          HttpClientRequest.get(artifact.archive_download_url).pipe(
            HttpClientRequest.bearerToken(Redacted.value(token)),
          ),
        )
        .pipe(Effect.mapError(() => failed("downloading the bundles failed")));
      if (response.status !== 200)
        return yield* failed(`downloading the bundles returned ${response.status}`);
      const bytes = yield* response.arrayBuffer.pipe(
        Effect.mapError(() => failed("reading the bundles failed")),
      );
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.remove(out, { recursive: true, force: true });
      yield* fs.makeDirectory(out, { recursive: true });
      const archive = path.join(out, "..", `${path.basename(out)}.zip`);
      yield* fs.writeFile(archive, new Uint8Array(bytes));
      yield* run("bundles", "unzip", ["-q", "-o", archive, "-d", out]);
      yield* fs.remove(archive);
      return Option.some({ run: artifact.workflow_run.id, commit: artifact.workflow_run.head_sha });
    }
    return Option.none();
  });

const descendsInCheckout = (older: string, newer: string) =>
  Effect.gen(function* () {
    if ((yield* output("git", ["rev-parse", "--is-shallow-repository"])) !== "false")
      return yield* new AncestryUnknown({
        message: "this checkout is shallow, or Git cannot read it",
      });
    const { code, errors } = yield* exitStatus("git", [
      "merge-base",
      "--is-ancestor",
      older,
      newer,
    ]);
    if (code === 0) return true;
    if (code === 1 && errors === "") return false;
    return yield* new AncestryUnknown({
      message: `git merge-base exited with status ${code}${errors === "" ? "" : ` (${errors})`}`,
    });
  }).pipe(
    Effect.catchTag("PlatformError", (error) =>
      Effect.fail(new AncestryUnknown({ message: `git did not run (${error.message})` })),
    ),
  );

export const descends = (older: string, newer: string) =>
  Effect.gen(function* () {
    if (older === newer) return true;
    return yield* descendsInCheckout(older, newer).pipe(
      Effect.catchTag("AncestryUnknown", (local) =>
        get(Comparison, `compare/${older}...${newer}`).pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(failed("the comparison took longer than 30 seconds")),
          }),
          Effect.retry({
            times: retries.times,
            schedule: Schedule.spaced(`${retries.secondsApart} seconds`),
            while: (error) => error.askedToStayAway !== true,
          }),
          Effect.map(({ status }) => status === "ahead" || status === "identical"),
          Effect.mapError(
            (error) =>
              new AncestryUnknown({
                message: `${local.message}, and GitHub did not say${error.askedToStayAway === true ? "" : ` in ${retries.times + 1} tries`} (${error.message})`,
              }),
          ),
        ),
      ),
    );
  });

// external: `git ls-remote --exit-code` exits with 2 when the remote answered and has no such branch, and with another
// status when it could not ask. The second is an empty tip here, and so is no answer within a minute.
export const branchTip = (branch: string) =>
  exitStatus("git", ["ls-remote", "--exit-code", "origin", `refs/heads/${branch}`]).pipe(
    Effect.timeoutOrElse({
      duration: "1 minute",
      orElse: () => Effect.succeed({ code: undefined, out: "" }),
    }),
    Effect.flatMap(({ code, out }) =>
      code === 2
        ? Effect.fail(
            new DeployRefused({
              message: `origin has no branch ${branch}, so nothing was deployed. Check the name given with \`--branch\`.`,
            }),
          )
        : Effect.succeed(code === 0 ? (out.split(/\s+/u)[0] ?? "") : ""),
    ),
  );

// external: GitHub sets both for a run that a push to the branch started, also when that run is started again.
export const pushedTo = (branch: string, commit: string) =>
  Effect.gen(function* () {
    const ref = yield* Config.String("GITHUB_REF").pipe(Config.withDefault(""));
    const sha = yield* Config.String("GITHUB_SHA").pipe(Config.withDefault(""));
    return ref === `refs/heads/${branch}` && sha === commit;
  }).pipe(Effect.orElseSucceed(() => false));

const Pushes = Schema.Array(Schema.Struct({ after: Schema.String, timestamp: Schema.String }));

export const pushedAt = (branch: string, commit: string) =>
  get(
    Pushes,
    `activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&activity_type=push&per_page=20`,
  ).pipe(
    Effect.map((pushes) => pushes.find((push) => push.after === commit)?.timestamp ?? null),
    Effect.orElseSucceed(() => null),
  );
