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

const source = `import { Access, Session } from "apps";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/plant"] });
export const app = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    "/whoami",
    Effect.map(Session.current, (session) => HttpServerResponse.text(session.user.id)).pipe(
      Effect.catchTag("NoSession", () => Effect.succeed(HttpServerResponse.text("nobody"))),
    ),
  ),
  HttpRouter.add(
    "GET",
    "/plant",
    Effect.gen(function* () {
      const url = new URL((yield* HttpServerRequest.HttpServerRequest).url, "http://app");
      return HttpServerResponse.text("planted").pipe(
        HttpServerResponse.setHeader(
          "set-cookie",
          \`\${url.searchParams.get("name")}=\${url.searchParams.get("value")}; Path=/; HttpOnly; SameSite=Lax\`,
        ),
      );
    }),
  ),
);
`;

layer(HostedLive, { excludeTestServices: true })("Self-host app session cookie", (it) => {
  it.effect(scenarios.selfHostAppsSessionCookieHeld.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser,
          evidence = yield* Evidence;
        const manifest = (yield* readAppDirectory("packages/apps-next/example")).find(
          (file) => file.path === "package.json",
        );
        if (manifest === undefined)
          return yield* Effect.die(new Error("The example has no package.json"));
        const app = yield* deploy(actors.owner, `Session cookie ${randomUUID().slice(0, 8)}`, [
          {
            ...manifest,
            content: JSON.stringify({
              ...(JSON.parse(manifest.content) as Record<string, unknown>),
              devDependencies: undefined,
            }),
          },
          { path: "index.ts", content: source },
          { path: "ui/dist/index.html", content: "<!doctype html><title>Session cookie</title>\n" },
        ]);
        yield* setAudience(app.id, { kind: "everyone" });
        const port = new URL(target.metadata.origin).port;
        const appUrl = `http://${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const whoami = browser.use("Ask the app who is signed in", (page) =>
          page.goto(`${appUrl}/whoami`).then(() => page.locator("body").innerText()),
        );

        yield* browser.login(actors.owner);
        yield* openPrivateApp(`${appUrl}/whoami`);
        const ownerSeen = yield* whoami;
        const ownerCookie = (yield* browser.use("Read the owner's app session", (page) =>
          page.context().cookies(appUrl),
        )).find(
          (cookie) =>
            cookie.name.startsWith("executor_app") || cookie.name.startsWith("__Host-executor_app"),
        );
        if (ownerCookie === undefined)
          return yield* Effect.die(new Error("Signing in set no app session cookie"));

        yield* browser.login(actors.member);
        yield* openPrivateApp(`${appUrl}/whoami`);
        const memberSeen = yield* whoami;
        yield* browser.use("An app answer names the owner's session in its own cookie", (page) =>
          page.goto(
            `${appUrl}/plant?name=${encodeURIComponent(ownerCookie.name)}&value=${encodeURIComponent(ownerCookie.value)}`,
          ),
        );
        const afterPlant = yield* whoami;
        yield* evidence.json("sessions.json", { ownerSeen, memberSeen, afterPlant });
        expect(ownerSeen).not.toBe(memberSeen);
        expect(
          afterPlant,
          "an app's answer cannot replace the host's app session, so the member is still the member",
        ).toBe(memberSeen);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
