import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import electronModule from "electron";

const root = fileURLToPath(new URL("../../../..", import.meta.url));
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

export async function resolveLauncher() {
  const electron: unknown = electronModule;
  if (typeof electron !== "string") throw new Error("Expected the Electron executable path");
  if (process.platform !== "darwin") return { executable: electron };
  const runtime = join(root, ".local/desktop-runtime");
  const bundle = join(runtime, "Executor Dev.app");
  const executable = join(bundle, "Contents/MacOS/Electron");
  const launcher = join(bundle, "Contents/MacOS/Executor Launcher");
  const electronMetadata: { version: string } = JSON.parse(
    await readFile(new URL("../node_modules/electron/package.json", import.meta.url), "utf8"),
  );
  const revision = `${electronMetadata.version}:5:${root}`;
  let previous;
  try {
    previous = await readFile(join(runtime, "revision"), "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  if (previous !== revision) {
    await mkdir(runtime, { recursive: true });
    await rm(bundle, { recursive: true, force: true });
    await cp(resolve(dirname(electron), "../.."), bundle, {
      recursive: true,
      verbatimSymlinks: true,
    });
    const plist = join(bundle, "Contents/Info.plist");
    const usage: Record<string, string> = JSON.parse(
      await readFile(new URL("../assets/mac-usage-descriptions.json", import.meta.url), "utf8"),
    );
    for (const [key, value] of Object.entries({
      CFBundleName: "Executor Dev",
      CFBundleDisplayName: "Executor Dev",
      CFBundleIdentifier: `com.usefulsoftware.executor.dev.${createHash("sha256").update(root).digest("hex").slice(0, 12)}`,
      CFBundleExecutable: "Executor Launcher",
      ...usage,
    })) {
      execFileSync("/usr/bin/plutil", ["-replace", key, "-string", value, plist]);
    }
    const preload = `--import="${join(root, "scripts/local-dev.ts")}"`;
    const script = `#!/bin/sh\nset -eu\nunset ELECTRON_RUN_AS_NODE\ncd ${quote(root)}\nexport PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"\nexport NODE_OPTIONS=${quote(preload)}\nexport EXECUTOR_DESKTOP_DEV=1\nexec ${quote(executable)} ${quote(join(root, "apps/local/desktop"))} --dev "$@" >> ${quote(join(root, ".local/desktop.log"))} 2>&1\n`;
    await writeFile(launcher, script, { mode: 0o755 });
    execFileSync(
      "/usr/bin/codesign",
      ["--force", "--deep", "--sign", "-", "--timestamp=none", bundle],
      { stdio: "pipe" },
    );
    await writeFile(join(runtime, "revision"), revision);
  }
  return { executable, bundle };
}
