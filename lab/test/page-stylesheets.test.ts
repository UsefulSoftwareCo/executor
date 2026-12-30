import { expect } from "@effect/vitest";
import { JourneyStepFailed, property, settled, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { type APIRequestContext, request as playwrightRequest } from "playwright";
import { type PageRoute, pageRequests } from "../src/implementation/browser.ts";
import { resetAlways, startOneRequestServer } from "../src/implementation/one-request-server.ts";
import declarations from "./page-stylesheets.verifies.ts";

const face = `@font-face{font-family:Lab;src:local(Lab);font-display:optional}body{color:#123}`;

interface Handled {
  readonly fulfilled: Array<string>;
  readonly continued: Array<string>;
  readonly aborted: Array<string | undefined>;
}

const stylesheetRoute = (client: APIRequestContext, url: string) => {
  const handled: Handled = { fulfilled: [], continued: [], aborted: [] };
  const route: PageRoute = {
    request: () => ({
      url: () => url,
      method: () => "GET",
      headers: () => ({ accept: "text/css,*/*;q=0.1" }),
      resourceType: () => "stylesheet",
    }),
    fetch: (options) =>
      client.fetch(url, options?.headers === undefined ? {} : { headers: options.headers }),
    fulfill: async (options) => {
      handled.fulfilled.push(String(options?.body));
    },
    continue: async () => {
      handled.continued.push(url);
    },
    abort: async (code) => {
      handled.aborted.push(code);
    },
  };
  return { route, handled };
};

const requestClient = Effect.acquireRelease(
  Effect.promise(() => playwrightRequest.newContext()),
  (client) => Effect.promise(() => client.dispose()),
);

const stepOf = (outcome: unknown) =>
  Schema.is(JourneyStepFailed)(outcome) ? outcome.step : outcome;
const firstLineOf = (outcome: unknown) =>
  Schema.is(JourneyStepFailed)(outcome) ? outcome.detail.split("\n")[0] : outcome;

tests(declarations, {
  "survive-a-closing-connection": property(
    { sheets: Schema.Int.check(Schema.isBetween({ minimum: 2, maximum: 4 })) },
    ({ sheets }) =>
      Effect.gen(function* () {
        const paths = Array.from({ length: sheets }, (_, index) => `/sheet-${index}.css`);
        const server = yield* startOneRequestServer(
          Object.fromEntries(paths.map((path) => [path, { type: "text/css", body: face }])),
        );
        const client = yield* requestClient;
        const requests = yield* pageRequests([]);
        const handled = yield* Effect.forEach(paths, (path) => {
          const made = stylesheetRoute(client, `${server.url}${path}`);
          return Effect.promise(() => requests.route(made.route)).pipe(Effect.as(made.handled));
        });
        expect(yield* server.exchanges).toEqual(
          paths.map((path, index) => ({ path, connection: index + 1, answer: "served" })),
        );
        expect(handled).toEqual(
          paths.map(() => ({
            fulfilled: [face.replace("font-display:optional", "font-display:block")],
            continued: [],
            aborted: [],
          })),
        );
        expect(yield* settled(requests.check("open the pages"))).toBeUndefined();
      }),
    { runs: 2 },
  ),
  "failure-fails-the-step-at-once": property(
    { path: Schema.Literals(["/broken.css", "/assets/globals.css"]) },
    ({ path }) =>
      Effect.gen(function* () {
        const server = yield* startOneRequestServer({ [path]: resetAlways });
        const client = yield* requestClient;
        const requests = yield* pageRequests([]);
        const made = stylesheetRoute(client, `${server.url}${path}`);
        yield* Effect.promise(() => requests.route(made.route));
        expect(made.handled).toEqual({ fulfilled: [], continued: [], aborted: ["failed"] });
        expect(yield* server.exchanges).toEqual([{ path, connection: 1, answer: "reset" }]);
        const detail = `The harness could not pass on the page's request GET ${server.url}${path}: apiRequestContext.fetch: read ECONNRESET`;
        const checked = yield* settled(requests.check("open a page whose stylesheet is reset"));
        expect(stepOf(checked)).toBe("open a page whose stylesheet is reset");
        expect(firstLineOf(checked)).toBe(detail);
        const waiting = yield* settled(
          requests.watched("wait for the page", Effect.never.pipe(Effect.as("shown"))),
        );
        expect(stepOf(waiting)).toBe("wait for the page");
        expect(firstLineOf(waiting)).toBe(detail);
      }),
    { runs: 2 },
  ),
});
