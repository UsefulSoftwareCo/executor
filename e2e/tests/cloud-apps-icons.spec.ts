import { expect, layer } from "@effect/vitest";
import { Effect, Schedule, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { randomUUID } from "node:crypto";
import { body } from "../support/api.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { Evidence } from "../support/evidence.ts";
import {
  builtSvg,
  hashOf,
  iconApp,
  iconManifest,
  iconPage,
  iconsAt,
  notAnImage,
  oversized,
  pixelBytes,
  serverPng,
  darkPng,
  lightPng,
} from "../support/icon-apps.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";
import { scenarios } from "../test-plan.ts";

const Facts = Schema.Struct({
  address: Schema.Struct({ url: Schema.String, status: Schema.String }),
});

layer(HostedLive, { excludeTestServices: true })("Cloud app icons", (it) => {
  it.effect(
    scenarios.cloudAppsHostIcons.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, prefix, actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
          const target = yield* Target;
          const evidence = yield* Evidence;
          const app = yield* deploy(actors.owner, `Icons ${randomUUID().slice(0, 8)}`, [
            iconManifest,
            iconApp("https://icons.invalid"),
            ...iconPage,
          ]);
          yield* setAudience(app.id, { kind: "everyone" });
          const http = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer));
          const get = (url: string) =>
            http
              .execute(
                HttpClientRequest.get(url).pipe(HttpClientRequest.setHeader("accept", "image/*")),
              )
              .pipe(
                Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
                Effect.flatMap((response) =>
                  Effect.map(response.arrayBuffer, (bytes) => ({
                    status: response.status,
                    headers: response.headers,
                    bytes: Buffer.from(bytes),
                  })),
                ),
                Effect.orDie,
              );
          const origin = new URL(target.metadata.origin).origin;
          const served = yield* get(`${origin}${iconsAt}/${hashOf(pixelBytes)}`);
          yield* evidence.json("served.json", { status: served.status, headers: served.headers });
          expect(served.status, "a tool's icon is served from Executor's origin").toBe(200);
          expect(served.bytes.equals(pixelBytes)).toBe(true);
          expect(served.headers).toMatchObject({
            "content-type": "image/png",
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
            "cache-control": "public, max-age=31536000, immutable",
          });
          for (const left of [oversized, notAnImage])
            expect((yield* get(`${origin}${iconsAt}/${hashOf(left)}`)).status).toBe(404);
          const listed = yield* api.request(
            actors.owner,
            "GET",
            `${prefix}/apps?ids=${encodeURIComponent(JSON.stringify([app.id]))}`,
          );
          yield* evidence.json("app-list.json", { status: listed.status, body: listed.body });
          expect(listed.status, JSON.stringify(listed.body)).toBe(200);
          const sources = [
            ...JSON.stringify(listed.body).matchAll(/"src":"(https:\/\/[^"]+)"/gu),
          ].map((match) => match[1] ?? "");
          expect(
            sources.map((source) => new URL(source).pathname),
            "the dashboard's icon field holds the stored icons' addresses, the built icon.svg first",
          ).toEqual([
            `${iconsAt}/${hashOf(builtSvg)}`,
            `${iconsAt}/${hashOf(serverPng)}`,
            `${iconsAt}/${hashOf(lightPng)}`,
            `${iconsAt}/${hashOf(darkPng)}`,
          ]);
          const themes = [
            ...JSON.stringify(listed.body).matchAll(
              /\{"src":"https:\/\/[^"]+"(?:,"theme":"(light|dark)")?\}/gu,
            ),
          ].map((match) => match[1] ?? null);
          expect(
            themes,
            "the MCP server's themed icons keep their theme in the dashboard's icon field",
          ).toEqual([null, null, "light", "dark"]);
          for (const [png, at] of [
            [lightPng, 2],
            [darkPng, 3],
          ] as const)
            expect(
              (yield* get(sources[at] ?? "")).bytes.equals(png),
              "a listed themed icon serves its bytes",
            ).toBe(true);
          expect(
            sources.every((source) => new URL(source).protocol === "https:"),
            "on Cloud they are https: addresses",
          ).toBe(true);
          const address = yield* Effect.gen(function* () {
            const found = yield* body(
              Facts,
              yield* api.request(actors.owner, "GET", `${prefix}/apps/${app.id}/host`),
            );
            if (found.address.status !== "ready")
              return yield* Effect.fail(new Error(`The app's address is ${found.address.status}`));
            return found.address.url;
          }).pipe(Effect.retry({ schedule: Schedule.spaced("5 seconds"), times: 120 }));
          expect(
            sources.map((source) => new URL(source).origin),
            "the icon addresses are on Executor's origin, never on the app's own address",
          ).not.toContain(new URL(address).origin);
          const fromBuilt = yield* get(sources[0] ?? "");
          expect(fromBuilt.bytes.equals(builtSvg), "the listed built icon serves its bytes").toBe(
            true,
          );
          const fromServer = yield* get(sources[1] ?? "");
          expect(
            fromServer.bytes.equals(serverPng),
            "the listed server icon serves its bytes",
          ).toBe(true);
          const onApp = yield* get(new URL(`${iconsAt}/${hashOf(pixelBytes)}`, address).href);
          yield* evidence.json("on-app-address.json", {
            status: onApp.status,
            bytes: onApp.bytes.length,
          });
          expect(
            onApp.bytes.equals(pixelBytes),
            "the app's own address never answers with a stored icon",
          ).toBe(false);
        }).pipe(Effect.scoped, Effect.provide(McpClient.layer)),
      ),
    600_000,
  );
});
