import { property, tests, Violation } from "@executor-js/lab";
import { Arbitrary, Effect, Schema } from "effect";
import { createServer, type IncomingMessage } from "node:http";
import { invocationFetch } from "../src/context.ts";
import declarations from "./invocation-fetch-query.verifies.ts";

const seed = 20261210;

const between = (minimum: number, maximum: number) =>
  Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum, maximum })));

const choose = <A>(items: ReadonlyArray<A>) =>
  between(0, items.length - 1).pipe(Arbitrary.map((position) => items[position] as A));

const keyPieces = ["a", "Z", "0", "_", "-", ".", "~", "%20", "%5B", "%5D", "[", "]", "é"] as const;
const valuePieces = [
  ...keyPieces,
  ",",
  "/",
  ":",
  "@",
  "!",
  "$",
  "'",
  "(",
  ")",
  "*",
  "+",
  ";",
  "=",
  "?",
  " ",
  "%2C",
  "%2F",
  "%26",
  "%3D",
  "%25",
  "%2B",
] as const;

const text = (pieces: ReadonlyArray<string>, minLength: number) =>
  Arbitrary.array(choose(pieces), { minLength, maxLength: 6 }).pipe(
    Arbitrary.map((parts) => parts.join("")),
  );

const parameter = Arbitrary.all({
  key: text(keyPieces, 1),
  value: text(valuePieces, 0),
  equals: Arbitrary.schema(Schema.Boolean),
}).pipe(
  Arbitrary.map(({ key, value, equals }) => (equals || value !== "" ? `${key}=${value}` : key)),
);

const query = Arbitrary.all({
  parameters: Arbitrary.array(parameter, { maxLength: 5 }),
  repeat: between(0, 2),
  bare: Arbitrary.schema(Schema.Boolean),
}).pipe(
  Arbitrary.map(({ parameters, repeat, bare }) => {
    const written = [...parameters, ...parameters.slice(0, repeat)];
    return written.length === 0 ? (bare ? "?" : "") : `?${written.join("&")}`;
  }),
);

const read = (request: IncomingMessage) =>
  new Promise<string>((resolve, reject) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });

const upstream = Effect.acquireRelease(
  Effect.callback<{ readonly origin: string; readonly close: () => void }>((resume) => {
    const server = createServer((request, response) => {
      void read(request).then((body) => {
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ target: request.url ?? "", body }));
      });
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string")
        return resume(Effect.die(new Error("The upstream must listen on TCP")));
      resume(
        Effect.succeed({
          origin: `http://127.0.0.1:${address.port}`,
          close: () => server.close(),
        }),
      );
    });
  }),
  (server) => Effect.sync(server.close),
);

const Seen = Schema.Struct({ target: Schema.String, body: Schema.String });

const written = (origin: string, path: string, query: string, fragment: string) =>
  `${origin}${path}${query}${fragment}`;

const expectedTarget = (url: string) => {
  const parsed = new URL(url);
  parsed.hash = "";
  return parsed.href.slice(parsed.origin.length);
};

tests(declarations, {
  "query-sent-as-written": property(
    {
      path: choose(["/query", "/a/b:c", "/items/%2F"]),
      query,
      fragment: choose(["", "#", "#frag", "#a?b=c"]),
      send: choose(["get", "text", "stream", "keepalive"] as const),
      body: text(valuePieces, 0),
    },
    ({ path, query, fragment, send, body }, { setup }) =>
      Effect.gen(function* () {
        const url = written(setup.origin, path, query, fragment);
        const fetch = yield* invocationFetch(new AbortController().signal);
        const init: RequestInit =
          send === "get"
            ? {}
            : send === "stream"
              ? ({
                  method: "POST",
                  duplex: "half",
                  body: new ReadableStream({
                    start(controller) {
                      controller.enqueue(new TextEncoder().encode(body));
                      controller.enqueue(new TextEncoder().encode(","));
                      controller.close();
                    },
                  }),
                } as RequestInit)
              : { method: "POST", keepalive: send === "keepalive", body: `${body},` };
        const response = yield* Effect.promise(() => fetch(url, init));
        const seen = Schema.decodeUnknownSync(Seen)(yield* Effect.promise(() => response.json()));
        const target = expectedTarget(url);
        if (seen.target !== target)
          return yield* new Violation({
            message: `${JSON.stringify(url)} reached the upstream as ${JSON.stringify(seen.target)}, not ${JSON.stringify(target)}`,
          });
        const sentBody = send === "get" ? "" : `${body},`;
        if (seen.body !== sentBody)
          return yield* new Violation({
            message: `${JSON.stringify(url)} sent the body ${JSON.stringify(seen.body)}, not ${JSON.stringify(sentBody)}`,
          });
      }),
    {
      seed,
      runs: 300,
      setup: upstream,
      regressions: {
        comma: { path: "/query", query: "?tags=red,blue", fragment: "", send: "get", body: "" },
        space: { path: "/query", query: "?spaces=a%20b", fragment: "", send: "get", body: "" },
        "slash-colon": {
          path: "/query",
          query: "?path=a/b:c",
          fragment: "",
          send: "get",
          body: "",
        },
        "encoded-equals": {
          path: "/query",
          query: "?q=a%26b%3Dc",
          fragment: "",
          send: "get",
          body: "",
        },
        "repeated-keys": {
          path: "/query",
          query: "?a=1&a=2&a=",
          fragment: "",
          send: "get",
          body: "",
        },
        "pre-encoded-slash": {
          path: "/query",
          query: "?path=a%2Fb&plus=a+b",
          fragment: "",
          send: "get",
          body: "",
        },
        empty: { path: "/query", query: "?empty=", fragment: "", send: "get", body: "" },
        "bare-question-mark": { path: "/query", query: "?", fragment: "", send: "get", body: "" },
        fragment: { path: "/query", query: "?a=1", fragment: "#frag", send: "get", body: "" },
        text: {
          path: "/query",
          query: "?tags=red,blue&spaces=a%20b",
          fragment: "",
          send: "text",
          body: "first",
        },
        "keepalive-empty-query-and-fragment": {
          path: "/query",
          query: "?",
          fragment: "#",
          send: "keepalive",
          body: "",
        },
        keepalive: {
          path: "/query",
          query: "?tags=red,blue&spaces=a%20b",
          fragment: "",
          send: "keepalive",
          body: "first",
        },
        stream: {
          path: "/query",
          query: "?tags=red,blue&spaces=a%20b",
          fragment: "",
          send: "stream",
          body: "first",
        },
      },
    },
  ),
});
