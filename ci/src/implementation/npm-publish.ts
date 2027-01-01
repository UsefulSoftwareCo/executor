import { Config, Console, Duration, Effect, Option, Schema, Stream } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { hideSignIns } from "./hidden.ts";

export class NpmPublishFailed extends Schema.TaggedError<NpmPublishFailed>()("NpmPublishFailed", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

export const appsPublicationAllowed = (registry: string, env: NodeJS.ProcessEnv) =>
  /^http:\/\/127\.0\.0\.1(?::\d+)?\/?$/u.test(registry) ||
  (env.GITHUB_ACTIONS === "true" &&
    env.GITHUB_JOB === "publish" &&
    env.GITHUB_WORKFLOW_REF ===
      "UsefulSoftwareCo/executor-next/.github/workflows/apps-publish.yml@refs/heads/main");

export interface NpmPublication {
  readonly name: string;
  readonly version: string;
  readonly tag: string;
  readonly integrity: string;
  readonly registry: string;
  readonly target: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  readonly storedToken: "NPM_TOKEN" | "NODE_AUTH_TOKEN";
  readonly registryChecks?: { readonly times: number; readonly spacing: Duration.Input };
}

const requestUrl = "ACTIONS_ID_TOKEN_REQUEST_URL";
const tokenOnly = { [requestUrl]: "", ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" };
const sendOnce = { NPM_CONFIG_FETCH_RETRIES: "0" };

export const npmRefusedSignIn = (output: string) => {
  const code = /^npm error code (\S+)$/mu.exec(output)?.[1];
  if (code === "E401" || code === "ENEEDAUTH" || code === "EOTP") return true;
  if (code === "E403" || code === "E404")
    return (
      / - PUT https?:/u.test(output) && !/previously published|cannot publish over/iu.test(output)
    );
  return code === "E422" && output.includes("repository.url");
};

const Version = Schema.Struct({ dist: Schema.Struct({ integrity: Schema.String }) });
const Tags = Schema.Record(Schema.String, Schema.String);

const registryState = (publication: NpmPublication) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient;
    const read = (path: string) =>
      http.get(`${publication.registry}${path}`).pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap((response) => response.json),
        Effect.timeout(15_000),
      );
    const { name, version, tag, integrity } = publication;
    const held = yield* read(`/${name}/${version}`).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Version)),
      Effect.option,
    );
    if (Option.isNone(held)) return `does not serve ${name}@${version}`;
    if (held.value.dist.integrity !== integrity)
      return `holds ${name}@${version} with another archive, ${held.value.dist.integrity}`;
    const tags = yield* read(`/-/package/${name}/dist-tags`).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Tags)),
      Effect.option,
    );
    const named = Option.getOrUndefined(tags)?.[tag];
    if (named !== version)
      return `holds this ${name}@${version}, but ${tag} names ${named ?? "no version it could read"}`;
    return undefined;
  }).pipe(Effect.provide(FetchHttpClient.layer));

const awaitPublished = (publication: NpmPublication) =>
  Effect.gen(function* () {
    const { times, spacing } = publication.registryChecks ?? { times: 60, spacing: "5 seconds" };
    for (let check = 1; ; check += 1) {
      const problem = yield* registryState(publication);
      if (problem === undefined || check >= times || problem.includes("another archive"))
        return problem;
      yield* Effect.sleep(spacing);
    }
  });

const runNpm = (publication: NpmPublication, env: Readonly<Record<string, string>>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const child = yield* processes.spawn(
        ChildProcess.make(
          "npm",
          [
            "publish",
            publication.target,
            "--tag",
            publication.tag,
            "--registry",
            publication.registry,
            ...publication.args,
          ],
          {
            env: { ...publication.env, ...sendOnce, ...env },
            extendEnv: true,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
          },
        ),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      const output = hideSignIns(`${stdout}\n${stderr}`.trim(), [
        publication.env[publication.storedToken],
      ]);
      yield* Console.log(output);
      return { published: Number(code) === 0, output };
    }),
  ).pipe(Effect.mapError((error) => new NpmPublishFailed({ reason: error.message })));

const present = (publication: NpmPublication, name: string) => {
  const own = publication.env[name];
  return own === undefined
    ? Config.String(name).pipe(
        Config.withDefault(""),
        Effect.map((value) => value !== ""),
        Effect.mapError((error) => new NpmPublishFailed({ reason: error.message })),
      )
    : Effect.succeed(own !== "");
};

const settle = (
  publication: NpmPublication,
  attempt: { readonly published: boolean; readonly output: string },
) =>
  Effect.gen(function* () {
    if (attempt.published) return;
    const { name, version, registry } = publication;
    const original = `npm publish ${name}@${version} failed: ${attempt.output.slice(-1200)}`;
    if (npmRefusedSignIn(attempt.output)) return yield* new NpmPublishFailed({ reason: original });
    yield* Console.log(`npm gave no clear answer for ${name}@${version}; reading ${registry}`);
    const problem = yield* awaitPublished(publication);
    if (problem !== undefined)
      return yield* new NpmPublishFailed({ reason: `${original}\n${registry} ${problem}` });
    yield* Console.log(
      `::warning title=npm publish reported an error::${registry} holds this ${name}@${version} under ${publication.tag}, so it is published.`,
    );
  });

export const npmPublish = (publication: NpmPublication) =>
  Effect.gen(function* () {
    const { storedToken } = publication;
    const hasFallback =
      (yield* present(publication, requestUrl)) && (yield* present(publication, storedToken));
    const first = yield* runNpm(publication, {});
    if (!hasFallback || first.published || !npmRefusedSignIn(first.output))
      return yield* settle(publication, first);
    yield* Console.log(
      `::warning title=npm refused the first publish::Publishing once more with only ${storedToken}. If this one works, check the package's trusted publisher on npm.`,
    );
    return yield* settle(publication, yield* runNpm(publication, tokenOnly)).pipe(
      Effect.mapError(
        (error) =>
          new NpmPublishFailed({
            reason: `${error.reason}\nThe first publish failed with: ${first.output.slice(-1200)}`,
          }),
      ),
    );
  });
