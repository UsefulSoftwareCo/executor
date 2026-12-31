import { expect } from "@effect/vitest";
import { hostedProduct, hostedTestHost, tests } from "@executor-js/lab";
import { HostedApi } from "@executor-js/hosted-server/contracts";
import { Effect, Option, Result, Schema } from "effect";
import { type HttpClientError, HttpClientRequest } from "effect/http";
import declarations from "./package-registry.verifies.ts";

const Resolved = Schema.Struct({
  did: Schema.String,
  version: Schema.String,
  uri: Schema.String,
  cid: Schema.String,
  integrity: Schema.String,
  bundle: Schema.Struct({ cid: Schema.String, size: Schema.Number }),
  labels: Schema.Array(Schema.Struct({ val: Schema.String })),
  attestation: Schema.NullOr(Schema.Struct({ issuer: Schema.String })),
  verified: Schema.Struct({ signature: Schema.Boolean, integrity: Schema.Boolean }),
});
type TextFile = { readonly path: string; readonly content: string };
const Failure = Schema.Struct({ _tag: Schema.String, reason: Schema.String });
const refusal = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.result,
    Effect.map((result) =>
      Result.isSuccess(result)
        ? "succeeded"
        : Option.getOrElse(Schema.decodeUnknownOption(Failure)(result.failure), () => "unreadable"),
    ),
  );

const sha256Integrity = (bytes: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", new Uint8Array(bytes))).pipe(
    Effect.map((digest) => `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`),
  );

const packageApp = (
  label: string,
  version: string,
  scope?: string,
  existing?: Effect.Success<typeof hostedTestHost>,
) =>
  Effect.gen(function* () {
    const host = existing ?? (yield* hostedTestHost);
    const api = yield* host.api(HostedApi);
    const organization = host.organization.id;
    const release = yield* api.framework.release({ params: { organization } });
    const name = `@${scope ?? `${host.organization.slug}.executor.community`}/${label}`;
    const files = (body: string, at: string): readonly [TextFile, TextFile] => [
      {
        path: "index.ts",
        content: `import { defineApp, router } from "apps";\n// ${body}\nexport default defineApp({}, { tools: router({}) });\n`,
      },
      {
        path: "package.json",
        content: JSON.stringify({
          name,
          version: at,
          description: "A signed package",
          type: "module",
          dependencies: { apps: release.version },
        }),
      },
    ];
    const app = yield* api.appManagement.create({
      params: { organization },
      payload: {
        name: existing === undefined ? label : `${label} copy`,
        files: files("first", version),
      },
    });
    const params = { organization, app: app.id };
    const workspace = yield* api.appManagement.source({ params });
    const commit = (body: string, at: string, extraFiles: ReadonlyArray<TextFile> = []) =>
      api.appManagement.source({ params }).pipe(
        Effect.flatMap((current) =>
          api.appManagement.commit({
            params,
            payload: {
              expected: current.revision.commit,
              files: [...files(body, at), ...extraFiles],
              message: body,
            },
          }),
        ),
        Effect.map((committed) => committed.revision.commit),
      );
    return { host, api, organization, params, name, first: workspace.revision.commit, commit };
  });

const getJson = <A>(
  host: Effect.Success<typeof hostedTestHost>,
  schema: Schema.Codec<A, unknown>,
  path: string,
  params: Record<string, string>,
) =>
  Effect.gen(function* () {
    const page = yield* host.http({ credential: "none" });
    const answer = yield* page.execute(
      HttpClientRequest.get(path).pipe(HttpClientRequest.setUrlParams(params)),
    );
    const json = yield* answer.json;
    const body = Schema.decodeUnknownOption(schema)(json);
    expect(Option.isSome(body), `${path} answered ${JSON.stringify(json)}`).toBe(true);
    return { status: answer.status, body: Option.getOrThrow(body) };
  });

const Attestations = Schema.Struct({
  records: Schema.Array(
    Schema.Struct({ value: Schema.Struct({ subject: Schema.Struct({ uri: Schema.String }) }) }),
  ),
  cursor: Schema.optional(Schema.String),
});

const attestedSubjects = (
  host: Effect.Success<typeof hostedTestHost>,
  service: string,
  cursor?: string,
): Effect.Effect<ReadonlyArray<string>, HttpClientError.HttpClientError> =>
  getJson(host, Attestations, "/xrpc/com.atproto.repo.listRecords", {
    repo: service,
    collection: "sh.executor.package.attestation",
    limit: "100",
    ...(cursor === undefined ? {} : { cursor }),
  }).pipe(
    Effect.flatMap(({ body }) => {
      const subjects = body.records.map((record) => record.value.subject.uri);
      return body.cursor === undefined
        ? Effect.succeed(subjects)
        : attestedSubjects(host, service, body.cursor).pipe(
            Effect.map((rest) => [...subjects, ...rest]),
          );
    }),
  );

tests(declarations, {
  "publish-verify-and-read-over-atproto": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, params, name, first } = yield* packageApp("signed", "1.0.0");
      const published = yield* api.appManagement.publishVersion({
        params,
        payload: { commit: first },
      });
      expect(published.version).toBe("1.0.0");
      expect(published.did).toMatch(/^did:web:[^:]+(?::[^:]+)*:publishers:[a-z2-7]+$/u);
      expect(published.verified).toEqual({ signature: true, integrity: true });
      expect(published.attestation?.issuer.startsWith("did:web:")).toBe(true);
      const resolved = yield* getJson(host, Resolved, "/api/registry/resolve", { name });
      expect(resolved.status).toBe(200);
      expect(resolved.body.cid).toBe(published.cid);
      expect(resolved.body.integrity).toBe(published.integrity);
      const view = yield* getJson(
        host,
        Schema.Struct({
          did: Schema.String,
          versions: Schema.Array(Schema.Struct({ version: Schema.String })),
        }),
        "/api/registry/package",
        { name },
      );
      expect(view.body.versions.map((entry) => entry.version)).toEqual(["1.0.0"]);
      const explored = yield* getJson(
        host,
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            version: Schema.String,
            did: Schema.String,
          }),
        ),
        "/api/registry/explore",
        { name },
      );
      expect(explored.status).toBe(200);
      expect(explored.body).toEqual([
        expect.objectContaining({ name, version: "1.0.0", did: published.did }),
      ]);

      const handle = name.slice(1, name.indexOf("/"));
      const label = name.slice(name.indexOf("/") + 1);
      const record = yield* getJson(
        host,
        Schema.Struct({
          uri: Schema.String,
          cid: Schema.String,
          value: Schema.Struct({ $type: Schema.String }),
        }),
        "/xrpc/com.atproto.repo.getRecord",
        { repo: handle, collection: "sh.executor.package.version", rkey: `${label}:1.0.0` },
      );
      expect(record.body).toMatchObject({ uri: published.uri, cid: published.cid });
      const listed = yield* getJson(
        host,
        Schema.Struct({ records: Schema.Array(Schema.Struct({ uri: Schema.String })) }),
        "/xrpc/com.atproto.repo.listRecords",
        { repo: published.did, collection: "sh.executor.package.record" },
      );
      expect(listed.body.records.map((entry) => entry.uri)).toEqual([published.package.uri]);
      const described = yield* getJson(
        host,
        Schema.Struct({
          did: Schema.String,
          handle: Schema.String,
          collections: Schema.Array(Schema.String),
        }),
        "/xrpc/com.atproto.repo.describeRepo",
        { repo: published.did },
      );
      expect(described.body).toMatchObject({ did: published.did, handle });
      const byHandle = yield* getJson(
        host,
        Schema.Struct({ did: Schema.String }),
        "/xrpc/com.atproto.identity.resolveHandle",
        { handle },
      );
      expect(byHandle.body.did).toBe(published.did);

      const page = yield* host.http({ credential: "none" });
      const blob = yield* page.execute(
        HttpClientRequest.get("/xrpc/com.atproto.sync.getBlob").pipe(
          HttpClientRequest.setUrlParams({ did: published.did, cid: published.bundle.cid }),
        ),
      );
      expect(blob.status).toBe(200);
      const bytes = new Uint8Array(yield* blob.arrayBuffer);
      expect(bytes.length).toBe(published.bundle.size);
      expect(yield* sha256Integrity(bytes)).toBe(published.integrity);

      const id = published.did.slice(published.did.lastIndexOf(":") + 1);
      const document = yield* getJson(
        host,
        Schema.Struct({ id: Schema.String, alsoKnownAs: Schema.Array(Schema.String) }),
        `/publishers/${id}/did.json`,
        {},
      );
      expect(document.body).toEqual(
        expect.objectContaining({ id: published.did, alsoKnownAs: [`at://${handle}`] }),
      );
      const service = yield* getJson(
        host,
        Schema.Struct({ id: Schema.String }),
        "/.well-known/did.json",
        {},
      );
      expect(service.body.id).toBe(published.attestation?.issuer);
    }),
  "publish-version-reports-skill-limit": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, params, name, commit } = yield* packageApp("skills", "1.0.0");
      const path = "skills/ops/guide.md";
      const oversized = yield* commit("add skills", "1.0.0", [
        { path: "skills/ops/SKILL.md", content: "---\nname: ops\ndescription: Operations\n---\n" },
        { path, content: "é".repeat(32 * 1024) + "!" },
      ]);
      const error = yield* api.appManagement
        .publishVersion({ params, payload: { commit: oversized } })
        .pipe(Effect.flip);
      expect(error).toMatchObject({
        _tag: "PackageRegistryError",
        reason: "skill-listing-limit",
        skillLimit: { kind: "file-bytes", path },
        message: `Reduce ${path} to 64 KiB or less, or move it outside the skill directory.`,
      });
      const listing = yield* getJson(
        host,
        Schema.Array(Schema.Struct({ name: Schema.String })),
        "/api/registry/explore",
        { name },
      );
      expect(listing.body).toEqual([]);
    }),
  "new-format-icon-over-atproto": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const organization = host.organization.id;
      const name = `@${host.organization.slug}.executor.community/drawn`;
      const icon =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6" fill="#0a7"/></svg>\n';
      const app = yield* api.appManagement.create({
        params: { organization },
        payload: {
          name: "drawn",
          files: [
            {
              path: "index.ts",
              content: 'import { McpServer } from "apps";\n\nexport default McpServer.make({});\n',
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name,
                version: "2.0.0",
                description: "A new-format app with an icon",
                type: "module",
                dependencies: { apps: "2.0.0-next.4" },
              }),
            },
            { path: "ui/icon.svg", content: icon },
          ],
        },
      });
      const params = { organization, app: app.id };
      const workspace = yield* api.appManagement.source({ params });
      const published = yield* api.appManagement.publishVersion({
        params,
        payload: { commit: workspace.revision.commit },
      });
      expect(published.version).toBe("2.0.0");
      const explored = yield* getJson(
        host,
        Schema.Array(
          Schema.Struct({
            name: Schema.String,
            did: Schema.String,
            icon: Schema.optional(
              Schema.Struct({ cid: Schema.String, mimeType: Schema.String, size: Schema.Number }),
            ),
          }),
        ),
        "/api/registry/explore",
        { name },
      );
      expect(explored.status).toBe(200);
      const listed = explored.body.find((entry) => entry.name === name);
      const svg = new TextEncoder().encode(icon);
      expect(listed?.icon).toEqual({
        cid: expect.any(String),
        mimeType: "image/svg+xml",
        size: svg.length,
      });
      const page = yield* host.http({ credential: "none" });
      const blob = yield* page.execute(
        HttpClientRequest.get("/xrpc/com.atproto.sync.getBlob").pipe(
          HttpClientRequest.setUrlParams({ did: published.did, cid: listed?.icon?.cid ?? "" }),
        ),
      );
      expect(blob.status).toBe(200);
      expect(new Uint8Array(yield* blob.arrayBuffer)).toEqual(svg);
    }),
  "immutable-and-yanked": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, organization, params, name, first, commit } = yield* packageApp(
        "immutable",
        "1.0.0",
      );
      const one = yield* api.appManagement.publishVersion({ params, payload: { commit: first } });
      const changed = yield* commit("changed without a new version", "1.0.0");
      const refused = yield* api.appManagement
        .publishVersion({ params, payload: { commit: changed } })
        .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      expect(refused).toEqual({ _tag: "PackageRegistryError", reason: "version-exists" });
      const still = yield* getJson(host, Resolved, "/api/registry/resolve", {
        name,
        version: "1.0.0",
      });
      expect(still.body.cid).toBe(one.cid);

      const two = yield* api.appManagement.publishVersion({
        params,
        payload: { commit: yield* commit("second release", "1.1.0") },
      });
      expect((yield* getJson(host, Resolved, "/api/registry/resolve", { name })).body.version).toBe(
        "1.1.0",
      );
      const yanked = yield* api.appManagement.labelPackageVersion({
        params: { organization },
        payload: {
          package: name as typeof one.name,
          version: "1.1.0",
          label: "yanked",
          reason: "broken",
        },
      });
      expect(yanked.labels.map((entry) => entry.val)).toEqual(["yanked"]);
      const latest = yield* getJson(host, Resolved, "/api/registry/resolve", {
        name,
        version: "^1.0.0",
      });
      expect(latest.body.version).toBe("1.0.0");
      const unpinned = yield* getJson(host, Failure, "/api/registry/resolve", {
        name,
        version: "1.1.0",
      });
      expect(unpinned.body).toEqual({ _tag: "PackageRegistryError", reason: "yanked" });
      const pinned = yield* getJson(host, Resolved, "/api/registry/resolve", {
        name,
        version: "1.1.0",
        did: two.did,
        integrity: two.integrity,
      });
      expect(pinned.body.cid).toBe(two.cid);
      expect(pinned.body.labels.map((entry) => entry.val)).toEqual(["yanked"]);
      const bundle = yield* api.appManagement.packageBundle({
        params: { organization },
        query: { did: two.did, cid: two.bundle.cid },
      });
      expect(yield* sha256Integrity(bundle)).toBe(two.integrity);
    }),
  "private-packages-isolated": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, organization, params, name, first } = yield* packageApp("hidden", "0.1.0");
      const hidden = yield* api.appManagement.publishVersion({
        params,
        payload: { commit: first, visibility: "private" },
      });
      expect(hidden.visibility).toBe("private");
      const own = yield* api.appManagement.resolvePackage({
        params: { organization },
        query: { name: hidden.name },
      });
      expect(own.cid).toBe(hidden.cid);
      const listed = yield* api.appManagement.packages({ params: { organization } });
      expect(listed.map((entry) => [entry.name, entry.visibility])).toEqual([[name, "private"]]);
      const publicly = yield* getJson(host, Failure, "/api/registry/resolve", { name });
      expect(publicly.body).toEqual({ _tag: "PackageRegistryError", reason: "not-found" });
      const record = yield* getJson(
        host,
        Schema.Struct({ error: Schema.String }),
        "/xrpc/com.atproto.repo.getRecord",
        { repo: hidden.did, collection: "sh.executor.package.version", rkey: `hidden:0.1.0` },
      );
      expect(record.body.error).toBe("RecordNotFound");
      const blob = yield* getJson(
        host,
        Schema.Struct({ error: Schema.String }),
        "/xrpc/com.atproto.sync.getBlob",
        {
          did: hidden.did,
          cid: hidden.bundle.cid,
        },
      );
      expect(blob.body.error).toBe("BlobNotFound");
      const bundleUrl = new URL(own.bundle.url);
      expect(bundleUrl.pathname).toBe(`/api/organizations/${organization}/app-packages/bundle`);
      expect(Object.fromEntries(bundleUrl.searchParams)).toEqual({
        did: hidden.did,
        cid: hidden.bundle.cid,
      });
      expect(hidden.bundle.url).toBe(own.bundle.url);
      const download = (credential: "administrator" | "none") =>
        Effect.gen(function* () {
          const page = yield* host.http({ credential });
          const answer = yield* page.execute(
            HttpClientRequest.get(`${bundleUrl.pathname}${bundleUrl.search}`),
          );
          return { status: answer.status, bytes: new Uint8Array(yield* answer.arrayBuffer) };
        });
      const downloaded = yield* download("administrator");
      expect(downloaded.status).toBe(200);
      expect(downloaded.bytes.length).toBe(hidden.bundle.size);
      expect(yield* sha256Integrity(downloaded.bytes)).toBe(hidden.integrity);
      expect((yield* download("none")).status).not.toBe(200);

      const rival = yield* hostedTestHost;
      const rivalApi = yield* rival.api(HostedApi);
      const theirs = yield* rivalApi.appManagement
        .resolvePackage({
          params: { organization: rival.organization.id },
          query: { name: hidden.name },
        })
        .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      expect(theirs).toEqual({ _tag: "PackageRegistryError", reason: "not-found" });
      const bundle = yield* rivalApi.appManagement
        .packageBundle({
          params: { organization: rival.organization.id },
          query: { did: hidden.did, cid: hidden.bundle.cid },
        })
        .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      expect(bundle).toEqual({ _tag: "PackageRegistryError", reason: "not-found" });
    }),
  "publisher-and-domain-refusals": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, organization, params, first } = yield* packageApp(
        "elsewhere",
        "1.0.0",
        "apps.example.org",
      );
      const handle = `${host.organization.slug}.executor.community`;
      const publisher = yield* api.appManagement.publisher({ params: { organization } });
      const id = publisher.did.slice(publisher.did.lastIndexOf(":") + 1);
      expect(publisher).toEqual({
        did: publisher.did,
        defaultHandle: handle,
        customHandle: null,
        handles: [handle],
        didDocumentUrl: expect.stringMatching(new RegExp(`/publishers/${id}/did\\.json$`, "u")),
        verificationPath: "/.well-known/atproto-did",
      });
      expect(publisher.did).toMatch(/^did:web:[^:]+(?::[^:]+)*:publishers:[a-z2-7]+$/u);
      const document = yield* getJson(
        host,
        Schema.Struct({ id: Schema.String, alsoKnownAs: Schema.Array(Schema.String) }),
        `/publishers/${id}/did.json`,
        {},
      );
      expect(document.body).toEqual({ id: publisher.did, alsoKnownAs: [`at://${handle}`] });

      for (const domain of [handle, "other.executor.community", "printer.local", "not a domain"]) {
        const refused = yield* api.appManagement
          .claimPublisherDomain({ params: { organization }, payload: { domain } })
          .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
        expect(refused, domain).toEqual({ _tag: "PackageRegistryError", reason: "invalid-handle" });
      }
      expect(yield* api.appManagement.removePublisherDomain({ params: { organization } })).toEqual(
        publisher,
      );
      expect(yield* api.appManagement.publisher({ params: { organization } })).toEqual(publisher);

      const outside = yield* api.appManagement
        .publishVersion({ params, payload: { commit: first } })
        .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      expect(outside).toEqual({ _tag: "PackageRegistryError", reason: "forbidden" });
      const listed = yield* api.appManagement.packages({ params: { organization } });
      expect(listed).toEqual([]);
    }),
  "self-host-has-no-package-registry": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "self-host") return;
      const host = yield* hostedTestHost;
      const api = yield* host.api(HostedApi);
      const refused = yield* api.appManagement
        .packages({ params: { organization: host.organization.id } })
        .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      expect(refused).toEqual({ _tag: "PackageRegistryError", reason: "unsupported" });
      const publisher = yield* api.appManagement
        .publisher({ params: { organization: host.organization.id } })
        .pipe(Effect.flip, Effect.flatMap(Schema.decodeUnknownEffect(Failure)));
      expect(publisher).toEqual({ _tag: "PackageRegistryError", reason: "unsupported" });
      const {
        api: editor,
        params,
        name,
        first,
      } = yield* packageApp("unhosted", "1.0.0", undefined, host);
      const published = yield* refusal(
        editor.appManagement.publishVersion({ params, payload: { commit: first } }),
      );
      expect(published).toEqual({ _tag: "PackageRegistryError", reason: "unsupported" });
      const labelled = yield* refusal(
        editor.appManagement.labelPackageVersion({
          params: { organization: host.organization.id },
          payload: {
            package: name,
            version: "1.0.0",
            label: "yanked",
          },
        }),
      );
      expect(labelled).toEqual({ _tag: "PackageRegistryError", reason: "unsupported" });
    }),
  "packages-bound-to-their-app": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, organization, params, name, first } = yield* packageApp("bound", "1.0.0");
      const published = yield* api.appManagement.publishVersion({
        params,
        payload: { commit: first },
      });
      const other = yield* packageApp("bound", "1.1.0", undefined, host);
      expect(other.name).toBe(name);
      expect(other.params.app).not.toBe(params.app);
      const refused = yield* refusal(
        api.appManagement.publishVersion({
          params: other.params,
          payload: { commit: other.first },
        }),
      );
      expect(refused).toEqual({ _tag: "PackageRegistryError", reason: "forbidden" });
      const latest = yield* getJson(host, Resolved, "/api/registry/resolve", { name });
      expect(latest.body.version).toBe("1.0.0");

      const member = yield* host.member;
      const memberApi = yield* member.api(HostedApi);
      const label = {
        params: { organization },
        payload: { package: published.name, version: "1.0.0", label: "deprecated" as const },
      };
      const denied = yield* refusal(memberApi.appManagement.labelPackageVersion(label));
      expect(denied).toEqual({ _tag: "AppAccessDenied", reason: "forbidden" });
      const unlabelled = yield* getJson(host, Resolved, "/api/registry/resolve", { name });
      expect(unlabelled.body.labels).toEqual([]);
      const labelled = yield* api.appManagement.labelPackageVersion(label);
      expect(labelled.labels.map((entry) => entry.val)).toEqual(["deprecated"]);

      const unpublished = {
        params: { organization },
        payload: {
          package: `${name}-unpublished` as typeof published.name,
          version: "1.0.0",
          label: "deprecated" as const,
        },
      };
      for (const caller of [api, memberApi])
        expect(yield* refusal(caller.appManagement.labelPackageVersion(unpublished))).toEqual({
          _tag: "PackageRegistryError",
          reason: "not-found",
        });
    }),
  "only-admins-publish-versions": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const host = yield* hostedTestHost;
      const member = yield* host.member;
      const { api, organization, params, name, first } = yield* packageApp(
        "reviewed",
        "1.0.0",
        undefined,
        {
          ...host,
          api: member.api,
        },
      );
      for (const visibility of ["public", "private"] as const) {
        const refused = yield* api.appManagement
          .publishVersion({ params, payload: { commit: first, visibility } })
          .pipe(
            Effect.match({ onSuccess: () => "published", onFailure: (error) => error.message }),
          );
        expect(refused, visibility).toBe(
          "Only organization owners and admins can publish a package version. Ask one of them to publish this app.",
        );
      }
      const owner = yield* host.api(HostedApi);
      expect(yield* owner.appManagement.packages({ params: { organization } })).toEqual([]);

      yield* owner.appManagement.publishVersion({ params, payload: { commit: first } });
      const resolved = yield* getJson(host, Resolved, "/api/registry/resolve", { name });
      expect(resolved.body.version).toBe("1.0.0");
    }),
  "removed-organization-packages-not-found": () =>
    Effect.gen(function* () {
      if (hostedProduct() !== "cloud") return;
      const { host, api, organization, params, name, first } = yield* packageApp("gone", "1.0.0");
      const published = yield* api.appManagement.publishVersion({
        params,
        payload: { commit: first },
      });
      const handle = name.slice(1, name.indexOf("/"));
      const id = published.did.slice(published.did.lastIndexOf(":") + 1);
      expect((yield* getJson(host, Resolved, "/api/registry/resolve", { name })).status).toBe(200);
      const attestation = published.attestation ?? expect.fail("published without attestation");
      const attestationAt = {
        repo: attestation.issuer,
        collection: "sh.executor.package.attestation",
        rkey: attestation.uri.slice(attestation.uri.lastIndexOf("/") + 1),
      };
      const attested = yield* getJson(
        host,
        Schema.Struct({ cid: Schema.String }),
        "/xrpc/com.atproto.repo.getRecord",
        attestationAt,
      );
      expect(attested.body.cid).toBe(attestation.cid);
      expect(yield* attestedSubjects(host, attestation.issuer)).toContain(published.uri);

      const page = yield* host.http();
      const removed = yield* page.execute(
        HttpClientRequest.delete(`/api/organizations/${organization}`),
      );
      expect(removed.status).toBe(200);

      const Missing = Schema.Struct({ error: Schema.String });
      for (const query of [
        { name },
        { name, version: "1.0.0", did: published.did, integrity: published.integrity },
      ]) {
        const resolved = yield* getJson(host, Failure, "/api/registry/resolve", query);
        expect(resolved.body).toEqual({ _tag: "PackageRegistryError", reason: "not-found" });
      }
      const viewed = yield* getJson(host, Failure, "/api/registry/package", { name });
      expect(viewed.body).toEqual({ _tag: "PackageRegistryError", reason: "not-found" });
      const reader = yield* host.http({ credential: "none" });
      const document = yield* reader.execute(HttpClientRequest.get(`/publishers/${id}/did.json`));
      expect(document.status).toBe(404);
      for (const repo of [published.did, handle]) {
        const record = yield* getJson(host, Missing, "/xrpc/com.atproto.repo.getRecord", {
          repo,
          collection: "sh.executor.package.version",
          rkey: "gone:1.0.0",
        });
        expect(record.body.error).toBe("RecordNotFound");
        const described = yield* getJson(host, Missing, "/xrpc/com.atproto.repo.describeRepo", {
          repo,
        });
        expect(described.body.error).toBe("RepoNotFound");
      }
      const blob = yield* getJson(host, Missing, "/xrpc/com.atproto.sync.getBlob", {
        did: published.did,
        cid: published.bundle.cid,
      });
      expect(blob.body.error).toBe("BlobNotFound");
      const byHandle = yield* getJson(host, Missing, "/xrpc/com.atproto.identity.resolveHandle", {
        handle,
      });
      expect(byHandle.body.error).toBe("HandleNotFound");
      const unattested = yield* getJson(
        host,
        Missing,
        "/xrpc/com.atproto.repo.getRecord",
        attestationAt,
      );
      expect(unattested.body.error).toBe("RecordNotFound");
      expect(yield* attestedSubjects(host, attestation.issuer)).not.toContain(published.uri);
    }),
});
