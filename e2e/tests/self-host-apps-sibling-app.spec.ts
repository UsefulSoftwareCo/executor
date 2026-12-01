import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { openPrivateApp } from "../support/app-pages.ts";
import { Browser } from "../support/browser.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { McpClient } from "../support/mcp-client.ts";
import { Target } from "../support/platform.ts";
import { selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const victimSource = `import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
let hits = 0;
export const app = Layer.mergeAll(
  HttpRouter.add("GET", "/hit", Effect.sync(() => { hits += 1; return HttpServerResponse.text("hit"); })),
  HttpRouter.add("GET", "/hits", Effect.sync(() => HttpServerResponse.text(String(hits)))),
);
`;

const siblingSource = `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/sibling.html"] });
export const app = HttpRouter.add("GET", "/ping", Effect.succeed(HttpServerResponse.text("pong")));
`;

layer(HostedLive, { excludeTestServices: true })("Self-host sibling apps", (it) => {
  it.effect(scenarios.selfHostAppsSiblingAppHeldOff.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser,
          evidence = yield* Evidence;
        const exampleManifest = (yield* readAppDirectory("packages/apps-next/example")).find(
          (file) => file.path === "package.json",
        );
        if (exampleManifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const manifest = {
          ...exampleManifest,
          content: JSON.stringify({
            ...(JSON.parse(exampleManifest.content) as Record<string, unknown>),
            devDependencies: undefined,
          }),
        };
        const port = new URL(target.metadata.origin).port;
        const urlOf = (app: { readonly slug: string }) =>
          `http://${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const suffix = randomUUID().slice(0, 8);
        const victim = yield* deploy(actors.owner, `Victim ${suffix}`, [
          manifest,
          { path: "index.ts", content: victimSource },
          {
            path: "ui/dist/index.html",
            content: "<!doctype html><title>Victim</title><p>victim page</p>\n",
          },
        ]);
        yield* setAudience(victim.id, { kind: "everyone" });
        const victimUrl = urlOf(victim);
        const sibling = yield* deploy(actors.owner, `Sibling ${suffix}`, [
          manifest,
          { path: "index.ts", content: siblingSource },
          { path: "ui/dist/index.html", content: "<!doctype html><title>Sibling</title>\n" },
          {
            path: "ui/dist/sibling.html",
            content: `<!doctype html><title>Sibling</title><iframe id="framed" src="${victimUrl}/"></iframe><img src="${victimUrl}/hit">\n`,
          },
        ]);
        const siblingUrl = urlOf(sibling);

        yield* browser.login(actors.member);
        yield* openPrivateApp(`${victimUrl}/`);
        const hits = browser.use("Read the victim's hit count", (page) =>
          page.goto(`${victimUrl}/hits`).then(() => page.locator("body").innerText()),
        );
        const before = yield* hits;
        const framed = yield* browser.use("The member opens the sibling app's page", (page) =>
          page
            .goto(`${siblingUrl}/sibling.html`)
            .then(() => page.waitForTimeout(3_000))
            .then(() => page.frame({ url: (url) => url.href.startsWith(victimUrl) }))
            .then((frame) =>
              frame === null
                ? "no frame"
                : frame
                    .locator("body")
                    .innerText({ timeout: 2_000 })
                    .catch(() => "unreadable"),
            ),
        );
        const after = yield* hits;
        yield* evidence.json("sibling.json", { before, after, framed });
        expect(framed, "another app's page cannot frame this app's page").not.toContain(
          "victim page",
        );
        expect(after, "another app's page cannot make this app run a member's request").toBe(
          before,
        );
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
