import { expect, it } from "@effect/vitest";
import { McpServer } from "apps";
import { OpenApi } from "apps/openapi";
import * as Testing from "apps/testing";
import { Effect, Layer } from "effect";
import { McpProtocol } from "effect/ai";

const origin = "https://api.pets.example";
const document = {
  openapi: "3.1.0",
  info: { title: "Pets", version: "1.0.0" },
  servers: [{ url: origin }],
  paths: {
    "/pets": {
      get: { operationId: "listPets", responses: { "200": { description: "Pets" } } },
      post: { operationId: "createPet", responses: { "201": { description: "Created" } } },
    },
  },
};

export const approval: OpenApi.Options["approval"] = ({ tool }) =>
  tool === "createPet" ? "ask" : undefined;

const app = OpenApi.tools({
  prefix: "pets",
  description: "The pet shop.",
  source: { document },
  allowedOrigin: origin,
  approval,
}).pipe(
  Layer.provide(
    McpServer.layerHttpRequestScoped({
      name: "pets",
      version: "1.0.0",
      path: "/mcp",
      protocols: [McpProtocol.v2026_07_28],
    }),
  ),
);

// #region approval-test
it.effect("says what Executor is told before each call, and calls nothing", () =>
  Effect.gen(function* () {
    const pets = yield* Testing.make(app);
    yield* pets.listTools({ as: "u1" });
    expect(yield* pets.approval("pets.createPet", {}, { as: "u1" })).toBe("ask");
    expect(yield* pets.approval("pets.listPets", {}, { as: "u1" })).toBeNull();
  }).pipe(Effect.scoped),
);
// #endregion approval-test
