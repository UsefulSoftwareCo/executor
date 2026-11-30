import { randomUUID } from "node:crypto";
import { expect, layer } from "@effect/vitest";
import { Effect } from "effect";
import { scenarios } from "../test-plan.ts";
import { readAppDirectory } from "../support/app-source.ts";
import { cloudPagesSetup } from "../support/app-pages.ts";
import { Evidence } from "../support/evidence.ts";
import { HostedLive, withHostedCase } from "../support/case.ts";
import { driver } from "../support/platform.ts";
import {
  keptSecretScript,
  keptSecretText,
  privatePageFiles,
  publicRouteAnswer,
  publicRouteFiles,
} from "../support/kept-assets-files.ts";

const manifest = Effect.flatMap(readAppDirectory("packages/apps-next/example"), (files) => {
  const found = files.find((file) => file.path === "package.json");
  return found === undefined
    ? Effect.die(new Error("The example has no package.json"))
    : Effect.succeed({
        ...found,
        content: JSON.stringify({
          ...(JSON.parse(found.content) as Record<string, unknown>),
          devDependencies: undefined,
        }),
      });
});

const server = (access: string, exported: string) => ({
  path: "index.ts",
  content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
${access}
${exported} HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
});

const page = (script: string, text: string) => [
  {
    path: "ui/dist/index.html",
    content: `<!doctype html><title>Page</title><script type="module" src="/assets/${script}"></script>\n`,
  },
  { path: `ui/dist/assets/${script}`, content: `document.title = ${JSON.stringify(text)};\n` },
];

const publicRoot = 'export const access = Access.declare({ public: ["/"] });';

layer(HostedLive, { excludeTestServices: true })("Cloud kept page assets", (it) => {
  it.effect(
    scenarios.cloudAppsKeptAssetsStayTheirs.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
          const evidence = yield* Evidence;
          const files = yield* manifest;
          const app = yield* deploy(actors.owner, `Kept assets ${randomUUID().slice(0, 8)}`, [
            files,
            server("", "export const app ="),
            ...page("secret-AAAA1111.js", "private secret"),
          ]);
          const url = yield* pageUrlOf(app);
          const redeploy = (deployed: ReadonlyArray<unknown>) =>
            api.request(
              actors.owner,
              "POST",
              `/api/organizations/${actors.organization.id}/apps/${app.id}/deploy`,
              { files: deployed },
            );
          const madePublic = yield* redeploy([
            files,
            server(publicRoot, "export const app ="),
            ...page("public-BBBB2222.js", "public page"),
          ]);
          expect(madePublic.status, JSON.stringify(madePublic.body)).toBe(200);
          const refused = yield* redeploy([
            files,
            server(publicRoot, "export default"),
            ...page("leak-CCCC3333.js", "refused deploy"),
          ]);
          expect(refused.status, "a deploy that exports no app is refused").not.toBe(200);
          const anonymous = (path: string) =>
            driver(`GET ${path} with no session`, () =>
              fetch(`${url}${path}`, { redirect: "manual" }).then((response) =>
                response.text().then((text) => ({ status: response.status, text })),
              ),
            );
          const answers = {
            active: yield* anonymous("/assets/public-BBBB2222.js"),
            earlierPrivate: yield* anonymous("/assets/secret-AAAA1111.js"),
            refused: yield* anonymous("/assets/leak-CCCC3333.js"),
          };
          yield* evidence.json("kept-assets.json", answers);
          expect(answers.active.status, "the active public page's own file is served").toBe(200);
          expect(
            {
              status: answers.earlierPrivate.status,
              leaked: answers.earlierPrivate.text.includes("private secret"),
            },
            "a file of an earlier private page is refused to someone outside the app with the sign-in answer any private path gets, and its bytes are not served",
          ).toEqual({ status: 401, leaked: false });
          expect(
            {
              status: answers.refused.status,
              leaked: answers.refused.text.includes("refused deploy"),
            },
            "a file of a refused deploy is not kept: to an outsider it is an undeclared path, refused with the sign-in answer, and its bytes are not served",
          ).toEqual({ status: 401, leaked: false });
          const replaced = yield* redeploy([
            files,
            server(publicRoot, "export const app ="),
            ...page("next-DDDD4444.js", "next page"),
          ]);
          expect(replaced.status, JSON.stringify(replaced.body)).toBe(200);
          const afterReplace = {
            current: yield* anonymous("/assets/next-DDDD4444.js"),
            previousPublic: yield* anonymous("/assets/public-BBBB2222.js"),
          };
          yield* evidence.json("kept-assets-after-replace.json", afterReplace);
          expect(
            { current: afterReplace.current.status, previous: afterReplace.previousPublic.status },
            "after a redeploy, a page loaded from the previous public build can still fetch that build's files",
          ).toEqual({ current: 200, previous: 200 });
          expect(afterReplace.previousPublic.text).toContain("public page");
        }),
      ),
    5 * 60_000,
  );
  it.effect(
    scenarios.cloudAppsKeptAssetUnderPublicRoute.title,
    (context) =>
      withHostedCase(
        context,
        Effect.gen(function* () {
          const { api, actors, deploy, pageUrlOf } = yield* cloudPagesSetup;
          const evidence = yield* Evidence;
          const app = yield* deploy(
            actors.owner,
            `Kept under a route ${randomUUID().slice(0, 8)}`,
            privatePageFiles,
          );
          const url = yield* pageUrlOf(app);
          const redeployed = yield* api.request(
            actors.owner,
            "POST",
            `/api/organizations/${actors.organization.id}/apps/${app.id}/deploy`,
            { files: publicRouteFiles },
          );
          expect(redeployed.status, JSON.stringify(redeployed.body)).toBe(200);
          const reply = yield* driver(`GET /assets/${keptSecretScript} with no session`, () =>
            fetch(`${url}/assets/${keptSecretScript}`, { redirect: "manual" }).then((response) =>
              response.text().then((text) => ({ status: response.status, text })),
            ),
          );
          yield* evidence.json("kept-under-public-route.json", reply);
          expect(
            {
              status: reply.status,
              leaked: reply.text.includes(keptSecretText),
              answeredByCurrent: reply.text.includes(publicRouteAnswer),
            },
            "an outsider asking a path the current version declares public gets the current version's own answer, not a file kept from an earlier private page",
          ).toEqual({ status: 200, leaked: false, answeredByCurrent: true });
        }),
      ),
    5 * 60_000,
  );
});
