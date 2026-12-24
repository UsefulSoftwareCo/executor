import { compileWorkerApp, type WorkerHost } from "@executor-js/sdk/workerd/build";
import type { CodeFiles } from "@executor-js/sdk/core";

export const compileCloudApp = (
  files: CodeFiles,
  host: WorkerHost,
  publicPaths: ReadonlyArray<string>,
  lean?: boolean,
) => compileWorkerApp(files, host, publicPaths, lean);
