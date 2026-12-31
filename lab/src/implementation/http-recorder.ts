import http from "node:http";
import { Effect, Schema } from "effect";

export const redactedFields = [
  "device_code",
  "user_code",
  "verification_uri_complete",
  "access_token",
  "refresh_token",
  "id_token",
  "client_id",
  "client_secret",
  "registration_access_token",
  "code",
  "token",
] as const;

export const apiRedactedFields = [
  ...redactedFields.filter((field) => field !== "code"),
  "apiKey",
  "clientId",
  "clientSecret",
  "password",
  "secret",
] as const;

export const HttpExchange = Schema.Struct({
  from: Schema.Literals(["setup", "cli", "browser", "api"]),
  method: Schema.String,
  path: Schema.String,
  status: Schema.Number,
  request: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  requestBody: Schema.optionalKey(Schema.Unknown),
  response: Schema.optionalKey(Schema.Unknown),
});
export type HttpExchange = typeof HttpExchange.Type;

export class HttpRecorderFailed extends Schema.TaggedError<HttpRecorderFailed>()(
  "HttpRecorderFailed",
  { detail: Schema.String },
) {
  override get message() {
    return `The HTTP recorder could not listen: ${this.detail}`;
  }
}

export interface HttpRecorder {
  readonly url: string;
  readonly target: (origin: string) => Effect.Effect<void>;
  readonly setupDone: Effect.Effect<void>;
  readonly ended: Effect.Effect<void>;
  readonly exchanges: Effect.Effect<ReadonlyArray<HttpExchange>>;
}

const loopbackPeer = (address: string | undefined) =>
  address !== undefined &&
  (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."));

export const redactFields = (
  value: unknown,
  fields: ReadonlyArray<string> = redactedFields,
): unknown => {
  if (Array.isArray(value)) return value.map((item) => redactFields(item, fields));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        fields.includes(key) ? "<redacted>" : redactFields(inner, fields),
      ]),
    );
  return value;
};

const pathOnly = (url: string) => url.split("?")[0] ?? url;

export const httpRecorder = (options: {
  readonly recordBodies: (path: string) => boolean;
  readonly port?: number;
}) =>
  Effect.gen(function* () {
    let target: string | undefined;
    let other: "setup" | "cli" = "setup";
    let recording = true;
    const exchanges: Array<HttpExchange> = [];
    const server = http.createServer((inbound, outbound) => {
      if (!loopbackPeer(inbound.socket.remoteAddress) || target === undefined) {
        inbound.socket.destroy();
        return;
      }
      const path = pathOnly(inbound.url ?? "/");
      const recorded = recording;
      const recordBody = options.recordBodies(path);
      const from = /Mozilla/u.test(inbound.headers["user-agent"] ?? "") ? "browser" : other;
      const requestChunks: Array<Buffer> = [];
      inbound.on("data", (chunk: Buffer) => requestChunks.push(chunk));
      inbound.on("end", () => {
        const body = Buffer.concat(requestChunks);
        const headers = { ...inbound.headers };
        delete headers["accept-encoding"];
        const forwarded = http.request(
          `${target}${inbound.url ?? "/"}`,
          {
            method: inbound.method,
            headers: { ...headers, "content-length": body.length },
            agent: false,
          },
          (answer) => {
            const streamed = (answer.headers["content-type"] ?? "").startsWith("text/event-stream");
            const answerChunks: Array<Buffer> = [];
            const record = () => {
              const sent = new URLSearchParams(body.toString("utf8"));
              const json = (() => {
                try {
                  return JSON.parse(Buffer.concat(answerChunks).toString("utf8")) as unknown;
                } catch {
                  return undefined;
                }
              })();
              if (recorded)
                exchanges.push({
                  from,
                  method: inbound.method ?? "GET",
                  path,
                  status: answer.statusCode ?? 0,
                  ...(recordBody &&
                  (inbound.headers["content-type"] ?? "").includes("x-www-form-urlencoded")
                    ? {
                        request: Object.fromEntries(
                          [...sent.entries()].map(([key, value]) => [
                            key,
                            (redactedFields as ReadonlyArray<string>).includes(key)
                              ? "<redacted>"
                              : value,
                          ]),
                        ),
                      }
                    : {}),
                  ...(recordBody && json !== undefined ? { response: redactFields(json) } : {}),
                });
            };
            if (streamed) {
              record();
              if (outbound.destroyed) return void forwarded.destroy();
              outbound.writeHead(answer.statusCode ?? 502, answer.headers);
              outbound.flushHeaders();
              outbound.once("close", () => forwarded.destroy());
              answer.once("close", () => {
                if (!answer.complete) outbound.destroy();
              });
              answer.pipe(outbound);
              return;
            }
            answer.on("data", (chunk: Buffer) => answerChunks.push(chunk));
            answer.on("end", () => {
              record();
              outbound.writeHead(answer.statusCode ?? 502, answer.headers);
              outbound.end(Buffer.concat(answerChunks));
            });
          },
        );
        forwarded.on("error", () => {
          if (outbound.headersSent) return void outbound.destroy();
          outbound.writeHead(502);
          outbound.end();
        });
        forwarded.end(body);
      });
    });
    const port = yield* Effect.acquireRelease(
      Effect.callback<number, HttpRecorderFailed>((resume) => {
        server.once("error", (error) =>
          resume(Effect.fail(new HttpRecorderFailed({ detail: error.message }))),
        );
        server.listen({ port: options.port ?? 0, ipv6Only: false, exclusive: true }, () => {
          const address = server.address();
          if (address === null || typeof address === "string")
            resume(Effect.fail(new HttpRecorderFailed({ detail: "no TCP address" })));
          else resume(Effect.succeed(address.port));
        });
      }),
      () =>
        Effect.callback<void>((resume) => {
          server.closeAllConnections();
          server.close(() => resume(Effect.void));
        }),
    );
    return {
      url: `http://localhost:${port}`,
      target: (origin) =>
        Effect.sync(() => {
          target = origin;
        }),
      setupDone: Effect.sync(() => {
        other = "cli";
      }),
      ended: Effect.sync(() => {
        recording = false;
      }),
      exchanges: Effect.sync(() => [...exchanges]),
    } satisfies HttpRecorder;
  });
