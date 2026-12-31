import { Config, DateTime, Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { proofBucketName } from "../../contracts/proof-store.ts";
import { StoredSourceJson, keysToPull, type StoredSource } from "../../contracts/scoreboard.ts";
import {
  RenderId,
  SourceList,
  scoreboardOidcAudience,
  scoreboardSourcesPrefix,
  sourceKey,
} from "../../contracts/scoreboard-store.ts";
import { deleteObject, getObject, listObjects, putObject } from "../cloudflare.ts";
import { githubOidcToken } from "../proof-publish.ts";

export class StoreRefused extends Schema.TaggedError<StoreRefused>()("StoreRefused", {
  message: Schema.String,
}) {}

const outsideARun = {
  pull: "or pass --direct with the store's Cloudflare credential",
  publish:
    "nothing else may publish, because the store accepts a render only from the run it is named after",
} as const;

const forgeRun = (doing: keyof typeof outsideARun) =>
  Effect.gen(function* () {
    return {
      url: yield* Config.NonEmptyString("ACTIONS_ID_TOKEN_REQUEST_URL"),
      token: yield* Config.Redacted("ACTIONS_ID_TOKEN_REQUEST_TOKEN"),
      run: yield* Config.NonEmptyString("GITHUB_RUN_ID"),
      attempt: yield* Config.NonEmptyString("GITHUB_RUN_ATTEMPT"),
    };
  }).pipe(
    Effect.mapError(
      () =>
        new StoreRefused({
          message: `The store is reached with this run's identity: run this in a GitHub Actions job allowed id-token: write; ${outsideARun[doing]}`,
        }),
    ),
  );

const runToken = (doing: keyof typeof outsideARun) =>
  Effect.gen(function* () {
    const run = yield* forgeRun(doing);
    const oidc = yield* githubOidcToken(run, scoreboardOidcAudience).pipe(
      Effect.mapError((error) => new StoreRefused({ message: error.message })),
    );
    return { run, oidc };
  });

const call = (
  oidc: Redacted.Redacted<string>,
  request: HttpClientRequest.HttpClientRequest,
  what: string,
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.execute(
      request.pipe(HttpClientRequest.bearerToken(Redacted.value(oidc))),
    );
    const text = yield* response.text;
    if (response.status >= 300)
      return yield* new StoreRefused({
        message: `${what}: the store answered ${response.status}: ${text.slice(0, 500)}`,
      });
    return text;
  }).pipe(
    Effect.catchIf(
      (error) => !Schema.is(StoreRefused)(error),
      (error) => Effect.fail(new StoreRefused({ message: `${what}: ${String(error)}` })),
    ),
  );

const decodeSource = (key: string, text: string) =>
  Schema.decodeUnknownEffect(StoredSourceJson)(text).pipe(
    Effect.mapError(
      (error) => new StoreRefused({ message: `${key} is not a source record: ${error.message}` }),
    ),
  );

const pullShown = <E, R, E2, R2>(
  keys: ReadonlyArray<string>,
  read: (key: string) => Effect.Effect<StoredSource, E, R>,
  save: (source: StoredSource) => Effect.Effect<unknown, E2, R2>,
) =>
  Effect.gen(function* () {
    const now = DateTime.formatIso(yield* DateTime.now);
    const wanted = yield* keysToPull(
      keys,
      (key) => read(key).pipe(Effect.map((source) => source.addedAt)),
      now,
    );
    yield* Effect.forEach(wanted, (key) => read(key).pipe(Effect.flatMap(save)), {
      concurrency: 24,
      discard: true,
    });
    return { pulled: wanted.length, stored: keys.length };
  });

export const pullThroughStore = <E, R>(
  origin: string,
  save: (source: StoredSource) => Effect.Effect<unknown, E, R>,
) =>
  Effect.gen(function* () {
    const token = yield* Effect.cachedWithTTL(
      runToken("pull").pipe(Effect.map(({ oidc }) => oidc)),
      "2 minutes",
    );
    const keys: Array<string> = [];
    let cursor: string | null = null;
    do {
      const page: string | null = cursor;
      const text: string = yield* call(
        yield* token,
        HttpClientRequest.get(
          `${origin}/api/scoreboard/sources${page === null ? "" : `?cursor=${encodeURIComponent(page)}`}`,
        ),
        "listing the records",
      );
      const list: SourceList = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SourceList))(
        text,
      ).pipe(Effect.mapError((error) => new StoreRefused({ message: error.message })));
      keys.push(...list.keys);
      cursor = list.cursor;
    } while (cursor !== null);
    return yield* pullShown(
      keys,
      (key) =>
        token.pipe(
          Effect.flatMap((oidc) =>
            call(oidc, HttpClientRequest.get(`${origin}/api/${key}`), `reading ${key}`),
          ),
          Effect.flatMap((text) => decodeSource(key, text)),
        ),
      save,
    );
  });

export const pullDirect = <E, R>(save: (source: StoredSource) => Effect.Effect<unknown, E, R>) =>
  Effect.gen(function* () {
    const keys = yield* listObjects(proofBucketName, scoreboardSourcesPrefix);
    return yield* pullShown(
      keys,
      (key) =>
        getObject(proofBucketName, key).pipe(
          Effect.flatMap((text) =>
            text === undefined
              ? Effect.fail(new StoreRefused({ message: `${key} was listed but is gone` }))
              : decodeSource(key, text),
          ),
        ),
      save,
    );
  });

export const loadDirect = (sources: ReadonlyArray<StoredSource>) =>
  Effect.gen(function* () {
    const existing = new Set(yield* listObjects(proofBucketName, scoreboardSourcesPrefix));
    const missing = sources.filter((source) => !existing.has(sourceKey(source.kind, source.id)));
    yield* Effect.forEach(
      missing,
      (source) =>
        putObject(
          proofBucketName,
          sourceKey(source.kind, source.id),
          Schema.encodeSync(StoredSourceJson)(source),
        ),
      { concurrency: 8 },
    );
    return { loaded: missing.length, already: sources.length - missing.length };
  });

export const publishThroughStore = (
  origin: string,
  files: ReadonlyArray<readonly [string, string]>,
) =>
  Effect.gen(function* () {
    const { run, oidc } = yield* runToken("publish");
    const render = yield* Schema.decodeUnknownEffect(RenderId)(
      `run-${run.run}-${run.attempt}`,
    ).pipe(Effect.mapError((error) => new StoreRefused({ message: error.message })));
    yield* Effect.forEach(
      files,
      ([path, html]) =>
        call(
          oidc,
          HttpClientRequest.put(
            `${origin}/api/scoreboard/site/${render}/${path.split("/").map(encodeURIComponent).join("/")}`,
          ).pipe(HttpClientRequest.bodyText(html, "text/html; charset=utf-8")),
          `uploading ${path}`,
        ),
      { concurrency: 4 },
    );
    yield* call(
      oidc,
      HttpClientRequest.post(`${origin}/api/scoreboard/site/${render}/publish`),
      "publishing the render",
    );
    return render;
  });

export const removeDirect = (kind: StoredSource["kind"], id: string) =>
  Effect.gen(function* () {
    const key = sourceKey(kind, id);
    if ((yield* getObject(proofBucketName, key)) === undefined)
      return yield* new StoreRefused({ message: `${key} is not in the store` });
    yield* deleteObject(proofBucketName, key);
    return key;
  });
