import { spawn } from "node:child_process";
import { openSync } from "node:fs";
import { Clock, Console, Duration, Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { chromium } from "playwright-core";
import type { EvidencePlan, PlannedItem } from "../contracts/proof-evidence.ts";
import { EvidenceId } from "../contracts/proof-manifest.ts";
import { rehearsalMirror, type Destination } from "../contracts/release.ts";
import { channelOf, releaseChannels } from "../contracts/release-channels.ts";
import { formulaPath } from "./publication.ts";
import { archiveName } from "./recipes/cli.ts";
import { desktopApp } from "./recipes/desktop.ts";
import { target } from "./targets.ts";
import { githubResetsAt } from "./forge.ts";
import { hideSignIns } from "./hidden.ts";
import { isLimited, patiently, rerunFailedJobs, stoppedByLimit, type Patience } from "./patient.ts";

export class VerifyFailed extends Schema.TaggedError<VerifyFailed>()("VerifyFailed", {
  reason: Schema.String,
}) {
  override get message() {
    return this.reason;
  }
}

const evidenceId = (value: string) => Schema.decodeUnknownSync(EvidenceId)(value);

interface Launch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: Readonly<Record<string, string>>;
  readonly before?: ReadonlyArray<Launch>;
}

const spawnDetached = (launch: Launch, log: string) => {
  const output = openSync(log, "a");
  const child = spawn(launch.command, [...launch.args], {
    detached: true,
    stdio: ["ignore", output, output],
    env: { ...process.env, ...launch.env },
  });
  child.unref();
  return child.pid ?? 0;
};

export type VerifyPlatform = "linux-x64" | "linux-arm64" | "darwin" | "win32";

const feature = (id: string, title: string) => ({
  id,
  title,
  plannedBecause: ["release:rehearsal"],
});

const transcript = (
  id: string,
  feature: string,
  surface: PlannedItem["surface"],
  caption: string,
): PlannedItem => ({ id: evidenceId(id), feature, type: "cli-transcript", surface, caption });

const pair = (id: string, feature: string, caption: string, viewport: string): PlannedItem => ({
  id: evidenceId(id),
  feature,
  type: "screenshot-pair",
  surface: "desktop",
  caption,
  viewport,
  pair: { expected: "changed" },
});

export const platformItems: Readonly<Record<VerifyPlatform, ReadonlyArray<PlannedItem>>> = {
  "linux-x64": [
    transcript(
      "linux-x64-install-sh",
      "cli",
      "cli",
      "Linux x64: install.sh, then executor --version",
    ),
    transcript(
      "linux-x64-npm",
      "cli",
      "cli",
      "Linux x64: the npm launcher from the registry, then executor --version",
    ),
    transcript(
      "linux-x64-homebrew",
      "cli",
      "cli",
      "Linux x64: brew install from the tap, then executor --version",
    ),
    transcript(
      "linux-x64-deb",
      "desktop",
      "desktop",
      "Linux x64: the .deb installed over the previous version",
    ),
    pair(
      "linux-x64-appimage-update",
      "desktop",
      "Linux x64 AppImage: the previous version offers the update, then the new version runs; a channel's first release starts twice instead",
      "1280x800",
    ),
    transcript(
      "linux-x64-image",
      "selfhost",
      "api",
      "Self-host image (amd64): starts, answers /health, reports its version",
    ),
  ],
  "linux-arm64": [
    transcript(
      "linux-arm64-install-sh",
      "cli",
      "cli",
      "Linux arm64: install.sh, then executor --version",
    ),
    transcript(
      "linux-arm64-deb",
      "desktop",
      "desktop",
      "Linux arm64: the .deb installs, its runtime reports the version",
    ),
    transcript(
      "linux-arm64-image",
      "selfhost",
      "api",
      "Self-host image (arm64): starts, answers /health, reports its version",
    ),
  ],
  darwin: [
    transcript(
      "darwin-arm64-archive",
      "cli",
      "cli",
      "macOS arm64: install.sh with the download quarantined, then executor --version",
    ),
    transcript(
      "darwin-x64-archive",
      "cli",
      "cli",
      "macOS x64 (Rosetta): the archive quarantined, then executor --version",
    ),
    transcript(
      "darwin-homebrew",
      "cli",
      "cli",
      "macOS: brew install from the tap, check the version and verify the CLI and Keychain module share a signing team",
    ),
    transcript("darwin-npm", "cli", "cli", "macOS: the npm launcher, then executor --version"),
    transcript(
      "darwin-dmg-gatekeeper",
      "desktop",
      "desktop",
      "macOS: the DMG and the app in it, as Gatekeeper assesses them after a download",
    ),
    pair(
      "darwin-app-update",
      "desktop",
      "macOS app: the previous version offers the update through the feed, then the new version runs; a channel's first release starts twice instead",
      "1280x800",
    ),
  ],
  win32: [
    transcript("win32-install-ps1", "cli", "cli", "Windows: install.ps1, then executor --version"),
    transcript("win32-npm", "cli", "cli", "Windows: the npm launcher, then executor --version"),
    transcript(
      "win32-installer",
      "desktop",
      "desktop",
      "Windows: the installer, silently, and the installed app's version",
    ),
    pair(
      "win32-app-update",
      "desktop",
      "Windows app: the previous version offers the update through the feed, then the new version runs; a channel's first release starts twice instead",
      "1280x800",
    ),
  ],
};

export const evidencePlan = (platforms: ReadonlyArray<VerifyPlatform>): EvidencePlan => ({
  features: [
    feature("cli", "The CLI as users install it"),
    feature("desktop", "The desktop app as users install and update it"),
    feature("selfhost", "The self-host image"),
  ],
  items: platforms.flatMap((platform) => platformItems[platform]),
});

interface Context {
  readonly version: string;
  readonly previous: string | undefined;
  readonly destination: Destination;
  readonly mirror: string;
  readonly evidence: string;
  readonly work: string;
  readonly root: string;
  readonly patience: Patience;
}

export const verifier = (context: Context) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
    const lines: Array<string> = [];
    const windows = process.platform === "win32";
    const bash = windows ? "bash" : "/bin/bash";

    const exec = (
      label: string,
      script: string,
      options: {
        readonly seconds?: number;
        readonly env?: Record<string, string>;
        readonly shell?: "bash" | "pwsh";
      } = {},
    ) =>
      Effect.scoped(
        Effect.gen(function* () {
          const [command, args] =
            options.shell === "pwsh"
              ? ["pwsh", ["-NoProfile", "-Command", script]]
              : [bash, ["-c", script]];
          const child = yield* processes.spawn(
            ChildProcess.make(command, args, {
              env: options.env ?? {},
              extendEnv: true,
              stdin: "ignore",
              stdout: "pipe",
              stderr: "pipe",
            }),
          );
          const [text, code] = yield* Effect.all(
            [child.all.pipe(Stream.decodeText(), Stream.mkString), child.exitCode],
            { concurrency: "unbounded" },
          );
          return { text: hideSignIns(text), code: Number(code) };
        }),
      ).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(options.seconds ?? 300),
          orElse: () =>
            Effect.succeed({ text: `(no answer within ${options.seconds ?? 300} s)`, code: 124 }),
        }),
        Effect.orElseSucceed(() => ({ text: "(could not start)", code: 127 })),
        Effect.tap(({ text, code }) =>
          Effect.sync(() => {
            lines.push(
              `$ ${label}`,
              text.trimEnd().split("\n").slice(-40).join("\n"),
              `(exit ${code})`,
              "",
            );
          }),
        ),
      );

    const patientExec = (label: string, script: string) =>
      patiently(
        label,
        exec(label, script).pipe(
          Effect.map(({ text, code }) => ({ code, stdout: text, stderr: "" })),
        ),
        { patience: context.patience },
      );

    const item = (id: string, body: Effect.Effect<string, VerifyFailed>) =>
      Effect.gen(function* () {
        lines.length = 0;
        const start = yield* Clock.currentTimeMillis;
        const directory = path.join(context.evidence, "items", id);
        yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.orDie);
        const outcome = yield* body.pipe(Effect.result);
        const durationMs = (yield* Clock.currentTimeMillis) - start;
        const passed = outcome._tag === "Success";
        const detail = passed ? outcome.success : outcome.failure.reason;
        yield* fs
          .writeFileString(
            path.join(directory, "transcript.txt"),
            hideSignIns(`${lines.join("\n")}\nResult: ${detail}\n`),
          )
          .pipe(Effect.orDie);
        yield* fs
          .writeFileString(
            path.join(directory, "result.json"),
            JSON.stringify({
              status: passed ? "passed" : "failed",
              detail: hideSignIns(detail).slice(0, 300),
              durationMs,
            }),
          )
          .pipe(Effect.orDie);
        yield* Console.log(`${passed ? "passed" : "FAILED"}  ${id}: ${hideSignIns(detail)}`);
        return passed;
      });

    const expect = (text: string, wanted: string, what: string) =>
      text.includes(wanted)
        ? Effect.succeed(`${what}: ${wanted}`)
        : Effect.fail(new VerifyFailed({ reason: `${what} did not print ${wanted}` }));

    const reported = `executor v${context.version}`;
    const download = `${context.mirror}/download`;
    const home = path.join(context.work, "home");
    yield* fs.makeDirectory(home, { recursive: true }).pipe(Effect.orDie);
    const assetUrl = (version: string, name: string) =>
      `${context.mirror}/download/${context.destination.releaseTag(version)}/${name}`;
    const fetchAsset = (version: string, name: string, into: string) =>
      exec(`download ${name}`, `curl -fsSL -o '${into}' '${assetUrl(version, name)}'`, {
        seconds: 300,
      }).pipe(
        Effect.flatMap((result) =>
          result.code === 0
            ? Effect.succeed(into)
            : Effect.fail(new VerifyFailed({ reason: `could not download ${name}` })),
        ),
      );

    const installScript = (platformName: string) =>
      Effect.gen(function* () {
        const result = yield* exec(
          `EXECUTOR_DOWNLOAD_URL=${download} sh install.sh ${context.version} && ~/.local/bin/executor --version`,
          `HOME='${home}/${platformName}' EXECUTOR_DOWNLOAD_URL='${download}' sh '${context.root}/apps/docs/public/install.sh' '${context.version}' && HOME='${home}/${platformName}' '${home}/${platformName}/.local/bin/executor' --version`,
        );
        return yield* expect(result.text, reported, "executor --version after install.sh");
      });

    const npmLauncher = (prefix: string) =>
      Effect.gen(function* () {
        const registry = context.destination.npmRegistry;
        const launcher = `executor@${releaseChannels[channelOf(context.version)].npm}`;
        const install = yield* exec(
          `npm install --global --prefix ${prefix} ${launcher} --registry ${registry}`,
          `npm install --global --prefix '${prefix}' ${launcher} --registry '${registry}' --ignore-scripts && npm view executor dist-tags --registry '${registry}'`,
        );
        if (install.code !== 0)
          return yield* new VerifyFailed({ reason: `npm could not install ${launcher}` });
        const binary = windows
          ? path.join(prefix, "executor.cmd")
          : path.join(prefix, "bin", "executor");
        const result = yield* exec(
          `EXECUTOR_DOWNLOAD_URL=${download} executor --version`,
          `EXECUTOR_DOWNLOAD_URL='${download}' HOME='${home}/npm' '${binary}' --version`,
        );
        return yield* expect(result.text, reported, "executor --version through the npm launcher");
      });

    const homebrew = Effect.gen(function* () {
      const brew = yield* exec("brew --version", "brew --version");
      if (brew.code !== 0)
        return yield* new VerifyFailed({ reason: "Homebrew is not on this runner" });
      const tap = path.join(context.work, "tap");
      const formula = formulaPath(context.version);
      const name = path.basename(formula, ".rb");
      const cloned = yield* patientExec(
        `git clone --branch ${context.destination.tapBranch} the tap`,
        `rm -rf '${tap}' && git clone --quiet --depth 1 --branch '${context.destination.tapBranch}' "https://x-access-token:$GH_TOKEN@github.com/${context.destination.tapRepository}.git" '${tap}' && grep -nE 'version|url' '${tap}/${formula}'`,
      );
      if (cloned.code !== 0)
        return yield* new VerifyFailed({
          reason: isLimited(cloned)
            ? stoppedByLimit(
                "reading the Homebrew tap",
                context.patience,
                yield* githubResetsAt().pipe(
                  Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, processes),
                ),
                rerunFailedJobs,
              )
            : `Could not read ${formula} from the tap`,
        });
      const result = yield* exec(
        `brew install local/rehearsal/${name}, executor --version, brew test local/rehearsal/${name}`,
        `export HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_ANALYTICS=1
brew untap local/rehearsal >/dev/null 2>&1
brew tap-new --no-git local/rehearsal >/dev/null &&
  cp '${tap}/${formula}' "$(brew --repository)/Library/Taps/local/homebrew-rehearsal/Formula/" &&
  brew install local/rehearsal/${name} &&
  "$(brew --prefix)/bin/executor" --version &&
  brew test local/rehearsal/${name}
status=$?
brew uninstall ${name} >/dev/null 2>&1
brew untap local/rehearsal >/dev/null 2>&1
exit $status`,
        { seconds: 600 },
      );
      if (result.code !== 0)
        return yield* new VerifyFailed({ reason: `brew install or brew test failed for ${name}` });
      return yield* expect(result.text, reported, "executor --version after brew install");
    });

    const image = (architecture: "amd64" | "arm64") =>
      Effect.gen(function* () {
        const reference = `${context.destination.image}:${context.version}`;
        const result = yield* exec(
          `docker run ${reference} (linux/${architecture}), then GET /health`,
          `docker pull --quiet --platform linux/${architecture} '${reference}' && id=$(docker run -d --platform linux/${architecture} -p 127.0.0.1:4499:4400 -e BETTER_AUTH_URL=http://127.0.0.1:4499 -e BETTER_AUTH_SECRET=$(printf '%064d' 7) -e EXECUTOR_ENCRYPTION_KEY=$(printf '%064d' 7) '${reference}') && for i in $(seq 1 60); do curl -fsS -D - -o /tmp/health.txt http://127.0.0.1:4499/health >/tmp/headers.txt 2>/dev/null && break; sleep 1; done; cat /tmp/headers.txt; cat /tmp/health.txt; echo; docker inspect --format '{{.Architecture}}' '${reference}'; docker rm -f "$id" >/dev/null; docker rmi '${reference}' >/dev/null`,
          { seconds: 240 },
        );
        return yield* expect(
          result.text.toLowerCase(),
          `executor-build: ${context.version}`,
          "the image's /health",
        );
      });

    const debian = (arch: "amd64" | "arm64") =>
      Effect.gen(function* () {
        const name = (version: string) =>
          `${desktopApp.artifactPrefix}-${version}-linux-${arch}.deb`;
        if (context.previous !== undefined) {
          const previous = yield* fetchAsset(
            context.previous,
            name(context.previous),
            path.join(context.work, name(context.previous)),
          );
          yield* exec(
            `sudo apt-get install ./${name(context.previous)}`,
            `sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq '${previous}' >/dev/null && dpkg-query -W executor-v2`,
            { seconds: 600 },
          );
        }
        const current = yield* fetchAsset(
          context.version,
          name(context.version),
          path.join(context.work, name(context.version)),
        );
        const result = yield* exec(
          `sudo apt-get install ./${name(context.version)}${context.previous === undefined ? "" : " over the previous version"}`,
          `sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq '${current}' >/dev/null && dpkg-query -W executor-v2 && cat /opt/'${desktopApp.productName}'/resources/runtime/desktop-runtime.json; echo; sudo apt-get remove -y -qq executor-v2 >/dev/null`,
          { seconds: 600 },
        );
        return yield* expect(
          result.text,
          `"version":"${context.version}"`,
          "the installed app's runtime",
        );
      });

    const darwinArchive = (arch: "arm64" | "x64") =>
      Effect.gen(function* () {
        const file = archiveName(
          context.version,
          target(arch === "arm64" ? "darwin-arm64" : "darwin-x64"),
        );
        const archive = yield* fetchAsset(context.version, file, path.join(context.work, file));
        const unpacked = path.join(context.work, `unpacked-${arch}`);
        const result = yield* exec(
          `quarantine ${file} as a browser download would, unpack, run executor --version${arch === "x64" ? " under Rosetta" : ""}`,
          `xattr -w com.apple.quarantine "0081;$(printf %x $(date +%s));Safari;" '${archive}' && mkdir -p '${unpacked}' && tar -xzf '${archive}' -C '${unpacked}' && xattr -w com.apple.quarantine "0081;$(printf %x $(date +%s));Safari;" '${unpacked}/package/executor' && codesign -dvv '${unpacked}/package/executor' 2>&1 | grep -E 'Identifier|Authority|TeamIdentifier|flags' ; spctl --assess --type install -vv '${unpacked}/package/executor' 2>&1; ${arch === "x64" ? "arch -x86_64 " : ""}'${unpacked}/package/executor' --version`,
          { seconds: 300 },
        );
        return yield* expect(result.text, reported, "the quarantined executable");
      });

    const cdpScreenshot = (file: string, wanted: string, seconds: number) =>
      Effect.tryPromise({
        try: async () => {
          const deadline = Date.now() + seconds * 1000;
          let last = "no window";
          while (Date.now() < deadline) {
            try {
              const browser = await chromium.connectOverCDP("http://127.0.0.1:9333", {
                timeout: 5000,
              });
              const pages = browser.contexts().flatMap((entry) => entry.pages());
              for (const page of pages) {
                const text = await page.evaluate(() => document.body?.innerText ?? "");
                last = hideSignIns(text).slice(0, 200).replaceAll("\n", " ");
                const local = page
                  .getByRole("button", { name: "Run locally" })
                  .or(page.getByRole("link", { name: "Run locally" }));
                if (!text.includes(wanted) && (await local.count()) > 0) {
                  await local
                    .first()
                    .click({ timeout: 5000 })
                    .catch(() => undefined);
                  last = `${last} (chose Run locally)`;
                  continue;
                }
                if (text.includes(wanted)) {
                  await page.setViewportSize({ width: 1280, height: 800 }).catch(() => undefined);
                  await page.screenshot({ path: file });
                  const link = page.getByRole("link", {
                    name: `Restart Executor to install v${wanted.replace(/^v/u, "")}`,
                  });
                  const clickable = await link.count();
                  await browser.close();
                  return { found: true, text: last, clickable };
                }
              }
              await browser.close();
            } catch (error) {
              last = hideSignIns(String(error)).slice(0, 200);
            }
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
          return { found: false, text: last, clickable: 0 };
        },
        catch: (error) => new VerifyFailed({ reason: `CDP: ${String(error)}` }),
      });

    const cdpClickRestart = (version: string) =>
      Effect.tryPromise({
        try: async () => {
          const browser = await chromium.connectOverCDP("http://127.0.0.1:9333", { timeout: 5000 });
          for (const page of browser.contexts().flatMap((entry) => entry.pages())) {
            const link = page.getByRole("link", {
              name: `Restart Executor to install v${version}`,
            });
            if ((await link.count()) > 0) {
              await link.first().click({ timeout: 5000 });
              await browser.close().catch(() => undefined);
              return true;
            }
          }
          await browser.close();
          return false;
        },
        catch: (error) => new VerifyFailed({ reason: `CDP click: ${String(error)}` }),
      });

    const appLogFile = path.join(context.work, "app.log");
    const launched: Array<number> = [];
    const stopLaunched = Effect.sync(() => {
      for (const pid of launched.splice(0))
        try {
          process.kill(process.platform === "win32" ? pid : -pid, "SIGTERM");
        } catch {
          continue;
        }
    });
    const launchDetached = (label: string, launch: Launch) =>
      Effect.gen(function* () {
        for (const helper of launch.before ?? []) spawnDetached(helper, appLogFile);
        const pid = spawnDetached(launch, appLogFile);
        launched.push(pid);
        lines.push(`$ ${label}`, `${launch.command} ${launch.args.join(" ")} (pid ${pid})`, "");
        yield* Effect.sleep(Duration.seconds(5));
      });
    const appLog = Effect.gen(function* () {
      const text = yield* fs
        .readFileString(appLogFile)
        .pipe(Effect.orElseSucceed(() => "(no app log)"));
      lines.push("$ tail of the app's log", text.trimEnd().split("\n").slice(-30).join("\n"), "");
    });

    const desktopUpdate = (options: {
      readonly id: string;
      readonly installPrevious: Effect.Effect<string, VerifyFailed>;
      readonly launch: (executable: string) => Launch;
      readonly installedVersion: string;
      readonly stop: string;
      readonly settle?: string;
      readonly shell?: "bash" | "pwsh";
    }) =>
      Effect.gen(function* () {
        if (context.previous === undefined && channelOf(context.version) !== "next")
          return yield* new VerifyFailed({
            reason: `there is no release before ${context.version} on its channel to update from`,
          });
        const directory = path.join(context.evidence, "items", options.id);
        const executable = yield* options.installPrevious;
        const showsItsVersion = (label: string, image: string) =>
          Effect.gen(function* () {
            yield* launchDetached(label, options.launch(executable));
            const shown = yield* cdpScreenshot(
              path.join(directory, image),
              `v${context.version}`,
              180,
            );
            lines.push(
              "$ wait for the app to show its version",
              shown.text,
              shown.found ? "(shown)" : "(not shown)",
              "",
            );
            if (!shown.found) yield* appLog;
            yield* stopLaunched;
            yield* exec("stop the app", options.stop, {
              seconds: 30,
              ...(options.shell === undefined ? {} : { shell: options.shell }),
            });
            if (!shown.found)
              return yield* new VerifyFailed({
                reason: `the app did not show v${context.version}`,
              });
          });
        if (context.previous === undefined) {
          yield* showsItsVersion(`launch ${context.version}`, "before.png");
          yield* showsItsVersion(`launch ${context.version} again`, "after.png");
          return `${context.version} is the first release of its channel, so no installed app is offered it; installed on its own, it shows v${context.version} at the first and the second start`;
        }
        yield* launchDetached(
          `launch ${context.previous} with its update feed at ${context.destination.feedUrl}`,
          options.launch(executable),
        );
        const before = yield* cdpScreenshot(
          path.join(directory, "before.png"),
          `v${context.version}`,
          180,
        );
        lines.push(
          `$ wait for the running ${context.previous} to offer ${context.version}`,
          before.text,
          before.found ? "(offered)" : "(not offered)",
          "",
        );
        if (!before.found) yield* appLog;
        if (!before.found)
          return yield* new VerifyFailed({
            reason: `${context.previous} did not offer ${context.version} within 3 minutes`,
          });
        const clicked = yield* cdpClickRestart(context.version);
        lines.push("$ click Restart to update", clicked ? "(clicked)" : "(no link)", "");
        if (!clicked)
          return yield* new VerifyFailed({ reason: "the Restart to update link was not there" });
        let installed = { text: "", code: 1 };
        for (let attempt = 0; attempt < 36; attempt += 1) {
          yield* Effect.sleep(Duration.seconds(5));
          installed = yield* exec("the installed app's version", options.installedVersion, {
            seconds: 30,
            ...(options.shell === undefined ? {} : { shell: options.shell }),
          });
          if (installed.text.includes(context.version)) break;
          lines.splice(lines.length - 4, 4);
        }
        lines.push(`$ waited for the update to install`, installed.text.trim(), "");
        if (options.settle !== undefined)
          yield* exec(
            "wait for the installer to finish and its relaunch to start",
            options.settle,
            {
              seconds: 240,
              ...(options.shell === undefined ? {} : { shell: options.shell }),
            },
          );
        yield* stopLaunched;
        yield* exec("stop the relaunched app", options.stop, {
          seconds: 30,
          ...(options.shell === undefined ? {} : { shell: options.shell }),
        });
        if (!installed.text.includes(context.version))
          return yield* new VerifyFailed({
            reason: `the installed app is not ${context.version} after the update`,
          });
        yield* showsItsVersion("launch the updated app", "after.png");
        return `${context.previous} offered ${context.version} through the feed, installed it on restart, and the app now shows v${context.version}`;
      });

    const run = (platform: VerifyPlatform) =>
      Effect.gen(function* () {
        const results: Array<boolean> = [];
        const add = (id: string, body: Effect.Effect<string, VerifyFailed>) =>
          item(id, body).pipe(Effect.tap((passed) => Effect.sync(() => results.push(passed))));
        if (platform === "linux-x64") {
          yield* add("linux-x64-install-sh", installScript("linux-x64"));
          yield* add("linux-x64-npm", npmLauncher(path.join(context.work, "npm-global")));
          yield* add("linux-x64-homebrew", homebrew);
          yield* add("linux-x64-deb", debian("amd64"));
          const appImage = (version: string) =>
            `${desktopApp.artifactPrefix}-${version}-linux-x86_64.AppImage`;
          const installed = path.join(context.work, "Executor2.AppImage");
          yield* add(
            "linux-x64-appimage-update",
            desktopUpdate({
              id: "linux-x64-appimage-update",
              installPrevious: Effect.gen(function* () {
                const previous = context.previous ?? context.version;
                yield* fetchAsset(previous, appImage(previous), installed);
                yield* exec("chmod +x the previous AppImage", `chmod +x '${installed}'`);
                return installed;
              }),
              launch: (file) => ({
                before: [{ command: "Xvfb", args: [":99", "-screen", "0", "1280x800x24"] }],
                command: file,
                args: ["--no-sandbox", "--remote-debugging-port=9333"],
                env: { DISPLAY: ":99" },
              }),
              installedVersion: `'${installed}' --appimage-extract 'resources/runtime/desktop-runtime.json' >/dev/null 2>&1; cat squashfs-root/resources/runtime/desktop-runtime.json; rm -rf squashfs-root`,
              stop: `pkill -x ${desktopApp.executableName} || true; sleep 3; pgrep -x ${desktopApp.executableName} || echo stopped`,
            }),
          );
          yield* add("linux-x64-image", image("amd64"));
        }
        if (platform === "linux-arm64") {
          yield* add("linux-arm64-install-sh", installScript("linux-arm64"));
          yield* add("linux-arm64-deb", debian("arm64"));
          yield* add("linux-arm64-image", image("arm64"));
        }
        if (platform === "darwin") {
          yield* add("darwin-arm64-archive", darwinArchive("arm64"));
          yield* add("darwin-x64-archive", darwinArchive("x64"));
          yield* add("darwin-homebrew", homebrew);
          yield* add("darwin-npm", npmLauncher(path.join(context.work, "npm-global")));
          const dmgName = (version: string) =>
            `${desktopApp.artifactPrefix}-${version}-mac-arm64.dmg`;
          const app = `/Applications/${desktopApp.productName}.app`;
          yield* add(
            "darwin-dmg-gatekeeper",
            Effect.gen(function* () {
              const dmg = yield* fetchAsset(
                context.version,
                dmgName(context.version),
                path.join(context.work, dmgName(context.version)),
              );
              const result = yield* exec(
                "quarantine the DMG, assess it, mount it, assess the app inside",
                `xattr -w com.apple.quarantine "0081;$(printf %x $(date +%s));Safari;" '${dmg}' && spctl --assess --type open --context context:primary-signature -vv '${dmg}' 2>&1; xcrun stapler validate '${dmg}' 2>&1 | tail -1; mount=$(hdiutil attach -nobrowse -readonly '${dmg}' | tail -1 | cut -f3-) && spctl --assess --type execute -vv "$mount/${desktopApp.productName}.app" 2>&1; xcrun stapler validate "$mount/${desktopApp.productName}.app" 2>&1 | tail -1; codesign --verify --deep --strict "$mount/${desktopApp.productName}.app" && echo "codesign --verify --deep --strict: valid"; defaults read "$mount/${desktopApp.productName}.app/Contents/Info" CFBundleShortVersionString; hdiutil detach -quiet "$mount"`,
                { seconds: 300 },
              );
              if (!/source=Notarized Developer ID/u.test(result.text))
                return yield* new VerifyFailed({
                  reason: "Gatekeeper did not accept the app as a notarized Developer ID app",
                });
              return yield* expect(result.text, context.version, "the app in the DMG");
            }),
          );
          yield* add(
            "darwin-app-update",
            desktopUpdate({
              id: "darwin-app-update",
              installPrevious: Effect.gen(function* () {
                const previous = context.previous ?? context.version;
                const dmg = yield* fetchAsset(
                  previous,
                  dmgName(previous),
                  path.join(context.work, dmgName(previous)),
                );
                yield* exec(
                  `install ${previous} into /Applications from its DMG`,
                  `rm -rf '${app}'; mount=$(hdiutil attach -nobrowse -readonly '${dmg}' | tail -1 | cut -f3-) && cp -R "$mount/${desktopApp.productName}.app" /Applications/ && hdiutil detach -quiet "$mount" && defaults read '${app}/Contents/Info' CFBundleShortVersionString`,
                  { seconds: 300 },
                );
                return `${app}/Contents/MacOS/${desktopApp.productName}`;
              }),
              launch: (file) => ({ command: file, args: ["--remote-debugging-port=9333"] }),
              installedVersion: `defaults read '${app}/Contents/Info' CFBundleShortVersionString`,
              stop: `osascript -e 'quit app "${desktopApp.productName}"' 2>/dev/null; sleep 3; pkill -x '${desktopApp.productName}' || true; sleep 2; pgrep -x '${desktopApp.productName}' || echo stopped`,
            }),
          );
        }
        if (platform === "win32") {
          yield* add(
            "win32-install-ps1",
            Effect.gen(function* () {
              const root = path.join(context.work, "ps1");
              const result = yield* exec(
                `$env:EXECUTOR_DOWNLOAD_URL='${download}'; install.ps1 ${context.version}; executor.exe --version`,
                `$env:EXECUTOR_DOWNLOAD_URL='${download}'; $env:EXECUTOR_INSTALL_DIR='${root}'; & '${context.root}\\apps\\docs\\public\\install.ps1' '${context.version}'; $exe = Get-ChildItem -Path '${root}' -Recurse -Filter executor.exe | Select-Object -First 1; & $exe.FullName --version`,
                { shell: "pwsh", seconds: 300 },
              );
              return yield* expect(
                result.text,
                reported,
                "executor.exe --version after install.ps1",
              );
            }),
          );
          yield* add("win32-npm", npmLauncher(path.join(context.work, "npm-global")));
          const installer = (version: string) =>
            `${desktopApp.artifactPrefix}-${version}-win-x64.exe`;
          const findApp = `$app = Get-ChildItem -Path "$env:LOCALAPPDATA\\Programs" -Recurse -Filter '${desktopApp.productName}.exe' -ErrorAction SilentlyContinue | Select-Object -First 1`;
          yield* add(
            "win32-installer",
            Effect.gen(function* () {
              const file = yield* fetchAsset(
                context.version,
                installer(context.version),
                path.join(context.work, installer(context.version)),
              );
              const result = yield* exec(
                `${installer(context.version)} /S, then read the installed app's runtime version`,
                `Start-Process -Wait -FilePath '${file}' -ArgumentList '/S'; ${findApp}; $app.FullName; (Get-Item $app.FullName).VersionInfo.ProductVersion; Get-Content (Join-Path $app.DirectoryName 'resources\\runtime\\desktop-runtime.json')`,
                { shell: "pwsh", seconds: 600 },
              );
              return yield* expect(
                result.text,
                `"version":"${context.version}"`,
                "the installed app",
              );
            }),
          );
          yield* add(
            "win32-app-update",
            desktopUpdate({
              id: "win32-app-update",
              installPrevious: Effect.gen(function* () {
                const previous = context.previous ?? context.version;
                const file = yield* fetchAsset(
                  previous,
                  installer(previous),
                  path.join(context.work, installer(previous)),
                );
                const result = yield* exec(
                  `install ${previous} silently`,
                  `Get-Process '${desktopApp.productName}' -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Process -Wait -FilePath '${file}' -ArgumentList '/S'; ${findApp}; $app.FullName`,
                  { shell: "pwsh", seconds: 600 },
                );
                const installedApp = result.text.trim().split(/\r?\n/u).at(-1) ?? "";
                if (!installedApp.endsWith(".exe"))
                  return yield* new VerifyFailed({ reason: `${previous} did not install` });
                return installedApp;
              }),
              launch: (file) => ({ command: file, args: ["--remote-debugging-port=9333"] }),
              installedVersion: `${findApp}; Get-Content (Join-Path $app.DirectoryName 'resources\\runtime\\desktop-runtime.json')`,
              stop: `for ($i = 0; $i -lt 20; $i++) { $running = Get-Process '${desktopApp.productName}' -ErrorAction SilentlyContinue; if (-not $running) { break }; $running | Stop-Process -Force; Start-Sleep 1 }; if (Get-Process '${desktopApp.productName}' -ErrorAction SilentlyContinue) { 'still running' } else { 'stopped' }`,
              settle: `$waited = 0; while ((Get-Process | Where-Object { $_.Name -like '${desktopApp.artifactPrefix}-*' }) -and $waited -lt 200) { Start-Sleep 2; $waited += 2 }; "installer gone after $waited s"; $relaunched = 0; while (-not (Get-Process '${desktopApp.productName}' -ErrorAction SilentlyContinue) -and $relaunched -lt 30) { Start-Sleep 1; $relaunched += 1 }; if (Get-Process '${desktopApp.productName}' -ErrorAction SilentlyContinue) { "the installer relaunched the app after $relaunched s" } else { 'no relaunch seen' }`,
              shell: "pwsh",
            }),
          );
        }
        return results;
      });

    return { run, rehearsalMirror };
  });
