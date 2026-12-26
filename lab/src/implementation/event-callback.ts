import { createServer } from "node:http";
import { Effect, Ref, Schema } from "effect";

const Verification = Schema.fromJsonString(
  Schema.Struct({ type: Schema.Literal("verification"), challenge: Schema.String }),
);

export const startEventCallback = Effect.gen(function* () {
  const verifications = yield* Ref.make(0);
  const server = yield* Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const opened = createServer((request, response) => {
        const chunks: Array<Buffer> = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
          const { challenge } = Schema.decodeUnknownSync(Verification)(
            Buffer.concat(chunks).toString("utf8"),
          );
          Effect.runSync(Ref.update(verifications, (count) => count + 1));
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ challenge }));
        });
      });
      opened.listen(0, "127.0.0.1", () => resume(Effect.succeed(opened)));
    }),
    (opened) =>
      Effect.callback<void>((resume) => {
        opened.closeAllConnections();
        opened.close(() => resume(Effect.void));
      }),
  );
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return { url: `http://127.0.0.1:${port}/events`, verifications: Ref.get(verifications) };
});
