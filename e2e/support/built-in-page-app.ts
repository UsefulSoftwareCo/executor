import { expect } from "@effect/vitest";
import { Effect } from "effect";
import type { AppSourceFile } from "./app-source.ts";

export const builtInPageFiles = (
  manifest: AppSourceFile,
  className = "text-emerald-700",
): ReadonlyArray<AppSourceFile> => {
  const declared = JSON.parse(manifest.content) as {
    readonly dependencies: Record<string, string>;
  };
  return [
    {
      path: "package.json",
      content: JSON.stringify({
        ...declared,
        dependencies: {
          ...declared.dependencies,
          react: declared.dependencies.react ?? "19.2.0",
          "react-dom": declared.dependencies["react-dom"] ?? "19.2.0",
        },
        devDependencies: undefined,
      }),
    },
    {
      path: "index.ts",
      content: `import { Access } from "apps";
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
export const access = Access.declare({ public: ["/", "/robots.txt"] });
export const app = HttpRouter.add("GET", "/api/ping", Effect.succeed(HttpServerResponse.text("pong")));
`,
    },
    {
      path: "ui/index.html",
      content:
        '<!doctype html><html><head><title>Built in by Executor</title></head><body><div id="root"></div><script type="module" src="/main.tsx"></script></body></html>\n',
    },
    {
      path: "ui/main.tsx",
      content: `import "apps/theme.css";
import "./style.css";
import { createRoot } from "react-dom/client";
createRoot(document.getElementById("root")!).render(<p className="${className}">Drawn by the built-in build</p>);
`,
    },
    { path: "ui/style.css", content: '@import "tailwindcss";\n' },
    { path: "ui/public/robots.txt", content: "User-agent: *\n" },
  ];
};

export interface BuiltInPageServed {
  readonly html: string;
  readonly script: string | undefined;
  readonly stylesheet: string | undefined;
  readonly js: string;
  readonly css: string;
  readonly robots: string;
}

export const servedBuiltInPage = <E, R>(fetchText: (path: string) => Effect.Effect<string, E, R>) =>
  Effect.gen(function* () {
    const html = yield* fetchText("/");
    const script = /<script type="module" src="(\/assets\/[^"]+\.js)"/u.exec(html)?.[1];
    const stylesheet = /<link rel="stylesheet" href="(\/assets\/[^"]+\.css)"/u.exec(html)?.[1];
    return {
      html,
      script,
      stylesheet,
      js: script === undefined ? "" : yield* fetchText(script),
      css: stylesheet === undefined ? "" : yield* fetchText(stylesheet),
      robots: yield* fetchText("/robots.txt"),
    } satisfies BuiltInPageServed;
  });

export const builtInPageOutput = {
  script: "/assets/main-O7ISJX3I.js",
  stylesheet: "/assets/main-ECBC6F98.css",
} as const;

export const expectBuiltInPage = (served: BuiltInPageServed) => {
  expect(
    { script: served.script, stylesheet: served.stylesheet },
    "the same source builds to the same bytes on every host, so to the same content-hashed names",
  ).toEqual(builtInPageOutput);
  expect(served.html, "the page keeps its own document").toContain("Built in by Executor");
  expect(served.script, "the document loads its built script from assets/").toBeDefined();
  expect(served.stylesheet, "the document loads its built stylesheet from assets/").toBeDefined();
  expect(served.js, "the script is the page's React code, built").toContain(
    "Drawn by the built-in build",
  );
  expect(
    served.js,
    "React and effect come from the page surface Executor ships, imported from the page's own assets",
  ).toMatch(/["']\/assets\/surface-[^"']+\.js["']/u);
  expect(served.css, "Tailwind compiled the class the page uses").toContain("text-emerald-700");
  expect(served.css, "apps/theme.css is in the page's stylesheet").toContain(
    "--executor-font-sans",
  );
  expect(served.robots, "a file in ui/public/ is served at the root").toBe("User-agent: *\n");
};

export const outsideSurfacePage = (example: ReadonlyArray<AppSourceFile>) =>
  example.map((file): AppSourceFile =>
    file.path === "index.ts"
      ? {
          ...file,
          content: file.content.replace(
            'Access.declare({ public: ["/webhooks/ping"] })',
            'Access.declare({ public: ["/", "/api/notes", "/webhooks/ping"] })',
          ),
        }
      : file.path === "ui/src/main.tsx"
        ? {
            ...file,
            content: `${file.content}\nimport { Cron } from "effect";\n(globalThis as { cronOutsideTheSurface?: unknown }).cronOutsideTheSurface = Cron.isCron;\n`,
          }
        : file,
  );

export const expectRoutesAfterFallback = (answers: {
  readonly script: string;
  readonly notes: { readonly status: number; readonly text: string };
}) => {
  expect(
    answers.script,
    "the page imports Cron, which the surface does not have, so it is built from the shipped files, not against the surface",
  ).not.toMatch(/\/assets\/surface-/u);
  expect(
    { status: answers.notes.status, body: JSON.parse(answers.notes.text) as unknown },
    "after a page built by the fallback, the app's own HTTP API route is matched and its handler answers an anonymous caller with the error the route declares, not a 404",
  ).toEqual({ status: 401, body: { _tag: "Unauthorized" } });
};
