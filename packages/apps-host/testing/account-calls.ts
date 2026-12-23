import { Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { accountCallLimits } from "../src/contracts/limits.ts";
import type { CapabilitiesHandler } from "../src/node/host-client.ts";
import { BoundedLine } from "../src/worker/bounded-line.ts";

export const accountCallsAtOnce = accountCallLimits.atOnce;

export const heldAccountCalls = () => {
  let holding: string | undefined;
  let running = 0;
  let most = 0;
  const checking: Array<unknown> = [];
  let filled = () => {};
  let open = () => {};
  const full = new Promise<void>((done) => (filled = done));
  const opened = new Promise<void>((done) => (open = done));
  const capabilities: CapabilitiesHandler = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = new URL(request.url, "http://control.invalid");
    const app = /^\/apps\/([^/]+)\/accounts\//u.exec(url.pathname)?.[1];
    if (app === undefined) return undefined;
    const body = (yield* request.json) as {
      readonly account?: { readonly name: string };
      readonly use?: { readonly checking: unknown };
    };
    if (body.account?.name === "left-waiting") checking.push(body.use?.checking);
    if (app === holding) {
      running += 1;
      most = Math.max(most, running);
      if (running === accountCallsAtOnce) filled();
      yield* Effect.promise(() => opened);
      running -= 1;
    }
    return HttpServerResponse.jsonUnsafe({ ok: true, value: null });
  });
  return {
    capabilities,
    hold: (app: string) => {
      holding = app;
    },
    full,
    open: () => open(),
    running: () => running,
    most: () => most,
    checking: () => [...checking],
  };
};

export const shortLine = (limits: { readonly waitMs: number; readonly holdMs: number }) => ({
  line: new BoundedLine({ atOnce: 1, ...limits }),
  pause: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
});
