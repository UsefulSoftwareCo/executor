import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  builtSvg,
  iconsAt,
  hashOf,
  iconPage,
  iconApp,
  iconManifest,
  iconServer,
  movedPng,
  notAnImage,
  oversized,
  pixelBytes,
  fetchedPng,
  serverPng,
  darkPng,
  lightPng,
} from "../support/icon-apps.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

layer(HostedLive, { excludeTestServices: true })("Self-host app icons", (it) => {
  it.effect(
    scenarios.selfHostAppsHostIcons.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { actors, deploy } = yield* selfHostAppsHostSetup;
          const target = yield* Target;
          const evidence = yield* Evidence;
          const icons = yield* iconServer;
          yield* deploy(actors.owner, `Icons ${randomUUID().slice(0, 8)}`, [
            iconManifest,
            iconApp(`http://127.0.0.1:${icons.port}`),
            ...iconPage,
          ]);
          const http = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
          const fetched = (path: string) =>
            http.execute(HttpClientRequest.get(new URL(path, target.metadata.origin).href)).pipe(
              Effect.flatMap((response) =>
                Effect.map(response.arrayBuffer, (bytes) => ({
                  status: response.status,
                  headers: response.headers,
                  bytes: Buffer.from(bytes),
                })),
              ),
              Effect.orDie,
            );
          const served = yield* fetched(`${iconsAt}/${hashOf(pixelBytes)}`);
          yield* evidence.json("served.json", { status: served.status, headers: served.headers });
          expect(served.status).toBe(200);
          expect(served.bytes.equals(pixelBytes)).toBe(true);
          expect(served.headers).toMatchObject({
            "content-type": "image/png",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "cache-control": "public, max-age=31536000, immutable",
          });
          expect(
            (yield* fetched(`${iconsAt}/${hashOf(fetchedPng)}`)).bytes.equals(fetchedPng),
          ).toBe(true);
          expect((yield* fetched(`${iconsAt}/${hashOf(serverPng)}`)).bytes.equals(serverPng)).toBe(
            true,
          );
          const built = yield* fetched(`${iconsAt}/${hashOf(builtSvg)}`);
          expect(built.status, "the page's built icon.svg is kept").toBe(200);
          expect(built.headers["content-type"]).toBe("image/svg+xml");
          for (const png of [lightPng, darkPng]) {
            const themed = yield* fetched(`${iconsAt}/${hashOf(png)}`);
            expect(themed.status, "a themed MCP server icon is kept").toBe(200);
            expect(themed.bytes.equals(png)).toBe(true);
          }
          for (const left of [oversized, notAnImage, movedPng]) {
            const refused = yield* fetched(`${iconsAt}/${hashOf(left)}`);
            expect(refused.status).toBe(404);
            expect(
              refused.headers,
              "a refused icon answer is sandboxed like a served one",
            ).toMatchObject({
              "x-content-type-options": "nosniff",
              "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            });
          }
        }).pipe(Effect.scoped, Effect.provide(McpClient.layer)),
      ),
    300_000,
  );
});
