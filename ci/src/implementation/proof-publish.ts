import contractRecord from "../contracts/proof-contract.json" with { type: "json" };
import { createHash } from "node:crypto";
import { Clock, Console, Effect, FileSystem, Path, Redacted, Result, Schema } from "effect";
import { HttpClient, HttpClientError, HttpClientRequest } from "effect/http";
import {
  ProofManifestJson,
  bundleFiles,
  manifestProblems,
  type ProofManifest,
  type ProofSubject,
  ProofContract,
  contractRelation,
  type ContractRecord,
} from "../contracts/proof-manifest.ts";
import {
  CreatedBundle,
  SealedBundle,
  proofOidcAudience,
  proofStoreOrigin,
} from "../contracts/proof-store.ts";
import {
  commentMarkerFor,
  notStoredLocation,
  proofStatus,
  readCommentState,
  readPendingHead,
  noVerdictStatusOf,
  renderNoVerdictComment,
  renderPendingComment,
  renderProofComment,
  storedLocation,
  type BundleLocation,
} from "./proof-comment.ts";
import { makeGithub } from "./proof-github.ts";

export class PublishFailed extends Schema.TaggedError<PublishFailed>()("PublishFailed", {
  message: Schema.String,
}) {}

export class StoreUnavailable extends Schema.TaggedError<StoreUnavailable>()("StoreUnavailable", {
  message: Schema.String,
}) {}

const transientStatus = (status: number) => status === 429 || status >= 500;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export const readVerifiedBundle = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const text = yield* fs.readFileString(path.join(directory, "manifest.json"));
    const manifest = yield* Schema.decodeUnknownEffect(ProofManifestJson)(text).pipe(
      Effect.mapError(
        (error) => new PublishFailed({ message: `manifest.json is not valid: ${error.message}` }),
      ),
    );
    const problems = [...manifestProblems(manifest)];
    const files = yield* Effect.forEach(bundleFiles(manifest), (file) =>
      Effect.gen(function* () {
        const bytes = yield* fs.readFile(path.join(directory, file.path));
        if (bytes.byteLength !== file.bytes || sha256(bytes) !== file.sha256)
          problems.push(`${file.path} no longer matches the manifest`);
        return { ...file, body: bytes };
      }),
    );
    if (problems.length > 0) return yield* new PublishFailed({ message: problems.join("; ") });
    return { manifest, text, files };
  });

export const githubOidcToken = (
  request: { readonly url: string; readonly token: Redacted.Redacted<string> },
  audience: string = proofOidcAudience,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const url = new URL(request.url);
    url.searchParams.set("audience", audience);
    const response = yield* client.execute(
      HttpClientRequest.get(url).pipe(HttpClientRequest.bearerToken(Redacted.value(request.token))),
    );
    if (response.status !== 200)
      return yield* new PublishFailed({
        message: `GitHub refused an OIDC token: ${response.status}`,
      });
    const body = yield* Schema.decodeUnknownEffect(Schema.Struct({ value: Schema.String }))(
      yield* response.json,
    );
    return Redacted.make(body.value);
  }).pipe(
    Effect.catchIf(
      (error) => !Schema.is(PublishFailed)(error),
      (error) =>
        Effect.fail(
          new PublishFailed({ message: `Could not get an OIDC token: ${String(error)}` }),
        ),
    ),
  );

const storeCall = <S extends Schema.Top>(
  schema: S,
  request: HttpClientRequest.HttpClientRequest,
  oidc: Redacted.Redacted<string>,
  what: string,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      request.pipe(HttpClientRequest.bearerToken(Redacted.value(oidc))),
    );
    const text = yield* response.text;
    if (transientStatus(response.status))
      return yield* new StoreUnavailable({
        message: `${what} got ${response.status}: ${text.slice(0, 300)}`,
      });
    if (response.status >= 300)
      return yield* new PublishFailed({
        message: `${what} was refused (${response.status}): ${text.slice(0, 500)}`,
      });
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text);
  }).pipe(
    Effect.catchIf(
      (error) => !Schema.is(PublishFailed)(error) && !Schema.is(StoreUnavailable)(error),
      (error) =>
        Effect.fail(
          HttpClientError.isHttpClientError(error)
            ? new StoreUnavailable({
                message: `${what} could not reach the store: ${String(error)}`,
              })
            : new PublishFailed({ message: `${what} failed: ${String(error)}` }),
        ),
    ),
  );

export const fileAttempts = 3;
export const fileAttemptTimeout = "120 seconds";

export const putFile = (
  client: HttpClient.HttpClient,
  request: HttpClientRequest.HttpClientRequest,
  path: string,
) =>
  Effect.gen(function* () {
    for (let attempt = 1; ; attempt += 1) {
      const answer = yield* client.execute(request).pipe(
        Effect.flatMap((response) =>
          Effect.map(response.text, (text) => ({ status: response.status, text })),
        ),
        Effect.timeoutOption(fileAttemptTimeout),
        Effect.map((answered) =>
          answered._tag === "Some"
            ? answered.value
            : { status: undefined, text: `no answer within ${fileAttemptTimeout}` },
        ),
        Effect.catchIf(HttpClientError.isHttpClientError, (error) =>
          Effect.succeed({
            status: undefined,
            text: `could not reach the store: ${String(error)}`,
          }),
        ),
      );
      if (answer.status === 204) return attempt;
      if (answer.status !== undefined && !transientStatus(answer.status))
        return yield* new PublishFailed({
          message: `Uploading ${path} was refused (${answer.status}): ${answer.text.slice(0, 300)}`,
        });
      const reading =
        answer.status === undefined
          ? answer.text.slice(0, 300)
          : `got ${answer.status}: ${answer.text.slice(0, 300)}`;
      if (attempt >= fileAttempts)
        return yield* new StoreUnavailable({
          message: `Uploading ${path} ${reading} (attempt ${attempt} of ${fileAttempts})`,
        });
      yield* Console.log(
        `proof: uploading ${path} ${reading}; trying again, attempt ${attempt + 1} of ${fileAttempts}.`,
      );
    }
  });

export const uploadBundle = (
  bundle: Effect.Success<ReturnType<typeof readVerifiedBundle>>,
  oidc: Redacted.Redacted<string>,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const created = yield* storeCall(
      CreatedBundle,
      HttpClientRequest.post(`${proofStoreOrigin}/api/bundles`).pipe(
        HttpClientRequest.bodyText(bundle.text, "application/json"),
      ),
      oidc,
      "Creating the bundle",
    );
    yield* Effect.forEach(
      bundle.files,
      (file) =>
        putFile(
          client,
          HttpClientRequest.put(
            `${proofStoreOrigin}/api/bundles/${created.token}/files/${file.path}`,
          ).pipe(
            HttpClientRequest.bearerToken(Redacted.value(oidc)),
            HttpClientRequest.bodyUint8Array(file.body, "application/octet-stream"),
          ),
          file.path,
        ),
      { concurrency: 6 },
    );
    return yield* storeCall(
      SealedBundle,
      HttpClientRequest.post(`${proofStoreOrigin}/api/bundles/${created.token}/seal`),
      oidc,
      "Sealing the bundle",
    );
  });

export type GithubAccess = {
  readonly repository: string;
  readonly token: Redacted.Redacted<string>;
  readonly apiUrl: string;
};

const pullRequestOf = (subject: ProofSubject) =>
  subject._tag === "PullRequest"
    ? subject.number
    : subject._tag === "Rehearsal"
      ? subject.postedOn
      : undefined;

export const evidenceNotStoredDetail =
  "GitHub could not return the run's evidence (artifact download failed)";
export const evidenceNotStoredDescription = `Not stored: ${evidenceNotStoredDetail}. See the run.`;
export const notStoredStatusFile = "not-stored-status.txt";

export const notStoredDescription = (location: BundleLocation) => {
  const reason = location.notStored ?? "";
  const words = reason.startsWith(storeBehindMessage)
    ? "the proof store is behind this run's contract and must be redeployed"
    : reason.startsWith(storeNewerMessage)
      ? "the proof store is newer than this branch; rebase it and push again"
      : reason.replace(/\{"error":"(.*?)"\}/gu, "$1");
  return `Not stored: ${words}. See the run.`.replace(/\.\. See/u, ". See").slice(0, 140);
};

const problemOf = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

export const summarizeOnPullRequest = (
  manifest: ProofManifest,
  location: BundleLocation,
  access: GithubAccess,
) =>
  Effect.gen(function* () {
    const github = yield* makeGithub(access);
    const number = pullRequestOf(manifest.subject);
    const status = proofStatus(manifest);
    const final = {
      sha: manifest.commits.head,
      targetUrl: location.viewer,
      state: location.notStored === undefined ? status.state : ("failure" as const),
      description:
        location.notStored === undefined ? status.description : notStoredDescription(location),
    };
    const statusProblem = yield* github.setStatus(final).pipe(
      Effect.as(undefined),
      Effect.catch((error) => Effect.succeed(problemOf(error))),
    );
    if (number === undefined)
      return {
        comment: "none: default-branch proof is posted as a commit status only",
        edited: false,
        pullRequestHead: manifest.commits.head,
        githubCalls: yield* github.calls,
        commentCharacters: 0,
        statusProblem,
        commentProblem: undefined,
      };
    const written = yield* Effect.gen(function* () {
      const [pullRequestHead, existing] = yield* Effect.all(
        [
          github.pullRequestHead(number),
          github.findProofComment(number, commentMarkerFor(manifest.subject)),
        ],
        { concurrency: 2 },
      );
      const body = renderProofComment({ manifest, location, pullRequestHead });
      const comment = yield* github.upsertComment(number, existing?.id, body);
      return { comment, existing, pullRequestHead, body };
    }).pipe(Effect.result);
    if (Result.isFailure(written)) {
      const commentProblem = problemOf(written.failure);
      if (statusProblem === undefined)
        yield* github
          .setStatus({
            ...final,
            description: `Comment not written, see the run. ${final.description}`,
          })
          .pipe(Effect.ignore);
      return {
        comment: `not written: ${commentProblem}`,
        edited: false,
        pullRequestHead: manifest.commits.head,
        githubCalls: yield* github.calls,
        commentCharacters: 0,
        statusProblem,
        commentProblem,
      };
    }
    return {
      comment: written.success.comment.html_url,
      edited: written.success.existing !== undefined,
      pullRequestHead: written.success.pullRequestHead,
      githubCalls: yield* github.calls,
      commentCharacters: written.success.body.length,
      statusProblem,
      commentProblem: undefined,
    };
  });

export const markPending = (input: {
  readonly subject: ProofSubject;
  readonly head: string;
  readonly runUrl: string;
  readonly access: GithubAccess;
}) =>
  Effect.gen(function* () {
    const github = yield* makeGithub(input.access);
    const pullRequest = pullRequestOf(input.subject);
    if (pullRequest === undefined) {
      yield* github.setStatus({
        sha: input.head,
        state: "pending",
        targetUrl: input.runUrl,
        description: "Proof is being built",
      });
      return { comment: "none", githubCalls: yield* github.calls };
    }
    const marker = commentMarkerFor(input.subject);
    const existing = yield* github.findProofComment(pullRequest, marker);
    const previous = existing === undefined ? undefined : readCommentState(existing.body ?? "");
    const superseded = existing === undefined ? undefined : readPendingHead(existing.body ?? "");
    if (
      superseded !== undefined &&
      superseded !== input.head &&
      (yield* github.proofStatusOf(superseded)) === "pending"
    )
      yield* github.setStatus({
        sha: superseded,
        state: "error",
        targetUrl: input.runUrl,
        description: `Abandoned: ${input.head.slice(0, 10)} was pushed before this commit's proof was posted`,
      });
    const body = renderPendingComment({ marker, head: input.head, runUrl: input.runUrl, previous });
    const comment = yield* github.upsertComment(pullRequest, existing?.id, body);
    yield* github.setStatus({
      sha: input.head,
      state: "pending",
      targetUrl: input.runUrl,
      description: "Proof is being built",
    });
    return { comment: comment.html_url, githubCalls: yield* github.calls };
  });

export const markNoVerdict = (input: {
  readonly subject: ProofSubject;
  readonly head: string;
  readonly runUrl: string;
  readonly message: string;
  readonly access: GithubAccess;
}) =>
  Effect.gen(function* () {
    const github = yield* makeGithub(input.access);
    const pullRequest = pullRequestOf(input.subject);
    if (pullRequest !== undefined) {
      const marker = commentMarkerFor(input.subject);
      const existing = yield* github.findProofComment(pullRequest, marker);
      const previous = existing === undefined ? undefined : readCommentState(existing.body ?? "");
      yield* github.upsertComment(
        pullRequest,
        existing?.id,
        renderNoVerdictComment({
          marker,
          head: input.head,
          runUrl: input.runUrl,
          message: input.message,
          previous,
        }),
      );
    }
    yield* github.setStatus({
      sha: input.head,
      state: "error",
      targetUrl: input.runUrl,
      description: noVerdictStatusOf(input.message),
    });
    return { githubCalls: yield* github.calls };
  });

export const publishBundle = (input: {
  readonly directory: string;
  readonly oidcRequest: { readonly url: string; readonly token: Redacted.Redacted<string> };
  readonly access: GithubAccess;
}) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const bundle = yield* readVerifiedBundle(input.directory);
    const oidc = yield* githubOidcToken(input.oidcRequest);
    const sealed = yield* uploadBundle(bundle, oidc);
    const linksLive = yield* Clock.currentTimeMillis;
    const summary = yield* summarizeOnPullRequest(
      bundle.manifest,
      storedLocation(sealed.token),
      input.access,
    );
    const finished = yield* Clock.currentTimeMillis;
    return {
      verdict: bundle.manifest.verdict,
      viewer: sealed.url,
      manifest: `${sealed.url}manifest.json`,
      bundleBytes: sealed.bytes,
      bundleFiles: sealed.files,
      uploadRequests: bundle.files.length + 2,
      ...summary,
      millisecondsToLinksLive: linksLive - started,
      millisecondsToCommentUpdated: finished - started,
    };
  });

const transientAttempts = 3;

export const storeBehindMessage = "the proof store is behind this run's proof contract";

export const storeNewerMessage = "the proof store runs a contract this run's history does not have";

export const refusalReading = (input: {
  readonly refusal: string;
  readonly store: { readonly version: string; readonly fingerprint: string } | undefined;
  readonly record: ContractRecord;
}) => {
  if (input.store === undefined) return input.refusal;
  const relation = contractRelation(input.store, input.record);
  return relation === "same"
    ? input.refusal
    : relation === "behind"
      ? `${storeBehindMessage}: it runs ${input.store.version} ${input.store.fingerprint}, an earlier contract than this run's ${input.record.version} ${input.record.fingerprint}. Redeploy it from this branch (bun run --cwd ci proof-store:deploy), then re-run the proof job. The store said: ${input.refusal}`
      : `${storeNewerMessage}: it runs ${input.store.version} ${input.store.fingerprint}, and this run builds ${input.record.version} ${input.record.fingerprint}, so the store is newer than this branch or was deployed from another one. Rebase this branch onto the one the store was deployed from and push again. The store said: ${input.refusal}`;
};

const storeContract = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(HttpClientRequest.get(`${proofStoreOrigin}/contract`));
  if (response.status !== 200) return undefined;
  return yield* response.json.pipe(Effect.flatMap(Schema.decodeUnknownEffect(ProofContract)));
}).pipe(Effect.orElseSucceed(() => undefined));

export const uploadWithTransientRetries = (
  bundle: Effect.Success<ReturnType<typeof readVerifiedBundle>>,
  oidcRequest: { readonly url: string; readonly token: Redacted.Redacted<string> },
) =>
  Effect.gen(function* () {
    let attempt = 1;
    while (true) {
      const oidc = yield* githubOidcToken(oidcRequest);
      const result = yield* uploadBundle(bundle, oidc).pipe(Effect.result);
      if (Result.isSuccess(result)) return { sealed: result.success, attempts: attempt };
      if (!Schema.is(StoreUnavailable)(result.failure) || attempt >= transientAttempts)
        return yield* Effect.fail(result.failure);
      yield* Console.log(
        `proof: the store had a transient error (${result.failure.message}); trying again, attempt ${attempt + 1} of ${transientAttempts}.`,
      );
      attempt += 1;
    }
  });

export const publishGateBundle = (input: {
  readonly directory: string;
  readonly oidcRequest:
    | { readonly url: string; readonly token: Redacted.Redacted<string> }
    | undefined;
  readonly access: GithubAccess;
}) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;
    const bundle = yield* readVerifiedBundle(input.directory);
    const upload =
      input.oidcRequest === undefined
        ? Effect.fail(
            new PublishFailed({
              message: "this run cannot mint an identity token for the store",
            }),
          )
        : uploadWithTransientRetries(bundle, input.oidcRequest).pipe(
            Effect.catchIf(
              (failure) => Schema.is(PublishFailed)(failure),
              (failure) =>
                Effect.gen(function* () {
                  const store = yield* storeContract;
                  return yield* new PublishFailed({
                    message: refusalReading({
                      refusal: failure.message,
                      store,
                      record: contractRecord,
                    }),
                  });
                }),
            ),
          );
    const stored = yield* upload.pipe(Effect.result);
    const location = Result.isSuccess(stored)
      ? storedLocation(stored.success.sealed.token)
      : notStoredLocation(bundle.manifest.run.url, stored.failure.message);
    const linksLive = yield* Clock.currentTimeMillis;
    const summary = yield* summarizeOnPullRequest(bundle.manifest, location, input.access);
    const finished = yield* Clock.currentTimeMillis;
    return {
      verdict: bundle.manifest.verdict,
      viewer: location.viewer,
      stored: location.notStored === undefined,
      notStored: location.notStored,
      storeAttempts: Result.isSuccess(stored) ? stored.success.attempts : 0,
      ...summary,
      millisecondsToLinksLive: linksLive - started,
      millisecondsToCommentUpdated: finished - started,
    };
  });
