import { expect, layer } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect } from "effect";
import { otherOrigin, shopApi } from "../support/openapi-api.ts";
import { openApiApp, type OpenApiHttp } from "../support/openapi-app.ts";

const startedWith = (http: OpenApiHttp) =>
  Effect.gen(function* () {
    const elsewhere = yield* otherOrigin;
    const declared = yield* otherOrigin;
    const api = yield* shopApi(`${elsewhere.url}/stolen`, undefined, `${declared.url}/moved-here`);
    const app = yield* openApiApp(api.url, { "shop:ada": api.token }, http, api.token, [
      declared.url,
    ]);
    return { elsewhere, declared, api, app };
  });

const started = startedWith("member");

const textOf = (result: { readonly content?: unknown }) => JSON.stringify(result.content ?? []);

layer(NodeServices.layer, { excludeTestServices: true })("OpenApi.tools in an app", (it) => {
  it.effect("lists each operation as <prefix>.<operationId>, read-only by method", () =>
    Effect.gen(function* () {
      const { app } = yield* started;
      const ada = yield* app.as("ada");
      const tools = yield* ada.list;
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "shop.GetAway",
        "shop.GetCustomers",
        "shop.GetDeclared",
        "shop.GetDenied",
        "shop.GetMoved",
        "shop.PostRefunds",
      ]);
      const read = tools.find((tool) => tool.name === "shop.GetCustomers");
      expect(read?.annotations?.readOnlyHint).toBe(true);
      expect(read?.description).toBe("List customers");
      const write = tools.find((tool) => tool.name === "shop.PostRefunds");
      expect(write?.annotations?.readOnlyHint).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("a GET and a POST reach the API with the member's own token", () =>
    Effect.gen(function* () {
      const { api, app } = yield* started;
      const ada = yield* app.as("ada");
      const listed = yield* ada.call("shop.GetCustomers", { query: { limit: 2 } });
      expect(listed.isError ?? false).toBe(false);
      expect(listed.structuredContent).toEqual({
        data: [{ id: "cus_1", name: "Ada" }],
        query: "?limit=2",
      });
      const refunded = yield* ada.call("shop.PostRefunds", {
        body: { charge: "ch_1", amount: 300 },
      });
      expect(refunded.isError ?? false).toBe(false);
      expect(refunded.structuredContent).toEqual({ refunded: { charge: "ch_1", amount: 300 } });
      const received = yield* api.received;
      expect(received.map((entry) => `${entry.method} ${entry.url}`)).toEqual([
        "GET /v1/customers?limit=2",
        "POST /v1/refunds",
      ]);
      expect(
        received.every((entry) => entry.headers["authorization"] === `Bearer ${api.token}`),
      ).toBe(true);
      expect(received[1]?.headers["content-type"]).toContain("application/json");
    }).pipe(Effect.scoped),
  );

  it.effect.each(["member", "static"] as const)(
    "a redirect within the API is followed, and one to another origin is not (%s http)",
    (http) =>
      Effect.gen(function* () {
        const { elsewhere, api, app } = yield* startedWith(http);
        const ada = yield* app.as("ada");
        const moved = yield* ada.call("shop.GetMoved");
        expect(moved.isError ?? false).toBe(false);
        expect(moved.structuredContent).toMatchObject({ data: [{ id: "cus_1" }] });
        const away = yield* ada.call("shop.GetAway");
        expect(away.isError).toBe(true);
        expect(textOf(away)).toContain('The API under \\"shop\\" did not run shop.GetAway');
        expect(yield* elsewhere.received).toEqual([]);
        expect((yield* api.received).map((entry) => entry.url)).toEqual([
          "/v1/moved",
          "/v1/customers",
          "/v1/away",
        ]);
        if (http === "static")
          expect(yield* app.logged).toContain(`redirected to another origin, ${elsewhere.url}`);
        else {
          expect(away.structuredContent).toEqual({ kind: "unavailable" });
          expect(yield* app.logged).toContain(
            `${new URL(elsewhere.url).host} is not one of the hosts shop's provider declares, so account.http does not send its token there.`,
          );
        }
      }).pipe(Effect.scoped),
  );

  it.effect(
    "with an account's http, a redirect to another host its provider declares is followed, without the credential",
    () =>
      Effect.gen(function* () {
        const { declared, elsewhere, api, app } = yield* started;
        const ada = yield* app.as("ada");
        const moved = yield* ada.call("shop.GetDeclared");
        expect(moved.isError ?? false).toBe(false);
        expect(textOf(moved)).toContain("elsewhere");
        const arrived = yield* declared.received;
        expect(arrived.map((entry) => entry.url)).toEqual(["/moved-here"]);
        expect(arrived[0]?.headers["authorization"], "no credential on the other origin").toBe(
          undefined,
        );
        expect((yield* api.received).map((entry) => entry.url)).toEqual(["/v1/declared"]);
        expect(yield* elsewhere.received).toEqual([]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "a refused call names its kind, and a member without the account is told to link it",
    () =>
      Effect.gen(function* () {
        const { api, app } = yield* started;
        const ada = yield* app.as("ada");
        const denied = yield* ada.call("shop.GetDenied");
        expect(denied.isError).toBe(true);
        expect(denied.structuredContent).toMatchObject({ kind: "forbidden", status: 403 });
        const carl = yield* app.as("carl");
        const unlinked = yield* carl.call("shop.GetCustomers");
        expect(unlinked.isError).toBe(true);
        expect(unlinked.structuredContent).toMatchObject({ _tag: "NotLinked", account: "shop" });
        expect((yield* api.received).map((entry) => entry.url)).toEqual(["/v1/denied"]);
      }).pipe(Effect.scoped),
  );
});
