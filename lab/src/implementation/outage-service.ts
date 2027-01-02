import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Effect, Exit } from "effect";

export interface OutageService {
  readonly url: string;
  readonly start: (refusals: number) => void;
  readonly handled: () => ReadonlyArray<string>;
}

export const startOutageService = <E>(timePasses: Effect.Effect<void, E>) =>
  Effect.acquireRelease(
    Effect.callback<OutageService & { readonly stop: () => void }>((resume) => {
      let handled: Array<string> = [];
      let planned = 0;
      let refusals = 0;
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://service");
        const reply = (status: number, body: object) => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify(body));
        };
        request.resume();
        if (url.pathname === "/token") {
          if (refusals > 0) {
            refusals -= 1;
            return reply(503, { error: "temporarily_unavailable" });
          }
          return reply(200, { access_token: "synthetic", token_type: "Bearer", expires_in: 1 });
        }
        handled.push(url.pathname.slice(1));
        refusals = planned;
        Effect.runCallback(timePasses, {
          onExit: (exit) => (Exit.isSuccess(exit) ? reply(200, {}) : response.destroy()),
        });
      });
      server.listen(0, "127.0.0.1", () => {
        const { port } = server.address() as AddressInfo;
        resume(
          Effect.succeed({
            url: `http://127.0.0.1:${port}`,
            start: (next) => {
              handled = [];
              planned = next;
              refusals = 0;
            },
            handled: () => handled,
            stop: () => {
              server.closeAllConnections();
              server.close();
            },
          }),
        );
      });
    }),
    (service) => Effect.sync(service.stop),
  );
