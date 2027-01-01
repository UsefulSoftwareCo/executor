import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect } from "effect";
import { redirectedApp } from "../testing/redirected-app.ts";
import declarations from "./app-redirect-error.verifies.ts";

const secret = "dummy-plain-credential";
const headers = { "X-Api-Key": secret, "X-Note": "kept" };
const refused =
  'TypeError: The service redirected this request. It was not followed, because the app asked for redirect: "error".';
const redirects = [301, 302, 303, 307, 308];

const send = `(url, init, form) => {
  const { redirect: mode, ...rest } = init;
  const asked = { count: 0, method: false };
  const once = { ...rest, get redirect() { return asked.count++ === 0 ? mode : undefined; } };
  const late = {
    ...rest,
    get method() { asked.method = true; return rest.method ?? "GET"; },
    get redirect() { return asked.method ? mode : undefined; },
  };
  const leaving = Object.defineProperty({ ...rest }, "redirect", {
    configurable: true, enumerable: true, get() { delete this.redirect; return mode; },
  });
  const trapped = new Proxy({ ...init }, {
    has(target, name) { delete target.redirect; return name in target; },
    getPrototypeOf(target) { delete target.redirect; return Object.prototype; },
  });
  switch (form) {
    case "options": return fetch(url, init);
    case "request": return fetch(new Request(url, init));
    case "clone": return fetch(new Request(url, init).clone());
    case "prototype-clone": return fetch(Request.prototype.clone.call(new Request(url, init)));
    case "copy": return fetch(new Request(new Request(url, init), { headers: init.headers }));
    case "options-beside": return fetch(new Request(url, init), { redirect: undefined });
    case "subclass": return fetch(new (class extends Request {})(url, init));
    case "frozen": return fetch(url, Object.freeze({ ...init }));
    case "frozen-request": return fetch(new Request(url, Object.freeze({ ...init })));
    case "changing": return fetch(url, once);
    case "changing-request": return fetch(new Request(url, once));
    case "late": return fetch(url, late);
    case "late-request": return fetch(new Request(url, late));
    case "leaving": return fetch(url, leaving);
    case "leaving-request": return fetch(new Request(url, leaving));
    case "trapped": return fetch(url, trapped);
    case "trapped-request": return fetch(new Request(url, trapped));
    case "whole":
      return fetch(url, init).then(async (response) =>
        Response.json({ status: response.status, headers: Object.fromEntries(response.headers), text: await response.text() }));
    case "identity": {
      const request = new Request(url, init);
      const own = request.constructor === Request && Request.prototype.constructor === Request;
      return fetch(request).then((response) => new Response(String(own && request instanceof Request), { status: response.status }));
    }
  }
}`;

const forms = [
  "options",
  "request",
  "clone",
  "prototype-clone",
  "copy",
  "options-beside",
  "subclass",
  "frozen",
  "frozen-request",
  "changing",
  "changing-request",
  "late",
  "late-request",
  "leaving",
  "leaving-request",
  "trapped",
  "trapped-request",
];
const calls = forms.flatMap((form) =>
  [true, false].flatMap((writes) =>
    [[], [secret]].map((plain) => ({
      form,
      plain,
      init: {
        redirect: "error" as const,
        method: writes ? "POST" : "GET",
        headers,
        ...(writes ? { body: secret } : {}),
      },
    })),
  ),
);

tests(declarations, {
  "redirect-ends-the-request": property(
    {},
    () =>
      Effect.gen(function* () {
        const app = yield* redirectedApp(send);
        for (const path of redirects.flatMap((status) => [
          `/moved/${status}`,
          `/network/refuses-redirect/${status}`,
        ]))
          for (const call of calls) {
            const sent = app.received.length;
            const answer = yield* app.call({ ...call, path });
            expect(answer, JSON.stringify([path, call])).toEqual({ error: refused });
            expect(app.received.length - sent).toBe(1);
          }
        expect(app.contacted).toEqual([]);
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "answers-arrive": property(
    {},
    () =>
      Effect.gen(function* () {
        const app = yield* redirectedApp(send);
        for (const call of calls) {
          const answer = yield* app.call({ ...call, path: "/here" });
          expect(answer, JSON.stringify(call)).toEqual({ status: 200, text: "answered" });
          expect(app.received.splice(0)).toMatchObject([
            {
              url: "/here",
              method: call.init.method,
              headers: { "x-api-key": secret, "x-note": "kept" },
              body: call.init.body ?? "",
            },
          ]);
        }
        for (const path of ["refuses-request", "forged", "forged-with-credential"])
          for (const form of ["options", "request"]) {
            const init = { redirect: "error" } as const;
            const answer = yield* app.call({ path: `/network/${path}`, init, form, plain: [] });
            expect(answer, path).toEqual({ status: 421, text: app.networkAnswers.at(-1)?.text });
          }
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
  "other-modes-unchanged": property(
    {},
    () =>
      Effect.gen(function* () {
        const app = yield* redirectedApp(send);
        const call = (form: string, redirect: "manual" | "follow") =>
          app.call({ path: "/moved/302", init: { redirect }, form, plain: [] });
        for (const form of forms) {
          expect(yield* call(form, "manual"), form).toEqual({ status: 302, text: "moved" });
          expect(app.contacted, form).toEqual([]);
        }
        for (const redirect of ["manual", "follow"] as const) {
          const path = "/network/refuses-redirect/302";
          const whole = yield* app.call({ path, init: { redirect }, form: "whole", plain: [] });
          const { headers, ...given } = JSON.parse(whole.text ?? "");
          for (const transport of ["connection", "keep-alive", "transfer-encoding"])
            delete headers[transport];
          expect({ headers, ...given }, redirect).toEqual(app.networkAnswers.at(-1));
          expect(given.status).toBe(421);
        }
        expect(app.contacted).toEqual([]);
        for (const form of forms)
          expect(yield* call(form, "follow"), form).toEqual({ status: 200, text: "second" });
        expect(app.contacted).toHaveLength(forms.length);
        expect(yield* call("identity", "manual")).toEqual({ status: 302, text: "true" });
      }).pipe(Effect.scoped),
    { runs: 1 },
  ),
});
