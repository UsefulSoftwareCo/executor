import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Layer, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse, HttpRouter, HttpServer } from "effect/http";
import type { AppId, OwnerId } from "@executor-js/sdk/core";
import type { VersionManifest } from "../src/contracts/lexicons.ts";
import { ExploreListing } from "../src/contracts/registry.ts";
import { makeExploreCatalog } from "../src/implementation/explore-catalog.ts";
import { makeMemoryRepository } from "../src/implementation/memory-repository.ts";
import { makePackageRegistry, type PackageRegistry } from "../src/implementation/registry.ts";
import { ExploreCatalog, PackageRegistryHost, packageRegistryRoutes } from "../src/http.ts";
import declarations from "./explore-catalog.verifies.ts";

const encoder = new TextEncoder();
const owner = (name: string) => `organization:${name}` as OwnerId;
const feedUrl = "https://catalog.example/index.json";
const apiOrigin = "https://api.example";
const strict = { allowLoopbackHttp: false, allowedHttpOrigins: [] };

const registryFor = Effect.gen(function* () {
  const repository = yield* makeMemoryRepository;
  const slugs = new Map([
    ["executor", owner("executor")],
    ["acme", owner("acme")],
  ]);
  const suffix = ".executor.community";
  return makePackageRegistry({
    origin: "https://registry.example",
    repository,
    secret: Redacted.make("explore catalog secret"),
    egress: {
      policy: strict,
      client: HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, new Response(null, { status: 404 }))),
      ),
    },
    handles: {
      authoritative: (handle) => handle.endsWith(suffix),
      owner: (handle) =>
        Effect.succeed(
          handle.endsWith(suffix) ? (slugs.get(handle.slice(0, -suffix.length)) ?? null) : null,
        ),
      handle: (holder) => {
        const slug = [...slugs].find(([, value]) => value === holder)?.[0];
        return Effect.succeed(slug === undefined ? null : `${slug}${suffix}`);
      },
    },
  });
});

const publish = (registry: PackageRegistry, slug: string, label: string) => {
  const name = `@${slug}.executor.community/${label}` as VersionManifest["name"];
  return registry.publish({
    owner: owner(slug),
    app: `app_${slug}` as AppId,
    privateBundleUrl: () => "",
    handle: `${slug}.executor.community`,
    name,
    manifest: { name, version: "1.0.0" },
    files: [
      { path: "index.ts", bytes: encoder.encode("export default {};") },
      { path: "package.json", bytes: encoder.encode(JSON.stringify({ name, version: "1.0.0" })) },
    ],
    commit: "a".repeat(40),
    visibility: "public",
  });
};

type Feed = {
  readonly index: number | unknown;
  readonly sources?: Readonly<Record<string, number | unknown>>;
};

const feedClient = (feed: Feed, reads: Array<string>) =>
  HttpClient.make((request, url) =>
    Effect.sync(() => {
      reads.push(url.href);
      const answer =
        url.href === feedUrl
          ? feed.index
          : url.pathname.startsWith("/apps/")
            ? feed.sources?.[
                decodeURIComponent(url.pathname.slice("/apps/".length, -".json".length))
              ]
            : undefined;
      return HttpClientResponse.fromWeb(
        request,
        answer === undefined
          ? new Response(null, { status: 404 })
          : typeof answer === "number"
            ? new Response(null, { status: answer })
            : new Response(JSON.stringify(answer), {
                headers: {
                  "content-type": "application/json",
                  "last-modified": "Mon, 07 Dec 2026 18:57:27 GMT",
                },
              }),
      );
    }),
  );

const serveWith = (registry: PackageRegistry, feed: Feed, reads: Array<string>) =>
  Effect.gen(function* () {
    const catalog = makeExploreCatalog({ client: feedClient(feed, reads), feedUrl, apiOrigin });
    const { handler, dispose } = HttpRouter.toWebHandler(
      packageRegistryRoutes.pipe(
        HttpRouter.provideRequest(Layer.succeed(PackageRegistryHost, Effect.succeed(registry))),
        HttpRouter.provideRequest(Layer.succeed(ExploreCatalog, catalog)),
        Layer.provide(HttpServer.layerServices),
      ),
      { disableLogger: true },
    );
    yield* Effect.addFinalizer(() => Effect.promise(dispose));
    return (path: string) =>
      Effect.promise(async () => {
        const response = await handler(new Request(`${apiOrigin}${path}`));
        return {
          status: response.status,
          headers: response.headers,
          body: await response.text(),
        };
      });
  });

const listingsOf = (body: string) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(ExploreListing)))(body);

const entry = (id: string, name: string, declared: string) => ({
  id,
  package: declared,
  name,
  description: `${name} through its API.`,
  auth: [],
  category: "developer tools",
  icons: [
    { src: `icons/${id}-dark.svg`, mimeType: "image/svg+xml", theme: "dark" },
    { src: `icons/${id}-light.svg`, mimeType: "image/svg+xml", theme: "light" },
  ],
  source: `apps/${id}.json`,
});

const Label = Schema.Literals(["notes", "weather-kit", "a1"]);
const Claim = Schema.Literals(["none", "template-name", "declared-name"]);

tests(declarations, {
  "templates-listed-once": property(
    { label: Label, claim: Claim, feedUp: Schema.Boolean, duplicate: Schema.Boolean },
    ({ label, claim, feedUp, duplicate }) =>
      Effect.gen(function* () {
        const registry = yield* registryFor;
        if (claim === "template-name") yield* publish(registry, "executor", label);
        if (claim === "declared-name") yield* publish(registry, "acme", label);
        const apps = [
          entry(label, "First Title", `@acme.executor.community/${label}`),
          ...(duplicate ? [entry(label, "Shadow Title", `@acme.executor.community/${label}`)] : []),
          entry("other-app", "Other App", "@acme.executor.community/other-app"),
        ];
        const reads: Array<string> = [];
        const get = yield* serveWith(
          registry,
          { index: feedUp ? { version: 1, apps } : 503 },
          reads,
        );

        const listed = yield* get("/api/registry/explore");
        expect(listed.status).toBe(200);
        expect(listed.headers.get("cache-control")).toBe(
          "public, max-age=60, stale-while-revalidate=300",
        );
        const all = listingsOf(listed.body);
        const named = all.filter((item) => item.name.endsWith(`/${label}`));
        const templateName = `@executor.executor.community/${label}`;
        if (claim === "none" && !feedUp) expect(named).toEqual([]);
        else expect(named).toHaveLength(1);
        if (claim === "template-name") expect(named[0]).toMatchObject({ name: templateName });
        if (claim === "declared-name")
          expect(named[0]).toMatchObject({ name: `@acme.executor.community/${label}` });
        if (claim !== "none") expect(named[0]?.catalog).toBeUndefined();
        if (claim === "none" && feedUp)
          expect(named[0]).toMatchObject({
            name: templateName,
            handle: "executor.executor.community",
            did: "did:web:catalog.example",
            title: "First Title",
            description: "First Title through its API.",
            publishedAt: "2026-12-07T18:57:27.000Z",
            icon: {
              mimeType: "image/svg+xml",
              url: `https://catalog.example/icons/${label}-light.svg`,
            },
            readme: {
              mimeType: "text/markdown",
              url: `${apiOrigin}/api/registry/catalog-readme?entry=${label}`,
            },
            catalog: { entry: label, source: `https://catalog.example/apps/${label}.json` },
          });
        expect(all.filter((item) => item.name.endsWith("/other-app"))).toHaveLength(feedUp ? 1 : 0);
        expect(all.filter((item) => item.catalog === undefined)).toHaveLength(
          claim === "none" ? 0 : 1,
        );

        for (const asked of [templateName, `executor/${label}`]) {
          const looked = yield* get(`/api/registry/explore?name=${encodeURIComponent(asked)}`);
          expect(looked.status).toBe(200);
          expect(looked.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
          const found = listingsOf(looked.body).map((item) => item.name);
          expect(found).toEqual(
            claim === "template-name"
              ? [templateName]
              : !feedUp
                ? []
                : claim === "declared-name"
                  ? [`@acme.executor.community/${label}`]
                  : feedUp
                    ? [templateName]
                    : [],
          );
        }
        expect(reads.filter((url) => url === feedUrl)).toHaveLength(1);
      }),
  ),
  "readme-from-catalog-source": property(
    {
      readme: Schema.String.check(Schema.isMaxLength(200)),
      path: Schema.Literals(["README.md", "readme.md", "docs/README.md", "none"]),
      source: Schema.Literals(["served", "failing"]),
    },
    ({ readme, path, source }) =>
      Effect.gen(function* () {
        const registry = yield* registryFor;
        const id = "notes";
        const files = [
          { path: "package.json", content: '{"name":"@acme.executor.community/notes"}' },
          ...(path === "none" ? [] : [{ path, content: readme }]),
        ];
        const reads: Array<string> = [];
        const get = yield* serveWith(
          registry,
          {
            index: { version: 1, apps: [entry(id, "Notes", "@acme.executor.community/notes")] },
            sources: {
              [id]:
                source === "served" ? { package: "@acme.executor.community/notes", files } : 500,
            },
          },
          reads,
        );
        const answer = yield* get(`/api/registry/catalog-readme?entry=${id}`);
        if (source === "failing") {
          expect(answer.status).toBe(502);
          expect(answer.headers.get("cache-control")).toBe("no-store");
        } else {
          expect(answer.status).toBe(200);
          expect(answer.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
          expect(answer.headers.get("cache-control")).toBe(
            "public, max-age=300, stale-while-revalidate=3600",
          );
          expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
          expect(answer.body).toBe(path === "README.md" || path === "readme.md" ? readme : "");
        }
        const unknown = yield* get("/api/registry/catalog-readme?entry=missing");
        expect(unknown.status).toBe(404);
        expect(reads).not.toContain("https://catalog.example/apps/missing.json");
        const unnamed = yield* get("/api/registry/catalog-readme");
        expect(unnamed.status).toBe(404);
      }),
  ),
  "handle-lists-publisher": property(
    {
      label: Label,
      claim: Claim,
      feedUp: Schema.Boolean,
      spelling: Schema.Literals(["full", "slug", "at-upper"]),
    },
    ({ label, claim, feedUp, spelling }) =>
      Effect.gen(function* () {
        const registry = yield* registryFor;
        yield* publish(registry, "acme", "other-app");
        if (claim === "template-name") yield* publish(registry, "executor", label);
        if (claim === "declared-name") yield* publish(registry, "acme", label);
        const apps = [
          entry(label, "First Title", `@acme.executor.community/${label}`),
          entry("third-app", "Third App", "@acme.executor.community/third-app"),
        ];
        const reads: Array<string> = [];
        const get = yield* serveWith(
          registry,
          { index: feedUp ? { version: 1, apps } : 503 },
          reads,
        );
        const spell = (slug: string) =>
          spelling === "full"
            ? `${slug}.executor.community`
            : spelling === "slug"
              ? slug
              : `@${slug.toUpperCase()}.EXECUTOR.COMMUNITY`;
        const namesFor = (slug: string) =>
          Effect.gen(function* () {
            const answer = yield* get(
              `/api/registry/explore?handle=${encodeURIComponent(spell(slug))}`,
            );
            expect(answer.status).toBe(200);
            expect(answer.headers.get("cache-control")).toBe("public, max-age=0, must-revalidate");
            return listingsOf(answer.body)
              .map((item) => item.name)
              .toSorted();
          });
        const all = listingsOf((yield* get("/api/registry/explore")).body);

        expect(yield* namesFor("acme")).toEqual(
          [
            "@acme.executor.community/other-app",
            ...(claim === "declared-name" ? [`@acme.executor.community/${label}`] : []),
          ].toSorted(),
        );
        const executorNames = yield* namesFor("executor");
        expect(executorNames).toEqual(
          [
            ...(claim === "declared-name" || (claim === "none" && !feedUp)
              ? []
              : [`@executor.executor.community/${label}`]),
            ...(feedUp ? ["@executor.executor.community/third-app"] : []),
          ].toSorted(),
        );
        expect(new Set(executorNames).size).toBe(executorNames.length);
        expect(
          all
            .filter((item) => item.name.startsWith("@executor.executor.community/"))
            .map((item) => item.name)
            .toSorted(),
        ).toEqual(executorNames);
        expect(yield* namesFor("nobody")).toEqual([]);
        const invalid = yield* get(`/api/registry/explore?handle=${encodeURIComponent("a/b")}`);
        expect(invalid.status).toBe(200);
        expect(listingsOf(invalid.body)).toEqual([]);
      }),
  ),
});
