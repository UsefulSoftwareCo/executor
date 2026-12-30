import type { InMemoryFileSystem } from "@cloudflare/worker-bundler";
import { compiledFileTooLarge } from "@executor-js/sdk/compiled-file";
import type { Plugin } from "esbuild";

export class CompiledFileTooLarge extends Error {
  override readonly name = "CompiledFileTooLarge";
  readonly path: string;
  constructor(path: string) {
    super(`${path} is over the compiled-file limit.`);
    this.path = path;
  }
}

export const compiledFileSize = (fileSystem: InMemoryFileSystem) => {
  let tooLarge: string | undefined;
  const plugin: Plugin = {
    name: "executor-compiled-file-size",
    setup(build) {
      build.onLoad({ filter: /.*/, namespace: "virtual" }, (args) => {
        const text = fileSystem.read(args.path);
        if (text === null || !compiledFileTooLarge(args.path, text)) return undefined;
        tooLarge ??= args.path;
        return { errors: [{ text: `${args.path} is over the compiled-file limit.` }] };
      });
    },
  };
  return { plugin, tooLarge: () => tooLarge };
};
