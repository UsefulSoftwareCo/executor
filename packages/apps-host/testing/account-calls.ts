import { Effect, Tracer } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  ACCOUNT_LINE_HEADER,
  readAccountLine,
  type AccountLine,
} from "../src/contracts/capability-paths.ts";
import { accountCallLimits } from "../src/contracts/limits.ts";
import { capabilityRoute } from "../src/node/capabilities.ts";
import type { CapabilitiesHandler } from "../src/node/host-client.ts";
import { BoundedLine, type LineLimits } from "../src/worker/bounded-line.ts";

export const accountCallsAtOnce = accountCallLimits.atOnce;

export const heldAccountCalls = () => {
  let holding: string | undefined;
  let running = 0;
  let most = 0;
  const checking: Array<unknown> = [];
  const lines: Array<AccountLine | undefined> = [];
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
      lines.push(readAccountLine(request.headers[ACCOUNT_LINE_HEADER]));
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
    lines: () => [...lines],
  };
};

export const shortLine = (limits: Omit<LineLimits, "atOnce">) => ({
  line: new BoundedLine({ atOnce: 1, ...limits }),
  pause: (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
});

export const recordedAccountRequest = (operation: "list" | "owners", line: string | undefined) =>
  Effect.gen(function* () {
    const spans: Array<Tracer.NativeSpan> = [];
    const tracer = Tracer.make({
      span: (options) => {
        const span = new Tracer.NativeSpan(options);
        spans.push(span);
        return span;
      },
    });
    const answer = Effect.succeed({ ok: true, value: null });
    const response = yield* capabilityRoute({
      broker: { list: () => answer, owners: () => answer },
      settings: {},
      events: {},
    } as unknown as Parameters<typeof capabilityRoute>[0]).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(`http://control.invalid/apps/app_line/accounts/${operation}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(line === undefined ? {} : { [ACCOUNT_LINE_HEADER]: line }),
            },
            body: JSON.stringify({ name: "ledger", owner: { kind: "app" } }),
          }),
        ),
      ),
      Effect.withTracer(tracer),
    );
    return {
      status: response?.status,
      spans: spans
        .filter((span) => span.name === "apps-host.accounts.request")
        .map((span) => Object.fromEntries(span.attributes)),
    };
  });
