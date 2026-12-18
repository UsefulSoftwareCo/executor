import { serveRangedFile } from "apps/ui/serving";
import { Effect, Option, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  BlobError,
  BlobNotFound,
  BlobTooLarge,
  BlobUnavailable,
  BlobUpstreamFailed,
  type BlobHandle,
} from "apps/contracts";
import type { BlobKey } from "../contracts/blobs.ts";
import {
  pendingBlobSeconds,
  type BlobBegun,
  type FileTransfer,
  type UserContentOptions,
} from "../contracts/file-handles.ts";
import { isTextContent } from "../contracts/text-content.ts";
import { FileLinkInvalid, type FileLinkClaims } from "./file-links.ts";
import { storeTransfer } from "./stored-transfer.ts";

const defaultContentType = "application/octet-stream";

export class FileLengthRequired extends Schema.TaggedError<FileLengthRequired>()(
  "FileLengthRequired",
  {},
) {}

const privateFileHeaders = {
  "cache-control": "private, no-store, no-transform",
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox",
  "referrer-policy": "no-referrer",
};

/** RFC 8187 `filename*`, with the characters `encodeURIComponent` leaves that its grammar does not. */
const disposition = (filename: string) =>
  `attachment; filename*=UTF-8''${encodeURIComponent(filename).replace(
    /['()*]/gu,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  )}`;

const failure = (status: number, tag: string, message: string, fields: object = {}) =>
  HttpServerResponse.jsonUnsafe(
    { _tag: tag, message, ...fields },
    { status, headers: { "cache-control": "no-store" } },
  );

export const fileTransferError = (error: BlobError | FileLengthRequired | FileLinkInvalid) => {
  switch (error._tag) {
    case "BlobNotFound":
      return failure(404, error._tag, "This file does not exist, or it has been removed.");
    case "BlobExpired":
      return failure(410, error._tag, "This file has expired.");
    case "BlobTooLarge":
      return failure(
        413,
        error._tag,
        `This file is larger than this host stores: at most ${error.maximum} bytes.`,
        {
          maximum: error.maximum,
          ...(error.requested === undefined ? {} : { requested: error.requested }),
        },
      );
    case "FileLengthRequired":
      return failure(
        411,
        error._tag,
        "This host needs the size of an upload before it starts: send a Content-Length header.",
      );
    case "BlobIntegrityError":
      return failure(
        400,
        error._tag,
        "The uploaded bytes do not match what the request declared.",
        {
          reason: error.reason,
        },
      );
    case "BlobRangeInvalid":
      return failure(416, error._tag, "That range cannot be read.");
    case "BlobUpstreamFailed":
      return failure(400, error._tag, "The upload could not be read.");
    case "BlobUnavailable":
      return failure(503, error._tag, "This host cannot store files right now.");
    case "FileLinkInvalid":
      return error.reason === "expired"
        ? failure(410, "FileLinkExpired", "This link has expired.")
        : failure(403, error._tag, "This link is not valid.");
  }
};

export const downloadHandle = (options: {
  readonly userContent: UserContentOptions;
  readonly owner: string;
  readonly id: string;
  readonly expectedSha256?: string | undefined;
  readonly filename?: string | undefined;

  readonly visible?: ((creator: string | undefined) => boolean) | undefined;
}): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> => {
  const { store, handles } = options.userContent;
  return Effect.gen(function* () {
    const found = yield* handles.stat({
      owner: options.owner,
      id: options.id,
      visible: options.visible,
    });
    if (options.expectedSha256 !== undefined && options.expectedSha256 !== found.handle.sha256)
      return yield* new BlobNotFound({ id: options.id });
    if (options.visible !== undefined && !options.visible(found.creator))
      return yield* new BlobNotFound({ id: options.id });
    const key = found.key as BlobKey;
    return yield* serveRangedFile(
      {
        size: found.handle.size,
        etag: `"sha256-${found.handle.sha256}"`,
        contentType: found.handle.contentType,
        read: (range) =>
          store.stream(key, range).pipe(
            Effect.mapError(() => new BlobUnavailable()),
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.fail(new BlobNotFound({ id: options.id })),
                onSome: (object) => Effect.succeed(object.body),
              }),
            ),
          ),
      },
      {
        ...privateFileHeaders,
        "content-disposition": disposition(options.filename ?? found.handle.id),
      },
    );
  }).pipe(
    Effect.catch((error) =>
      Schema.is(BlobError)(error)
        ? Effect.succeed(fileTransferError(error))
        : Effect.logWarning("A file download failed").pipe(
            Effect.as(fileTransferError(new BlobUnavailable())),
          ),
    ),
  );
};

const declaredLength = (request: HttpServerRequest.HttpServerRequest) => {
  const header = request.headers["content-length"];
  return header !== undefined && /^\d+$/u.test(header) ? Number(header) : undefined;
};

const storeSource = (options: {
  readonly userContent: UserContentOptions;
  readonly owner: string;
  readonly appId?: string | undefined;
  readonly contentType: string;
  readonly maxBytes?: number | undefined;
  readonly source: Stream.Stream<Uint8Array, BlobError>;
  readonly declared: number | undefined;
}): Effect.Effect<BlobHandle, BlobError | FileLengthRequired> => {
  const { store, handles, policy, hasher } = options.userContent;
  const pendingSeconds = policy.pendingSeconds ?? pendingBlobSeconds;
  const limit = Math.min(policy.maxFileBytes, options.maxBytes ?? policy.maxFileBytes);
  return Effect.gen(function* () {
    if (options.declared !== undefined && options.declared > limit)
      return yield* new BlobTooLarge({ maximum: limit, requested: options.declared });
    if (options.declared === undefined && policy.requiresSize)
      return yield* new FileLengthRequired();
    const pending = yield* handles.begin({
      owner: options.owner,
      appId: options.appId,
      contentType: options.contentType,
      pendingSeconds,
    });
    const begun: BlobBegun = {
      id: pending.id,
      key: pending.key,
      maxFileBytes: policy.maxFileBytes,
      maxInlineBytes: policy.maxInlineBytes,
      requiresSize: policy.requiresSize,
      renewSeconds: Math.max(1, Math.floor(pendingSeconds / 3)),
    };
    return yield* storeTransfer({
      begun,
      store,
      hasher,
      limit,
      source: options.source,
      declare: Effect.succeed(options.declared),
      ports: {
        commit: (input) =>
          Effect.flatMap(policy.ttlSeconds(options.owner), (ttlSeconds) =>
            handles.commit({
              owner: options.owner,
              ...input,
              maxFileBytes: limit,
              ttlSeconds,
            }),
          ),
        touch: (id) => handles.touch({ owner: options.owner, id, pendingSeconds }),
        abort: (id) => handles.abort({ owner: options.owner, id }),
      },
    });
  });
};

export const uploadHandle = (options: {
  readonly userContent: UserContentOptions;
  readonly owner: string;
  readonly appId?: string | undefined;
  readonly contentType: string;

  readonly maxBytes?: number | undefined;
}): Effect.Effect<
  BlobHandle,
  BlobError | FileLengthRequired,
  HttpServerRequest.HttpServerRequest
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const declared = declaredLength(request);
    return yield* storeSource({
      ...options,
      declared,

      source:
        declared === 0
          ? Stream.empty
          : request.stream.pipe(
              Stream.mapError((): BlobError => new BlobUpstreamFailed({ reason: "transport" })),
            ),
    });
  });

export const storeBytes = (options: {
  readonly userContent: UserContentOptions;
  readonly owner: string;
  readonly appId?: string | undefined;
  readonly contentType: string;
  readonly bytes: Uint8Array;
  readonly maxBytes?: number | undefined;
}): Effect.Effect<BlobHandle, BlobError | FileLengthRequired> =>
  storeSource({
    ...options,
    declared: options.bytes.byteLength,
    source: options.bytes.byteLength === 0 ? Stream.empty : Stream.make(options.bytes),
  });

export const uploadContentType = (request: HttpServerRequest.HttpServerRequest) =>
  request.headers["x-executor-content-type"] ??
  request.headers["content-type"] ??
  defaultContentType;

export const uploadedResponse = (handle: BlobHandle) =>
  HttpServerResponse.jsonUnsafe(handle, {
    status: 201,
    headers: { "cache-control": "no-store" },
  });

export const redeemFileLink = <R>(options: {
  readonly transfer: FileTransfer;
  readonly token: string;

  readonly authorize: (claims: FileLinkClaims) => Effect.Effect<boolean, BlobUnavailable, R>;
}): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest | R
> =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const { links, userContent } = options.transfer;
    if (links === undefined) return yield* new BlobUnavailable();
    const get = request.method === "GET" || request.method === "HEAD";
    if (!get && request.method !== "PUT")
      return HttpServerResponse.empty({ status: 405, headers: { allow: "GET, HEAD, PUT" } });
    const claims = yield* links.verify(options.token, get ? "get" : "put");
    if (!(yield* options.authorize(claims)))
      return yield* new FileLinkInvalid({ reason: "signature" });
    if (get) {
      if (claims.id === undefined) return yield* new FileLinkInvalid({ reason: "malformed" });
      return yield* downloadHandle({
        userContent,
        owner: claims.owner,
        id: claims.id,
        expectedSha256: claims.sha256,
        filename: claims.filename,
      });
    }
    return uploadedResponse(
      yield* uploadHandle({
        userContent,
        owner: claims.owner,
        contentType: claims.contentType ?? uploadContentType(request),
        maxBytes: claims.maxBytes,
      }),
    );
  }).pipe(
    Effect.catch((error) =>
      Schema.is(BlobError)(error) ||
      Schema.is(FileLengthRequired)(error) ||
      Schema.is(FileLinkInvalid)(error)
        ? Effect.succeed(fileTransferError(error))
        : Effect.logWarning("A file link failed").pipe(
            Effect.as(fileTransferError(new BlobUnavailable())),
          ),
    ),
  );

export const uploadResponse = (
  effect: ReturnType<typeof uploadHandle>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  HttpServerRequest.HttpServerRequest
> =>
  effect.pipe(
    Effect.map(uploadedResponse),
    Effect.catch((error) =>
      Schema.is(BlobError)(error) || Schema.is(FileLengthRequired)(error)
        ? Effect.succeed(fileTransferError(error))
        : Effect.logWarning("A file upload failed").pipe(
            Effect.as(fileTransferError(new BlobUnavailable())),
          ),
    ),
  );

export class FileTooLarge extends Schema.TaggedError<FileTooLarge>()("FileTooLarge", {
  id: Schema.String,
  size: Schema.Int,
  maximum: Schema.Int,
  sha256: Schema.String,
}) {}

export const readHandleBytes = (options: {
  readonly userContent: UserContentOptions;
  readonly owner: string;
  readonly id: string;
  readonly maxBytes: number;
}): Effect.Effect<
  { readonly handle: BlobHandle; readonly bytes: Uint8Array },
  BlobError | FileTooLarge
> => {
  const { store, handles } = options.userContent;
  return Effect.gen(function* () {
    const found = yield* handles.stat({ owner: options.owner, id: options.id });
    const { handle } = found;
    if (handle.size > options.maxBytes)
      return yield* new FileTooLarge({
        id: handle.id,
        size: handle.size,
        maximum: options.maxBytes,
        sha256: handle.sha256,
      });
    const object = yield* store.stream(found.key as BlobKey).pipe(
      Effect.mapError(() => new BlobUnavailable()),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(new BlobNotFound({ id: handle.id })),
          onSome: Effect.succeed,
        }),
      ),
    );

    const capacity = Math.min(handle.size, options.maxBytes);
    let buffer = new Uint8Array(capacity);
    let total = 0;
    yield* object.body.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          const next = total + chunk.byteLength;
          if (next > options.maxBytes)
            return Effect.fail(
              new FileTooLarge({
                id: handle.id,
                size: next,
                maximum: options.maxBytes,
                sha256: handle.sha256,
              }),
            );
          if (next > buffer.byteLength) {
            const grown = new Uint8Array(
              Math.min(options.maxBytes, Math.max(next, buffer.byteLength * 2)),
            );
            grown.set(buffer.subarray(0, total));
            buffer = grown;
          }
          buffer.set(chunk, total);
          total = next;
          return Effect.void;
        }),
      ),
      Effect.mapError((error) => (error instanceof FileTooLarge ? error : new BlobUnavailable())),
    );
    const bytes = total === buffer.byteLength ? buffer : buffer.slice(0, total);
    return { handle, bytes };
  });
};

export const decodeUtf8Text = (contentType: string, bytes: Uint8Array): string | undefined => {
  if (!isTextContent(contentType)) return undefined;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};
