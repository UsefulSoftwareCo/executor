import type { AppSourceFile } from "./app-source.ts";

export const viteConfig =
  'import react from "@vitejs/plugin-react";\nimport { defineConfig } from "vite";\n\nexport default defineConfig({ plugins: [react()] });\n';

export const withViteBuild = <F extends AppSourceFile>(files: ReadonlyArray<F>) =>
  files.flatMap((file): ReadonlyArray<AppSourceFile> => {
    if (file.path === "ui/vite.config.ts") return [];
    if (file.path !== "package.json") return [file];
    const manifest = JSON.parse(file.content) as Record<string, unknown>;
    return [
      {
        ...file,
        content: JSON.stringify({
          ...manifest,
          devDependencies: {
            ...(manifest.devDependencies as Record<string, string> | undefined),
            "@vitejs/plugin-react": "6.3.0",
            vite: "8.4.0",
          },
        }),
      },
      { path: "ui/vite.config.ts", content: viteConfig },
    ];
  });
