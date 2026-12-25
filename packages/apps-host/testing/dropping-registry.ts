import { Effect } from "effect";
import { createServer } from "node:http";

export const whole = "a whole answer";

export const droppingRegistry = Effect.acquireRelease(
  Effect.callback<{ readonly url: string; readonly close: () => void }>((resume) => {
    const server = createServer((request, response) => {
      const asked = new URL(request.url ?? "/", "http://registry.internal");
      response.setHeader("content-type", asked.searchParams.get("type") ?? "");
      if (asked.pathname === "/whole") return response.end(whole);
      if (asked.searchParams.get("length") === "named") response.setHeader("content-length", 1000);
      response.write("x".repeat(100), () => response.destroy());
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resume(
        Effect.succeed({
          url: `http://127.0.0.1:${port}/`,
          close: () => {
            server.closeAllConnections();
            server.close();
          },
        }),
      );
    });
  }),
  (registry) => Effect.sync(registry.close),
);
