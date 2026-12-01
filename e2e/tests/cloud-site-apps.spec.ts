import { expect, layer } from "@effect/vitest";
import { Effect, Ref, Schema } from "effect";
import { randomUUID } from "node:crypto";
import { Actors } from "../support/actors.ts";
import { Api, body } from "../support/api.ts";
import { Workspace } from "../support/app-authoring.ts";
import { withApps } from "../support/apps-release.ts";
import { Browser } from "../support/browser.ts";
import { HostedLive, TestLive, withCase, withHostedCase } from "../support/case.ts";
import { App } from "../support/contracts.ts";
import { Target, driver } from "../support/platform.ts";
import { rawRequest, targetHosts } from "../support/role-hosts.ts";
import { scenarios } from "../test-plan.ts";

layer(TestLive, { excludeTestServices: true })("Cloud site Apps directory", (it) => {
  it.effect(scenarios.cloudSiteAppsDirectory.title, (context) =>
    withCase(
      context,
      Effect.gen(function* () {
        const hosts = targetHosts(yield* Target);
        const browser = yield* Browser;

        const origin = { origin: hosts.edge };
        for (const path of ["/api/registry/apps", "/api/registry/apps?name=%40example%2Fmissing"]) {
          const read = yield* rawRequest(`${hosts.api}${path}`, { headers: origin });
          expect(read.allowOrigin, path).toBe("*");
        }
        expect((yield* rawRequest(`${hosts.api}/api/registry/apps`)).status).toBe(200);
        const preflight = yield* rawRequest(`${hosts.api}/api/registry/apps`, {
          method: "OPTIONS",
          headers: {
            ...origin,
            "access-control-request-method": "GET",
            "access-control-request-headers": "traceparent",
          },
        });
        expect(preflight.status).toBe(204);
        expect(preflight.allowOrigin).toBe("*");
        expect(preflight.allowMethods).toBe("GET");
        expect(
          (yield* rawRequest(`${hosts.api}/api/context`, { headers: origin })).allowOrigin,
        ).toBeNull();

        const listing = yield* browser.use("Open the Apps directory on the edge", (page) =>
          Promise.all([
            page.waitForResponse(
              (response) =>
                response.url().startsWith(`${hosts.api}/api/registry/apps`) &&
                response.request().method() === "GET",
            ),
            page.goto(`${hosts.edge}/apps`),
          ]).then(([response]) => response.status()),
        );
        expect(listing).toBe(200);
        yield* browser.use("The directory has loaded", (page) =>
          page
            .getByRole("searchbox", { name: "Search apps" })
            .and(page.locator(":enabled"))
            .waitFor(),
        );
        expect(
          yield* browser.use("No load failure is shown", (page) => page.getByRole("alert").count()),
        ).toBe(0);
        yield* browser.checkpoint("Apps directory loaded on the edge");
      }),
    ),
  );
});

layer(HostedLive, { excludeTestServices: true })("Cloud site Apps publication", (it) => {
  it.effect(scenarios.cloudSiteAppPublication.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const hosts = targetHosts(yield* Target);
        const api = yield* Api,
          actors = yield* Actors,
          browser = yield* Browser;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const slug = `site-apps-${randomUUID().slice(0, 8)}`;
        const name = `@${actors.organization.slug}.executor.community/${slug}`;
        const marker = `Listed from the API host ${randomUUID()}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Site apps ${slug}`,
          files: [
            {
              path: "index.ts",
              content: `import { defineApp } from "apps";\n// ${marker}\nexport default defineApp({}, {});\n`,
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name,
                description: "A site directory example",
                dependencies: withApps(),
              }),
            },
          ],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(App, deployed);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)
            .pipe(Effect.asVoid, Effect.orDie),
        );
        const working = yield* api.request(
          actors.owner,
          "GET",
          `${prefix}/apps/${app.id}/workspace`,
        );
        expect(working.status, JSON.stringify(working.body)).toBe(200);
        const { revision } = yield* body(Workspace, working);
        const published = yield* api.request(
          actors.owner,
          "POST",
          `${prefix}/apps/${app.id}/publication`,
          { commit: revision.commit },
        );
        expect(published.status, JSON.stringify(published.body)).toBe(200);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.owner, "POST", `${prefix}/app-publications/unpublish`, {
              package: name,
            })
            .pipe(Effect.asVoid, Effect.orDie),
        );
        const source = yield* rawRequest(
          `${hosts.api}/api/registry/source?name=${encodeURIComponent(name)}&commit=${revision.commit}`,
          { headers: { origin: hosts.edge } },
        );
        expect(source.status).toBe(200);
        expect(source.allowOrigin).toBe("*");

        yield* browser.use("Open the Apps directory on the edge", (page) =>
          page.goto(`${hosts.edge}/apps`),
        );
        yield* browser.use("Search the directory", (page) =>
          page.getByRole("searchbox", { name: "Search apps" }).fill(slug),
        );
        yield* browser.use("The publication is listed", (page) =>
          page
            .getByRole("link", { name: new RegExp(`^${slug} by ${actors.organization.slug}\\b`) })
            .waitFor(),
        );
        yield* browser.checkpoint("Apps directory lists the publication");

        yield* browser.use("Open the publication", (page) =>
          page
            .getByRole("heading", { name: `${slug} by ${actors.organization.slug}`, exact: true })
            .click(),
        );
        yield* browser.use("The publication page opens", (page) =>
          page.waitForURL(
            `${hosts.edge}/apps/${actors.organization.slug}.executor.community/${slug}`,
          ),
        );
        yield* browser.use("The published index.ts is shown", (page) =>
          page
            .getByRole("region", { name: "Published source" })
            .locator("pre")
            .filter({ hasText: marker })
            .waitFor(),
        );
        yield* browser.use("Show the published package.json", (page) =>
          page
            .getByRole("navigation", { name: "Source files" })
            .getByRole("button", { name: "package.json", exact: true })
            .click(),
        );
        yield* browser.use("The published package.json is shown", (page) =>
          page
            .getByRole("region", { name: "Published source" })
            .locator("pre")
            .filter({ hasText: "A site directory example" })
            .waitFor(),
        );
        expect(
          yield* browser.use("No load failure is shown", (page) => page.getByRole("alert").count()),
        ).toBe(0);
        yield* browser.checkpoint("Publication page shows its source");
      }),
    ),
  );
});

const Listing = Schema.Array(
  Schema.Struct({
    name: Schema.String,
    commit: Schema.String,
    title: Schema.optional(Schema.String),
  }),
);
const ListingIcon = Schema.Struct({ src: Schema.String });

const htmlEntities: Record<string, string> = {
  "&amp;": "&",
  "&quot;": '"',
  "&#34;": '"',
  "&#39;": "'",
  "&lt;": "<",
  "&gt;": ">",
};
const htmlText = (encoded: string) =>
  encoded.replaceAll(/&(?:amp|quot|lt|gt|#34|#39);/gu, (entity) => htmlEntities[entity] ?? entity);

const pageHead = (html: string) => {
  const head = new Map<string, string>();
  for (const [, key, value] of html.matchAll(
    /<meta (?:property|name)="([^"]+)" content="([^"]*)"/gu,
  ))
    if (key !== undefined && value !== undefined) head.set(key, htmlText(value));
  const canonical = /<link rel="canonical" href="([^"]*)"/u.exec(html)?.[1];
  if (canonical !== undefined) head.set("canonical", htmlText(canonical));
  const title = /<title>([^<]*)<\/title>/u.exec(html)?.[1];
  if (title !== undefined) head.set("title", htmlText(title));
  return head;
};

const pngChunks = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks: Array<{ type: string; data: Uint8Array }> = [];
  for (let offset = 8; offset + 8 <= bytes.length;) {
    const length = view.getUint32(offset);
    const type = new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8));
    chunks.push({ type, data: bytes.subarray(offset + 8, offset + 8 + length) });
    offset += 12 + length;
  }
  const header = chunks.find((chunk) => chunk.type === "IHDR")?.data ?? new Uint8Array(13);
  const headerView = new DataView(header.buffer, header.byteOffset, header.byteLength);
  return {
    width: headerView.getUint32(0),
    height: headerView.getUint32(4),
    channels: header[9] === 6 ? 4 : 3,
    compressed: chunks.filter((chunk) => chunk.type === "IDAT").map((chunk) => chunk.data),
  };
};

const paeth = (left: number, up: number, corner: number) => {
  const estimate = left + up - corner;
  const toLeft = Math.abs(estimate - left),
    toUp = Math.abs(estimate - up),
    toCorner = Math.abs(estimate - corner);
  return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
};

const pngRows = (
  image: ReturnType<typeof pngChunks>,
  filtered: Uint8Array,
): ReadonlyArray<Uint8Array> => {
  const stride = image.width * image.channels;
  const rows: Array<Uint8Array> = [];
  for (let y = 0; y < image.height; y++) {
    const start = y * (stride + 1);
    const filter = filtered[start] ?? 0;
    const row = Uint8Array.from(filtered.subarray(start + 1, start + 1 + stride));
    const above = rows[y - 1] ?? new Uint8Array(stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= image.channels ? (row[x - image.channels] ?? 0) : 0;
      const up = above[x] ?? 0;
      const corner = x >= image.channels ? (above[x - image.channels] ?? 0) : 0;
      const predicted = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter] ?? 0;
      row[x] = ((row[x] ?? 0) + predicted) & 0xff;
    }
    rows.push(row);
  }
  return rows;
};

const inflated = (parts: ReadonlyArray<Uint8Array>) =>
  driver("inflate card", () =>
    new Response(
      new Blob(parts.map((part) => Uint8Array.from(part)))
        .stream()
        .pipeThrough(new DecompressionStream("deflate")),
    ).arrayBuffer(),
  ).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

layer(HostedLive, { excludeTestServices: true })("Cloud site Apps cards", (it) => {
  it.effect(scenarios.cloudSiteAppCard.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const hosts = targetHosts(yield* Target);
        const api = yield* Api,
          actors = yield* Actors;
        const prefix = `/api/organizations/${actors.organization.id}`;
        const slug = `site-card-${randomUUID().slice(0, 8)}`;
        const scope = `${actors.organization.slug}.executor.community`;
        const name = `@${scope}/${slug}`;
        const title = `Card & "Co" <${slug.slice(-8)}>`;
        const description = `Shows how a shared link to <b>"${title}"</b> & co looks`;
        const icon = `data:image/svg+xml;base64,${Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="16" height="16" rx="3" fill="#1d4ed8"/></svg>',
        ).toString("base64")}`;
        const deployed = yield* api.request(actors.owner, "POST", `${prefix}/apps/deploy`, {
          name: `Site card ${slug}`,
          files: [
            {
              path: "index.ts",
              content: `import { defineApp } from "apps";\nexport default defineApp({ icons: [{ src: ${JSON.stringify(icon)}, theme: "light" }] }, {});\n`,
            },
            {
              path: "package.json",
              content: JSON.stringify({
                name,
                description,
                dependencies: withApps(),
                executor: { title },
              }),
            },
          ],
        });
        expect(deployed.status, JSON.stringify(deployed.body)).toBe(200);
        const app = yield* body(App, deployed);
        yield* Effect.addFinalizer(() =>
          api
            .request(actors.owner, "DELETE", `${prefix}/apps/${app.id}`)
            .pipe(Effect.asVoid, Effect.orDie),
        );
        const working = yield* api.request(
          actors.owner,
          "GET",
          `${prefix}/apps/${app.id}/workspace`,
        );
        expect(working.status, JSON.stringify(working.body)).toBe(200);
        const { revision } = yield* body(Workspace, working);
        const built = yield* api.request(actors.owner, "POST", `${prefix}/apps/${app.id}/deploy`, {
          commit: revision.commit,
        });
        expect(built.status, JSON.stringify(built.body)).toBe(200);
        const published = yield* api.request(
          actors.owner,
          "POST",
          `${prefix}/apps/${app.id}/publication`,
          { commit: revision.commit },
        );
        expect(published.status, JSON.stringify(published.body)).toBe(200);
        const unpublish = api
          .request(actors.owner, "POST", `${prefix}/app-publications/unpublish`, {
            package: name,
          })
          .pipe(Effect.orDie);
        const listed = yield* Ref.make(true);
        yield* Effect.addFinalizer(() =>
          Ref.get(listed).pipe(
            Effect.flatMap((still) => (still ? unpublish.pipe(Effect.asVoid) : Effect.void)),
          ),
        );

        const revisionHeader = { "executor-wire-revision": "1" };
        const listing = yield* rawRequest(
          `${hosts.api}/api/registry/apps?name=${encodeURIComponent(name)}`,
          { headers: revisionHeader },
        );
        expect(listing.status, listing.text).toBe(200);
        expect(
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Listing))(listing.text),
        ).toEqual(
          [{ name, commit: revision.commit, title }].map((listing) =>
            expect.objectContaining(listing),
          ),
        );
        const iconUrl = `${hosts.api}/api/registry/icon?name=${encodeURIComponent(name)}&commit=${revision.commit}`;
        const kept = yield* rawRequest(iconUrl, {
          headers: { ...revisionHeader, origin: hosts.edge },
        });
        expect(kept.status, kept.text).toBe(200);
        expect(kept.allowOrigin).toBe("*");
        expect(
          yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ListingIcon))(kept.text),
        ).toEqual({
          src: icon,
        });

        const pageUrl = `${hosts.edge}/apps/${scope}/${slug}`;
        const page = yield* rawRequest(pageUrl);
        expect(page.status).toBe(200);
        const head = pageHead(page.text);
        const heading = `${title} by ${actors.organization.slug} — Executor`;
        const card = `${pageUrl}/og.png?v=${revision.commit}`;
        expect(Object.fromEntries(head)).toEqual(
          expect.objectContaining({
            title: heading,
            canonical: pageUrl,
            "og:url": pageUrl,
            "og:title": heading,
            description,
            "og:description": description,
            "og:image": card,
            "twitter:title": heading,
            "twitter:image": card,
          }),
        );

        const image = yield* driver(`GET ${card}`, (signal) => fetch(card, { signal }));
        expect(image.status).toBe(200);
        expect(image.headers.get("content-type")).toBe("image/png");
        expect(image.headers.get("cache-control")).toBe("public, max-age=86400");
        const png = pngChunks(
          new Uint8Array(yield* driver(`read ${card}`, () => image.arrayBuffer())),
        );
        expect({ width: png.width, height: png.height }).toEqual({ width: 2400, height: 1260 });
        const rows = pngRows(png, yield* inflated(png.compressed));
        const iconColumn = 312 * png.channels;
        const iconRows = rows.filter((row) =>
          [29, 78, 216].every(
            (channel, index) => Math.abs((row[iconColumn + index] ?? 0) - channel) <= 2,
          ),
        );
        expect(iconRows.length).toBeGreaterThan(200);

        const missing = yield* rawRequest(`${hosts.edge}/apps/${scope}/${slug}-missing/og.png`);
        expect(missing.status).toBe(404);

        expect((yield* unpublish).status).toBe(200);
        yield* Ref.set(listed, false);
        expect((yield* rawRequest(card)).status).toBe(404);
        const unlisted = yield* rawRequest(iconUrl, { headers: revisionHeader });
        expect(unlisted.status, unlisted.text).toBe(400);
        expect(unlisted.text).toContain("not-found");
      }),
    ),
  );
});
