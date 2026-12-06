import * as Cloudflare from "alchemy/Cloudflare";
import { Cause, Config, DateTime, Effect, Layer, Option, Redacted, Schema } from "effect";
import { storeFailureOf } from "./proof-store-failure.ts";
import { FetchHttpClient, HttpClient, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Jwks } from "effect/jose";
import {
  ProofManifestJson,
  bundleFiles,
  manifestProblems,
  packMediaType,
  packedMembers,
  proofContract,
  proofManifestVersion,
  type ProofManifest,
} from "../contracts/proof-manifest.ts";
import {
  BundleToken,
  PendingBundle,
  bundleKey,
  bundleUrl,
  githubOidcKeys,
  pendingKey,
  proofLimits,
  proofStoreHost,
  proofUploadPolicy,
  proofWorkerName,
  sealedKey,
  traceViewerPath,
} from "../contracts/proof-store.ts";
import {
  ProofBundles,
  ProofStore,
  traceViewerDirectory,
  traceViewerHeaders,
} from "../infrastructure/proof-store.ts";
import { ScoreboardSignIn } from "../infrastructure/scoreboard-sign-in.ts";
import {
  UploadRefused,
  continuationProblems,
  creationProblems,
  verifyGithubOidcToken,
} from "./proof-upload-authorization.ts";
import { StoredSourceJson, sourceKinds, type SourceKind } from "../contracts/scoreboard.ts";
import {
  AccessClaims,
  CurrentSiteJson,
  RenderId,
  SitePath,
  accessCertsOf,
  ownerAccessProblems,
  scoreboardAccess,
  scoreboardSignInBindings,
  scoreboardCurrentSiteKey,
  scoreboardLimits,
  scoreboardOidcAudience,
  scoreboardSourcesPrefix,
  siteKey,
  siteWriteProblems,
  sourceKey,
  sourceReadProblems,
  sourceWriteProblems,
} from "../contracts/scoreboard-store.ts";
import { adapt } from "./scoreboard/adapters.ts";
import { Jwt } from "effect/jose";
import { SecureRandom, Signature } from "effect/crypto";

const PendingBundleJson = Schema.fromJsonString(PendingBundle);

const commonHeaders = {
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

const viewerPolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const filePolicy = "default-src 'none'; img-src 'self'; media-src 'self'; sandbox";

const json = (status: number, body: unknown) =>
  Effect.succeed(
    HttpServerResponse.fromWeb(
      new Response(JSON.stringify(body), {
        status,
        headers: {
          ...commonHeaders,
          "content-type": "application/json",
          "cache-control": "no-store",
        },
      }),
    ),
  );

const notFound = () =>
  Effect.succeed(
    HttpServerResponse.fromWeb(
      new Response("Not found", {
        status: 404,
        headers: { ...commonHeaders, "content-type": "text/plain", "cache-control": "no-store" },
      }),
    ),
  );

const refuse = (status: 400 | 401 | 403 | 404 | 409 | 413, reasons: ReadonlyArray<string>) =>
  json(status, { error: reasons.join("; ") });

const sha256Hex = (bytes: ArrayBuffer) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const newToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const encoded = btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/u, "");
  return Schema.decodeUnknownSync(BundleToken)(encoded);
};

const pagePolicy = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

const signInRefused = (reasons: ReadonlyArray<string>) =>
  Effect.succeed(
    HttpServerResponse.fromWeb(
      new Response(`Sign-in required: ${reasons.join("; ")}`, {
        status: 403,
        headers: { ...commonHeaders, "content-type": "text/plain", "cache-control": "no-store" },
      }),
    ),
  );

const isSourceKind = (value: string | undefined): value is SourceKind =>
  sourceKinds.some((kind) => kind === value);

const accessCryptoLayer = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto));

const MembersJson = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      pack: Schema.String,
      offset: Schema.Int,
      bytes: Schema.Int,
      sha256: Schema.String,
      mediaType: Schema.String,
    }),
  ),
);

const membersKey = (token: BundleToken) => bundleKey(token, ".members.json");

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

export default ProofStore.make(
  Effect.gen(function* () {
    if (globalThis.__ALCHEMY_RUNTIME__) return { main: import.meta.url };
    const { signIn, application } = yield* ScoreboardSignIn;
    return {
      main: import.meta.url,
      name: proofWorkerName,
      workersDev: false,
      domain: { name: proofStoreHost },
      compatibility: { date: "2026-09-08", flags: ["nodejs_compat"] },
      assets: {
        directory: traceViewerDirectory(),
        base: "/trace",
        headers: traceViewerHeaders,
        htmlHandling: "none" as const,
        notFoundHandling: "none" as const,
      },
      env: {
        [scoreboardSignInBindings.owner]: Redacted.make(signIn.owner),
        [scoreboardSignInBindings.teamDomain]: signIn.teamDomain,
        [scoreboardSignInBindings.audience]: application.aud,
      },
    };
  }),
  Effect.gen(function* () {
    const bucket = yield* Cloudflare.R2.ReadWriteBucket(ProofBundles);

    const githubKeys = HttpClient.get(githubOidcKeys).pipe(
      Effect.flatMap((response) => response.json),
      Effect.flatMap(Schema.decodeUnknownEffect(Jwks.KeySet)),
      Effect.provide(FetchHttpClient.layer),
      Effect.mapError(
        () => new UploadRefused({ status: 401, reasons: ["GitHub's OIDC keys are unavailable"] }),
      ),
    );

    const authenticate = (request: Request) =>
      Effect.gen(function* () {
        const header = request.headers.get("authorization") ?? "";
        const token = /^Bearer (\S+)$/u.exec(header)?.[1];
        if (token === undefined)
          return yield* new UploadRefused({
            status: 401,
            reasons: ["Uploads need a GitHub Actions OIDC token as a bearer token"],
          });
        return yield* verifyGithubOidcToken(token, yield* githubKeys);
      });

    const allow = (problems: ReadonlyArray<string>, status: 401 | 403) =>
      problems.length === 0
        ? Effect.void
        : Effect.fail(new UploadRefused({ status, reasons: problems }));

    const readPending = (token: BundleToken) =>
      Effect.gen(function* () {
        const object = yield* bucket.get(pendingKey(token));
        if (object === null) return undefined;
        const pending = yield* Schema.decodeUnknownEffect(PendingBundleJson)(yield* object.text());
        const manifest = yield* Schema.decodeUnknownEffect(ProofManifestJson)(pending.manifest);
        return { pending, manifest };
      });

    const createBundle = (request: Request) =>
      Effect.gen(function* () {
        const claims = yield* authenticate(request);
        const body = yield* Effect.promise(() => request.text());
        if (body.length > proofLimits.maxManifestBytes)
          return yield* refuse(413, ["The manifest is too large"]);
        const decoded = yield* Schema.decodeUnknownEffect(ProofManifestJson)(body).pipe(
          Effect.result,
        );
        if (decoded._tag === "Failure")
          return yield* refuse(400, [
            `The manifest does not match ${proofManifestVersion} as this store knows it (contract ${proofContract().fingerprint})`,
          ]);
        const manifest = decoded.success;
        const problems = manifestProblems(manifest);
        if (problems.length > 0) return yield* refuse(400, problems);
        yield* allow(creationProblems(claims, manifest), 403);
        const files = bundleFiles(manifest);
        const total = files.reduce((sum, file) => sum + file.bytes, 0);
        if (files.length > proofLimits.maxFiles)
          return yield* refuse(413, [`A bundle may hold ${proofLimits.maxFiles} files`]);
        if (total > proofLimits.maxBundleBytes)
          return yield* refuse(413, [`A bundle may hold ${proofLimits.maxBundleBytes} bytes`]);
        const oversized = files.find((file) => file.bytes > proofLimits.maxFileBytes);
        if (oversized !== undefined)
          return yield* refuse(413, [
            `${oversized.path} is larger than ${proofLimits.maxFileBytes} bytes`,
          ]);
        const token = newToken();
        const pending = Schema.encodeSync(PendingBundleJson)({
          runId: claims.run_id,
          runAttempt: claims.run_attempt,
          createdAt: DateTime.formatIso(yield* DateTime.now),
          manifest: body,
        });
        yield* bucket.put(pendingKey(token), pending, {
          httpMetadata: { contentType: "application/json" },
        });
        return yield* json(201, { token, url: bundleUrl(token), files });
      });

    const mediaTypeOf = (manifest: ProofManifest, path: string) =>
      path === manifest.viewer.path
        ? "text/html; charset=utf-8"
        : path === manifest.contractDiff.file?.path ||
            path === manifest.reports?.gate.path ||
            path === manifest.reports?.plan.path
          ? "application/json"
          : (manifest.packs ?? []).some((pack) => pack.path === path)
            ? packMediaType
            : manifest.evidence.flatMap((item) => item.files).find((file) => file.path === path)
                ?.mediaType;

    const uploadFile = (request: Request, token: BundleToken, path: string) =>
      Effect.gen(function* () {
        const claims = yield* authenticate(request);
        const found = yield* readPending(token);
        if (found === undefined) return yield* refuse(404, ["No open upload has this token"]);
        yield* allow(continuationProblems(claims, found.pending), 403);
        const declared = bundleFiles(found.manifest).find((file) => file.path === path);
        const mediaType = mediaTypeOf(found.manifest, path);
        if (declared === undefined || mediaType === undefined)
          return yield* refuse(400, [`${path} is not in the manifest`]);
        const body = yield* Effect.promise(() => request.arrayBuffer());
        if (body.byteLength !== declared.bytes)
          return yield* refuse(400, [
            `${path} has ${body.byteLength} bytes, the manifest says ${declared.bytes}`,
          ]);
        const digest = yield* sha256Hex(body);
        if (digest !== declared.sha256)
          return yield* refuse(400, [`${path} does not match its hash in the manifest`]);
        yield* bucket.put(bundleKey(token, path), body, {
          sha256: declared.sha256,
          httpMetadata: { contentType: mediaType },
        });
        return HttpServerResponse.empty({ status: 204 });
      });

    const sealBundle = (request: Request, token: BundleToken) =>
      Effect.gen(function* () {
        const claims = yield* authenticate(request);
        const found = yield* readPending(token);
        if (found === undefined) return yield* refuse(404, ["No open upload has this token"]);
        yield* allow(continuationProblems(claims, found.pending), 403);
        const files = bundleFiles(found.manifest);
        const stored = yield* Effect.forEach(
          files,
          (file) =>
            bucket.head(bundleKey(token, file.path)).pipe(Effect.map((head) => ({ file, head }))),
          { concurrency: 8 },
        );
        const missing = stored.filter(
          ({ file, head }) =>
            head === null || head.size !== file.bytes || head.checksums.sha256 === undefined,
        );
        if (missing.length > 0)
          return yield* refuse(409, [
            `Not uploaded or not verified: ${missing.map(({ file }) => file.path).join(", ")}`,
          ]);
        yield* bucket.put(
          membersKey(token),
          JSON.stringify(
            Object.fromEntries(
              packedMembers(found.manifest).map((member) => [member.path, member]),
            ),
          ),
          { httpMetadata: { contentType: "application/json" } },
        );
        yield* bucket.put(sealedKey(token), found.pending.manifest, {
          httpMetadata: { contentType: "application/json" },
        });
        yield* bucket.delete(pendingKey(token));
        return yield* json(200, {
          token,
          url: bundleUrl(token),
          files: files.length,
          bytes: files.reduce((sum, file) => sum + file.bytes, 0),
        });
      });

    const serveMember = (request: Request, token: BundleToken, path: string) =>
      Effect.gen(function* () {
        const index = yield* bucket.get(membersKey(token));
        if (index === null) return yield* notFound();
        const members = Schema.decodeUnknownSync(MembersJson)(yield* index.text());
        const member = members[path];
        if (member === undefined) return yield* notFound();
        const range = byteRange(request.headers.get("range"), member.bytes);
        const object = yield* bucket.get(bundleKey(token, member.pack), {
          range:
            range === undefined
              ? { offset: member.offset, length: member.bytes }
              : { offset: member.offset + range.offset, length: range.length },
        });
        if (object === null) return yield* notFound();
        const headers = new Headers({
          ...commonHeaders,
          "content-type": member.mediaType,
          "cache-control": "public, max-age=604800, immutable",
          "accept-ranges": "bytes",
          etag: `"${member.sha256}"`,
          "content-security-policy": filePolicy,
        });
        const body = request.method === "HEAD" ? null : (object.readable ?? null);
        if (range === undefined) {
          headers.set("content-length", String(member.bytes));
          return HttpServerResponse.fromWeb(new Response(body, { status: 200, headers }));
        }
        headers.set(
          "content-range",
          `bytes ${range.offset}-${range.offset + range.length - 1}/${member.bytes}`,
        );
        headers.set("content-length", String(range.length));
        return HttpServerResponse.fromWeb(new Response(body, { status: 206, headers }));
      });

    const serve = (request: Request, token: BundleToken, path: string) =>
      Effect.gen(function* () {
        const sealed = yield* bucket.head(sealedKey(token));
        if (sealed === null) return yield* notFound();
        const key = bundleKey(token, path);
        const head = yield* bucket.head(key);
        if (head === null) return yield* serveMember(request, token, path);
        const range = byteRange(request.headers.get("range"), head.size);
        const object = yield* bucket.get(key, range === undefined ? undefined : { range });
        if (object === null) return yield* notFound();
        const headers = new Headers({
          ...commonHeaders,
          "content-type": head.httpMetadata?.contentType ?? "application/octet-stream",
          "cache-control": "public, max-age=604800, immutable",
          "accept-ranges": "bytes",
          etag: head.httpEtag,
          "content-security-policy": path === "index.html" ? viewerPolicy : filePolicy,
        });
        const body = request.method === "HEAD" ? null : (object.readable ?? null);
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

    const authenticateScoreboard = (request: Request) =>
      Effect.gen(function* () {
        const header = request.headers.get("authorization") ?? "";
        const token = /^Bearer (\S+)$/u.exec(header)?.[1];
        if (token === undefined)
          return yield* new UploadRefused({
            status: 401,
            reasons: ["The scoreboard needs a GitHub Actions OIDC token as a bearer token"],
          });
        return yield* verifyGithubOidcToken(token, yield* githubKeys, {
          audience: scoreboardOidcAudience,
          maxTokenAgeSeconds: proofUploadPolicy.maxTokenAgeSeconds,
        });
      });

    const fileSource = (request: Request, kind: SourceKind, id: string) =>
      Effect.gen(function* () {
        const claims = yield* authenticateScoreboard(request);
        const body = yield* Effect.promise(() => request.text());
        if (body.length > scoreboardLimits.maxSourceBytes)
          return yield* refuse(413, [`A record may hold ${scoreboardLimits.maxSourceBytes} bytes`]);
        const decoded = Schema.decodeUnknownOption(StoredSourceJson)(body);
        if (Option.isNone(decoded))
          return yield* refuse(400, ["The body is not a scoreboard source record"]);
        const source = decoded.value;
        if (source.kind !== kind || source.id !== id)
          return yield* refuse(400, [
            `The record is ${source.kind}/${source.id}, the path ${kind}/${id}`,
          ]);
        yield* allow(sourceWriteProblems(claims, source), 403);
        const unreadable = adapt([source]).refused;
        if (unreadable.length > 0)
          return yield* refuse(
            400,
            unreadable.map((entry) => entry.why),
          );
        const stored = yield* bucket.put(sourceKey(kind, id), body, {
          onlyIf: { etagDoesNotMatch: "*" },
          httpMetadata: { contentType: "application/json" },
        });
        if (stored === null) return yield* refuse(409, [`${kind}/${id} is already filed`]);
        return yield* json(201, { key: sourceKey(kind, id) });
      });

    const listSources = (request: Request, cursor: string | null) =>
      Effect.gen(function* () {
        yield* allow(sourceReadProblems(yield* authenticateScoreboard(request)), 403);
        const listed = yield* bucket.list({
          prefix: scoreboardSourcesPrefix,
          limit: 1000,
          ...(cursor === null ? {} : { cursor }),
        });
        return yield* json(200, {
          keys: listed.objects.map((object) => object.key),
          cursor: listed.truncated ? listed.cursor : null,
        });
      });

    const readSource = (request: Request, kind: SourceKind, id: string) =>
      Effect.gen(function* () {
        yield* allow(sourceReadProblems(yield* authenticateScoreboard(request)), 403);
        const object = yield* bucket.get(sourceKey(kind, id));
        if (object === null) return yield* notFound();
        return HttpServerResponse.fromWeb(
          new Response(yield* object.text(), {
            status: 200,
            headers: {
              ...commonHeaders,
              "content-type": "application/json",
              "cache-control": "no-store",
            },
          }),
        );
      });

    const putSiteFile = (request: Request, render: RenderId, path: string) =>
      Effect.gen(function* () {
        yield* allow(siteWriteProblems(yield* authenticateScoreboard(request), render), 403);
        if (!Schema.is(SitePath)(path)) return yield* refuse(400, [`${path} is not a page path`]);
        const body = yield* Effect.promise(() => request.text());
        if (body.length > scoreboardLimits.maxSiteFileBytes)
          return yield* refuse(413, [`A page may hold ${scoreboardLimits.maxSiteFileBytes} bytes`]);
        yield* bucket.put(siteKey(render, path), body, {
          httpMetadata: { contentType: "text/html; charset=utf-8" },
        });
        return HttpServerResponse.empty({ status: 204 });
      });

    const publishSite = (request: Request, render: RenderId) =>
      Effect.gen(function* () {
        yield* allow(siteWriteProblems(yield* authenticateScoreboard(request), render), 403);
        const listed = yield* bucket.list({ prefix: siteKey(render, ""), limit: 1000 });
        const files = listed.objects
          .map((object) => object.key.slice(siteKey(render, "").length))
          .filter((path) => Schema.is(SitePath)(path));
        if (!files.includes("index.html"))
          return yield* refuse(409, [`render ${render} has no index.html`]);
        if (files.length > scoreboardLimits.maxSiteFiles)
          return yield* refuse(413, [`A render may hold ${scoreboardLimits.maxSiteFiles} pages`]);
        const current = Schema.encodeSync(CurrentSiteJson)({
          render,
          publishedAt: DateTime.formatIso(yield* DateTime.now),
          files,
        });
        yield* bucket.put(scoreboardCurrentSiteKey, current, {
          httpMetadata: { contentType: "application/json" },
        });
        return yield* json(200, { render, files: files.length });
      });

    const accessKeys = (teamDomain: string) =>
      HttpClient.get(accessCertsOf(teamDomain)).pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Jwks.KeySet)),
        Effect.provide(FetchHttpClient.layer),
      );

    const signInExpectation = Config.all({
      owner: Config.Redacted(scoreboardSignInBindings.owner),
      teamDomain: Config.NonEmptyString(scoreboardSignInBindings.teamDomain),
      audience: Config.NonEmptyString(scoreboardSignInBindings.audience),
    }).pipe(Effect.map((settings) => ({ ...settings, owner: Redacted.value(settings.owner) })));

    const ownerSignedIn = (request: Request) =>
      Effect.gen(function* () {
        const assertion = request.headers.get("cf-access-jwt-assertion");
        if (assertion === null) return ["no sign-in came with the request"];
        const expected = yield* signInExpectation;
        const keys = yield* Jwks.makeLocal(yield* accessKeys(expected.teamDomain));
        const verified = yield* Jwt.verifyWithKeySet(AccessClaims, assertion, {
          issuer: expected.teamDomain,
          algorithms: ["RS256"],
          clockTolerance: "60 seconds",
          maxTokenAge: `${scoreboardAccess.maxSessionSeconds} seconds`,
          requiredClaims: ["exp", "iat"],
        }).pipe(Effect.provideService(Jwks.Jwks, keys));
        return ownerAccessProblems(verified.claims, expected);
      }).pipe(
        Effect.provide(accessCryptoLayer),
        Effect.catch(() => Effect.succeed(["the sign-in could not be verified"])),
      );

    const servePage = (request: Request, path: string) =>
      Effect.gen(function* () {
        const problems = yield* ownerSignedIn(request);
        if (problems.length > 0) return yield* signInRefused(problems);
        const pointer = yield* bucket.get(scoreboardCurrentSiteKey);
        if (pointer === null) return yield* notFound();
        const current = yield* Schema.decodeUnknownEffect(CurrentSiteJson)(yield* pointer.text());
        if (!current.files.includes(path)) return yield* notFound();
        const object = yield* bucket.get(siteKey(current.render, path));
        if (object === null) return yield* notFound();
        return HttpServerResponse.fromWeb(
          new Response(request.method === "HEAD" ? null : yield* object.text(), {
            status: 200,
            headers: {
              ...commonHeaders,
              "content-type": "text/html; charset=utf-8",
              "cache-control": "private, no-store",
              "content-security-policy": pagePolicy,
            },
          }),
        );
      });

    const scoreboardApi = (request: Request, segments: ReadonlyArray<string>, url: URL) => {
      const [area, kind, id, action] = segments.slice(2);
      if (area === "sources" && segments.length === 3 && request.method === "GET")
        return listSources(request, url.searchParams.get("cursor"));
      if (area === "sources" && segments.length === 5 && isSourceKind(kind) && id !== undefined) {
        const name = decodeURIComponent(id).replace(/\.json$/u, "");
        if (request.method === "PUT") return fileSource(request, kind, name);
        if (request.method === "GET") return readSource(request, kind, name);
      }
      if (area === "site" && Schema.is(RenderId)(kind)) {
        if (
          segments.length === 5 &&
          id === "publish" &&
          action === undefined &&
          request.method === "POST"
        )
          return publishSite(request, kind);
        if (segments.length >= 5 && request.method === "PUT")
          return putSiteFile(request, kind, segments.slice(4).map(decodeURIComponent).join("/"));
      }
      return notFound();
    };

    const route = (request: Request) => {
      const url = new URL(request.url);
      const segments = url.pathname.split("/").slice(1);
      const tokenOf = (value: string | undefined) =>
        Schema.is(BundleToken)(value) ? value : undefined;
      if (url.pathname === "/contract" && request.method === "GET")
        return json(200, proofContract());
      if (segments[0] === "api" && segments[1] === "scoreboard")
        return scoreboardApi(request, segments, url);
      if (url.pathname === "/scoreboard")
        return Effect.succeed(
          HttpServerResponse.redirect("/scoreboard/", { status: 301, headers: commonHeaders }),
        );
      if (segments[0] === "scoreboard" && (request.method === "GET" || request.method === "HEAD")) {
        const rest = segments.slice(1).map(decodeURIComponent).join("/");
        return servePage(request, rest === "" ? "index.html" : rest);
      }
      if (segments[0] === "api" && segments[1] === "bundles") {
        if (segments.length === 2 && request.method === "POST") return createBundle(request);
        const token = tokenOf(segments[2]);
        if (token === undefined) return notFound();
        if (segments.length === 4 && segments[3] === "seal" && request.method === "POST")
          return sealBundle(request, token);
        if (segments[3] === "files" && segments.length > 4 && request.method === "PUT")
          return uploadFile(request, token, segments.slice(4).map(decodeURIComponent).join("/"));
        return notFound();
      }
      if (segments[0] === "b" && (request.method === "GET" || request.method === "HEAD")) {
        const token = tokenOf(segments[1]);
        if (token === undefined) return notFound();
        if (segments.length === 2)
          return Effect.succeed(
            HttpServerResponse.redirect(`/b/${token}/`, { status: 301, headers: commonHeaders }),
          );
        const rest = segments.slice(2).map(decodeURIComponent).join("/");
        return serve(request, token, rest === "" ? "index.html" : rest);
      }
      if (url.pathname === "/trace" || url.pathname === "/trace/")
        return Effect.succeed(
          HttpServerResponse.redirect(`${traceViewerPath}${url.search}`, { status: 302 }),
        );
      return notFound();
    };

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest.toWeb(
          yield* HttpServerRequest.HttpServerRequest,
        ).pipe(Effect.orDie);
        return yield* route(request).pipe(
          Effect.catchIf(
            (error): error is UploadRefused => Schema.is(UploadRefused)(error),
            (refused) => refuse(refused.status, refused.reasons),
          ),
          Effect.catchCause((cause) => {
            const failure = storeFailureOf({
              requestId: crypto.randomUUID(),
              method: request.method,
              pathname: new URL(request.url).pathname,
              cause: Cause.pretty(cause),
            });
            return Effect.logError(failure.log).pipe(
              Effect.andThen(json(failure.status, failure.body)),
            );
          }),
        );
      }),
    };
  }).pipe(Effect.provide(Layer.mergeAll(Cloudflare.R2.ReadWriteBucketBinding))),
);
