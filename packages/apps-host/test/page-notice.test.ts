import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import {
  APP_NOT_ANSWERING,
  APP_NOT_AVAILABLE,
  APP_NOT_OPENED,
} from "../src/contracts/page-notice.ts";
import { orNoticeForPeople } from "../src/node/notice-response.ts";
import declarations from "./page-notice.verifies.ts";

const notices = {
  unavailable: APP_NOT_AVAILABLE,
  unopened: APP_NOT_OPENED,
  silent: APP_NOT_ANSWERING,
};

const asks = {
  opening: { method: "GET", headers: { "sec-fetch-mode": "navigate", accept: "text/html" } },
  "old browser": { method: "GET", headers: { accept: "text/html,*/*" } },
  script: { method: "GET", headers: { "sec-fetch-mode": "cors", accept: "*/*" } },
  form: { method: "POST", headers: { "sec-fetch-mode": "navigate", accept: "text/html" } },
  client: { method: "GET", headers: { accept: "application/json" } },
};

tests(declarations, {
  "people-get-a-page": property(
    {
      notice: Schema.Literals(["unavailable", "unopened", "silent"]),
      ask: Schema.Literals(["opening", "old browser", "script", "form", "client"]),
      status: Schema.Literals([403, 404, 422, 500, 502, 503]),
    },
    ({ notice, ask, status }) =>
      Effect.gen(function* () {
        const plain = HttpServerResponse.text("App unavailable.", { status });
        const answer = yield* orNoticeForPeople(notices[notice], plain).pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(new Request("https://app.example.com/", asks[ask])),
          ),
        );
        const web = HttpServerResponse.toWeb(answer);
        const text = yield* Effect.promise(() => web.text());
        expect(web.status).toBe(status);
        if (ask === "opening" || ask === "old browser") {
          expect(web.headers.get("content-type")).toContain("text/html");
          expect(text).toContain(`<h1>${notices[notice].title}</h1>`);
          expect(text).toContain(notices[notice].message);
        } else expect(text).toBe("App unavailable.");
      }),
    { runs: 40 },
  ),
});
