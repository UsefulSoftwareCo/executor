export const keptAssetsManifest = {
  path: "package.json",
  content: JSON.stringify({
    name: "kept-assets",
    private: true,
    type: "module",
    dependencies: { apps: "2.0.0-next.4", effect: "4.1.6" },
  }),
};

export const keptSecretScript = "secret-EEEE5555.js";
export const keptSecretText = "the private page's secret";
export const publicRouteAnswer = "the current version's own answer";

export const privatePageFiles = [
  keptAssetsManifest,
  {
    path: "index.ts",
    content: `import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
  },
  {
    path: "ui/dist/index.html",
    content: `<!doctype html><title>Private</title><script type="module" src="/assets/${keptSecretScript}"></script>\n`,
  },
  {
    path: `ui/dist/assets/${keptSecretScript}`,
    content: `document.title = ${JSON.stringify(keptSecretText)};\n`,
  },
];

export const publicRouteFiles = [
  keptAssetsManifest,
  {
    path: "index.ts",
    content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/assets/*"] });
export const app = HttpRouter.add(
  "GET",
  "/assets/*",
  Effect.succeed(HttpServerResponse.text(${JSON.stringify(publicRouteAnswer)})),
);
`,
  },
];
