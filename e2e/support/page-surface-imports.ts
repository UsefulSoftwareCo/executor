import { expect } from "@effect/vitest";
import { Effect } from "effect";
import type { AppSourceFile } from "./app-source.ts";
import { builtInPageFiles } from "./built-in-page-app.ts";

const refusedBy = "which the page surface this Executor builds pages against does not have";

export interface Answer {
  readonly status: number;
  readonly body: string;
}

export const surfaceImportCases = (manifest: AppSourceFile) => {
  const page = builtInPageFiles(manifest);
  const withMain = (main: string) =>
    page.map((file) =>
      file.path === "ui/main.tsx" ? { ...file, content: `${main}\n${file.content}` } : file,
    );
  return {
    allowed: page,
    inline: page.map((file) =>
      file.path === "ui/index.html"
        ? {
            ...file,
            content: file.content.replace(
              "</body>",
              '<script type="module">import { Cron } from "effect"; globalThis.cron = Cron.isCron;</script></body>',
            ),
          }
        : file,
    ),
    stylesheet: withMain('import "apps/src/theme.css";'),
    relative: withMain('import "../node_modules/apps/src/theme.css";'),
  } as const;
};

export const checkSurfaceImports = <E, R>(
  deploy: (label: string, files: ReadonlyArray<AppSourceFile>) => Effect.Effect<Answer, E, R>,
  manifest: AppSourceFile,
) =>
  Effect.gen(function* () {
    const cases = surfaceImportCases(manifest);
    const allowed = yield* deploy("allowed", cases.allowed);
    const inline = yield* deploy("inline", cases.inline);
    const stylesheet = yield* deploy("stylesheet", cases.stylesheet);
    const relative = yield* deploy("relative", cases.relative);
    expect(allowed.status, `a page within the surface deploys: ${allowed.body}`).toBe(200);
    for (const [label, answer, named] of [
      ["an inline module's import", inline, "Cron from effect"],
      [
        "a stylesheet of a surface package other than apps/theme.css",
        stylesheet,
        "apps/src/theme.css",
      ],
      ["a relative import that reaches a surface package's file", relative, "a file of apps"],
    ] as const) {
      expect(answer.status, `${label} is refused: ${answer.body}`).toBe(422);
      expect(answer.body, `${label} is refused by name`).toContain(refusedBy);
      expect(answer.body, `${label} names what it imported`).toContain(named);
    }
    return { allowed, inline, stylesheet, relative };
  });
