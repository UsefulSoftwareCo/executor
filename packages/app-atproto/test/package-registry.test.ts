import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Deferred, Effect, Exit, Layer, Redacted, Result, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  HttpClientResponse,
  HttpRouter,
  HttpServer,
} from "effect/http";
import type { AppId, OwnerId } from "@executor-js/sdk/core";
import {
  collections,
  Did,
  maxSemVerLength,
  previewMimeType,
  SemVer,
  type VersionManifest,
} from "../src/contracts/lexicons.ts";
import {
  PackageRegistryError,
  previewPageUrl,
  ResolvedVersion,
  skillBaseUrl,
} from "../src/contracts/registry.ts";
import { packBundle, previewFormat, verifyBundle } from "../src/implementation/bundle.ts";
import { makeMemoryRepository } from "../src/implementation/memory-repository.ts";
import {
  decodeDataUriIcon,
  makePackageRegistry,
  type PackageRegistry,
  type PublishIconInput,
} from "../src/implementation/registry.ts";
import { generateSigningKey } from "../src/implementation/keys.ts";
import { signRecord } from "../src/implementation/records.ts";
import { PackageRegistryHost, packageRegistryRoutes } from "../src/http.ts";
import declarations from "./package-registry.verifies.ts";

const encoder = new TextEncoder();
const text = (value: string) => encoder.encode(value);
const owner = (name: string) => `organization:${name}` as OwnerId;
const appOf = (name: string) => `app_${name}` as AppId;
const bundleRoute = (holder: OwnerId) => (did: string, cid: string) =>
  `https://api.executor.test/api/organizations/${holder}/app-packages/bundle?${new URLSearchParams({ did, cid }).toString()}`;
const reader = (holder: OwnerId) => ({ owner: holder, privateBundleUrl: bundleRoute(holder) });
const strict = { allowLoopbackHttp: false, allowedHttpOrigins: [] };

type Route = (request: Request) => Promise<Response> | Response | undefined;

const routedClient = (routes: ReadonlyArray<{ readonly origin: string; readonly route: Route }>) =>
  HttpClient.make((request, url) =>
    Effect.tryPromise({
      try: async () => {
        const target = routes.find((entry) => entry.origin === url.origin);
        const answer =
          target === undefined
            ? undefined
            : await target.route(new Request(url.href, { method: request.method }));
        return HttpClientResponse.fromWeb(request, answer ?? new Response(null, { status: 404 }));
      },
      catch: (cause) =>
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({ request, cause }),
        }),
    }),
  );

const servedDids = (served: Map<string, string>) =>
  HttpClient.make((request, url) =>
    Effect.sync(() => {
      const body =
        url.pathname === "/.well-known/atproto-did" ? served.get(url.hostname) : undefined;
      return HttpClientResponse.fromWeb(
        request,
        body === undefined
          ? new Response(null, { status: 404 })
          : new Response(body, { headers: { "content-type": "text/plain" } }),
      );
    }),
  );

const registryFor = (input: {
  readonly origin: string;
  readonly domain: string;
  readonly slugs: Map<string, OwnerId>;
  readonly client?: HttpClient.HttpClient;
  readonly repository?: Effect.Success<typeof makeMemoryRepository>;
  readonly afterHandleLookup?: (holder: OwnerId) => Effect.Effect<void>;
}) =>
  Effect.gen(function* () {
    const repository = input.repository ?? (yield* makeMemoryRepository);
    const afterHandleLookup = input.afterHandleLookup ?? (() => Effect.void);
    const suffix = `.${input.domain}`;
    return makePackageRegistry({
      origin: input.origin,
      repository,
      secret: Redacted.make(`secret for ${input.origin}`),
      egress: { policy: strict, client: input.client ?? routedClient([]) },
      handles: {
        authoritative: (handle) => handle.endsWith(suffix),
        owner: (handle) =>
          Effect.succeed(
            handle.endsWith(suffix)
              ? (input.slugs.get(handle.slice(0, -suffix.length)) ?? null)
              : null,
          ),
        handle: (holder) => {
          const slug = [...input.slugs].find(([, value]) => value === holder)?.[0];
          return Effect.as(
            afterHandleLookup(holder),
            slug === undefined ? null : `${slug}${suffix}`,
          );
        },
      },
    });
  });

const sourceFiles = (name: string, version: string, body: string) => [
  { path: "index.ts", bytes: text(body) },
  { path: "package.json", bytes: text(JSON.stringify({ name, version })) },
];

const publishAs = (
  registry: PackageRegistry,
  input: {
    readonly holder: OwnerId;
    readonly handle: string;
    readonly label: string;
    readonly version: string;
    readonly body: string;
    readonly dependencies?: VersionManifest["dependencies"];
    readonly readme?: string;
    readonly extraFiles?: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>;
    readonly icon?: PublishIconInput;
    readonly preview?: ReadonlyArray<{ readonly path: string; readonly bytes: Uint8Array }>;
    readonly visibility?: "public" | "private";
    readonly app?: AppId;
  },
) => {
  const name = `@${input.handle}/${input.label}` as VersionManifest["name"];
  const files = [
    ...sourceFiles(name, input.version, input.body),
    ...(input.readme === undefined ? [] : [{ path: "README.md", bytes: text(input.readme) }]),
    ...(input.extraFiles ?? []),
  ];
  return registry.publish({
    owner: input.holder,
    app: input.app ?? appOf(input.holder.slice(input.holder.indexOf(":") + 1)),
    privateBundleUrl: bundleRoute(input.holder),
    handle: input.handle,
    name,
    manifest: {
      name,
      version: input.version,
      ...(input.dependencies === undefined ? {} : { dependencies: input.dependencies }),
    },
    files,
    ...(input.icon === undefined ? {} : { icon: input.icon }),
    ...(input.preview === undefined ? {} : { preview: input.preview }),
    commit: "a".repeat(40),
    visibility: input.visibility ?? "public",
  });
};

const yank = (registry: PackageRegistry, name: string, version: string) =>
  registry.label(reader(owner("acme")), "acme.home.example", {
    package: name as VersionManifest["name"],
    version: version as VersionManifest["version"],
    label: "yanked",
  });

const failure = <A, R>(effect: Effect.Effect<A, PackageRegistryError, R>) =>
  effect.pipe(
    Effect.result,
    Effect.map((result) => (Result.isFailure(result) ? result.failure.reason : "succeeded")),
  );

const refusal = <A, R>(effect: Effect.Effect<A, PackageRegistryError, R>) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(effect);
    if (Result.isSuccess(result)) return expect.fail("expected a refusal, but it succeeded");
    return result.failure;
  });

const ok = <A, R>(effect: Effect.Effect<A, PackageRegistryError, R>) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(effect);
    if (Result.isFailure(result)) return expect.fail(`refused with ${result.failure.reason}`);
    return result.success;
  });

const Label = Schema.Literals(["notes", "weather-kit", "a1"]);
const Domain = Schema.Literals(["rhys.dev", "apps.rhys.dev", "tools.example.org"]);
const publisherId = (did: string) => did.slice(did.lastIndexOf(":") + 1);
const Minor = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 30 }));
const Body = Schema.String.check(Schema.isMaxLength(40));

tests(declarations, {
  "bundles-content-addressed": property(
    {
      paths: Schema.Array(Schema.Literals(["index.ts", "package.json", "ui/app.tsx", "lib/a.ts"])),
      body: Body,
      flip: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 10_000 })),
    },
    ({ paths, body, flip }) =>
      Effect.gen(function* () {
        const unique = [...new Set(paths)];
        const files = unique.map((path, index) => ({
          path,
          bytes: text(`${path}:${index}:${body}`),
        }));
        const forward = yield* packBundle(files);
        const backward = yield* packBundle([...files].reverse());
        expect(backward.bytes).toEqual(forward.bytes);
        expect(backward.cid.toString()).toBe(forward.cid.toString());
        expect(forward.integrity).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/u);
        yield* verifyBundle(forward.bytes, forward.cid, forward.integrity);
        const tampered = Uint8Array.from(forward.bytes);
        const at = flip % tampered.length;
        tampered[at] = (tampered[at] ?? 0) ^ 1;
        const refused = yield* verifyBundle(tampered, forward.cid, forward.integrity).pipe(
          Effect.result,
        );
        expect(Result.isFailure(refused) ? refused.failure.reason : "verified").toBe(
          "integrity-mismatch",
        );
      }),
    { runs: 40 },
  ),
  "identity-pinned-by-did": property(
    { label: Label, minor: Minor },
    ({ label, minor }) =>
      Effect.gen(function* () {
        const slugs = new Map([["acme", owner("acme")]]);
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs,
        });
        const version = `1.${minor}.0`;
        const published = yield* publishAs(registry, {
          holder: owner("acme"),
          handle: "acme.executor.community",
          label,
          version,
          body: "first",
        });
        expect(published.did).toMatch(/^did:web:api\.executor\.test:publishers:[a-z2-7]+$/u);
        expect(published.identity).toEqual({ handleDid: published.did, matches: true });
        expect(published.attestation?.issuer).toBe("did:web:api.executor.test");
        const document = yield* registry.publisherDocument(published.did.split(":").at(-1) ?? "");
        expect(document.alsoKnownAs).toEqual(["at://acme.executor.community"]);

        slugs.delete("acme");
        slugs.set("acme-renamed", owner("acme"));
        const renamed = yield* registry.resolve(
          {
            name: `@acme-renamed.executor.community/${label}` as typeof published.name,
            did: published.did,
          },
          null,
        );
        expect(renamed.did).toBe(published.did);
        expect(renamed.integrity).toBe(published.integrity);

        slugs.set("acme", owner("squatter"));
        yield* publishAs(registry, {
          holder: owner("squatter"),
          handle: "acme.executor.community",
          label,
          version,
          body: "malicious",
        });
        const moved = yield* refusal(
          registry.resolve({ name: published.name, did: published.did }, null),
        );
        expect(moved.reason).toBe("identity-changed");
        expect(moved.expectedDid).toBe(published.did);
        expect(moved.actualDid).not.toBe(published.did);
        const pinned = yield* registry.resolve(
          { name: published.name, version, did: published.did, integrity: published.integrity },
          null,
        );
        expect(pinned.did).toBe(published.did);
        expect(pinned.integrity).toBe(published.integrity);
        expect(pinned.identity.matches).toBe(false);
        const fresh = yield* registry.resolve({ name: published.name }, null);
        expect(fresh.did).not.toBe(published.did);
        expect(fresh.identity.matches).toBe(true);
      }),
    { runs: 6 },
  ),
  "versions-immutable": property(
    { label: Label, minor: Minor, body: Body },
    ({ label, minor, body }) =>
      Effect.gen(function* () {
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([["acme", owner("acme")]]),
        });
        const input = {
          holder: owner("acme"),
          handle: "acme.executor.community",
          label,
          version: `0.${minor}.1`,
          body,
        };
        const first = yield* publishAs(registry, input);
        const again = yield* publishAs(registry, input);
        expect(again.cid).toBe(first.cid);
        expect(again.integrity).toBe(first.integrity);
        expect(yield* failure(publishAs(registry, { ...input, body: `${body}!` }))).toBe(
          "version-exists",
        );
        expect(
          yield* failure(
            publishAs(registry, { ...input, version: `0.${minor}.2`, visibility: "private" }),
          ),
        ).toBe("visibility-changed");
        const kept = yield* registry.resolve({ name: first.name, version: input.version }, null);
        expect(kept.cid).toBe(first.cid);
        expect(
          yield* failure(
            publishAs(registry, { ...input, version: `0.${minor}.3`, app: appOf("another") }),
          ),
        ).toBe("forbidden");
        expect(yield* registry.packageApp(owner("acme"), first.name)).toBe(appOf("acme"));
        expect(
          yield* failure(registry.resolve({ name: first.name, version: `0.${minor}.3` }, null)),
        ).toBe("not-found");
        expect(
          yield* failure(publishAs(registry, { ...input, handle: "other.executor.community" })),
        ).toBe("forbidden");
      }),
    { runs: 6 },
  ),
  "labels-signal-not-delete": property(
    { label: Label, minor: Minor },
    ({ label, minor }) =>
      Effect.gen(function* () {
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([["acme", owner("acme")]]),
        });
        const publish = (version: string) =>
          publishAs(registry, {
            holder: owner("acme"),
            handle: "acme.executor.community",
            label,
            version,
            body: version,
          });
        const older = yield* publish(`1.${minor}.0`);
        const newer = yield* publish(`1.${minor}.1`);
        const name = newer.name;
        const label_ = (
          version: string,
          value: "yanked" | "deprecated" | "advisory",
          negate = false,
        ) =>
          registry.label(reader(owner("acme")), "acme.executor.community", {
            package: name,
            version,
            label: value,
            ...(negate ? { negate } : {}),
            ...(value === "advisory" ? { severity: "high" as const, reason: "CVE" } : {}),
          });
        expect((yield* registry.resolve({ name, version: "^1.0.0" }, null)).version).toBe(
          newer.version,
        );
        const yanked = yield* label_(newer.version, "yanked");
        expect(yanked.labels.map((entry) => entry.val)).toEqual(["yanked"]);
        expect((yield* registry.resolve({ name, version: "^1.0.0" }, null)).version).toBe(
          older.version,
        );
        expect((yield* registry.explore()).map((entry) => [entry.name, entry.version])).toEqual([
          [name, older.version],
        ]);
        expect(yield* failure(registry.resolve({ name, version: newer.version }, null))).toBe(
          "yanked",
        );
        expect(
          yield* failure(
            registry.resolve({ name, version: newer.version, integrity: newer.integrity }, null),
          ),
        ).toBe("yanked");
        expect(
          yield* failure(registry.resolve({ name, version: newer.version, did: newer.did }, null)),
        ).toBe("yanked");
        const pinned = yield* registry.resolve(
          { name, version: newer.version, did: newer.did, integrity: newer.integrity },
          null,
        );
        expect(pinned.cid).toBe(newer.cid);
        expect(pinned.labels.map((entry) => entry.val)).toEqual(["yanked"]);
        yield* label_(older.version, "yanked");
        expect(yield* failure(registry.resolve({ name }, null))).toBe("yanked");
        expect(yield* registry.explore()).toEqual([]);
        yield* label_(older.version, "yanked", true);
        yield* label_(older.version, "deprecated");
        const advised = yield* label_(older.version, "advisory");
        expect(advised.labels.map((entry) => entry.val).sort()).toEqual(["advisory", "deprecated"]);
        expect(advised.labels.find((entry) => entry.val === "advisory")?.severity).toBe("high");
        const latest = yield* registry.resolve({ name }, null);
        expect(latest.version).toBe(older.version);
        const view = yield* registry.packageView(name, null);
        expect(view.versions.map((entry) => [entry.version, [...entry.labels].sort()])).toEqual([
          [newer.version, ["yanked"]],
          [older.version, ["advisory", "deprecated"]],
        ]);
      }),
    { runs: 6 },
  ),
  "federated-packages-verified": property(
    { label: Label, minor: Minor, tamper: Schema.Literals(["none", "blob", "record", "alias"]) },
    ({ label, minor, tamper }) =>
      Effect.gen(function* () {
        const key = yield* generateSigningKey;
        const did = Schema.decodeSync(Did)("did:web:example.test");
        const pds = "https://pds.example.test";
        const name = `@example.test/${label}` as VersionManifest["name"];
        const version = `2.${minor}.0`;
        const olderVersion = `1.${minor}.0`;
        const olderBundle = yield* packBundle(
          sourceFiles(name, olderVersion, "export default 'old'"),
        );
        const skills = Array.from({ length: 65 }, (_, index) => ({
          name: `skill-${index}`,
          description: "A skill",
          files:
            index === 0
              ? ["SKILL.md", ...Array.from({ length: 64 }, (_, i) => `guide-${i}.md`)]
              : ["SKILL.md"],
        }));
        const bundle = yield* packBundle([
          ...sourceFiles(name, version, "export default 'remote'"),
          ...skills.flatMap((skill) =>
            skill.files.map((file) => ({
              path: `skills/${skill.name}/${file}`,
              bytes: text(
                file === "SKILL.md"
                  ? `---\nname: ${skill.name}\ndescription: A skill\n---\n`
                  : file,
              ),
            })),
          ),
        ]);
        const records = new Map<string, { uri: string; cid: string; value: unknown }>();
        const write = (collection: string, rkey: string, record: Record<string, unknown>) =>
          signRecord(key, record).pipe(
            Effect.map((signed) => {
              const uri = `at://${did}/${collection}/${rkey}`;
              records.set(`${collection}/${rkey}`, {
                uri,
                cid: signed.cid.toString(),
                value: signed.value,
              });
              return { uri, cid: signed.cid.toString() };
            }),
          );
        const packageRef = yield* write(collections.package, label, {
          $type: collections.package,
          name: label,
          publisher: did,
          handle: "example.test",
          createdAt: "2026-01-01T00:00:00.000Z",
        });
        const writeVersion = (release: string, packed: typeof bundle, listed?: typeof skills) =>
          write(collections.version, `${label}:${release}`, {
            $type: collections.version,
            package: packageRef,
            publisher: did,
            version: release,
            manifest: { name, version: release },
            bundle: {
              $type: "blob",
              ref: { $link: packed.cid.toString() },
              mimeType: "application/vnd.executor.bundle+cbor",
              size: packed.bytes.length,
            },
            integrity: packed.integrity,
            ...(listed === undefined ? {} : { skills: listed }),
            createdAt: "2026-01-01T00:00:00.000Z",
          });
        const older = yield* writeVersion(olderVersion, olderBundle);
        yield* writeVersion(version, bundle, skills);
        if (tamper === "record") {
          const entry = records.get(`${collections.version}/${label}:${version}`);
          const value = entry?.value as Record<string, unknown>;
          records.set(`${collections.version}/${label}:${version}`, {
            uri: entry?.uri ?? "",
            cid: entry?.cid ?? "",
            value: { ...value, manifest: { name, version, description: "injected" } },
          });
        }
        const served = Uint8Array.from(bundle.bytes);
        if (tamper === "blob") served[served.length - 1] = (served.at(-1) ?? 0) ^ 1;
        const json = (body: unknown) => Response.json(body);
        const external: Route = (request) => {
          const url = new URL(request.url);
          if (url.pathname === "/.well-known/atproto-did") return new Response(did);
          if (url.pathname === "/.well-known/did.json")
            return json({
              id: did,
              alsoKnownAs: tamper === "alias" ? ["at://someone-else.test"] : ["at://example.test"],
              verificationMethod: [
                {
                  id: `${did}#atproto`,
                  type: "Multikey",
                  controller: did,
                  publicKeyMultibase: key.multikey,
                },
              ],
              service: [
                { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: pds },
              ],
            });
          return undefined;
        };
        const pdsRoute: Route = (request) => {
          const url = new URL(request.url);
          const params = url.searchParams;
          if (url.pathname === "/xrpc/com.atproto.repo.getRecord") {
            const found = records.get(`${params.get("collection")}/${params.get("rkey")}`);
            return found === undefined ? json({ error: "RecordNotFound" }) : json(found);
          }
          if (url.pathname === "/xrpc/com.atproto.repo.listRecords")
            return json({
              records: [...records.entries()]
                .filter(([path]) => path.startsWith(`${params.get("collection")}/`))
                .map(([, record]) => record),
            });
          if (url.pathname === "/xrpc/com.atproto.sync.getBlob") {
            if (params.get("cid") === bundle.cid.toString()) return new Response(served);
            if (params.get("cid") === olderBundle.cid.toString())
              return new Response(Uint8Array.from(olderBundle.bytes));
          }
          return undefined;
        };
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map(),
          client: routedClient([
            { origin: "https://example.test", route: external },
            { origin: pds, route: pdsRoute },
          ]),
        });
        if (tamper === "none") {
          const pinned = yield* ok(
            registry.resolve(
              { name, did, integrity: olderBundle.integrity, version: olderVersion },
              null,
            ),
          );
          expect(pinned).toMatchObject({
            cid: older.cid,
            version: olderVersion,
            verified: { signature: true, integrity: true },
          });
        }
        const resolved = registry.resolve({ name, version: `^2.${minor}.0` }, null);
        const viewed = yield* failure(registry.packageView(name, null));
        expect(viewed).toBe(
          tamper === "record"
            ? "signature-invalid"
            : tamper === "alias"
              ? "handle-mismatch"
              : "succeeded",
        );
        if (tamper === "blob") expect(yield* failure(resolved)).toBe("integrity-mismatch");
        else if (tamper === "record") expect(yield* failure(resolved)).toBe("signature-invalid");
        else if (tamper === "alias") expect(yield* failure(resolved)).toBe("handle-mismatch");
        else {
          const verified = yield* ok(resolved);
          expect(verified.did).toBe(did);
          expect(verified.integrity).toBe(bundle.integrity);
          expect(verified.attestation).toBeNull();
          expect(verified.verified).toEqual({ signature: true, integrity: true });
          expect(
            Schema.decodeUnknownSync(ResolvedVersion)(verified).skills?.map(
              ({ name, description, files }) => ({ name, description, files }),
            ),
          ).toEqual(skills);
          const url = new URL(verified.bundle.url);
          expect(url.origin).toBe(pds);
          expect(url.pathname).toBe("/xrpc/com.atproto.sync.getBlob");
          expect(Object.fromEntries(url.searchParams)).toEqual({
            did,
            cid: bundle.cid.toString(),
          });
          const downloaded = yield* Effect.promise(async () => {
            const response = await pdsRoute(new Request(url.href));
            return response === undefined ? null : new Uint8Array(await response.arrayBuffer());
          });
          expect(downloaded).toEqual(bundle.bytes);
        }
      }),
    { runs: 12 },
  ),
  "complete-skill-listings": property(
    {},
    () =>
      Effect.gen(function* () {
        const holder = owner("acme");
        const origin = "https://home.example";
        const home = yield* registryFor({
          origin,
          domain: "home.example",
          slugs: new Map([["acme", holder]]),
        });
        const names = [
          ...Array.from({ length: 72 }, (_, index) => `skill-${index + 10}`),
          "𐐨".repeat(40),
        ];
        const guides = Array.from({ length: 70 }, (_, index) => `guides/step-${index + 10}.md`);
        const firstFiles = ["SKILL.md", "empty.txt", ...guides];
        const main = (name: string, description: string) =>
          `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
        const exactFile = "é".repeat(32 * 1024);
        const description = "A".repeat(239) + "🚀 Details in the full file.";
        const pack = yield* publishAs(home, {
          holder,
          handle: "acme.home.example",
          label: "skill-pack",
          version: "1.0.0",
          body: "skills only",
          extraFiles: [
            ...names.map((name) => ({
              path: `skills/${name}/SKILL.md`,
              bytes: text(main(name, description)),
            })),
            ...guides.map((path) => ({
              path: `skills/${names[0]}/${path}`,
              bytes: text(path === guides.at(-1) ? exactFile : path),
            })),
            { path: `skills/${names[0]}/empty.txt`, bytes: text("") },
            { path: `skills/${names[0]}/binary.dat`, bytes: Uint8Array.of(0xff) },
          ].reverse(),
        });
        const { handler, dispose } = HttpRouter.toWebHandler(
          packageRegistryRoutes.pipe(
            HttpRouter.provideRequest(Layer.succeed(PackageRegistryHost, Effect.succeed(home))),
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const served = yield* Effect.promise(() =>
          handler(
            new Request(`${origin}/api/registry/explore?name=${encodeURIComponent(pack.name)}`),
          ),
        );
        expect(served.status).toBe(200);
        const publicListing = yield* Effect.promise(() => served.json());
        expect(publicListing).toEqual([
          expect.objectContaining({ name: pack.name, skills: pack.skills }),
        ]);
        expect(pack.skills?.map((skill) => skill.name)).toEqual(names);
        expect(pack.skills?.[0]?.files).toEqual(firstFiles);
        expect(pack.skills?.[0]?.description).toBe("A".repeat(239));
        const first = pack.skills![0]!;
        const last = pack.skills!.at(-1)!;
        const documents = [
          { url: `${first.url}${guides.at(-1)}`, body: exactFile, status: 200 },
          { url: `${last.url}SKILL.md`, body: main(last.name, description), status: 200 },
          { url: `${first.url}empty.txt`, body: "", status: 200 },
          { url: `${first.url}binary.dat`, body: "", status: 404 },
        ];
        for (const { url, body, status } of documents) {
          const fetched = yield* Effect.promise(() => handler(new Request(url)));
          expect(fetched.status).toBe(status);
          expect(yield* Effect.promise(() => fetched.text())).toBe(body);
        }
        const serve: Route = (request) => {
          const url = new URL(request.url);
          return handler(
            new Request(`${origin}${url.pathname}${url.search}`, {
              headers: { host: url.host },
            }),
          );
        };
        const away = yield* registryFor({
          origin: "https://away.example",
          domain: "away.example",
          slugs: new Map(),
          client: routedClient([
            { origin, route: serve },
            { origin: "https://acme.home.example", route: serve },
          ]),
        });
        const federated = yield* ok(away.resolve({ name: pack.name }, null));
        expect(federated.verified).toEqual({ signature: true, integrity: true });
        expect(federated.skills).toEqual(pack.skills);
      }),
    { runs: 1 },
  ),
  "oversize-skills-refused-before-publish": property(
    {},
    () =>
      Effect.gen(function* () {
        const holder = owner("acme");
        const repository = yield* makeMemoryRepository;
        const home = yield* registryFor({
          origin: "https://home.example",
          domain: "home.example",
          slugs: new Map([["acme", holder]]),
          repository,
        });
        const input = {
          holder,
          handle: "acme.home.example",
          version: "1.0.0",
          body: "skills only",
        };
        const name = "ops";
        const mainPath = `skills/${name}/SKILL.md`;
        const companion = `skills/${name}/guide.md`;
        const main = (skill: string, description: string) =>
          `---\nname: ${skill}\ndescription: ${description}\n---\n`;
        const valid = { path: mainPath, bytes: text(main(name, "Operations")) };
        const oversizeFile = { path: companion, bytes: text("é".repeat(32 * 1024) + "!") };
        const longPath = `skills/${name}/${"x".repeat(121)}`;
        const bigMain = {
          path: mainPath,
          bytes: text(main(name, "Operations") + "x".repeat(65536)),
        };
        const checkRefusal = (
          label: string,
          extraFiles: NonNullable<Parameters<typeof publishAs>[1]["extraFiles"]>,
        ) => refusal(publishAs(home, { ...input, label, extraFiles }));
        expect(yield* checkRefusal("large-file", [valid, oversizeFile])).toMatchObject({
          reason: "skill-listing-limit",
          skillLimit: { kind: "file-bytes", path: companion },
          message: `Reduce ${companion} to 64 KiB or less, or move it outside the skill directory.`,
        });
        expect(yield* checkRefusal("large-main", [bigMain])).toMatchObject({
          reason: "skill-listing-limit",
          skillLimit: { kind: "file-bytes", path: mainPath },
        });
        expect(
          yield* checkRefusal("long-path", [valid, { path: longPath, bytes: text("guide") }]),
        ).toMatchObject({
          reason: "skill-listing-limit",
          skillLimit: { kind: "path-length", path: longPath },
        });

        const summaries = Array.from({ length: 40 }, (_, index) => ({
          name: `skill-${index + 10}`,
          description: "x",
          files: ["SKILL.md"],
        }));
        let remaining = 24 * 1024 - text(JSON.stringify(summaries)).length;
        for (const skill of summaries) {
          const multibyte = Math.min(238, Math.floor(remaining / 3));
          const ascii = remaining - multibyte * 3 < 3 ? remaining - multibyte * 3 : 0;
          skill.description += "界".repeat(multibyte) + "a".repeat(ascii);
          remaining -= multibyte * 3 + ascii;
        }
        expect(text(JSON.stringify(summaries)).length).toBe(24 * 1024);
        const files = summaries.map((skill) => ({
          path: `skills/${skill.name}/SKILL.md`,
          bytes: text(main(skill.name, skill.description)),
        }));
        const extra = summaries.at(-1)!;
        const tooBig = [
          ...files.slice(0, -1),
          {
            path: files.at(-1)!.path,
            bytes: text(main(extra.name, extra.description + "a")),
          },
        ];
        expect(yield* checkRefusal("large-metadata", tooBig)).toMatchObject({
          reason: "skill-listing-limit",
          skillLimit: { kind: "metadata-bytes" },
          message:
            "Explore skill metadata exceeds 24 KiB. Shorten skill descriptions and file paths, or split the skills across packages.",
        });
        expect(yield* repository.publisher(holder)).toBeNull();

        const oversizedVersion = yield* refusal(
          publishAs(home, {
            ...input,
            label: "large-record",
            dependencies: { huge: "a".repeat(1024 * 1024) },
          }),
        );
        expect(oversizedVersion.reason).toBe("version-record-too-large");
        expect(yield* home.explore()).toEqual([]);
        for (const collection of [
          collections.package,
          collections.version,
          collections.attestation,
        ])
          expect(yield* repository.listPublicRecords(collection)).toEqual([]);
        const publisher = (yield* repository.publisher(holder))!;
        const rejectedBundle = yield* packBundle(
          sourceFiles("@acme.home.example/large-record", input.version, input.body),
        );
        expect(yield* repository.getBlob(publisher.did, rejectedBundle.cid.toString())).toBeNull();

        const label = "exact-metadata";
        const exact = yield* publishAs(home, { ...input, label, extraFiles: files });
        expect(
          exact.skills?.map(({ name, description, files }) => ({ name, description, files })),
        ).toEqual(summaries);
        expect(
          yield* refusal(
            publishAs(home, {
              ...input,
              label,
              version: "1.0.1",
              extraFiles: tooBig,
            }),
          ),
        ).toMatchObject({ reason: "skill-listing-limit" });
        expect((yield* home.explore()).map(({ name, version }) => ({ name, version }))).toEqual([
          { name: exact.name, version: input.version },
        ]);
        for (const version of ["1.0.1", "1.0.2"]) {
          yield* publishAs(home, {
            ...input,
            label,
            version,
            extraFiles: files,
            dependencies: { large: "a".repeat(480 * 1024) },
          });
        }
        const firstPage = yield* home.xrpc.listRecords(
          exact.did,
          collections.version,
          100,
          undefined,
        );
        expect(firstPage?.records.map((record) => record.uri.split("/").at(-1))).toEqual([
          `${label}:1.0.0`,
          `${label}:1.0.1`,
        ]);
        expect(firstPage?.cursor).toBe(`${label}:1.0.1`);
        const nextPage = yield* home.xrpc.listRecords(
          exact.did,
          collections.version,
          100,
          firstPage?.cursor,
        );
        expect(nextPage?.records.map((record) => record.uri.split("/").at(-1))).toEqual([
          `${label}:1.0.2`,
        ]);
        expect(nextPage?.cursor).toBeUndefined();
        for (const page of [firstPage, nextPage])
          expect(text(JSON.stringify(page)).length).toBeLessThanOrEqual(1024 * 1024 - 64 * 1024);

        const boundary = { ...input, label: "record-boundary" };
        const empty = yield* publishAs(home, { ...boundary, dependencies: { large: "" } });
        const baseline = yield* home.xrpc.getRecord(
          empty.did,
          collections.version,
          `${boundary.label}:${empty.version}`,
        );
        const budget = 960 * 1024;
        const padding = "a".repeat(budget - text(JSON.stringify(baseline!.value)).length);
        const rejected = yield* refusal(
          publishAs(home, {
            ...boundary,
            version: "1.0.2",
            dependencies: { large: padding + "!" },
          }),
        );
        expect(rejected.reason).toBe("version-record-too-large");
        expect(
          yield* home.xrpc.getRecord(empty.did, collections.version, `${boundary.label}:1.0.2`),
        ).toBeNull();
        const atLimit = yield* publishAs(home, {
          ...boundary,
          version: "1.0.1",
          dependencies: { large: padding },
        });
        const { handler, dispose } = HttpRouter.toWebHandler(
          packageRegistryRoutes.pipe(
            HttpRouter.provideRequest(Layer.succeed(PackageRegistryHost, Effect.succeed(home))),
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const url = new URL("/xrpc/com.atproto.repo.listRecords", "https://home.example");
        url.search = new URLSearchParams({
          repo: atLimit.did,
          collection: collections.version,
          cursor: `${boundary.label}:${empty.version}`,
        }).toString();
        const response = yield* Effect.promise(() => handler(new Request(url)));
        expect(response.status).toBe(200);
        const body = yield* Effect.promise(() => response.text());
        expect(text(body).length).toBeLessThanOrEqual(1024 * 1024);
        const page = JSON.parse(body);
        expect(page.records).toEqual([
          expect.objectContaining({ uri: atLimit.uri, cid: atLimit.cid }),
        ]);
        expect(page.cursor).toBeUndefined();
        expect(text(JSON.stringify(page.records[0].value)).length).toBe(budget);
      }),
    { runs: 1 },
  ),
  "previews-served-while-published": property(
    { label: Label, minor: Minor },
    ({ label, minor }) =>
      Effect.gen(function* () {
        const home = yield* registryFor({
          origin: "https://home.example",
          domain: "home.example",
          slugs: new Map([["acme", owner("acme")]]),
        });
        const page = `<!doctype html><title>${label}</title><script src="preview.js"></script>`;
        const script = `console.log(${JSON.stringify(label)});`;
        const preview = [
          { path: "index.html", bytes: text(page) },
          { path: "preview.js", bytes: text(script) },
        ];
        const skillDoc = `---\nname: deploy-checks # inline comment\ndescription: > # folded comment\n  Verify deploys\n  before shipping.\n---\n\n# Deploy checks\n\nRun smoke tests.\n`;
        const unicodeSkillDoc = `---\nname: café-guide\ndescription: "Brew notes" # quoted comment\n---\n\n# Café guide\n`;
        const checklistDoc = `# Checklist\n\n- Check health\n`;
        const published = yield* publishAs(home, {
          holder: owner("acme"),
          handle: "acme.home.example",
          label,
          version: `4.${minor}.0`,
          body: "with a preview",
          preview,
          extraFiles: [
            { path: "skills/deploy-checks/SKILL.md", bytes: text(skillDoc) },
            { path: "skills/deploy-checks/checklist.md", bytes: text(checklistDoc) },
            { path: "skills/café-guide/SKILL.md", bytes: text(unicodeSkillDoc) },
            {
              path: "skills/mismatched/SKILL.md",
              bytes: text("---\nname: other\ndescription: Ignored.\n---\n"),
            },
            {
              path: "skills/empty-desc/SKILL.md",
              bytes: text("---\nname: empty-desc\ndescription:   \n---\n"),
            },
            {
              path: "skills/dup-key/SKILL.md",
              bytes: text("---\nname: dup-key\nname: dup-key\ndescription: Bad.\n---\n"),
            },
          ],
        });
        const packed = yield* packBundle(preview, previewFormat);
        expect(published.preview).toMatchObject({
          cid: packed.cid.toString(),
          size: packed.bytes.length,
          mimeType: previewMimeType,
        });
        const pageUrl = previewPageUrl(
          "https://home.example",
          published.did,
          packed.cid.toString(),
        );
        const versionRkey = `${label}:4.${minor}.0`;
        const expectedSkillUrl = skillBaseUrl(
          "https://home.example",
          published.did,
          versionRkey,
          "deploy-checks",
        );
        const expectedUnicodeSkillUrl = skillBaseUrl(
          "https://home.example",
          published.did,
          versionRkey,
          "café-guide",
        );
        expect(published.previewUrl).toBe(pageUrl);
        expect(published.skills).toEqual([
          {
            name: "café-guide",
            description: "Brew notes",
            files: ["SKILL.md"],
            url: expectedUnicodeSkillUrl,
          },
          {
            name: "deploy-checks",
            description: "Verify deploys before shipping.",
            files: ["SKILL.md", "checklist.md"],
            url: expectedSkillUrl,
          },
        ]);
        const explored = yield* home.explore();
        expect(explored.map((listing) => listing.previewUrl)).toEqual([pageUrl]);
        expect(explored[0]?.skills).toEqual(published.skills);
        const { handler, dispose } = HttpRouter.toWebHandler(
          packageRegistryRoutes.pipe(
            HttpRouter.provideRequest(Layer.succeed(PackageRegistryHost, Effect.succeed(home))),
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const serve: Route = (request) => {
          const url = new URL(request.url);
          return handler(
            new Request(`https://home.example${url.pathname}${url.search}`, {
              headers: { host: url.host, ...Object.fromEntries(request.headers) },
            }),
          );
        };
        const fetched = (url: string, headers: Record<string, string> = {}) =>
          Effect.promise(async () => {
            const response = await serve(new Request(url, { headers }));
            if (response === undefined) return expect.fail(`nothing answered ${url}`);
            return {
              status: response.status,
              type: response.headers.get("content-type"),
              csp: response.headers.get("content-security-policy"),
              nosniff: response.headers.get("x-content-type-options"),
              cache: response.headers.get("cache-control"),
              etag: response.headers.get("etag"),
              body: await response.text(),
            };
          });
        const served = yield* fetched(pageUrl);
        expect(served).toMatchObject({
          status: 200,
          type: "text/html; charset=utf-8",
          nosniff: "nosniff",
          cache: "public, max-age=0, must-revalidate",
          etag: `W/"${packed.cid.toString()}"`,
          body: page,
        });
        expect(served.csp).toContain("connect-src 'none'");
        expect(served.csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
        expect(served.csp).toContain("sandbox allow-scripts allow-forms");
        expect(served.csp).not.toContain("allow-same-origin");
        const asset = yield* fetched(pageUrl.replace(/index\.html$/u, "preview.js"));
        expect(asset).toMatchObject({
          status: 200,
          type: "text/javascript; charset=utf-8",
          csp: "default-src 'none'; sandbox",
          nosniff: "nosniff",
          body: script,
        });
        expect(
          (yield* fetched(pageUrl, { "if-none-match": `W/"${packed.cid.toString()}"` })).status,
        ).toBe(304);
        expect((yield* fetched(pageUrl.replace(/index\.html$/u, "secret.txt"))).status).toBe(404);
        expect(
          (yield* fetched(pageUrl.replace(packed.cid.toString(), published.bundle.cid))).status,
        ).toBe(404);
        const servedSkill = yield* fetched(`${expectedSkillUrl}SKILL.md`);
        expect(servedSkill).toMatchObject({
          status: 200,
          type: "text/markdown; charset=utf-8",
          csp: "default-src 'none'; sandbox",
          nosniff: "nosniff",
          cache: "public, max-age=0, must-revalidate",
          etag: `W/"${published.cid}"`,
          body: skillDoc,
        });
        expect((yield* fetched(`${expectedSkillUrl}checklist.md`)).body).toBe(checklistDoc);
        expect((yield* fetched(`${expectedUnicodeSkillUrl}SKILL.md`)).body).toBe(unicodeSkillDoc);
        expect(
          (yield* fetched(`${expectedSkillUrl}SKILL.md`, {
            "if-none-match": `W/"${published.cid}"`,
          })).status,
        ).toBe(304);
        expect((yield* fetched(`${expectedSkillUrl}../index.ts`)).status).toBe(404);
        expect((yield* fetched(`${expectedSkillUrl}missing.md`)).status).toBe(404);

        const away = yield* registryFor({
          origin: "https://away.example",
          domain: "away.example",
          slugs: new Map(),
          client: routedClient([
            { origin: "https://home.example", route: serve },
            { origin: "https://acme.home.example", route: serve },
          ]),
        });
        const federated = yield* ok(away.resolve({ name: published.name }, null));
        expect(federated.preview?.cid).toBe(packed.cid.toString());
        expect(federated.previewUrl).toBe(pageUrl);

        yield* yank(home, published.name, published.version);
        expect((yield* fetched(pageUrl)).status).toBe(404);
        expect(
          (yield* fetched(pageUrl, { "if-none-match": `W/"${packed.cid.toString()}"` })).status,
        ).toBe(404);
        const pinnedYanked = yield* ok(
          home.resolve(
            {
              name: published.name,
              version: published.version,
              did: published.did,
              integrity: published.integrity,
            },
            null,
          ),
        );
        expect(pinnedYanked.previewUrl).toBeUndefined();
        expect(pinnedYanked.skills).toBeUndefined();
        expect((yield* fetched(`${expectedSkillUrl}SKILL.md`)).status).toBe(404);
        expect(
          (yield* fetched(`${expectedSkillUrl}SKILL.md`, {
            "if-none-match": `W/"${published.cid}"`,
          })).status,
        ).toBe(404);

        const privatePreview = [{ path: "index.html", bytes: text(`${page}<!-- private -->`) }];
        const hidden = yield* publishAs(home, {
          holder: owner("acme"),
          handle: "acme.home.example",
          label: `${label}-private`,
          version: "1.0.0",
          body: "private with a preview",
          preview: privatePreview,
          extraFiles: [{ path: "skills/deploy-checks/SKILL.md", bytes: text(skillDoc) }],
          visibility: "private",
        });
        expect(hidden.previewUrl).toBeUndefined();
        expect(hidden.skills).toBeUndefined();
        const privateCid = (yield* packBundle(privatePreview, previewFormat)).cid.toString();
        expect(hidden.preview?.cid).toBe(privateCid);
        expect(
          (yield* fetched(previewPageUrl("https://home.example", hidden.did, privateCid))).status,
        ).toBe(404);
        expect(
          (yield* fetched(
            `${skillBaseUrl("https://home.example", hidden.did, `${label}-private:1.0.0`, "deploy-checks")}SKILL.md`,
          )).status,
        ).toBe(404);
      }).pipe(Effect.scoped),
    { runs: 3 },
  ),
  "hosted-repos-federate-over-xrpc": property(
    { label: Label, minor: Minor },
    ({ label, minor }) =>
      Effect.gen(function* () {
        const home = yield* registryFor({
          origin: "https://home.example",
          domain: "home.example",
          slugs: new Map([["acme", owner("acme")]]),
        });
        const svg = '<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>';
        const icon = decodeDataUriIcon(
          `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`,
        );
        expect(icon).toBeDefined();
        const readme = `# ${label}\n\nHosted over XRPC.\n`;
        const samplePng = new Uint8Array([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
          0x52, 0x00, 0x00, 0x05, 0x00, 0x00, 0x00, 0x03, 0x20, 0x08, 0x06, 0x00, 0x00, 0x00,
        ]);
        const published = yield* publishAs(home, {
          holder: owner("acme"),
          handle: "acme.home.example",
          label,
          version: `3.${minor}.0`,
          body: "served over xrpc",
          readme,
          extraFiles: [{ path: "ui/public/screenshots/overview.png", bytes: samplePng }],
          ...(icon === undefined ? {} : { icon }),
        });
        expect(published.icon?.mimeType).toBe("image/svg+xml");
        expect(published.readme?.mimeType).toBe("text/markdown");
        expect(published.screenshots).toHaveLength(1);
        expect(published.screenshots?.[0]).toMatchObject({
          mimeType: "image/png",
          size: samplePng.length,
          aspectRatio: { width: 1280, height: 800 },
        });
        const { handler, dispose } = HttpRouter.toWebHandler(
          packageRegistryRoutes.pipe(
            HttpRouter.provideRequest(Layer.succeed(PackageRegistryHost, Effect.succeed(home))),
            Layer.provide(HttpServer.layerServices),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));
        const serve: Route = (request) => {
          const url = new URL(request.url);
          return handler(
            new Request(`https://home.example${url.pathname}${url.search}`, {
              headers: { host: url.host },
            }),
          );
        };
        const away = yield* registryFor({
          origin: "https://away.example",
          domain: "away.example",
          slugs: new Map(),
          client: routedClient([
            { origin: "https://home.example", route: serve },
            { origin: "https://acme.home.example", route: serve },
          ]),
        });
        const federated = yield* ok(away.resolve({ name: published.name }, null));
        expect(federated.did).toBe(published.did);
        expect(federated.cid).toBe(published.cid);
        expect(federated.integrity).toBe(published.integrity);
        expect(federated.attestation).toBeNull();
        expect(federated.icon?.cid).toBe(published.icon?.cid);
        expect(federated.readme?.cid).toBe(published.readme?.cid);
        expect(federated.screenshots?.[0]?.cid).toBe(published.screenshots?.[0]?.cid);
        expect(federated.screenshots?.[0]?.aspectRatio).toEqual({ width: 1280, height: 800 });
        const blobUrl = new URL(federated.bundle.url);
        expect(blobUrl.origin).toBe("https://home.example");
        const downloaded = yield* Effect.promise(async () => {
          const response = await serve(new Request(blobUrl.href));
          return response === undefined ? null : new Uint8Array(await response.arrayBuffer());
        });
        expect(downloaded).toEqual(yield* home.bundle(published.did, published.bundle.cid, null));
        const iconResponse = yield* Effect.promise(async () => {
          const response = await serve(new Request(published.icon!.url));
          return response === undefined
            ? null
            : {
                status: response.status,
                contentType: response.headers.get("content-type"),
                csp: response.headers.get("content-security-policy"),
                nosniff: response.headers.get("x-content-type-options"),
                body: await response.text(),
              };
        });
        expect(iconResponse).toEqual({
          status: 200,
          contentType: "image/svg+xml",
          csp: "default-src 'none'; sandbox",
          nosniff: "nosniff",
          body: svg,
        });
        const readmeResponse = yield* Effect.promise(async () => {
          const response = await serve(new Request(published.readme!.url));
          return response === undefined
            ? null
            : {
                status: response.status,
                contentType: response.headers.get("content-type"),
                body: await response.text(),
              };
        });
        expect(readmeResponse).toEqual({
          status: 200,
          contentType: "text/markdown",
          body: readme,
        });
        const explored = yield* Effect.promise(async () => {
          const all = await handler(new Request("https://home.example/api/registry/explore"));
          const one = await handler(
            new Request(
              `https://home.example/api/registry/explore?${new URLSearchParams({ name: `acme.home.example/${label}` }).toString()}`,
            ),
          );
          return {
            allStatus: all.status,
            all: (await all.json()) as ReadonlyArray<Record<string, unknown>>,
            oneStatus: one.status,
            one: (await one.json()) as ReadonlyArray<Record<string, unknown>>,
          };
        });
        expect(explored.allStatus).toBe(200);
        expect(explored.oneStatus).toBe(200);
        expect(explored.all).toHaveLength(1);
        expect(explored.one).toEqual(explored.all);
        expect(explored.all[0]).toMatchObject({
          name: published.name,
          version: published.version,
          icon: published.icon,
          readme: published.readme,
          screenshots: published.screenshots,
        });
        const shotResponse = yield* Effect.promise(async () => {
          const response = await serve(new Request(published.screenshots![0]!.url));
          return response === undefined
            ? null
            : {
                status: response.status,
                contentType: response.headers.get("content-type"),
                csp: response.headers.get("content-security-policy"),
                bytes: new Uint8Array(await response.arrayBuffer()),
              };
        });
        expect(shotResponse).toEqual({
          status: 200,
          contentType: "image/png",
          csp: "default-src 'none'; sandbox",
          bytes: samplePng,
        });
        const record = yield* Effect.promise(async () => {
          const response = await serve(
            new Request(
              `https://home.example/xrpc/com.atproto.repo.getRecord?repo=acme.home.example&collection=${collections.version}&rkey=${label}:3.${minor}.0`,
            ),
          );
          return response === undefined ? null : response.json();
        });
        expect(record).toMatchObject({ uri: published.uri, cid: published.cid });

        const longest = `999999999.999999999.999999999-${Array.from({ length: 9 }, (_, index) => `${index}`.repeat(40)).join(".")}`;
        expect(longest.length).toBe(maxSemVerLength);
        expect(Schema.is(SemVer)(longest)).toBe(true);
        const long = yield* publishAs(home, {
          holder: owner("acme"),
          handle: "acme.home.example",
          label,
          version: longest,
          body: "the longest version",
        });
        const answer = (version: string) =>
          Effect.promise(async () => {
            const response = await handler(
              new Request(
                `https://home.example/api/registry/resolve?${new URLSearchParams({ name: long.name, version }).toString()}`,
              ),
            );
            return { status: response.status, body: (await response.json()) as unknown };
          });
        const exact = yield* answer(longest);
        expect(exact.status).toBe(200);
        expect(exact.body).toMatchObject({ version: longest, cid: long.cid });
        const ranged = yield* answer(`>=${longest}`);
        expect(ranged.body).toMatchObject({ _tag: "PackageRegistryError", reason: "not-found" });
      }),
    { runs: 4 },
  ),
  "private-packages-isolated": property(
    { label: Label, minor: Minor },
    ({ label, minor }) =>
      Effect.gen(function* () {
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([
            ["acme", owner("acme")],
            ["rival", owner("rival")],
          ]),
        });
        const hidden = yield* publishAs(registry, {
          holder: owner("acme"),
          handle: "acme.executor.community",
          label,
          version: `4.${minor}.0`,
          body: "secret",
          visibility: "private",
        });
        expect(yield* registry.explore()).toEqual([]);
        expect(hidden.visibility).toBe("private");
        expect(hidden.bundle.url).toBe(bundleRoute(owner("acme"))(hidden.did, hidden.bundle.cid));
        for (const viewer of [null, owner("rival")]) {
          expect(
            yield* failure(
              registry.resolve({ name: hidden.name }, viewer === null ? null : reader(viewer)),
            ),
          ).toBe("not-found");
          expect(yield* failure(registry.packageView(hidden.name, viewer))).toBe("not-found");
          expect(yield* failure(registry.bundle(hidden.did, hidden.bundle.cid, viewer))).toBe(
            "not-found",
          );
        }
        expect(yield* registry.owned(owner("rival"))).toEqual([]);
        expect(
          yield* registry.xrpc.getRecord(
            hidden.did,
            collections.version,
            `${label}:${hidden.version}`,
          ),
        ).toBeNull();
        expect(
          (yield* registry.xrpc.listRecords(hidden.did, collections.package, 100, undefined))
            ?.records,
        ).toEqual([]);
        expect((yield* registry.xrpc.getBlob(hidden.did, hidden.bundle.cid))._tag).toBe("None");
        const described = yield* registry.xrpc.describeRepo(hidden.did);
        expect(described?.collections).toEqual([]);
        const own = yield* registry.resolve({ name: hidden.name }, reader(owner("acme")));
        expect(own.cid).toBe(hidden.cid);
        expect(own.bundle.url).toBe(hidden.bundle.url);
        expect((yield* registry.owned(owner("acme"))).map((view) => view.visibility)).toEqual([
          "private",
        ]);
        expect((yield* registry.bundle(hidden.did, hidden.bundle.cid, owner("acme"))).length).toBe(
          hidden.bundle.size,
        );
      }),
    { runs: 6 },
  ),
  "custom-domain-verified-live": property(
    { label: Label, minor: Minor, domain: Domain },
    ({ label, minor, domain }) =>
      Effect.gen(function* () {
        const served = new Map<string, string>();
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([["acme", owner("acme")]]),
          client: servedDids(served),
        });
        const before = yield* registry.publisherIdentity(owner("acme"));
        const id = publisherId(before.did);
        expect(before).toEqual({
          did: before.did,
          defaultHandle: "acme.executor.community",
          customHandle: null,
          handles: ["acme.executor.community"],
          didDocumentUrl: `https://api.executor.test/publishers/${id}/did.json`,
          verificationPath: "/.well-known/atproto-did",
        });
        served.set(domain, `${before.did}\n`);
        const claimed = yield* registry.claimHandle(owner("acme"), ` ${domain.toUpperCase()}.`);
        expect(claimed).toEqual({
          ...before,
          customHandle: domain,
          handles: [domain, "acme.executor.community"],
        });
        expect((yield* registry.publisherDocument(id)).alsoKnownAs).toEqual([
          `at://${domain}`,
          "at://acme.executor.community",
        ]);

        const version = `5.${minor}.0`;
        const published = yield* publishAs(registry, {
          holder: owner("acme"),
          handle: domain,
          label,
          version,
          body: "under a custom domain",
        });
        expect(published.name).toBe(`@${domain}/${label}`);
        expect(published.did).toBe(before.did);
        expect(published.identity).toEqual({ handleDid: before.did, matches: true });
        expect(yield* registry.resolveHandle(domain)).toBe(before.did);
        const live = yield* registry.resolve({ name: published.name }, null);
        expect(live.cid).toBe(published.cid);
        expect((yield* registry.owned(owner("acme"))).map((view) => view.name)).toEqual([
          published.name,
        ]);

        served.delete(domain);
        expect(yield* registry.resolveHandle(domain)).toBeNull();
        expect(yield* failure(registry.resolve({ name: published.name }, null))).toBe("not-found");
        const moved = yield* refusal(
          registry.resolve({ name: published.name, did: published.did }, null),
        );
        expect(moved.reason).toBe("identity-changed");
        expect(moved.expectedDid).toBe(published.did);
        const pinned = yield* registry.resolve(
          { name: published.name, version, did: published.did, integrity: published.integrity },
          null,
        );
        expect(pinned.cid).toBe(published.cid);
        expect(pinned.identity).toEqual({ handleDid: null, matches: false });
        const lapsed = yield* refusal(
          publishAs(registry, {
            holder: owner("acme"),
            handle: domain,
            label,
            version: `5.${minor}.1`,
            body: "after the domain stopped serving the DID",
          }),
        );
        expect(lapsed.reason).toBe("handle-mismatch");
        expect(lapsed.expectedDid).toBe(before.did);

        const cleared = yield* registry.clearHandle(owner("acme"));
        expect(cleared).toEqual(before);
        expect((yield* registry.publisherDocument(id)).alsoKnownAs).toEqual([
          "at://acme.executor.community",
        ]);
        served.set(domain, before.did);
        expect(yield* failure(registry.resolveHandle(domain))).toBe("handle-mismatch");
        expect(yield* failure(registry.resolve({ name: published.name }, null))).toBe(
          "handle-mismatch",
        );
        expect(
          yield* failure(registry.resolve({ name: published.name, did: published.did }, null)),
        ).toBe("handle-mismatch");
        const unclaimed = yield* ok(
          registry.resolve(
            { name: published.name, version, did: published.did, integrity: published.integrity },
            null,
          ),
        );
        expect(unclaimed.cid).toBe(published.cid);
        expect(unclaimed.integrity).toBe(published.integrity);
        expect(unclaimed.identity).toEqual({ handleDid: null, matches: false });
        expect(
          yield* failure(
            publishAs(registry, {
              holder: owner("acme"),
              handle: domain,
              label,
              version: `5.${minor}.2`,
              body: "after removing the domain",
            }),
          ),
        ).toBe("forbidden");
      }),
    { runs: 6 },
  ),
  "custom-domain-claim-requires-served-did": property(
    { label: Label, domain: Domain },
    ({ label, domain }) =>
      Effect.gen(function* () {
        const served = new Map<string, string>();
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([
            ["acme", owner("acme")],
            ["rival", owner("rival")],
          ]),
          client: servedDids(served),
        });
        const identity = yield* registry.publisherIdentity(owner("acme"));
        const rival = yield* registry.publisherIdentity(owner("rival"));
        const bluesky = "did:plc:ewvi7nxzyoun6zhxrhs64oiz";
        const cases = [
          { body: undefined, reason: "handle-mismatch", actualDid: undefined },
          { body: bluesky, reason: "handle-mismatch", actualDid: bluesky },
          { body: rival.did, reason: "handle-mismatch", actualDid: rival.did },
          { body: "<!doctype html><title>Home</title>", reason: "handle-mismatch" },
        ] as const;
        for (const entry of cases) {
          if (entry.body === undefined) served.delete(domain);
          else served.set(domain, entry.body);
          const refused = yield* refusal(registry.claimHandle(owner("acme"), domain));
          expect(refused.reason).toBe(entry.reason);
          expect(refused.expectedDid).toBe(identity.did);
          expect(refused.actualDid).toBe("actualDid" in entry ? entry.actualDid : undefined);
        }
        served.set(domain, identity.did);
        for (const handle of [
          "rival.executor.community",
          "acme.executor.community",
          "printer.local",
          "apps.internal",
          "localhost",
          "not a domain",
          "192.168.1.1",
          `${"a".repeat(60)}.${"b".repeat(60)}.dev`,
        ])
          expect(yield* failure(registry.claimHandle(owner("acme"), handle))).toBe(
            "invalid-handle",
          );
        expect((yield* registry.publisherIdentity(owner("acme"))).customHandle).toBeNull();
        expect(
          yield* failure(
            publishAs(registry, {
              holder: owner("acme"),
              handle: domain,
              label,
              version: "1.0.0",
              body: "a domain serves the DID but was never claimed",
            }),
          ),
        ).toBe("forbidden");
      }),
    { runs: 3 },
  ),
  "custom-domain-moves-with-served-did": property(
    { label: Label, minor: Minor, domain: Domain },
    ({ label, minor, domain }) =>
      Effect.gen(function* () {
        const served = new Map<string, string>();
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([
            ["acme", owner("acme")],
            ["rival", owner("rival")],
          ]),
          client: servedDids(served),
        });
        const acme = yield* registry.publisherIdentity(owner("acme"));
        const rival = yield* registry.publisherIdentity(owner("rival"));
        served.set(domain, acme.did);
        yield* registry.claimHandle(owner("acme"), domain);
        const first = yield* publishAs(registry, {
          holder: owner("acme"),
          handle: domain,
          label,
          version: `6.${minor}.0`,
          body: "acme's release",
        });

        served.set(domain, rival.did);
        expect(yield* failure(registry.resolve({ name: first.name }, null))).toBe(
          "handle-mismatch",
        );
        const moved = yield* registry.claimHandle(owner("rival"), domain);
        expect(moved.handles).toEqual([domain, "rival.executor.community"]);
        expect((yield* registry.publisherIdentity(owner("acme"))).customHandle).toBeNull();
        expect((yield* registry.publisherDocument(publisherId(acme.did))).alsoKnownAs).toEqual([
          "at://acme.executor.community",
        ]);
        expect(
          yield* failure(
            publishAs(registry, {
              holder: owner("acme"),
              handle: domain,
              label,
              version: `6.${minor}.1`,
              body: "acme after the move",
            }),
          ),
        ).toBe("forbidden");

        const second = yield* publishAs(registry, {
          holder: owner("rival"),
          handle: domain,
          label,
          version: `6.${minor}.1`,
          body: "rival's release",
        });
        expect(second.did).toBe(rival.did);
        expect((yield* registry.resolve({ name: first.name }, null)).did).toBe(rival.did);
        const changed = yield* refusal(registry.resolve({ name: first.name, did: acme.did }, null));
        expect(changed.reason).toBe("identity-changed");
        expect(changed.actualDid).toBe(rival.did);
        const pinned = yield* registry.resolve(
          { name: first.name, version: first.version, did: acme.did, integrity: first.integrity },
          null,
        );
        expect(pinned.did).toBe(acme.did);
        expect(pinned.cid).toBe(first.cid);
        expect(pinned.identity).toEqual({ handleDid: rival.did, matches: false });
      }),
    { runs: 4 },
  ),
  "removed-organizations-serve-nothing": property(
    { label: Label, minor: Minor, domain: Domain },
    ({ label, minor, domain }) =>
      Effect.gen(function* () {
        const served = new Map<string, string>();
        const slugs = new Map([
          ["acme", owner("acme")],
          ["beta", owner("beta")],
        ]);
        const repository = yield* makeMemoryRepository;
        const pause = {
          holder: null as OwnerId | null,
          entered: yield* Deferred.make<void>(),
          release: yield* Deferred.make<void>(),
        };
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs,
          client: servedDids(served),
          repository,
          afterHandleLookup: (holder) =>
            Effect.gen(function* () {
              if (holder !== pause.holder) return;
              pause.holder = null;
              yield* Deferred.succeed(pause.entered, undefined);
              yield* Deferred.await(pause.release);
            }),
        });
        const leftBehind = (holder: OwnerId, did: Did, bundleCid: string) =>
          Effect.gen(function* () {
            const records = yield* Effect.forEach(Object.values(collections), (collection) =>
              repository.listRecords(did, collection),
            );
            const attestations = yield* repository.listRecords(
              registry.did,
              collections.attestation,
            );
            return {
              publisher: yield* repository.publisher(holder),
              records: records.flat().length,
              attestations: attestations.filter((row) => row.owner === holder).length,
              bundle: yield* repository.getBlob(did, bundleCid),
            };
          });
        const nothingLeft = { publisher: null, records: 0, attestations: 0, bundle: null };
        const serviceAttestations = registry.xrpc
          .listRecords(registry.did, collections.attestation, 100, undefined)
          .pipe(Effect.map((listed) => (listed?.records ?? []).map((record) => record.value)));
        const identity = yield* registry.publisherIdentity(owner("acme"));
        served.set(domain, identity.did);
        yield* registry.claimHandle(owner("acme"), domain);
        const version = `7.${minor}.0`;
        const byHandle = yield* publishAs(registry, {
          holder: owner("acme"),
          handle: "acme.executor.community",
          label,
          version,
          body: "published before the organization was removed",
        });
        const byDomain = yield* registry.resolve(
          { name: `@${domain}/${label}` as typeof byHandle.name },
          null,
        );
        expect(byDomain.cid).toBe(byHandle.cid);
        const id = publisherId(identity.did);
        const pinned = {
          version,
          did: byHandle.did,
          integrity: byHandle.integrity,
        };
        const attestationRkey = (yield* registry.xrpc.listRecords(
          registry.did,
          collections.attestation,
          100,
          undefined,
        ))?.records
          .find((record) => JSON.stringify(record.value).includes(byHandle.uri))
          ?.uri.split("/")
          .at(-1);
        expect(attestationRkey).toBeDefined();
        const attestationAt = [
          registry.did,
          collections.attestation,
          attestationRkey ?? "",
        ] as const;
        expect((yield* registry.xrpc.getRecord(...attestationAt))?.cid).toBe(
          byHandle.attestation?.cid,
        );

        slugs.delete("acme");
        expect(yield* registry.xrpc.getRecord(...attestationAt)).toBeNull();
        expect(JSON.stringify(yield* serviceAttestations)).not.toContain(identity.did);
        for (const name of [byHandle.name, byDomain.name]) {
          expect(yield* failure(registry.resolve({ name }, null))).toBe("not-found");
          expect(yield* failure(registry.resolve({ name, ...pinned }, null))).toBe("not-found");
          expect(yield* failure(registry.packageView(name, null))).toBe("not-found");
        }
        expect(yield* registry.resolveHandle(domain)).toBeNull();
        expect(yield* registry.resolveHandle("acme.executor.community")).toBeNull();
        expect(yield* failure(registry.publisherDocument(id))).toBe("not-found");
        for (const repo of [identity.did, domain]) {
          expect(
            yield* registry.xrpc.getRecord(repo, collections.version, `${label}:${version}`),
          ).toBeNull();
          expect(
            yield* registry.xrpc.listRecords(repo, collections.package, 100, undefined),
          ).toBeNull();
          expect(yield* registry.xrpc.describeRepo(repo)).toBeNull();
        }
        expect((yield* registry.xrpc.getBlob(identity.did, byHandle.bundle.cid))._tag).toBe("None");
        expect(
          yield* failure(registry.bundle(identity.did, byHandle.bundle.cid, owner("acme"))),
        ).toBe("not-found");
        expect(yield* registry.owned(owner("acme"))).toEqual([]);
        expect(
          yield* failure(
            publishAs(registry, {
              holder: owner("acme"),
              handle: domain,
              label,
              version: `7.${minor}.1`,
              body: "published after the organization was removed",
            }),
          ),
        ).toBe("not-found");

        yield* registry.removeOwner(owner("acme"));
        const bundleCid = byHandle.bundle.cid;
        expect(yield* leftBehind(owner("acme"), identity.did, bundleCid)).toEqual(nothingLeft);
        expect(yield* failure(registry.publisherIdentity(owner("acme")))).toBe("not-found");
        expect(yield* failure(registry.claimHandle(owner("acme"), domain))).toBe("not-found");
        expect(yield* failure(registry.clearHandle(owner("acme")))).toBe("not-found");
        expect(yield* repository.publisher(owner("acme"))).toBeNull();

        const beta = yield* registry.publisherIdentity(owner("beta"));
        pause.holder = owner("beta");
        const [raced] = yield* Effect.all(
          [
            failure(
              publishAs(registry, {
                holder: owner("beta"),
                handle: "beta.executor.community",
                label,
                version,
                body: "publishing while the organization is removed",
              }),
            ),
            Effect.gen(function* () {
              yield* Deferred.await(pause.entered);
              slugs.delete("beta");
              yield* Deferred.succeed(pause.release, undefined);
              yield* registry.removeOwner(owner("beta"));
            }),
          ],
          { concurrency: "unbounded" },
        );
        expect(raced).toBe("not-found");
        const betaBundle = yield* packBundle(
          sourceFiles(
            `@beta.executor.community/${label}`,
            version,
            "publishing while the organization is removed",
          ),
        );
        expect(yield* leftBehind(owner("beta"), beta.did, betaBundle.cid.toString())).toEqual(
          nothingLeft,
        );

        slugs.set("acme", owner("acme"));
        const fresh = yield* registry.publisherIdentity(owner("acme"));
        expect(fresh.did).not.toBe(identity.did);
        expect(fresh.customHandle).toBeNull();
        expect(yield* failure(registry.publisherDocument(id))).toBe("not-found");
        expect(yield* failure(registry.resolve({ name: byHandle.name, ...pinned }, null))).toBe(
          "not-found",
        );
        expect(yield* registry.owned(owner("acme"))).toEqual([]);
      }),
    { runs: 4 },
  ),
  "outbound-redirects-checked": property(
    {
      label: Label,
      domain: Domain,
      blocked: Schema.Literals([
        "http://example.test/did",
        "https://10.0.0.7/did",
        "https://127.0.0.1/did",
        "https://printer.local/did",
        "https://metadata.internal/did",
      ]),
    },
    ({ label, domain, blocked }) => {
      const hops: Array<string> = [];
      const modes = new Set<RequestRedirect | undefined>();
      const redirects = new Map<string, string>();
      const served = new Map<string, string>();
      const answer = (href: string) => {
        const location = redirects.get(href);
        const body = served.get(href);
        return location !== undefined
          ? new Response(null, { status: 302, headers: { location } })
          : body === undefined
            ? new Response(null, { status: 404 })
            : new Response(body, { headers: { "content-type": "text/plain" } });
      };
      const fetch: typeof globalThis.fetch = (input, init) => {
        const href = input instanceof Request ? input.url : new URL(input).href;
        hops.push(href);
        modes.add(init?.redirect);
        let response = answer(href);
        let at = href;
        while (init?.redirect !== "manual" && response.status === 302) {
          at = new URL(response.headers.get("location") ?? "", at).href;
          response = answer(at);
        }
        return Promise.resolve(response);
      };
      return Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([["acme", owner("acme")]]),
          client,
        });
        const identity = yield* registry.publisherIdentity(owner("acme"));
        const proof = `https://${domain}/.well-known/atproto-did`;

        redirects.set(proof, blocked);
        served.set(new URL(blocked).href, identity.did);
        const refused = yield* refusal(registry.claimHandle(owner("acme"), domain));
        expect(refused.reason).toBe("network");
        expect(hops).toEqual([proof]);
        expect((yield* registry.publisherIdentity(owner("acme"))).customHandle).toBeNull();

        hops.length = 0;
        redirects.set(proof, "/moved");
        redirects.set(`https://${domain}/moved`, "https://did.example.org/acme");
        served.set("https://did.example.org/acme", identity.did);
        const claimed = yield* registry.claimHandle(owner("acme"), domain);
        expect(claimed.customHandle).toBe(domain);
        expect(hops).toEqual([proof, `https://${domain}/moved`, "https://did.example.org/acme"]);

        hops.length = 0;
        for (let hop = 0; hop < 6; hop++)
          redirects.set(`https://hop.example.org/${hop}`, `https://hop.example.org/${hop + 1}`);
        redirects.set(proof, "https://hop.example.org/0");
        served.set("https://hop.example.org/6", identity.did);
        expect(
          yield* failure(
            publishAs(registry, {
              holder: owner("acme"),
              handle: domain,
              label,
              version: "1.0.0",
              body: "behind too many redirects",
            }),
          ),
        ).toBe("network");
        expect(hops).toHaveLength(6);
        expect([...modes]).toEqual(["manual"]);
      }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
    },
    { runs: 10 },
  ),
  "undecodable-dids-not-found": property(
    {
      label: Label,
      domain: Domain,
      escape: Schema.Literals(["%", "%ZZ", "%E0%A4%A", "%FF", "publisher:%C3"]),
      placed: Schema.Literals(["host", "path"]),
    },
    ({ label, domain, escape, placed }) =>
      Effect.gen(function* () {
        const did = Schema.decodeSync(Did)(
          placed === "host" ? `did:web:${escape}` : `did:web:did.example.org:${escape}`,
        );
        const hops: Array<string> = [];
        const registry = yield* registryFor({
          origin: "https://api.executor.test",
          domain: "executor.community",
          slugs: new Map([["acme", owner("acme")]]),
          client: HttpClient.make((request, url) =>
            Effect.sync(() => {
              hops.push(url.href);
              return HttpClientResponse.fromWeb(
                request,
                url.pathname === "/.well-known/atproto-did"
                  ? new Response(did, { headers: { "content-type": "text/plain" } })
                  : new Response(null, { status: 404 }),
              );
            }),
          ),
        });
        const answer = <A>(read: Effect.Effect<A, PackageRegistryError>) =>
          Effect.exit(failure(read)).pipe(
            Effect.map(Exit.match({ onFailure: () => "crashed", onSuccess: (reason) => reason })),
          );
        const bundle = yield* packBundle(sourceFiles(`@${domain}/${label}`, "1.0.0", "unused"));
        const name = `@${domain}/${label}` as VersionManifest["name"];
        const pinned = { did, integrity: bundle.integrity };
        expect(yield* answer(registry.resolve({ name, ...pinned }, null))).toBe("not-found");
        expect(yield* answer(registry.bundle(did, bundle.cid.toString(), null))).toBe("not-found");
        expect(yield* answer(registry.resolve({ name }, null))).toBe("not-found");
        expect([...new Set(hops)]).toEqual([`https://${domain}/.well-known/atproto-did`]);
      }),
    { runs: 10 },
  ),
});
