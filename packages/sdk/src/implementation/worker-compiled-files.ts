import type { InMemoryFileSystem } from "@cloudflare/worker-bundler";
import type { Plugin } from "esbuild";
import {
  compiledFileBytes,
  compiledFileLimit,
  compiledFileTooLarge,
} from "../contracts/compiled-file.ts";
import { boundBuildMessage, RuntimeBuildFailed } from "../contracts/runtime.ts";

const byteCount = (count: number) => `${count.toLocaleString("en-US")} bytes`;

export const compiledFileFailure = (path: string, text: string) => {
  if (!compiledFileTooLarge(path, text)) return undefined;
  return new RuntimeBuildFailed({
    stage: "source",
    ...(path.length <= 1024 ? { location: { file: path } } : {}),
    message: boundBuildMessage(
      `${path} is ${byteCount(compiledFileBytes(text))}; a JavaScript or TypeScript file the build compiles can be at most ${byteCount(compiledFileLimit)} (2 MB). Split it into smaller modules, or move data it holds into a JSON file, which this limit does not cover.`,
    ),
  });
};

export const compiledFiles = (filesystem: InMemoryFileSystem) => {
  let failure: RuntimeBuildFailed | undefined;
  const plugin: Plugin = {
    name: "executor-compiled-file-size",
    setup(build) {
      build.onLoad({ filter: /.*/, namespace: "virtual" }, (args) => {
        const text = filesystem.read(args.path);
        const refused = text === null ? undefined : compiledFileFailure(args.path, text);
        if (refused === undefined) return undefined;
        failure ??= refused;
        return { errors: [{ text: refused.message }] };
      });
    },
  };
  return { plugin, failure: () => failure };
};
