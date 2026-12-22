import { describe, expect, it } from "@effect/vitest";
import { Effect, Ref } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpServerResponse,
} from "effect/unstable/http";

import { makeHostedHttpClientLayer } from "./hosted-http-client";
import {
  redirectRefusalFrom,
  RedirectSecrets,
  redirectStep,
  withRedirectPolicy,
} from "./redirect-policy";
import { serveTestHttpApp } from "./testing";

const KEY = "dummy-api-key";
const SECRET = "dummy-client-secret";

interface Received {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** An origin that records its requests and answers with JSON. */
const recording = (answer: unknown = { ok: true }) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<Received>>([]);
    const server = yield* serveTestHttpApp((request) =>
      Effect.gen(function* () {
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        yield* Ref.update(received, (all) => [
          ...all,
          { method: request.method, url: request.url, headers: request.headers, body },
        ]);
        return HttpServerResponse.jsonUnsafe(answer);
      }),
    );
    return { url: server.url, received: Ref.get(received) };
  });

/** An origin that answers every path under `/from` with a redirect. */
const redirecting = (status: number, location: (url: URL) => string) =>
  Effect.gen(function* () {
    const received = yield* Ref.make<ReadonlyArray<Received>>([]);
    const server = yield* serveTestHttpApp((request) =>
      Effect.gen(function* () {
        const url = new URL(request.url, "http://configured");
        const body = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        yield* Ref.update(received, (all) => [
          ...all,
          { method: request.method, url: request.url, headers: request.headers, body },
        ]);
        return url.pathname === "/from"
          ? HttpServerResponse.empty({ status, headers: { location: location(url) } })
          : HttpServerResponse.jsonUnsafe({ ok: true });
      }),
    );
    return { url: server.url, received: Ref.get(received) };
  });

const carrying = (received: ReadonlyArray<Received>, ...secrets: ReadonlyArray<string>) =>
  received.filter((request) => secrets.some((secret) => JSON.stringify(request).includes(secret)));

describe("redirectStep", () => {
  const from = new URL("http://api.example/v1/items");
  const step = (
    method: string,
    status: number,
    location: string,
    mode: "refuse" | "without-credentials" = "without-credentials",
    secrets: ReadonlyArray<string> = [],
    url: URL = from,
    home: URL = url,
  ) => {
    const result = redirectStep({ url, method, home, secrets }, { status, location }, mode);
    return result.kind === "follow"
      ? `${result.method} ${result.url.href} key=${result.keepHeader("x-api-key", "value")} body=${result.keepBody}`
      : result.kind;
  };

  it("keeps everything on the same origin and on the https form of the host", () => {
    expect(step("GET", 302, "/v2")).toBe("GET http://api.example/v2 key=true body=true");
    expect(step("POST", 307, "/v2")).toBe("POST http://api.example/v2 key=true body=true");
    for (const status of [301, 302, 307, 308]) {
      expect(step("POST", status, "https://api.example/v1/items")).toBe(
        "POST https://api.example/v1/items key=true body=true",
      );
      expect(step("POST", status, "/v1/items/", "refuse")).toBe(
        "POST http://api.example/v1/items/ key=true body=true",
      );
    }
  });

  it("turns a write into a read when it is sent to a result page", () => {
    expect(step("POST", 303, "/v1/items")).toBe(
      "GET http://api.example/v1/items key=true body=false",
    );
    expect(step("POST", 302, "/v1/items/7")).toBe(
      "GET http://api.example/v1/items/7 key=true body=false",
    );
  });

  it("does not treat another host, port or an http downgrade as the same origin", () => {
    const https = new URL("https://api.example/v1/items");
    expect(step("GET", 302, "http://api.example/v1/items", "refuse", [], https)).toBe("refuse");
    expect(step("GET", 302, "http://api.example:8080/", "refuse")).toBe("refuse");
    expect(step("GET", 302, "https://api.example:8443/", "refuse")).toBe("refuse");
    expect(step("GET", 302, "https://www.api.example/", "refuse")).toBe("refuse");
    expect(step("GET", 302, "//api.example.test/", "refuse")).toBe("refuse");
  });

  it("continues at another origin only as a read without credentials", () => {
    const there = "https://files.example/x";
    expect(step("GET", 302, there)).toBe(`GET ${there} key=false body=false`);
    expect(step("POST", 303, there)).toBe(`GET ${there} key=false body=false`);
    expect(step("POST", 307, there)).toBe("refuse");
    expect(step("PUT", 302, there)).toBe(`GET ${there} key=false body=false`);
    expect(step("DELETE", 308, there)).toBe("refuse");
  });

  it("keeps a credential with its origin in every part and encoding of an address", () => {
    const secrets = ["ab1", "p/q+r=s t", "å∫ç"];
    for (const secret of secrets) {
      const encoded = encodeURIComponent(secret);
      const base64 = Buffer.from(secret).toString("base64");
      const targets = [
        `https://b.example/?k=${encoded}`,
        `https://b.example/?k=${encodeURIComponent(encoded)}`,
        `https://b.example/?${new URLSearchParams({ k: secret })}`,
        `https://b.example/?k=${encodeURIComponent(base64)}`,
        `https://b.example/items/${encoded}/x`,
        `https://b.example/items/${encoded.toLowerCase()}`,
        `https://${encoded}@b.example/`,
        `https://user:${encoded}@b.example/`,
      ];
      for (const target of targets) {
        expect(`${target} ${step("GET", 302, target, undefined, [secret])}`).toBe(
          `${target} refuse`,
        );
      }
    }
  });

  it("keeps a header at another origin only while its value holds no credential", () => {
    const result = redirectStep(
      { url: from, home: from, method: "GET", secrets: ["zq7"] },
      { status: 302, location: "https://b.example/x" },
      "without-credentials",
    );
    if (result.kind !== "follow") return expect.unreachable();
    for (const name of ["accept", "accept-language", "if-none-match", "range", "user-agent"]) {
      expect(result.keepHeader(name, "text/plain")).toBe(true);
      expect(result.keepHeader(name, "app/zq7")).toBe(false);
      expect(result.keepHeader(name, `app/${Buffer.from("zq7").toString("base64")}`)).toBe(false);
    }
  });

  it("follows ordinary redirects and signed downloads", () => {
    const secrets = ["ab1-secret", "", "  "];
    for (const target of [
      "https://b.example/?page=2&api-version=2024-01",
      "https://bucket.s3.example/f?X-Amz-Credential=AKIA%2F20260101&X-Amz-Signature=0a1b2c",
      "https://b.example/%zz?x=%",
    ]) {
      expect(step("GET", 302, target, undefined, secrets)).toBe(
        `GET ${new URL(target).href} key=false body=false`,
      );
    }
  });

  it("never uses userinfo from a redirect", () => {
    expect(step("GET", 302, "https://user:pass@b.example/x")).toBe(
      "GET https://b.example/x key=false body=false",
    );
    expect(step("GET", 302, "http://user:pass@api.example/x")).toBe(
      "GET http://api.example/x key=true body=true",
    );
  });

  it("compares hosts as the network does, not as names for the same machine", () => {
    const local = new URL("http://127.0.0.1:8080/a");
    const from = (location: string, url = local) => step("GET", 302, location, "refuse", [], url);
    expect(from("http://2130706433:8080/b")).toContain("GET http://127.0.0.1:8080/b");
    expect(from("http://localhost:8080/b")).toBe("refuse");
    expect(from("http://[::1]:8080/b")).toBe("refuse");
    expect(from("http://0.0.0.0:8080/b")).toBe("refuse");
    const named = new URL("https://api.example/a");
    expect(from("https://API.EXAMPLE:443/b", named)).toContain("GET https://api.example/b");
    expect(from("https://api.example./b", named)).toBe("refuse");
  });

  it("names the target without the parts that can hold secrets", () => {
    const result = redirectStep(
      { url: from, home: from, method: "POST" },
      { status: 307, location: "https://u:p@b.example/mcp?token=abc#frag" },
      "refuse",
    );
    expect(result.kind === "refuse" ? result.error.message : "").toContain(
      "https://b.example/mcp.",
    );
    expect(JSON.stringify(result)).not.toMatch(/abc|u:p|frag/);
  });

  it("names only the origin when the path holds a credential", () => {
    for (const mode of ["refuse", "without-credentials"] as const) {
      const result = redirectStep(
        { url: from, home: from, method: "GET", secrets: ["ab1"], sensitive: ["ab1"] },
        { status: 302, location: "https://b.example/keys/ab1/x" },
        mode,
      );
      const message = result.kind === "refuse" ? result.error.message : "";
      expect(message).toContain("https://b.example.");
      expect(message).not.toContain("ab1");
    }
  });
});

describe("withRedirectPolicy", () => {
  for (const [name, layer] of [
    ["the local fetch client", FetchHttpClient.layer],
    ["the hosted client", makeHostedHttpClientLayer({ allowLocalNetwork: true })],
  ] as const) {
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      Effect.gen(function* () {
        const client = withRedirectPolicy(yield* HttpClient.HttpClient);
        const response = yield* client.execute(request);
        return { status: response.status, body: yield* response.text };
      }).pipe(Effect.provide(layer));

    it.effect(`keeps the credential with its origin on a download through ${name}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const storage = yield* recording();
          const api = yield* redirecting(302, () => storage.url("/file?signature=1"));
          const response = yield* execute(
            HttpClientRequest.get(api.url("/from")).pipe(
              HttpClientRequest.setHeaders({ "x-api-key": KEY, range: "bytes=0-9" }),
            ),
          );

          expect(response.status).toBe(200);
          const received = yield* storage.received;
          expect(received).toHaveLength(1);
          expect(received[0]).toMatchObject({ method: "GET", url: "/file?signature=1" });
          expect(received[0]?.headers.range).toBe("bytes=0-9");
          expect(carrying(received, KEY)).toEqual([]);
        }),
      ),
    );

    it.effect(`keeps a body with its origin through ${name}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const other = yield* recording();
          const api = yield* redirecting(307, () => other.url("/moved"));
          const error = yield* execute(
            HttpClientRequest.post(api.url("/from")).pipe(
              HttpClientRequest.setHeader("x-api-key", KEY),
              HttpClientRequest.bodyText(SECRET),
            ),
          ).pipe(Effect.flip);

          expect(yield* other.received).toEqual([]);
          expect(redirectRefusalFrom(error)?.message).toContain(other.url("/moved"));
        }),
      ),
    );

    it.effect(`keeps the credential and body on the same origin through ${name}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const api = yield* redirecting(307, () => "/moved");
          yield* execute(
            HttpClientRequest.post(api.url("/from")).pipe(
              HttpClientRequest.setHeader("x-api-key", KEY),
              HttpClientRequest.bodyText(SECRET),
            ),
          );

          const [, second] = yield* api.received;
          expect(second).toMatchObject({ method: "POST", url: "/moved", body: SECRET });
          expect(second?.headers["x-api-key"]).toBe(KEY);
        }),
      ),
    );
  }

  /** Two origins that send a request A -> A -> B -> B -> A. */
  const chain = (query: (step: number) => string) =>
    Effect.gen(function* () {
      const seen = yield* Ref.make<ReadonlyArray<string>>([]);
      const addresses: { a?: string; b?: string } = {};
      const serve = (name: "a" | "b") =>
        serveTestHttpApp((request) =>
          Effect.gen(function* () {
            const url = new URL(request.url, "http://x");
            const step = Number(url.pathname.slice(1));
            const held = request.headers["x-api-key"] === KEY;
            yield* Ref.update(seen, (all) => [...all, `${name}${step} key=${held}`]);
            const next = [addresses.a, addresses.b, addresses.b, addresses.a][step];
            return next === undefined
              ? HttpServerResponse.text("done")
              : HttpServerResponse.empty({
                  status: 302,
                  headers: { location: `${next}/${step + 1}${query(step + 1)}` },
                });
          }),
        );
      const a = yield* serve("a");
      const b = yield* serve("b");
      addresses.a = new URL(a.url("/")).origin;
      addresses.b = new URL(b.url("/")).origin;
      return { start: a.url("/0"), seen: Ref.get(seen) };
    });

  const get = (url: string) =>
    Effect.gen(function* () {
      const client = withRedirectPolicy(yield* HttpClient.HttpClient);
      return yield* client.execute(
        HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("x-api-key", KEY)),
      );
    }).pipe(Effect.provideService(RedirectSecrets, [KEY]), Effect.provide(FetchHttpClient.layer));

  it.effect("keeps the credential with its origin across a chain", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* chain(() => "");
        const response = yield* get(servers.start);
        expect(yield* response.text).toBe("done");
        expect(yield* servers.seen).toEqual([
          "a0 key=true",
          "a1 key=true",
          "b2 key=false",
          "b3 key=false",
          "a4 key=false",
        ]);
      }),
    ),
  );

  it.effect("keeps a credential in an address with its origin across a chain", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const servers = yield* chain((step) => `?k=${KEY}&step=${step}`);
        const error = yield* get(servers.start).pipe(Effect.flip);
        expect(yield* servers.seen).toEqual(["a0 key=true", "a1 key=true"]);
        expect(redirectRefusalFrom(error)?.message).not.toContain(KEY);
      }),
    ),
  );
});
