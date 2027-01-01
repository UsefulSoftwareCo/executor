import { spawn } from "node:child_process";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Clock, Effect, FileSystem, Option, Path, Queue, Ref, Schema } from "effect";
import { _electron, type Browser, type ElectronApplication, type Page } from "playwright";
import {
  DesktopDialogShown,
  type DesktopDialog,
  type DesktopDriver,
  type DesktopExit,
  type DesktopMenu,
  type DesktopStartOptions,
  type DesktopTarget,
  type DesktopWindow,
  desktopEvidence,
  MenuEntry,
  SystemOpen,
  systemDialogsVariable,
} from "../contracts/desktop.ts";
import {
  type Checkpoint,
  evidenceFiles,
  JourneyStepFailed,
  journeyDefaults,
  hydratedSelector,
  settledSelector,
  type Stamp,
} from "../contracts/journey.ts";
import { localDefaults } from "../contracts/local.ts";
import { offlineEnvironment } from "../contracts/offline.ts";
import { scaled, scaledText } from "../contracts/time-scale.ts";
import {
  installStillness,
  renderingSettled,
  sortSiblings,
  stampDocument,
  userCodeText,
  withShownTextFrozen,
} from "./browser.ts";
import { redactCodes } from "./cli.ts";
import { stopProcess, unclosedOutput, uncaughtErrors } from "./desktop-stop.ts";
import type { Normaliser } from "./normalise.ts";
import { openPersonPage } from "./person-browser.ts";

const failed = (step: string, detail: string) =>
  new JourneyStepFailed({ surface: "desktop", step, detail });

const message = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n").slice(0, 8).join("\n");

const promise = <A>(step: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (error) => failed(step, message(error)) });

const within = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.timeoutOrElse({
      duration: `${scaled(journeyDefaults.stepWithinSeconds)} seconds`,
      orElse: () =>
        Effect.fail(
          failed(step, `nothing happened within ${scaledText(journeyDefaults.stepWithinSeconds)}`),
        ),
    }),
  );

const quoted = (text: string) => JSON.stringify(text);

const indented = (text: string, prefix: string) =>
  text
    .split("\n")
    .map((line) => (line === "" ? prefix.trimEnd() : `${prefix}${line}`))
    .join("\n");

export const dialogText = (shown: DesktopDialogShown) =>
  [
    `- dialog ${quoted(shown.title)} (${shown.kind === "error" ? "error box" : shown.type})${shown.parent === null ? "" : ` over the window ${quoted(shown.parent)}`}:`,
    `  - message: ${shown.message}`,
    ...(shown.detail === "" ? [] : ["  - detail: |", indented(shown.detail, "      ")]),
    ...shown.buttons.map(
      (button, index) =>
        `  - button ${quoted(button)}${index === shown.defaultId ? " [default]" : ""}${index === shown.cancelId ? " [cancel]" : ""}`,
    ),
    ...(shown.checkboxLabel === null ? [] : [`  - checkbox ${quoted(shown.checkboxLabel)}`]),
  ].join("\n");

const menuLines = (entries: ReadonlyArray<MenuEntry>, depth: number): ReadonlyArray<string> =>
  entries.flatMap((entry) => {
    const pad = "  ".repeat(depth);
    if (entry.type === "separator") return [`${pad}- separator`];
    const marks = [
      ...(entry.role === null ? [] : [`role ${entry.role}`]),
      ...(entry.enabled ? [] : ["disabled"]),
      ...(entry.visible ? [] : ["hidden"]),
      ...(entry.type === "checkbox" || entry.type === "radio"
        ? [entry.checked ? "checked" : "unchecked"]
        : []),
    ];
    const line = `${pad}- ${entry.submenu === null ? "item" : "menu"} ${quoted(entry.label)}${marks.length === 0 ? "" : ` [${marks.join(", ")}]`}`;
    return entry.submenu === null ? [line] : [`${line}:`, ...menuLines(entry.submenu, depth + 1)];
  });

export const menuText = (entries: ReadonlyArray<MenuEntry>) => menuLines(entries, 0).join("\n");

const decodeMenu = Schema.decodeUnknownEffect(Schema.Array(MenuEntry));
const decodeDialog = Schema.decodeUnknownOption(Schema.fromJsonString(DesktopDialogShown));
const decodeOpen = Schema.decodeUnknownOption(Schema.fromJsonString(SystemOpen));

const readApplicationMenu = (application: ElectronApplication) =>
  within(
    "read the application menu",
    promise("read the application menu", () =>
      application.evaluate(({ Menu }) => {
        const walk = (menu: Electron.Menu): Array<unknown> =>
          menu.items.map((item) => ({
            label: item.label,
            role: item.role ?? null,
            type: item.type,
            enabled: item.enabled,
            visible: item.visible,
            checked: item.checked,
            accelerator: typeof item.accelerator === "string" ? item.accelerator : null,
            submenu: item.submenu ? walk(item.submenu) : null,
          }));
        const menu = Menu.getApplicationMenu();
        return menu === null ? [] : walk(menu);
      }),
    ),
  ).pipe(
    Effect.flatMap((entries) =>
      decodeMenu(entries).pipe(
        Effect.mapError((error) => failed("read the application menu", error.message)),
      ),
    ),
  );

const findPath = (
  entries: ReadonlyArray<MenuEntry>,
  menuPath: ReadonlyArray<string>,
): Option.Option<MenuEntry> => {
  const [head, ...rest] = menuPath;
  const found = entries.find((entry) => entry.label === head);
  if (found === undefined) return Option.none();
  if (rest.length === 0) return Option.some(found);
  return found.submenu === null ? Option.none() : findPath(found.submenu, rest);
};

const dashboardPage = (page: Page) => {
  const shown = URL.parse(page.url());
  return (
    (shown?.protocol === "http:" || shown?.protocol === "https:") &&
    !shown.hostname.startsWith("app-")
  );
};

const shimScript = (node: string, client: string) =>
  `#!/bin/sh\nexec ${quoted(node)} ${quoted(client)} "$@"\n`;

const shimClient = (socket: string) =>
  [
    `const net = require("node:net");`,
    `const given = process.argv[2] ?? "";`,
    `const target = /^[a-z][a-z0-9+.-]*:/i.test(given) ? given : require("node:path").resolve(process.cwd(), given);`,
    `const socket = net.createConnection(${quoted(socket)});`,
    `socket.on("data", () => { socket.end(); process.exit(0); });`,
    `socket.on("error", () => process.exit(3));`,
    `socket.write(JSON.stringify({ kind: "open", target }) + "\\n");`,
  ].join("\n");

const openers = ["xdg-open", "gio", "kde-open", "gnome-open"] as const;

const harnessRoot = fileURLToPath(new URL("../../../", import.meta.url));

const electronDirectory = `${harnessRoot}apps/local/desktop/node_modules/electron/dist`;
export const desktopExecutable = `${electronDirectory}/electron`;
const sandboxHelper = `${electronDirectory}/chrome-sandbox`;

type Running = {
  readonly application: ElectronApplication;
  readonly exit: Promise<DesktopExit>;
  readonly pid: number | undefined;
  readonly hasExited: () => boolean;
  readonly output: Array<Buffer>;
  readonly errors: Array<Buffer>;
  readonly outputClosed: Promise<void>;
  readonly launch: number;
  readonly pages: Array<Page>;
  traced: boolean;
};

const quitWithinSeconds = journeyDefaults.actionWithinSeconds;
const evidenceWithinSeconds = 15;

export const openDesktop = (options: {
  readonly checkout: string;
  readonly directory: string;
  readonly dataDirectory: string;
  readonly browser: Browser;
  readonly stamp: Stamp;
  readonly normaliser: Normaliser;
  readonly environment?: Readonly<Record<string, string>>;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(options.directory, desktopEvidence.directory);
    const home = path.join(root, "home");
    const profileDirectory = path.join(root, "profile");
    const downloads = path.join(home, "Downloads");
    const shims = path.join(root, "system-shims");
    const checkpoints = path.join(options.directory, evidenceFiles.checkpoints);
    for (const directory of [
      home,
      downloads,
      path.join(home, ".config"),
      profileDirectory,
      shims,
      checkpoints,
      options.dataDirectory,
    ])
      yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.orDie);
    yield* fs
      .writeFileString(
        path.join(home, ".config", "user-dirs.dirs"),
        'XDG_DOWNLOAD_DIR="$HOME/Downloads"\n',
      )
      .pipe(Effect.orDie);
    const executable = desktopExecutable;
    const desktopApp = path.join(options.checkout, "apps/local/desktop");
    if (!(yield* fs.exists(path.join(desktopApp, "dist/main.cjs"))))
      return yield* failed(
        "find the desktop build",
        `${desktopApp}/dist/main.cjs is missing; run bun run journeys:build:desktop`,
      );
    if (!(yield* fs.exists(executable)))
      return yield* failed(
        "find Electron",
        `${executable} is missing; run bun install so Electron's install script downloads it`,
      );

    const helper = yield* fs.stat(sandboxHelper).pipe(Effect.option);
    if (
      Option.isNone(helper) ||
      Option.getOrUndefined(helper.value.uid) !== 0 ||
      (Number(helper.value.mode) & 0o7777) !== 0o4755
    )
      return yield* failed(
        "find Chromium's sandbox",
        `${sandboxHelper} must be owned by root with mode 4755, as Electron's setuid sandbox requires and the installed package provides; run bun run desktop:sandbox once on this machine`,
      );

    const mainLog = yield* fs
      .open(path.join(root, desktopEvidence.mainLog), { flag: "a" })
      .pipe(Effect.orDie);
    const writeLog = (chunk: Buffer | string) =>
      Effect.runFork(
        mainLog
          .writeAll(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk)
          .pipe(Effect.ignore),
      );
    const steps = yield* Ref.make<ReadonlyArray<string>>([]);
    const note = (step: string) =>
      Clock.currentTimeMillis.pipe(
        Effect.flatMap((now) =>
          Ref.update(steps, (all) => [...all, `${new Date(now).toISOString()} ${step}`]),
        ),
      );
    const shownToSystem = yield* Ref.make<ReadonlyArray<string>>([]);
    const transcriptHeadings: Readonly<Record<string, string>> = {
      [desktopEvidence.dialogs]: "dialog",
      [desktopEvidence.systemOpens]: "handed to the system",
      [desktopEvidence.menus]: "menu",
    };
    const record = (file: string, text: string) =>
      Effect.gen(function* () {
        const normalised = options.normaliser.text(text);
        yield* Ref.update(shownToSystem, (all) => [
          ...all,
          `[${transcriptHeadings[file] ?? file}] ${normalised}`,
        ]);
        yield* fs
          .writeFileString(path.join(root, file), `${normalised}\n`, { flag: "a" })
          .pipe(Effect.ignore);
      });

    const sockets = yield* fs
      .makeTempDirectoryScoped({ directory: tmpdir(), prefix: "desktop-" })
      .pipe(Effect.orDie);
    const channel = path.join(sockets, "system.sock");
    const dialogs = yield* Queue.unbounded<{
      readonly shown: DesktopDialogShown;
      readonly socket: Socket;
    }>();
    const handedOver = yield* Queue.unbounded<string>();
    const connected = new Set<Socket>();
    yield* Effect.acquireRelease(
      Effect.callback<ReturnType<typeof createServer>, JourneyStepFailed>((resume) => {
        const opened = createServer((socket) => {
          connected.add(socket);
          socket.once("close", () => connected.delete(socket));
          let received = "";
          socket.setEncoding("utf8");
          socket.on("error", () => undefined);
          socket.on("data", (chunk: string) => {
            received += chunk;
            const end = received.indexOf("\n");
            if (end === -1) return;
            const line = received.slice(0, end);
            received = received.slice(end + 1);
            const open = decodeOpen(line);
            if (Option.isSome(open)) {
              Queue.offerUnsafe(handedOver, open.value.target);
              Effect.runFork(record(desktopEvidence.systemOpens, open.value.target));
              socket.end("ok\n");
              return;
            }
            const shown = decodeDialog(line);
            if (Option.isSome(shown)) {
              Queue.offerUnsafe(dialogs, { shown: shown.value, socket });
              Effect.runFork(record(desktopEvidence.dialogs, dialogText(shown.value)));
              if (shown.value.kind === "error")
                socket.end(`${JSON.stringify({ response: 0, checkboxChecked: false })}\n`);
              return;
            }
            socket.destroy();
          });
        });
        opened.once("error", (error) =>
          resume(Effect.fail(failed("open the system channel", error.message))),
        );
        opened.listen(channel, () => resume(Effect.succeed(opened)));
      }),
      (opened) =>
        Effect.callback<void>((resume) => {
          for (const socket of connected) socket.destroy();
          opened.close(() => resume(Effect.void));
        }).pipe(Effect.timeoutOption(`${scaled(evidenceWithinSeconds)} seconds`), Effect.asVoid),
    );
    const client = path.join(shims, "system-open.cjs");
    yield* fs.writeFileString(client, shimClient(channel)).pipe(Effect.orDie);
    for (const opener of openers)
      yield* fs
        .writeFileString(path.join(shims, opener), shimScript(process.execPath, client), {
          mode: 0o755,
        })
        .pipe(Effect.orDie);

    const display = yield* Effect.acquireRelease(
      Effect.callback<{ readonly name: string; readonly stop: () => void }, JourneyStepFailed>(
        (resume) => {
          const child = spawn(
            "Xvfb",
            ["-displayfd", "3", "-screen", "0", "1280x800x24", "-nolisten", "tcp"],
            { stdio: ["ignore", "ignore", "ignore", "pipe"] },
          );
          child.once("error", (error) =>
            resume(Effect.fail(failed("start a virtual display", error.message))),
          );
          child.once("exit", (code, signal) =>
            resume(
              Effect.fail(
                failed(
                  "start a virtual display",
                  `Xvfb exited (${code ?? signal}) before it reported its display`,
                ),
              ),
            ),
          );
          child.stdio[3]?.once("data", (chunk: Buffer) =>
            resume(
              Effect.succeed({
                name: `:${String(chunk).trim()}`,
                stop: () => {
                  child.kill("SIGTERM");
                },
              }),
            ),
          );
        },
      ),
      (shown) => Effect.sync(shown.stop),
    ).pipe((started) => within("start a virtual display", started));

    const environment = (extra: Readonly<Record<string, string>>, port: "any" | "setting") => ({
      PATH: `${shims}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      HOME: home,
      USER: "journey",
      DISPLAY: display.name,
      XDG_CONFIG_HOME: path.join(home, ".config"),
      XDG_DATA_HOME: path.join(home, ".local/share"),
      XDG_CACHE_HOME: path.join(home, ".cache"),
      DBUS_SESSION_BUS_ADDRESS: `unix:path=${path.join(sockets, "no-session-bus")}`,
      LANG: "C.UTF-8",
      TZ: "UTC",
      ...offlineEnvironment,
      EXECUTOR_DESKTOP_PROFILE_DIR: profileDirectory,
      EXECUTOR_DESKTOP_DATA_DIR: options.dataDirectory,
      ...(port === "setting" ? {} : { EXECUTOR_PORT: "0" }),
      [systemDialogsVariable]: channel,
      ...options.environment,
      ...extra,
    });

    const running = yield* Ref.make(Option.none<Running>());
    const lastPort = yield* Ref.make<"any" | "setting">("any");
    const launches = yield* Ref.make(0);
    const windowStates = new WeakMap<Page, DesktopWindow>();

    const current = Ref.get(running).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(failed("reach the desktop app", "the desktop app is not running")),
          onSome: (state: Running) => Effect.succeed(state),
        }),
      ),
    );

    const explain = (page: Page) => (error: JourneyStepFailed) =>
      Effect.gen(function* () {
        const tree = yield* Effect.promise(() =>
          page
            .locator("body")
            .ariaSnapshot()
            .then((snapshot) => options.normaliser.text(snapshot))
            .catch(() => "(the window had no accessibility tree)"),
        );
        yield* fs
          .writeFileString(path.join(options.directory, "failure.aria.yml"), `${tree}\n`)
          .pipe(Effect.ignore);
        yield* Effect.promise(() =>
          page
            .screenshot({ path: path.join(options.directory, "failure.png") })
            .catch(() => undefined),
        );
        const shown = tree.split("\n");
        return yield* new JourneyStepFailed({
          surface: error.surface,
          step: error.step,
          detail: [
            error.detail,
            `The window at ${options.normaliser.text(page.isClosed() ? "(closed)" : page.url()).slice(0, 120)} showed:`,
            ...shown.slice(0, 40),
          ].join("\n"),
        });
      });

    const wrap = (page: Page): DesktopWindow => {
      const known = windowStates.get(page);
      if (known !== undefined) return known;
      const settled = promise("wait for the window to settle", async () => {
        if (dashboardPage(page)) await page.locator(settledSelector).waitFor({ state: "attached" });
        else await page.waitForLoadState("load");
        await page.evaluate(renderingSettled);
      });
      const read = <A>(step: string, action: (page: Page) => Promise<A>) =>
        note(step).pipe(
          Effect.andThen(
            promise(`${step}: wait for the page to hydrate`, async () => {
              if (dashboardPage(page))
                await page.locator(hydratedSelector).waitFor({ state: "attached" });
            }),
          ),
          Effect.andThen(promise(step, () => action(page))),
          Effect.catchTag("JourneyStepFailed", explain(page)),
        );
      const shown: DesktopWindow = {
        kind: "window",
        page,
        read,
        act: (step, action) => read(step, action).pipe(Effect.asVoid),
        settled,
        navigates: <A, E, R>(step: string, action: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            const navigated = page.waitForEvent("framenavigated", {
              predicate: (frame) => frame === page.mainFrame(),
              timeout: scaled(journeyDefaults.stepWithinSeconds) * 1000,
            });
            navigated.catch(() => undefined);
            const result = yield* action;
            yield* note(`${step}: wait for the window to load another page`);
            yield* promise(`${step}: see the window load another page`, () => navigated).pipe(
              Effect.catchTag("JourneyStepFailed", explain(page)),
            );
            return result;
          }),
        actClosing: (step, action) =>
          note(step).pipe(
            Effect.andThen(
              promise(step, async () => {
                const closing = page.waitForEvent("close", { timeout: 0 }).then(() => undefined);
                await action(page).catch((error: unknown) => {
                  if (!page.isClosed()) throw error;
                });
                await closing;
              }),
            ),
            (effect) => within(step, effect),
            Effect.catchTag("JourneyStepFailed", explain(page)),
          ),
        closed: note("see the window close").pipe(
          Effect.andThen(
            within(
              "see the window close",
              promise("see the window close", () =>
                page.isClosed()
                  ? Promise.resolve()
                  : page.waitForEvent("close", { timeout: 0 }).then(() => undefined),
              ),
            ),
          ),
        ),
      };
      windowStates.set(page, shown);
      return shown;
    };

    const problems = yield* Ref.make<ReadonlyArray<string>>([]);
    const problem = (text: string) =>
      note(`problem: ${text}`).pipe(Effect.andThen(Ref.update(problems, (all) => [...all, text])));
    const saving = (what: string, save: () => Promise<unknown>) =>
      Effect.promise(() => save().catch(() => undefined)).pipe(
        Effect.timeoutOption(`${scaled(evidenceWithinSeconds)} seconds`),
        Effect.flatMap((saved) =>
          Option.isSome(saved)
            ? Effect.void
            : note(`gave up saving ${what} after ${scaledText(evidenceWithinSeconds)}`),
        ),
      );

    const stopTracing = (state: Running) =>
      Effect.suspend(() => {
        if (!state.traced) return Effect.void;
        state.traced = false;
        return saving("the trace", () =>
          state.application.context().tracing.stop({
            path: path.join(root, `launch-${state.launch}-${evidenceFiles.trace}`),
          }),
        );
      });

    // external: Node runs an inspector command as a V8 interrupt, which can land inside its timer loop between checking a due timer and calling it; a quit there that cancels the timer makes Node throw "timer._onTimeout is not a function". The quit is therefore deferred to an ordinary task.
    const stopRunning = (state: Running) =>
      Effect.gen(function* () {
        const launch = `launch-${state.launch}`;
        yield* stopTracing(state);
        yield* note(`stop the desktop app (launch ${state.launch})`);
        const outcome = yield* stopProcess(
          {
            exit: state.exit,
            hasExited: state.hasExited,
            askToQuit: Effect.promise(() =>
              state.application
                .evaluate(({ app }) => {
                  setImmediate(() => app.quit());
                })
                .catch(() => undefined),
            ),
            kill: () => {
              if (state.pid === undefined || state.pid <= 0) return;
              try {
                process.kill(-state.pid, "SIGKILL");
              } catch {
                try {
                  process.kill(state.pid, "SIGKILL");
                } catch {}
              }
            },
          },
          scaled(quitWithinSeconds) * 1000,
        );
        if (outcome.kind === "still running") {
          const output = Buffer.concat(state.output)
            .toString("utf8")
            .trimEnd()
            .split("\n")
            .slice(-30)
            .join("\n");
          yield* problem(
            [
              `the desktop app (launch ${state.launch}, pid ${state.pid ?? "unknown"}) was asked to quit and its process was still running ${scaledText(quitWithinSeconds)} later; the stop waited for that process to exit.`,
              Option.match(outcome.killed, {
                onNone: () =>
                  state.pid === undefined || state.pid <= 0
                    ? "Its pid is unknown, so it could not be killed."
                    : "It was killed and had not exited 5 seconds later.",
                onSome: (exit) => `It was killed (${exit.signal ?? exit.code}).`,
              }),
              "The app's last output:",
              indented(options.normaliser.text(output), "  "),
            ].join("\n"),
          );
        } else yield* note(`the desktop app exited (${outcome.exit.signal ?? outcome.exit.code})`);
        yield* saving("the app's connection", () => state.application.close());
        const ended = outcome.kind === "exited" || Option.isSome(outcome.killed);
        const unclosed = ended
          ? yield* unclosedOutput(
              state.outputClosed,
              scaled(evidenceWithinSeconds) * 1000,
              scaledText(evidenceWithinSeconds),
            )
          : Option.none<string>();
        if (Option.isSome(unclosed))
          yield* problem(`the desktop app (launch ${state.launch}): ${unclosed.value}`);
        const uncaught = uncaughtErrors(Buffer.concat(state.errors).toString("utf8"));
        if (uncaught.length > 0)
          yield* problem(
            `the desktop app (launch ${state.launch}) had an uncaught error:\n${indented(
              options.normaliser.text(uncaught.join("\n")),
              "  ",
            )}`,
          );
        for (const [index, page] of [...new Set(state.pages)].entries()) {
          const video = page.video();
          if (video !== null)
            yield* saving(`window ${index + 1}'s video`, () =>
              video.saveAs(path.join(root, `${launch}-window-${index + 1}.webm`)),
            );
        }
        yield* fs
          .remove(path.join(root, `video-raw-${state.launch}`), { recursive: true, force: true })
          .pipe(Effect.ignore);
        yield* Ref.set(running, Option.none());
      });

    yield* Effect.addFinalizer(() =>
      Ref.get(running).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (state: Running) => stopRunning(state),
          }),
        ),
        Effect.andThen(Ref.get(steps)),
        Effect.flatMap((all) =>
          fs
            .writeFileString(path.join(root, evidenceFiles.steps), `${all.join("\n")}\n`)
            .pipe(Effect.ignore),
        ),
        Effect.andThen(Ref.get(shownToSystem)),
        Effect.flatMap((all) =>
          fs
            .writeFileString(
              path.join(options.directory, evidenceFiles.transcript),
              all.length === 0
                ? "The app showed no dialog, chose no menu item and handed nothing to the system.\n"
                : `${all.join("\n")}\n`,
            )
            .pipe(Effect.ignore),
        ),
      ),
    );

    const start = (chosen: DesktopStartOptions = {}) =>
      Effect.gen(function* () {
        if (Option.isSome(yield* Ref.get(running)))
          return yield* failed("start the desktop app", "the desktop app is already running");
        const launch = yield* Ref.updateAndGet(launches, (count) => count + 1);
        yield* Ref.set(lastPort, chosen.port ?? "any");
        yield* note(`start the desktop app (launch ${launch})`);
        writeLog(`--- launch ${launch}\n`);
        const application = yield* promise("start the desktop app", () =>
          _electron.launch({
            executablePath: executable,
            args: [desktopApp, ...(chosen.arguments ?? []), ...(chosen.links ?? [])],
            cwd: options.checkout,
            env: environment(chosen.environment ?? {}, chosen.port ?? "any"),
            recordVideo: {
              dir: path.join(root, `video-raw-${launch}`),
              size: journeyDefaults.viewport,
            },
            timeout: scaled(journeyDefaults.stepWithinSeconds) * 1000,
            chromiumSandbox: true,
          }),
        );
        const child = application.process();
        const output: Array<Buffer> = [];
        const errors: Array<Buffer> = [];
        const kept = (into: Array<Buffer>) => (chunk: Buffer | string) => {
          const bytes = Buffer.from(chunk);
          into.push(bytes);
          if (into !== output) output.push(bytes);
          writeLog(chunk);
        };
        child.stdout?.on("data", kept(output));
        child.stderr?.on("data", kept(errors));
        const outputClosed = new Promise<void>((resolve) => child.once("close", () => resolve()));
        const exit = new Promise<DesktopExit>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null)
            resolve({ code: child.exitCode, signal: child.signalCode });
          else child.once("exit", (code, signal) => resolve({ code, signal }));
        });
        const state: Running = {
          application,
          exit,
          pid: child.pid,
          hasExited: () => child.exitCode !== null || child.signalCode !== null,
          output,
          errors,
          outputClosed,
          launch,
          pages: [],
          traced: false,
        };
        application.on("window", (page) => state.pages.push(page));
        state.pages.push(...application.windows());
        yield* Ref.set(running, Option.some(state));
        yield* promise("prepare the desktop windows", async () => {
          application.context().setDefaultTimeout(scaled(localDefaults.readyWithinSeconds) * 1000);
          application
            .context()
            .setDefaultNavigationTimeout(scaled(localDefaults.readyWithinSeconds) * 1000);
          await application.context().addInitScript({ content: installStillness });
          await application
            .context()
            .tracing.start({ screenshots: true, snapshots: true, sources: false });
          state.traced = true;
        });
        const first = yield* within(
          "see the desktop app's first window",
          promise("see the desktop app's first window", () =>
            application.firstWindow({ timeout: 0 }),
          ),
        );
        return wrap(first);
      });

    const shown = (application: ElectronApplication, page: Page, step: string) =>
      within(
        `${step}: see the window shown`,
        promise(`${step}: see the window shown`, async () => {
          const window = await application.browserWindow(page);
          await window.evaluate(
            (shownWindow) =>
              new Promise<void>((resolve) => {
                if (shownWindow.isDestroyed() || shownWindow.isVisible()) resolve();
                else shownWindow.once("show", () => resolve());
              }),
          );
        }),
      );

    const opens = <E, R>(step: string, action: Effect.Effect<unknown, E, R>) =>
      Effect.gen(function* () {
        const { application } = yield* current;
        const before = new Set(application.windows());
        const waiting = application.waitForEvent("window", {
          predicate: (page) => !before.has(page),
          timeout: scaled(journeyDefaults.stepWithinSeconds) * 1000,
        });
        waiting.catch(() => undefined);
        yield* action;
        const page = yield* promise(`${step}: see the window it opens`, () => waiting);
        yield* note(`${step}: a window opened`);
        yield* shown(application, page, step);
        return wrap(page);
      });

    const window = Effect.gen(function* () {
      const { application } = yield* current;
      const page = application
        .windows()
        .filter((open) => !open.isClosed())
        .at(-1);
      if (page === undefined) return yield* failed("find the desktop window", "no window is open");
      return wrap(page);
    });

    const titled = (title: string | RegExp) => async (page: Page) => {
      if (page.isClosed()) return false;
      await page.waitForLoadState("load").catch(() => undefined);
      const shown = page.isClosed() ? undefined : await page.title().catch(() => undefined);
      return (
        shown !== undefined && (typeof title === "string" ? shown === title : title.test(shown))
      );
    };

    const windowTitled = (title: string | RegExp) =>
      Effect.gen(function* () {
        const step = `see the window ${typeof title === "string" ? quoted(title) : String(title)}`;
        yield* note(step);
        const { application } = yield* current;
        const waiting = application.waitForEvent("window", {
          predicate: titled(title),
          timeout: scaled(journeyDefaults.stepWithinSeconds) * 1000,
        });
        waiting.catch(() => undefined);
        for (const page of application.windows())
          if (yield* promise(step, () => titled(title)(page))) {
            yield* shown(application, page, step);
            return wrap(page);
          }
        const page = yield* promise(step, () => waiting);
        yield* shown(application, page, step);
        return wrap(page);
      });

    const at = (menuPath: ReadonlyArray<string>): DesktopMenu => ({ kind: "menu", path: menuPath });

    const structure = (menuPath: ReadonlyArray<string> = []) =>
      Effect.gen(function* () {
        const { application } = yield* current;
        const entries = yield* readApplicationMenu(application);
        if (menuPath.length === 0) return menuText(entries);
        const found = findPath(entries, menuPath);
        if (Option.isNone(found) || found.value.submenu === null)
          return yield* failed(
            `read the menu ${menuPath.join(" › ")}`,
            `the application menu has no menu ${menuPath.join(" › ")}:\n${menuText(entries)}`,
          );
        return menuText([found.value]);
      });

    const choose = (menuPath: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const step = `choose ${menuPath.join(" › ")}`;
        yield* note(step);
        const { application } = yield* current;
        const entries = yield* readApplicationMenu(application);
        yield* record(desktopEvidence.menus, `$ ${step}\n${menuText(entries)}`);
        const outcome = yield* within(
          step,
          promise(step, () =>
            application.evaluate(({ Menu }, labels) => {
              const menu = Menu.getApplicationMenu();
              if (menu === null) return "the app has no application menu";
              let items = menu.items;
              let chosen: Electron.MenuItem | undefined;
              for (const [index, label] of labels.entries()) {
                chosen = items.find((item) => item.label === label);
                if (chosen === undefined) return `there is no item ${label}`;
                if (!chosen.visible) return `${label} is hidden`;
                if (!chosen.enabled) return `${label} is disabled`;
                if (index < labels.length - 1) {
                  if (!chosen.submenu) return `${label} has no submenu`;
                  items = chosen.submenu.items;
                }
              }
              if (chosen === undefined) return "no item was named";
              if (chosen.submenu) return `${chosen.label} opens a submenu`;
              // external: deferred out of the inspector's interrupt, as in stopRunning.
              const clicked = chosen;
              setImmediate(() => clicked.click());
              return "chosen";
            }, menuPath),
          ),
        );
        if (outcome !== "chosen")
          return yield* failed(step, `${outcome}. The application menu is:\n${menuText(entries)}`);
      });

    const dialog = Effect.gen(function* () {
      yield* note("see a dialog");
      const next = yield* within("see a dialog", Queue.take(dialogs));
      const answered = yield* Ref.make(next.shown.kind === "error");
      return {
        kind: "dialog",
        shown: next.shown,
        text: options.normaliser.text(dialogText(next.shown)),
        answer: (button: string) =>
          Effect.gen(function* () {
            const step = `answer ${quoted(next.shown.message)} with ${button}`;
            yield* note(step);
            if (yield* Ref.getAndSet(answered, true))
              return yield* failed(step, "the dialog was already answered or needs no answer");
            const response = next.shown.buttons.indexOf(button);
            const shownButtons = next.shown.buttons.length === 0 ? ["OK"] : next.shown.buttons;
            if (!shownButtons.includes(button))
              return yield* failed(
                step,
                `the dialog has no button ${button}:\n${dialogText(next.shown)}`,
              );
            yield* record(desktopEvidence.dialogs, `  answered: ${button}`);
            next.socket.end(
              `${JSON.stringify({ response: Math.max(response, 0), checkboxChecked: false })}\n`,
            );
          }),
      } satisfies DesktopDialog;
    });

    const systemOpen = note("see the app hand something to the system").pipe(
      Effect.andThen(within("see the app hand something to the system", Queue.take(handedOver))),
    );

    const exited = Effect.gen(function* () {
      const state = yield* current;
      const result = yield* within(
        "see the desktop app exit",
        promise("see the desktop app exit", () => state.exit),
      );
      yield* stopRunning(state);
      return result;
    });

    const quit = note("quit the desktop app").pipe(
      Effect.andThen(current),
      Effect.flatMap(stopTracing),
      Effect.andThen(choose(["File", "Quit"])),
      Effect.andThen(exited),
    );

    const openLink = (url: string) =>
      Effect.gen(function* () {
        const step = `open ${url} from the system`;
        yield* note(step);
        writeLog(`--- ${step}\n`);
        return yield* within(
          step,
          Effect.callback<DesktopExit, JourneyStepFailed>((resume) => {
            const child = spawn(executable, [desktopApp, url], {
              cwd: options.checkout,
              env: environment({}, Effect.runSync(Ref.get(lastPort))),
              stdio: ["ignore", "pipe", "pipe"],
              detached: true,
            });
            child.stdout.on("data", writeLog);
            child.stderr.on("data", writeLog);
            child.once("error", (error) => resume(Effect.fail(failed(step, error.message))));
            child.once("exit", (code, signal) => resume(Effect.succeed({ code, signal })));
            return Effect.sync(() => {
              if (child.exitCode !== null || child.signalCode !== null) return;
              try {
                if (child.pid !== undefined && child.pid > 0) process.kill(-child.pid, "SIGKILL");
                else child.kill("SIGKILL");
              } catch {
                child.kill("SIGKILL");
              }
            });
          }),
        );
      });

    const stampAndSave = (id: string, behavior: string, raw: Buffer) =>
      Effect.gen(function* () {
        const stamped = yield* Effect.acquireUseRelease(
          promise("open the stamp page", () =>
            openPersonPage(options.browser, {
              viewport: { width: journeyDefaults.viewport.width, height: 100 },
            }),
          ),
          (stamper) =>
            promise(`stamp ${id}`, async () => {
              await stamper.setContent(stampDocument(raw, options.stamp, id, behavior));
              await stamper.evaluate(renderingSettled);
              return stamper.screenshot({ fullPage: true, animations: "disabled" });
            }),
          (stamper) => Effect.promise(() => stamper.close()),
        );
        yield* fs.writeFile(path.join(checkpoints, `${id}.png`), stamped).pipe(Effect.orDie);
      });

    const treeShot = (id: string, tree: string) =>
      Effect.acquireUseRelease(
        promise(`open the page that draws ${id}`, () =>
          openPersonPage(options.browser, {
            viewport: { width: journeyDefaults.viewport.width, height: 100 },
          }),
        ),
        (drawer) =>
          promise(`draw ${id}`, async () => {
            await drawer.setContent(
              `<!doctype html><html><body style="margin:0;background:#fff;color:#111"><pre style="margin:0;padding:24px;font:14px/1.5 ui-monospace,monospace;white-space:pre-wrap">${tree
                .replaceAll("&", "&amp;")
                .replaceAll("<", "&lt;")
                .replaceAll(">", "&gt;")}</pre></body></html>`,
            );
            await drawer.evaluate(renderingSettled);
            return drawer.screenshot({ fullPage: true, animations: "disabled" });
          }),
        (drawer) => Effect.promise(() => drawer.close()),
      );

    const windowShot = (page: Page) =>
      promise("screenshot the window", () =>
        withShownTextFrozen(page, () =>
          page.screenshot({
            animations: "disabled",
            caret: "hide",
            scale: "css",
            mask: [page.getByText(userCodeText)],
            maskColor: "#8a8a96",
          }),
        ),
      );

    const checkpointTree = (
      id: string,
      behavior: string,
      target: DesktopTarget,
      unordered: string | undefined,
    ) =>
      Effect.gen(function* () {
        switch (target.kind) {
          case "window": {
            yield* target.settled.pipe(Effect.catchTag("JourneyStepFailed", explain(target.page)));
            const snapshot = yield* promise(`read the accessibility tree at ${id}`, () =>
              target.page.locator("body").ariaSnapshot(),
            );
            yield* stampAndSave(id, behavior, yield* windowShot(target.page));
            return redactCodes(
              options.normaliser.text(
                unordered === undefined ? snapshot : sortSiblings(snapshot, unordered),
              ),
            );
          }
          case "dialog": {
            const parent = yield* window.pipe(Effect.option);
            if (Option.isSome(parent)) {
              const shot = yield* windowShot(parent.value.page).pipe(Effect.option);
              if (Option.isSome(shot)) yield* stampAndSave(id, behavior, shot.value);
            }
            return target.text;
          }
          case "menu":
            return options.normaliser.text(yield* structure(target.path));
          case "windows": {
            const { application } = yield* current;
            const titles = yield* promise(`read the open windows at ${id}`, () =>
              application.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows()
                  .filter((shown) => !shown.isDestroyed() && shown.isVisible())
                  .map((shown) => shown.getTitle()),
              ),
            );
            return options.normaliser.text(
              titles
                .toSorted()
                .map((title) => `- window ${quoted(title)}`)
                .join("\n"),
            );
          }
        }
      });

    const checkpoint = (
      id: string,
      behavior: string,
      target: DesktopTarget,
      unordered?: string,
      masked: ReadonlyArray<{ readonly text: string; readonly as: string }> = [],
    ) =>
      Effect.gen(function* () {
        yield* note(`checkpoint ${id} (${behavior})`);
        const tree = masked.reduce(
          (shown, mask) => (mask.text === "" ? shown : shown.replaceAll(mask.text, mask.as)),
          yield* checkpointTree(id, behavior, target, unordered),
        );
        yield* fs
          .writeFileString(path.join(checkpoints, `${id}.aria.yml`), `${tree}\n`)
          .pipe(Effect.orDie);
        const pictured = yield* fs
          .exists(path.join(checkpoints, `${id}.png`))
          .pipe(Effect.orElseSucceed(() => false));
        if (!pictured) yield* stampAndSave(id, behavior, yield* treeShot(id, tree));
        return { id, behavior, tree } satisfies Checkpoint;
      });

    const finish = Effect.gen(function* () {
      const state = yield* Ref.get(running);
      if (Option.isSome(state)) yield* stopRunning(state.value);
      const found = yield* Ref.getAndSet(problems, []);
      if (found.length > 0) return yield* failed("quit the desktop app", found.join("\n"));
    });

    const unread = Effect.gen(function* () {
      const shown = yield* Queue.clear(dialogs);
      const handed = yield* Queue.clear(handedOver);
      return [
        ...shown.map((entry) => `a dialog nobody read:\n${dialogText(entry.shown)}`),
        ...handed.map((target) => `the app handed ${target} to the system, and nobody looked`),
      ];
    });

    return {
      home,
      downloads,
      dataDirectory: options.dataDirectory,
      profileDirectory,
      start,
      window,
      windows: { kind: "windows" },
      windowTitled,
      opens,
      menu: { structure, choose, at },
      dialog,
      systemOpen,
      openLink,
      quit,
      exited,
      checkpoint,
      unread,
      finish,
    } satisfies DesktopDriver;
  });
