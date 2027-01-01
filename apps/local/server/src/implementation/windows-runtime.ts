// oxlint-disable-next-line typescript/triple-slash-reference -- external: the release scripts type check this file as their own project, which finds the declaration only through a reference.
/// <reference path="../workerd.d.ts" />
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { LocalConfigurationError, windowsRuntimePage } from "../contracts/auth.ts";

// external: workerd.exe loads these files of Microsoft's Visual C++ runtime.
const files = ["vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll"];

// external: STATUS_DLL_NOT_FOUND, the exit status of a program Windows did not start. Node reports
// all of it, and Bun, which the packaged Executor runs on, only its last byte.
const dllNotFound: ReadonlyArray<number | null> = [0xc0000135, 0x35];

interface Windows {
  readonly systemRoot: string | undefined;
  readonly exists: (file: string) => boolean;
  readonly exitStatus: () => number | null;
}

export const missingWindowsRuntime = (windows: Windows): boolean => {
  const system = join(windows.systemRoot ?? "C:\\Windows", "System32");
  if (files.every((file) => windows.exists(join(system, file)))) return false;
  return dllNotFound.includes(windows.exitStatus());
};

export const requireWindowsRuntime = Effect.gen(function* () {
  if (process.platform !== "win32") return;
  const { default: workerd } = yield* Effect.promise(() => import("workerd"));
  const program = typeof workerd === "string" ? workerd : workerd.default;
  const missing = missingWindowsRuntime({
    systemRoot: process.env.SystemRoot,
    exists: existsSync,
    exitStatus: () =>
      spawnSync(program, ["--version"], { stdio: "ignore", timeout: 10_000, windowsHide: true })
        .status,
  });
  if (missing)
    return yield* new LocalConfigurationError({
      reason: "windows-runtime-missing",
      message: `Executor needs Microsoft's Visual C++ runtime, and this PC does not have it. Install the X64 version from ${windowsRuntimePage}, then start Executor again.`,
    });
});
