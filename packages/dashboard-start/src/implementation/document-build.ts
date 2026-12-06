/// <reference types="vite/client" />
import type {} from "../contracts/build.ts";

const runtimeBuild = (): string | undefined =>
  typeof process === "undefined" ? undefined : process.env.EXECUTOR_BUILD_VERSION || undefined;

export const documentBuild = (): string | undefined =>
  import.meta.env.SSR
    ? (runtimeBuild() ?? import.meta.env.VITE_EXECUTOR_BUILD)
    : document.querySelector<HTMLMetaElement>('meta[name="executor-build"]')?.content;
