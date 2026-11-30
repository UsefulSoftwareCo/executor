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
import { appAddress, selfHostAppsHostSetup } from "../support/self-host-apps.ts";

const noteRoute =
  '  HttpRouter.add(\n    "POST",\n    "/forms/note",\n    Effect.gen(function* () {\n      const request = yield* HttpServerRequest.HttpServerRequest;\n      return HttpServerResponse.text("noted: " + (yield* request.text));\n    }).pipe(Effect.orDie),\n  ),\n';

const form = (action: string) =>
  `<!doctype html><title>Form</title><form method="post" action="${action}"><input name="note" value="hello"><button>Send</button></form>\n`;

const exampleWith = (publicPaths: ReadonlyArray<string>) =>
  Effect.map(readAppDirectory("packages/apps-next/example"), (files) =>
    files.map((file) =>
      file.path === "index.ts"
        ? {
            ...file,
            content: file.content
              .replace(
                'Access.declare({ public: ["/webhooks/ping"] })',
                `Access.declare({ public: ${JSON.stringify(publicPaths)} })`,
              )
              .replace(
                '  HttpRouter.add(\n    "POST",\n    "/webhooks/ping",',
                `${noteRoute}  HttpRouter.add(\n    "POST",\n    "/webhooks/ping",`,
              ),
          }
        : file.path === "package.json"
          ? {
              ...file,
              content: JSON.stringify({
                ...(JSON.parse(file.content) as Record<string, unknown>),
                devDependencies: undefined,
              }),
            }
          : file,
    ),
  );

layer(HostedLive, { excludeTestServices: true })("Self-host app page forms", (it) => {
  it.effect(scenarios.selfHostAppsPageForms.title, (context) =>
    withHostedCase(
      context,
      Effect.gen(function* () {
        const { actors, deploy, setAudience } = yield* selfHostAppsHostSetup;
        const target = yield* Target;
        const browser = yield* Browser,
          evidence = yield* Evidence;
        const port = new URL(target.metadata.origin).port;
        const hostOf = (app: { readonly slug: string }) =>
          `${app.slug}.${actors.organization.slug}.localhost:${port}`;
        const suffix = randomUUID().slice(0, 8);

        const membersFiles = yield* exampleWith(["/webhooks/ping"]);
        expect(membersFiles.find((file) => file.path === "index.ts")?.content).toContain(
          '"/forms/note"',
        );
        const members = yield* deploy(actors.owner, `Member form ${suffix}`, [
          ...membersFiles,
          { path: "ui/dist/index.html", content: "<!doctype html><title>Member form</title>\n" },
          { path: "ui/dist/form.html", content: form("/forms/note") },
        ]);
        yield* setAudience(members.id, { kind: "everyone" });
        const membersUrl = `http://${hostOf(members)}`;

        const outside = yield* deploy(actors.owner, `Public form ${suffix}`, [
          ...(yield* exampleWith(["/form.html", "/elsewhere.html", "/webhooks/ping"])),
          { path: "ui/dist/index.html", content: "<!doctype html><title>Public form</title>\n" },
          { path: "ui/dist/form.html", content: form("/webhooks/ping") },
          { path: "ui/dist/elsewhere.html", content: form(`${membersUrl}/forms/note`) },
        ]);
        const outsideUrl = `http://${hostOf(outside)}`;

        const served = yield* appAddress(target.metadata.origin, hostOf(outside), "/form.html", {
          accept: "text/html",
        });
        expect(served.status, served.text).toBe(200);
        expect(served.text).toContain('action="/webhooks/ping"');
        expect(served.headers["referrer-policy"]).toBe("same-origin");

        const submit = (what: string, address: string) =>
          browser.use(what, (page) =>
            page
              .goto(address)
              .then(() =>
                Promise.all([
                  page.waitForResponse((response) => response.request().method() === "POST"),
                  page.getByRole("button", { name: "Send" }).click(),
                ]).then(([response]) =>
                  Promise.all([
                    response.request().headerValue("origin"),
                    response.text(),
                    response.status(),
                  ]).then(([origin, text, status]) => ({ origin, text, status })),
                ),
              ),
          );

        const publicPost = yield* submit("Send the public page's form", `${outsideUrl}/form.html`);
        expect(publicPost.origin, "the form's POST carries the app's own origin").toBe(outsideUrl);
        expect(publicPost.status).toBe(200);
        expect(publicPost.text, "the public form reaches the app").toBe("received");

        yield* browser.login(actors.member);
        yield* openPrivateApp(`${membersUrl}/form.html`);
        const memberPost = yield* submit("Send the member page's form", `${membersUrl}/form.html`);
        expect(memberPost.origin).toBe(membersUrl);
        expect(memberPost.status).toBe(200);
        expect(memberPost.text, "a member's form reaches the app").toBe("noted: note=hello");

        const elsewherePost = yield* submit(
          "Send a form at the member app from another app's page",
          `${outsideUrl}/elsewhere.html`,
        );
        yield* evidence.json("form-posts.json", { publicPost, memberPost, elsewherePost });
        expect(
          elsewherePost.origin,
          "towards another origin the page's referrer policy gives away nothing, so the form posts with Origin: null",
        ).toBe("null");
        expect(
          elsewherePost.text,
          "a form from another origin does not reach the app",
        ).not.toContain("noted:");
        expect(elsewherePost.status).toBeGreaterThanOrEqual(400);
      }).pipe(Effect.provide(McpClient.layer)),
    ),
  );
});
