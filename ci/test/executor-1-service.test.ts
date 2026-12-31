import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Schema } from "effect";
import { movedRegistration } from "../../apps/cli/launcher/executor-1-service.mjs";
import declarations from "./executor-1-service.verifies.ts";

const xml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
const systemd = (value: string) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/u.test(value)
    ? value
    : `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

const definition = {
  darwin: (program: string, home: string) => `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>sh.executor.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(program)}</string>
    <string>daemon</string>
    <string>run</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(program)}</string>
  </dict>
  <key>WorkingDirectory</key>
  <string>${xml(home)}</string>
</dict>
</plist>
`,
  linux: (program: string, home: string) => `[Unit]
Description=Executor supervised daemon

[Service]
Type=simple
ExecStart=${systemd(program)} daemon run --foreground --port 4789
Environment=${systemd(`PATH=${program}`)}
WorkingDirectory=${systemd(home)}
Restart=on-failure
`,
  win32: (program: string, home: string) =>
    [
      "@echo off",
      `set "PATH=${program}"`,
      `"${program}" daemon run --foreground --port 4789 1>> "${home}\\logs\\daemon.log"`,
      "",
    ].join("\r\n"),
} as const;

const homes = {
  darwin: ["/Users/sam", "/Users/sam & <co>", "/Users/it's $& $1"],
  linux: ["/home/sam", "/home/sam smith", '/home/a "b" \\c $&'],
  win32: ["C:\\Users\\sam", "C:\\Users\\Sam Smith", "C:\\Users\\$& (x86)"],
} as const;

const places = {
  npm: "lib/node_modules/executor/node_modules/executor-PLATFORM-x64/bin/EXE",
  hoisted: "node_modules/executor-PLATFORM-arm64/bin/EXE",
  pnpm: "pnpm/.pnpm/executor@1.6.2-PLATFORM-x64/node_modules/executor/bin/EXE",
  older: ".executor/v1/launcher/1.6.2/bin/EXE",
  desktop: "Applications/Executor/resources/executor/EXE",
  own: "bin/EXE",
} as const;

tests(declarations, {
  "only-the-removed-program-moves": property(
    {
      platform: Schema.Literals(["darwin", "linux", "win32"]),
      from: Schema.Literals([0, 1, 2]),
      to: Schema.Literals([0, 1, 2]),
      place: Schema.Literals(["npm", "hoisted", "pnpm", "older", "desktop", "own", "current"]),
      present: Schema.Boolean,
    },
    ({ platform, from, to, place, present }) =>
      Effect.sync(() => {
        const separator = platform === "win32" ? "\\" : "/";
        const exe = platform === "win32" ? "executor.exe" : "executor";
        const under = (home: string, relative: string) =>
          [
            home,
            ...relative
              .replace("PLATFORM", platform === "win32" ? "windows" : platform)
              .replace("EXE", exe)
              .split("/"),
          ].join(separator);
        const home = homes[platform][to];
        const executable = under(home, ".executor/v1/launcher/1.6.13/bin/EXE");
        const root = `${under(home, ".executor/v1/launcher")}${separator}`;
        const program =
          place === "current"
            ? executable
            : under(place === "older" ? home : homes[platform][from], places[place]);
        const moves =
          place === "older" ||
          (!present && (place === "npm" || place === "hoisted" || place === "pnpm"));
        const text = definition[platform](program, home);
        const moved = movedRegistration(platform, text, executable, root, () => present);
        if (!moves) return expect(moved).toBeUndefined();
        const start = text.indexOf(
          platform === "darwin" ? "<array>" : platform === "linux" ? "ExecStart=" : '\r\n"',
        );
        const expected = definition[platform](executable, home);
        const at = expected.indexOf(
          platform === "darwin" ? "<array>" : platform === "linux" ? "ExecStart=" : '\r\n"',
        );
        const ends = { darwin: "</array>", linux: "\n", win32: " 1>>" }[platform];
        expect(moved).toBe(
          text.slice(0, start) +
            expected.slice(at, expected.indexOf(ends, at + 2)) +
            text.slice(text.indexOf(ends, start + 2)),
        );
      }),
    { runs: 300 },
  ),
});
