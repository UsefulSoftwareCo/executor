import * as Cloudflare from "alchemy/Cloudflare";
import { Clock, Effect, Layer, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { Jwks } from "effect/jose";
import { githubOidcKeys } from "../contracts/proof-store.ts";
import {
  CompletedUpload,
  ObjectKey,
  productBucketName,
  productOidcAudience,
  productStoreAccount,
  productStoreLimits,
  productStorePolicy,
  productStoreHost,
  productWorkerName,
  type Permission,
} from "../contracts/product-store.ts";
import { ProductStoreWorker, ReleaseProducts } from "../infrastructure/product-store.ts";
import { storePermissionProblems } from "../contracts/release-rules.ts";
import { UploadRefused, verifyGithubOidcToken } from "./proof-upload-authorization.ts";

const CompletedUploadJson = Schema.fromJsonString(CompletedUpload);

const verifiedCloudflareTokens = new Map<string, number>();

const json = (status: number, body: unknown) =>
  Effect.succeed(
    HttpServerResponse.fromWeb(
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json", "cache-control": "no-store" },
      }),
    ),
  );

const refuse = (status: 400 | 401 | 403 | 404 | 409 | 413, reason: string) =>
  json(status, { error: reason });

const sha256Hex = (text: string) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const byteRange = (header: string | null, size: number) => {
  if (header === null) return undefined;
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim());
  if (match === null) return undefined;
  const [, first, last] = match;
  if (first === "" && last === "") return undefined;
  if (first === "") {
    const length = Math.min(Number(last), size);
    return { offset: size - length, length };
  }
  const offset = Number(first);
  if (offset >= size) return undefined;
  const end = last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return end < offset ? undefined : { offset, length: end - offset + 1 };
};

export default ProductStoreWorker.make(
  Effect.sync(() =>
    globalThis.__ALCHEMY_RUNTIME__
      ? { main: import.meta.url }
      : {
          main: import.meta.url,
          name: productWorkerName,
          workersDev: false,
          domain: { name: productStoreHost },
          compatibility: { date: "2026-09-08", flags: ["nodejs_compat"] },
        },
  ),
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(ReleaseProducts);

    const githubKeys = HttpClient.get(githubOidcKeys).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Jwks.KeySet)),
      Effect.provide(FetchHttpClient.layer),
      Effect.mapError(
        () => new UploadRefused({ status: 401, reasons: ["GitHub's OIDC keys are unavailable"] }),
      ),
    );

    const cloudflareTokenAllowed = (token: string) =>
      Effect.gen(function* () {
        const digest = yield* sha256Hex(token);
        const now = yield* Clock.currentTimeMillis;
        const until = verifiedCloudflareTokens.get(digest);
        if (until !== undefined && until > now) return true;
        const status = yield* HttpClient.execute(
          HttpClientRequest.get(
            `https://api.cloudflare.com/client/v4/accounts/${productStoreAccount}/r2/buckets/${productBucketName}`,
          ).pipe(HttpClientRequest.bearerToken(token)),
        ).pipe(
          Effect.flatMap((response) => response.arrayBuffer.pipe(Effect.as(response.status))),
          Effect.provide(FetchHttpClient.layer),
          Effect.orElseSucceed(() => 0),
        );
        if (status !== 200) return false;
        verifiedCloudflareTokens.set(
          digest,
          now + productStorePolicy.cloudflareTokenCacheSeconds * 1000,
        );
        return true;
      });

    const authorize = (request: Request, wanted: Permission) =>
      Effect.gen(function* () {
        const header = request.headers.get("authorization") ?? "";
        const cloudflare = /^Cloudflare (\S+)$/u.exec(header)?.[1];
        if (cloudflare !== undefined) {
          if (yield* cloudflareTokenAllowed(cloudflare)) return;
          return yield* new UploadRefused({
            status: 403,
            reasons: [`That Cloudflare token cannot reach the ${productBucketName} bucket`],
          });
        }
        const bearer = /^Bearer (\S+)$/u.exec(header)?.[1];
        if (bearer === undefined)
          return yield* new UploadRefused({
            status: 401,
            reasons: [
              "The product store needs a GitHub Actions OIDC token (Bearer) or a Cloudflare API token that can reach its bucket (Cloudflare)",
            ],
          });
        const claims = yield* verifyGithubOidcToken(bearer, yield* githubKeys, {
          audience: productOidcAudience,
          maxTokenAgeSeconds: productStorePolicy.maxTokenAgeSeconds,
        });
        const problems = storePermissionProblems(claims, wanted);
        if (problems.length > 0)
          return yield* new UploadRefused({ status: 403, reasons: [...problems] });
      });

    const read = (request: Request, key: ObjectKey) =>
      Effect.gen(function* () {
        yield* authorize(request, "read");
        const head = yield* bucket.head(key);
        if (head === null) return yield* refuse(404, `${key} is not stored`);
        const range = byteRange(request.headers.get("range"), head.size);
        const headers = new Headers({
          "content-type": head.httpMetadata?.contentType ?? "application/octet-stream",
          "cache-control": "no-store",
          "accept-ranges": "bytes",
          etag: head.httpEtag,
          "last-modified": head.uploaded.toUTCString(),
        });
        if (request.method === "HEAD") {
          headers.set("content-length", String(head.size));
          return HttpServerResponse.fromWeb(new Response(null, { status: 200, headers }));
        }
        const object = yield* bucket.get(key, range === undefined ? undefined : { range });
        if (object === null) return yield* refuse(404, `${key} is not stored`);
        const body = object.readable ?? null;
        if (range === undefined) {
          headers.set("content-length", String(head.size));
          return HttpServerResponse.fromWeb(new Response(body, { status: 200, headers }));
        }
        headers.set(
          "content-range",
          `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`,
        );
        headers.set("content-length", String(range.length));
        return HttpServerResponse.fromWeb(new Response(body, { status: 206, headers }));
      });

    const bodyLength = (request: Request) => Number(request.headers.get("content-length") ?? "-1");

    const write = (request: Request, key: ObjectKey) =>
      Effect.gen(function* () {
        yield* authorize(request, "write");
        const length = bodyLength(request);
        if (length < 0) return yield* refuse(400, "A put needs a content-length");
        if (length > productStoreLimits.maxSmallObjectBytes)
          return yield* refuse(413, "Use a multipart upload for objects this large");
        if (request.headers.get("if-none-match") === "*" && (yield* bucket.head(key)) !== null)
          return yield* refuse(409, `${key} already exists`);
        yield* bucket.put(key, request.body ?? new Uint8Array(), {
          contentLength: length,
          httpMetadata: {
            contentType: request.headers.get("content-type") ?? "application/octet-stream",
          },
        });
        return HttpServerResponse.empty({ status: 204 });
      });

    const remove = (request: Request, key: ObjectKey) =>
      Effect.gen(function* () {
        yield* authorize(request, "write");
        yield* bucket.delete(key);
        return HttpServerResponse.empty({ status: 204 });
      });

    const list = (request: Request, url: URL) =>
      Effect.gen(function* () {
        yield* authorize(request, "read");
        const prefix = url.searchParams.get("prefix") ?? "";
        if (!Schema.is(ObjectKey)(`${prefix}x`))
          return yield* refuse(400, `${prefix} is not a store prefix`);
        const cursor = url.searchParams.get("cursor") ?? undefined;
        const listed = yield* bucket.list({
          prefix,
          limit: productStoreLimits.maxListKeys,
          ...(cursor === undefined ? {} : { cursor }),
        });
        return yield* json(200, {
          keys: listed.objects.map((object) => ({
            key: object.key,
            size: object.size,
            uploaded: object.uploaded.toISOString(),
          })),
          ...(listed.truncated ? { cursor: listed.cursor } : {}),
        });
      });

    const startUpload = (request: Request, key: ObjectKey) =>
      Effect.gen(function* () {
        yield* authorize(request, "write");
        const upload = yield* bucket.createMultipartUpload(key, {
          httpMetadata: {
            contentType: request.headers.get("content-type") ?? "application/octet-stream",
          },
        });
        return yield* json(201, { uploadId: upload.uploadId });
      });

    const uploadPart = (request: Request, key: ObjectKey, url: URL) =>
      Effect.gen(function* () {
        yield* authorize(request, "write");
        const uploadId = url.searchParams.get("upload") ?? "";
        const partNumber = Number(url.searchParams.get("part") ?? "0");
        const length = bodyLength(request);
        if (uploadId === "" || !Number.isInteger(partNumber) || partNumber < 1)
          return yield* refuse(400, "A part needs ?upload=<id>&part=<n>");
        if (length < 0 || length > productStoreLimits.partBytes)
          return yield* refuse(413, `A part holds at most ${productStoreLimits.partBytes} bytes`);
        const upload = yield* bucket.resumeMultipartUpload(key, uploadId);
        const part = yield* upload.uploadPart(partNumber, request.body ?? new Uint8Array());
        return yield* json(200, { partNumber: part.partNumber, etag: part.etag });
      });

    const finishUpload = (request: Request, key: ObjectKey, url: URL) =>
      Effect.gen(function* () {
        yield* authorize(request, "write");
        const uploadId = url.searchParams.get("upload") ?? "";
        const body = yield* Effect.promise(() => request.text());
        const decoded = yield* Schema.decodeUnknownEffect(CompletedUploadJson)(body).pipe(
          Effect.result,
        );
        if (uploadId === "" || decoded._tag === "Failure")
          return yield* refuse(400, "Completing needs ?upload=<id> and the uploaded parts");
        const upload = yield* bucket.resumeMultipartUpload(key, uploadId);
        yield* upload.complete([...decoded.success.parts]);
        return HttpServerResponse.empty({ status: 204 });
      });

    const abortUpload = (request: Request, key: ObjectKey, url: URL) =>
      Effect.gen(function* () {
        yield* authorize(request, "write");
        const upload = yield* bucket.resumeMultipartUpload(
          key,
          url.searchParams.get("upload") ?? "",
        );
        yield* upload.abort();
        return HttpServerResponse.empty({ status: 204 });
      });

    const route = (request: Request) => {
      const url = new URL(request.url);
      const [area, ...rest] = url.pathname.split("/").slice(1);
      if (area === "list" && request.method === "GET") return list(request, url);
      const completing = rest.at(-1) === "complete";
      const raw = (completing ? rest.slice(0, -1) : rest).map(decodeURIComponent).join("/");
      if (!Schema.is(ObjectKey)(raw)) return refuse(404, "Not a store key");
      const key = raw;
      if (area === "o") {
        if (request.method === "GET" || request.method === "HEAD") return read(request, key);
        if (request.method === "PUT") return write(request, key);
        if (request.method === "DELETE") return remove(request, key);
      }
      if (area === "mpu") {
        if (request.method === "POST" && completing) return finishUpload(request, key, url);
        if (request.method === "POST") return startUpload(request, key);
        if (request.method === "PUT") return uploadPart(request, key, url);
        if (request.method === "DELETE") return abortUpload(request, key, url);
      }
      return refuse(404, "Not a store route");
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.toWeb(
          yield* HttpServerRequest.HttpServerRequest,
        ).pipe(Effect.orDie);
        return yield* route(request).pipe(
          Effect.catchIf(
            (error): error is UploadRefused => Schema.is(UploadRefused)(error),
            (refused) => refuse(refused.status, refused.reasons.join("; ")),
          ),
          Effect.catch((error) =>
            json(500, { error: `The product store failed: ${String(error).slice(0, 300)}` }),
          ),
        );
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding))),
);
