import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";

const [, , desktopPath, launcherPath] = process.argv;
if (process.platform !== "darwin" || !desktopPath || !launcherPath)
  throw new Error("On macOS, pass the packaged Executor app and the installed app to check.");

const desktop = resolve(desktopPath);
const launcher = resolve(launcherPath);
const field = (bundle: string, key: string) =>
  execFileSync(
    "/usr/bin/plutil",
    ["-extract", key, "raw", "-o", "-", `${bundle}/Contents/Info.plist`],
    { encoding: "utf8" },
  ).trim();

assert.match(
  execFileSync("/usr/sbin/spctl", ["--status"], { encoding: "utf8" }),
  /assessments enabled/u,
);
execFileSync("/usr/sbin/spctl", ["--assess", "--type", "execute", "--verbose=2", desktop], {
  stdio: "inherit",
});
execFileSync("/usr/bin/codesign", ["--verify", "--strict", "--all-architectures", launcher], {
  stdio: "inherit",
});
const identifier = field(launcher, "CFBundleIdentifier");
assert.match(identifier, /^com\.usefulsoftware\.executor\.app\.[a-f0-9]{16}$/u);
const signature = spawnSync("/usr/bin/codesign", ["--display", "--verbose=4", launcher], {
  encoding: "utf8",
});
assert.equal(signature.status, 0, signature.stderr);
assert.ok(signature.stderr.split("\n").includes(`Identifier=${identifier}`));
assert.equal(field(launcher, "ExecutorBundleIdentifier"), field(desktop, "CFBundleIdentifier"));
assert.match(field(launcher, "ExecutorAppLink"), /^executor:\/\/app\/[^/]+\/[^/]+$/u);

execFileSync(
  "/usr/bin/osascript",
  [
    "-e",
    `on run argv
      set launcher to POSIX file (item 1 of argv) as alias
      tell application "Finder" to open launcher
    end run`,
    launcher,
  ],
  { stdio: "inherit" },
);
