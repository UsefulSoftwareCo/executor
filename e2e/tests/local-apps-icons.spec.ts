import { expect, layer } from "@effect/vitest";
import { Effect, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Api, body } from "../support/api.ts";
import { TestLive, withCase } from "../support/case.ts";
import { Browser } from "../support/browser.ts";
import { Evidence } from "../support/evidence.ts";
import { Target } from "../support/platform.ts";
import { scenarios } from "../test-plan.ts";
import {
  atAppAddress,
  iconsAt,
  builtSvg,
  iconPage,
  fetchedPng,
  hashOf,
  iconApp,
  iconManifest,
  iconServer,
  movedPng,
  notAnImage,
  oversized,
  pixelBytes,
  serverPng,
  darkPng,
  lightPng,
  handlerSvg,
  scriptSvg,
  serverScriptSvg,
} from "../support/icon-apps.ts";

const Deployed = Schema.Struct({
  app: Schema.Struct({ id: Schema.String, slug: Schema.String }),
});

layer(TestLive, { excludeTestServices: true })("Local app icons", (it) => {
  it.effect(scenarios.localAppsHostIcons.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const api = yield* Api,
          target = yield* Target,
          evidence = yield* Evidence;
        const icons = yield* iconServer;
        const session = yield* api.session();
        const headers = { authorization: `Bearer ${Redacted.value(target.apiKey)}` };
        const created = yield* session.send(
          "POST",
          "/v1/apps/deploy",
          {
            owner: "local",
            name: "Icons",
            files: [iconManifest, iconApp(`http://127.0.0.1:${icons.port}`), ...iconPage],
          },
          headers,
        );
        expect(created.status, JSON.stringify(created.body)).toBe(200);
        const { app } = yield* body(Deployed, created);
        yield* Effect.addFinalizer(() =>
          session.send("DELETE", `/v1/apps/${app.id}`, undefined, headers).pipe(Effect.orDie),
        );
        const http = yield* HttpClient.HttpClient;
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
        yield* evidence.json("served.json", {
          status: served.status,
          headers: served.headers,
          bytes: served.bytes.length,
        });
        expect(served.status).toBe(200);
        expect(served.bytes.equals(pixelBytes)).toBe(true);
        expect(served.headers).toMatchObject({
          "content-type": "image/png",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          "cache-control": "public, max-age=31536000, immutable",
        });
        expect(
          (yield* fetched(`${iconsAt}/${hashOf(oversized)}`)).status,
          "an oversized icon is left out",
        ).toBe(404);
        expect(
          (yield* fetched(`${iconsAt}/${hashOf(notAnImage)}`)).status,
          "bytes that are not an image are left out",
        ).toBe(404);
        const fromUrl = yield* fetched(`${iconsAt}/${hashOf(fetchedPng)}`);
        expect(fromUrl.status, "an icon fetched from its URL is kept").toBe(200);
        expect(fromUrl.bytes.equals(fetchedPng)).toBe(true);
        expect(
          (yield* fetched(`${iconsAt}/${hashOf(movedPng)}`)).status,
          "an icon behind a redirect to another host is left out",
        ).toBe(404);
        for (const refused of [
          yield* fetched(`${iconsAt}/${"0".repeat(64)}`),
          yield* fetched(`${iconsAt}/not-a-hash`),
        ]) {
          expect(refused.status).toBe(404);
          expect(
            refused.headers,
            "a refused icon answer is sandboxed like a served one",
          ).toMatchObject({
            "x-content-type-options": "nosniff",
            "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          });
        }
        const entry = yield* session.send(
          "GET",
          `/v1/apps?owner=local&ids=${encodeURIComponent(JSON.stringify([app.id]))}`,
          undefined,
          headers,
        );
        yield* evidence.json("app.json", { status: entry.status, body: entry.body });
        expect(entry.status, JSON.stringify(entry.body)).toBe(200);
        expect(
          JSON.stringify(entry.body),
          "on local's http: origin the dashboard's icon field carries the stored server icon inline, as today's icon rule takes",
        ).toContain(
          JSON.stringify([
            { src: `data:image/svg+xml;base64,${builtSvg.toString("base64")}` },
            { src: `data:image/png;base64,${serverPng.toString("base64")}` },
            { src: `data:image/png;base64,${lightPng.toString("base64")}`, theme: "light" },
            { src: `data:image/png;base64,${darkPng.toString("base64")}`, theme: "dark" },
          ]),
        );
        expect(JSON.stringify(entry.body)).not.toContain(iconsAt);
        const ownIcon = yield* fetched(`${iconsAt}/${hashOf(serverPng)}`);
        expect(
          ownIcon.bytes.equals(serverPng),
          "the MCP server's own icon is kept and served",
        ).toBe(true);
        const onApp = yield* atAppAddress(
          target.metadata.origin,
          app.id,
          `${iconsAt}/${hashOf(pixelBytes)}`,
        );
        expect(
          onApp.body.equals(pixelBytes),
          "an app's address never answers with a stored icon",
        ).toBe(false);
        for (const [svg, what] of [
          [scriptSvg, "a tool's SVG icon with a <script> element"],
          [handlerSvg, "a tool's SVG icon with an onload attribute"],
          [serverScriptSvg, "the MCP server's SVG icon with a <script> element"],
        ] as const)
          expect((yield* fetched(`${iconsAt}/${hashOf(svg)}`)).status, `${what} is left out`).toBe(
            404,
          );
        const svgAnswer = yield* fetched(`${iconsAt}/${hashOf(builtSvg)}`);
        yield* evidence.json("svg-served.json", {
          status: svgAnswer.status,
          headers: svgAnswer.headers,
        });
        expect(svgAnswer.status).toBe(200);
        expect(
          svgAnswer.headers,
          "an SVG icon opened as a document runs nothing and reaches nothing on Executor's origin",
        ).toMatchObject({
          "content-type": "image/svg+xml",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        });
        const browser = yield* Browser;
        yield* browser.use("open Executor's own page", (page) => page.goto("/"));
        const shown = yield* browser.use(
          "show the stored SVG icon in an img on Executor's own page",
          (page) =>
            page.evaluate(
              (src) =>
                new Promise<{ readonly loaded: boolean; readonly width: number }>((resolve) => {
                  const image = document.createElement("img");
                  image.onload = () => resolve({ loaded: true, width: image.naturalWidth });
                  image.onerror = () => resolve({ loaded: false, width: 0 });
                  image.src = src;
                  document.body.append(image);
                }),
              `${iconsAt}/${hashOf(builtSvg)}`,
            ),
        );
        yield* evidence.json("svg-in-img.json", shown);
        expect(shown, "the dashboard's page still shows the SVG icon in an <img>").toMatchObject({
          loaded: true,
        });
        for (const [png, theme] of [
          [lightPng, "light"],
          [darkPng, "dark"],
        ] as const) {
          const served = yield* fetched(`${iconsAt}/${hashOf(png)}`);
          expect(served.status, `the MCP server's ${theme} icon is kept`).toBe(200);
          expect(served.bytes.equals(png), `the MCP server's ${theme} icon serves its bytes`).toBe(
            true,
          );
        }
        const pairing = yield* session.send("POST", "/auth/pair", undefined, headers);
        expect(pairing.status).toBe(200);
        const { url } = yield* body(Schema.Struct({ url: Schema.String }), pairing);
        yield* browser.use("Pair the local browser", (page) => page.goto(url));
        yield* browser.use("Pairing completes", (page) =>
          page.getByRole("heading", { name: /^Apps/ }).waitFor({ state: "visible" }),
        );
        const lightSrc = `data:image/png;base64,${lightPng.toString("base64")}`;
        const darkSrc = `data:image/png;base64,${darkPng.toString("base64")}`;
        const cardShows = (step: string, expected: string) =>
          browser.use(step, (page) => {
            const image = page
              .getByRole("link", { name: "Open Icons", exact: true })
              .locator('img[data-icon="app"]');
            const current = () =>
              image.evaluate((element) =>
                element instanceof HTMLImageElement && element.complete ? element.currentSrc : "",
              );
            return image
              .waitFor({ state: "visible" })
              .then(() => image.elementHandle())
              .then((handle) =>
                page.waitForFunction(
                  ([element, want]) =>
                    element instanceof HTMLImageElement &&
                    element.complete &&
                    element.currentSrc === want,
                  [handle, expected] as const,
                  { timeout: 10_000 },
                ),
              )
              .then(current, current);
          });
        yield* browser.use("Open the apps list in the light theme", (page) =>
          page.emulateMedia({ colorScheme: "light" }).then(() => page.goto("/apps")),
        );
        expect(
          yield* cardShows("The app card shows its light icon", lightSrc),
          "in the light theme the dashboard shows the MCP server's light icon",
        ).toBe(lightSrc);
        yield* browser.checkpoint("App card with its light icon");
        yield* browser.use("Use the dark theme", (page) =>
          page.emulateMedia({ colorScheme: "dark" }),
        );
        expect(
          yield* cardShows("The app card shows its dark icon", darkSrc),
          "in the dark theme the dashboard shows the MCP server's dark icon",
        ).toBe(darkSrc);
        yield* browser.checkpoint("App card with its dark icon");
      }),
    ),
  );
});
