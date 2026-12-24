import { spawn } from "node:child_process";
import { once } from "node:events";

const keepHidden = `function run([profile]) {
  ObjC.import("AppKit");
  ObjC.import("unistd");
  const shell = Application.currentApplication();
  shell.includeStandardAdditions = true;
  const running = (id) => $.NSRunningApplication.runningApplicationWithProcessIdentifier(id);
  const find = () => {
    let ids = "";
    try { ids = shell.doShellScript("/usr/bin/pgrep -f -- '--user-data-dir=" + profile + "'"); } catch {}
    return ids.split("\\r").map(Number).find((id) => {
      const app = running(id);
      return !app.isNil() && Number(app.activationPolicy) === 0;
    });
  };
  let id;
  for (let i = 0; !id && i < 1000; i++) {
    id = find();
    if (!id) delay(0.01);
  }
  if (!id) throw new Error("Browser window not found");
  let told = false;
  while ($.getppid() !== 1) {
    const app = running(id);
    const found = !app.isNil();
    if (found && !app.isHidden) app.hide;
    else if (found && !told && app.isFinishedLaunching) {
      told = true;
      $.NSFileHandle.fileHandleWithStandardOutput.writeData($("hidden").dataUsingEncoding($.NSUTF8StringEncoding));
    }
    delay(0.01);
  }
}`;

// external: Chromium cannot open a window hidden, so it opens beyond every screen until macOS hides its app.
export const outOfSight = "--window-position=-20000,-20000";

// external: macOS shows a hidden app again whenever it is activated, which a background service's launch does late.
// It can also report a running app as gone while a window changes, so only the caller or its exit ends the guard.
export const hideWindow = async (profile: string, signal: AbortSignal) => {
  const guard = spawn("/usr/bin/osascript", ["-l", "JavaScript", "-e", keepHidden, profile], {
    signal,
    stdio: ["ignore", "pipe", "ignore"],
  });
  guard.on("error", () => undefined);
  await Promise.race([
    once(guard.stdout, "data"),
    once(guard, "exit").then(() => {
      throw new Error("Browser window still visible");
    }),
  ]);
};
