import { expect } from "@effect/vitest";
import { freshConnectionHttpClient, property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { serveNpmRegistry, type Served } from "../src/implementation/npm-registry-server.ts";
import declarations from "./npm-registry.verifies.ts";

const version = "0.0.1-beta.7";
const tarballPath = `/apps/-/apps-${version}.tgz`;
const paths = {
  document: "/apps",
  tarball: tarballPath,
  "other package": "/left-pad",
  "other version": "/apps/-/apps-0.0.1-beta.6.tgz",
  "trailing slash": "/apps/",
  "version document": `/apps/${version}`,
  scoped: "/@executor-js%2fapps",
  root: "/",
  "tarball with query": `${tarballPath}?cache=1`,
} as const;
type Target = keyof typeof paths;
const accepts = {
  abbreviated: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8",
  json: "application/json",
  none: undefined,
} as const;

const answered: ReadonlyArray<Target> = ["document", "tarball", "tarball with query"];

const Request = Schema.Struct({
  target: Schema.Literals(Object.keys(paths) as ReadonlyArray<Target>),
  method: Schema.Literals(["GET", "HEAD", "POST", "PUT", "DELETE"]),
  accept: Schema.Literals(["abbreviated", "json", "none"]),
});

const digest = (algorithm: "SHA-512" | "SHA-1", bytes: Uint8Array<ArrayBuffer>) =>
  Effect.promise(() => crypto.subtle.digest(algorithm, bytes)).pipe(
    Effect.map((hash) => new Uint8Array(hash)),
  );

const Document = Schema.Struct({
  name: Schema.Literal("apps"),
  "dist-tags": Schema.Struct({ latest: Schema.String }),
  versions: Schema.Record(
    Schema.String,
    Schema.Struct({
      name: Schema.Literal("apps"),
      version: Schema.String,
      dist: Schema.Struct({
        tarball: Schema.String,
        integrity: Schema.String,
        shasum: Schema.String,
      }),
    }),
  ),
});

tests(declarations, {
  "serves-only-its-package": property(
    {
      bytes: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 }))).check(
        Schema.isBetweenLength(1, 64),
      ),
      requests: Schema.Array(Request).check(Schema.isBetweenLength(1, 6)),
    },
    ({ bytes, requests }) =>
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient;
        const tarball = new Uint8Array(bytes);
        const served: Array<Served> = [];
        const server = yield* Effect.acquireRelease(
          Effect.promise(() =>
            serveNpmRegistry(
              { manifest: { name: "apps", version, type: "module" }, tarball },
              (entry) => served.push(entry),
              { host: "127.0.0.1", port: 0 },
            ),
          ),
          (opened) => Effect.promise(() => new Promise<void>((done) => opened.close(() => done()))),
        );
        const address = server.address();
        const origin =
          typeof address === "object" && address !== null ? `http://127.0.0.1:${address.port}` : "";
        const integrity = `sha512-${Buffer.from(yield* digest("SHA-512", tarball)).toString("base64")}`;
        const shasum = Buffer.from(yield* digest("SHA-1", tarball)).toString("hex");
        const expected: Array<readonly [string, string, number]> = [];
        for (const request of requests) {
          const accept = accepts[request.accept];
          const answer = yield* client.execute(
            HttpClientRequest.make(request.method)(
              `${origin}${paths[request.target]}`,
              accept === undefined ? {} : { headers: { accept } },
            ),
          );
          const body = new Uint8Array(yield* answer.arrayBuffer);
          const readable = request.method === "GET" || request.method === "HEAD";
          const found = readable && answered.includes(request.target);
          expect(answer.status).toBe(found ? 200 : 404);
          expected.push([request.method, paths[request.target].split("?")[0]!, found ? 200 : 404]);
          if (request.method === "HEAD") expect(body.byteLength).toBe(0);
          if (!found || request.method === "HEAD") continue;
          if (request.target !== "document") {
            expect(answer.headers["content-type"]).toBe("application/octet-stream");
            expect([...body]).toEqual([...tarball]);
            continue;
          }
          expect(answer.headers["content-type"]).toBe(
            request.accept === "abbreviated"
              ? "application/vnd.npm.install-v1+json"
              : "application/json",
          );
          const document = Schema.decodeUnknownSync(Schema.fromJsonString(Document))(
            new TextDecoder().decode(body),
          );
          expect(document["dist-tags"].latest).toBe(version);
          expect(Object.keys(document.versions)).toEqual([version]);
          const dist = document.versions[version]!.dist;
          expect(dist).toEqual({ tarball: `${origin}${tarballPath}`, integrity, shasum });
          const fetched = yield* client.execute(HttpClientRequest.get(dist.tarball));
          const fetchedBytes = new Uint8Array(yield* fetched.arrayBuffer);
          expect(
            `sha512-${Buffer.from(yield* digest("SHA-512", fetchedBytes)).toString("base64")}`,
          ).toBe(dist.integrity);
          expected.push(["GET", tarballPath, 200]);
        }
        expect(served.map((entry) => [entry.method, entry.path, entry.status])).toEqual(expected);
      }).pipe(Effect.provide(freshConnectionHttpClient)),
    { runs: 40 },
  ),
});
