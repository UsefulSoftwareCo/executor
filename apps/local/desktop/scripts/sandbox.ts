import { execFileSync } from "node:child_process";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const electron = createRequire(import.meta.url)("electron") as string;
const helper = join(dirname(electron), "chrome-sandbox");
const info = statSync(helper);
const ready = info.uid === 0 && (info.mode & 0o7777) === 0o4755;

if (!ready && info.nlink > 1) {
  console.error(
    `${helper} has ${info.nlink} hard links: it is a file bun shares with its cache or other checkouts, and changing its owner would change theirs. Nothing was changed. Run Electron's install script in this checkout first (cd apps/local/desktop && node node_modules/electron/install.js), which writes a copy of its own.`,
  );
  process.exit(1);
}

if (!ready) {
  execFileSync("sudo", ["-n", "chown", "root:root", helper], { stdio: "inherit" });
  execFileSync("sudo", ["-n", "chmod", "4755", helper], { stdio: "inherit" });
}
console.log(`${helper} is owned by root with mode 4755, as Electron's setuid sandbox requires.`);
