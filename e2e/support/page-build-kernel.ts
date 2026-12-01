import { expect } from "@effect/vitest";
import { Effect, FileSystem } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

export const unscopedSignalsWarning =
  "This machine's Linux kernel is older than 6.12, so a page build cannot be kept from signalling your processes: it runs as your user and can send signals to your other processes, though it cannot read your files, reach your sockets or leave its directory.";

export const scopesSignals = (release: string) => {
  const [major = 0, minor = 0] = release.split(".").map((part) => Number.parseInt(part, 10));
  return major > 6 || (major === 6 && minor >= 12);
};

export const pageBuildKernel = Effect.gen(function* () {
  if (process.platform !== "linux") return { kernel: "", signalsScoped: false };
  const fs = yield* FileSystem.FileSystem;
  const kernel = (yield* fs.readFileString("/proc/sys/kernel/osrelease")).trim();
  return { kernel, signalsScoped: scopesSignals(kernel) };
});

export const localPageBuildWarnings = Effect.map(pageBuildKernel, ({ signalsScoped }) =>
  process.platform === "linux" && !signalsScoped
    ? [{ code: "PageBuildWarning", message: unscopedSignalsWarning }]
    : undefined,
);

export const landlockAbi = Effect.gen(function* () {
  if (process.platform !== "linux") return undefined;
  const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
  const answer = (yield* processes.string(
    ChildProcess.make("bun", ["scripts/ci/landlock-abi.ts"]),
  )).trim();
  const abi = Number.parseInt(answer, 10);
  return Number.isNaN(abi) ? -1 : abi;
});

export const pageBuildSandbox = Effect.map(landlockAbi, (abi) => ({
  abi,
  builds: abi === undefined || abi >= 4,
}));

export const sandboxRefusalReason = (abi: number) =>
  `Landlock ABI 4 or later is needed; this kernel has ${abi}`;

export const pageNotBuiltMessage =
  "The app's page (ui/) was not built: this Executor does not run an app's build. Deploy with executor apps deploy --files, which builds ui/ with your own Vite and uploads the result, or run vite build in ui/ yourself so ui/dist/index.html is part of what you deploy.";

export const expectSandboxRefused = (refused: {
  readonly abi: number;
  readonly warnings: ReadonlyArray<{ readonly code: string; readonly message: string }> | undefined;
  readonly pageStatus: number;
  readonly serverLog: string;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const log = yield* fs.readFileString(refused.serverLog);
    expect(
      refused.warnings,
      "below Landlock ABI 4 the deploy answers that the page was not built",
    ).toEqual([{ code: "PageNotBuilt", message: pageNotBuiltMessage }]);
    expect(
      log.includes("App pages are not built here") &&
        log.includes(sandboxRefusalReason(refused.abi)),
      `the server says why it builds no page: ${sandboxRefusalReason(refused.abi)}`,
    ).toBe(true);
    expect(refused.pageStatus, "no page was built, so none is served").not.toBe(200);
  });

export const sandboxedPageBuildWait = "6 minutes";
