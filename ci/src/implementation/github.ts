import { Config, Effect, FileSystem, Option, Path, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { bundleArtifactName, ServiceCallFailed } from "../contracts/deploy.ts";
import { output, run } from "./run.ts";

const failed = (message: string) => new ServiceCallFailed({ service: "GitHub", message });

const github = Effect.gen(function* () {
  return {
    token: yield* Config.Redacted("GITHUB_TOKEN"),
    repository: yield* Config.NonEmptyString("GITHUB_REPOSITORY"),
    api: yield* Config.String("GITHUB_API_URL").pipe(Config.withDefault("https://api.github.com")),
  };
}).pipe(Effect.mapError(() => failed("GITHUB_TOKEN and GITHUB_REPOSITORY are required")));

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
    if (response.status !== 200) return yield* failed(`GET ${path} returned ${response.status}`);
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

export const descends = (older: string, newer: string) =>
  Effect.gen(function* () {
    if (older === newer) return true;
    const known = yield* output("git", ["cat-file", "-e", `${older}^{commit}`]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (known)
      return yield* output("git", ["merge-base", "--is-ancestor", older, newer]).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      );
    const comparison = yield* get(Comparison, `compare/${older}...${newer}`);
    return comparison.status === "ahead" || comparison.status === "identical";
  });

export const branchTip = (branch: string) =>
  output("git", ["ls-remote", "origin", `refs/heads/${branch}`]).pipe(
    Effect.map((line) => line.split(/\s+/u)[0] ?? ""),
  );

const Pushes = Schema.Array(Schema.Struct({ after: Schema.String, timestamp: Schema.String }));

export const pushedAt = (branch: string, commit: string) =>
  get(
    Pushes,
    `activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&activity_type=push&per_page=20`,
  ).pipe(
    Effect.map((pushes) => pushes.find((push) => push.after === commit)?.timestamp ?? null),
    Effect.orElseSucceed(() => null),
  );
