import { openPersonContext, openPersonPage } from "./person-browser.ts";
import { runStep, type StepGate, type StepKind } from "./step-gate.ts";
import { Deferred, Effect, FileSystem, Path, Redacted, Ref } from "effect";
import { type Browser, chromium, type Page, type Request, type Route } from "playwright";
import {
  BrowserEgressDenied,
  type BrowserDriver,
  type PageOpened,
  type Checkpoint,
  evidenceFiles,
  JourneyStepFailed,
  hostNetworkChanged,
  hydratedSelector,
  networkChangedDetail,
  journeyDefaults,
  settledSelector,
  type Stamp,
} from "../contracts/journey.ts";
import { isLoopbackHost } from "./egress.ts";
import { freshConnectionHeaders } from "./fresh-connections.ts";
import { redactCodes } from "./cli.ts";
import { type Normaliser, shownVolatileText } from "./normalise.ts";
import { scaled } from "../contracts/time-scale.ts";

export const userCodeText = /^\s*[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}\s*$/u;

const stillness = `*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important;scroll-behavior:auto!important}`;

export const installStillness = `(() => {
const add = () => { const style = document.createElement("style"); style.textContent = ${JSON.stringify(stillness)}; document.head.append(style); };
if (document.head) add(); else addEventListener("DOMContentLoaded", add, { once: true });
})();`;

export const renderingSettled = async () => {
  const frames = () =>
    new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  const awaited = (image: HTMLImageElement) => {
    const box = image.getBoundingClientRect();
    return (
      image.loading !== "lazy" ||
      (box.bottom >= 0 && box.top <= innerHeight && box.right >= 0 && box.left <= innerWidth)
    );
  };
  const loaded = (image: HTMLImageElement) =>
    (image.complete
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          image.addEventListener("load", () => resolve(), { once: true });
          image.addEventListener("error", () => resolve(), { once: true });
        })
    ).then(() => image.decode().catch(() => undefined));
  for (;;) {
    await document.fonts.ready;
    const images = [...document.images].filter(awaited);
    await Promise.all(images.map(loaded));
    await frames();
    const now = [...document.images].filter(awaited);
    if (
      document.fonts.status === "loaded" &&
      now.length === images.length &&
      now.every((image, index) => image === images[index] && image.complete)
    )
      return;
  }
};

const freezeShownText = (rules: ReadonlyArray<readonly [string, string]>) => {
  const patterns = rules.map(([source, token]) => [new RegExp(source, "gu"), token] as const);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const frozen: Array<readonly [Text, string]> = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (!(node instanceof Text)) continue;
    const shown = patterns.reduce(
      (text, [pattern, token]) => text.replace(pattern, token),
      node.data,
    );
    if (shown === node.data) continue;
    frozen.push([node, node.data]);
    node.data = shown;
  }
  return frozen;
};

export const withShownTextFrozen = async <A>(page: Page, work: () => Promise<A>) => {
  const frozen = await page.evaluateHandle(freezeShownText, shownVolatileText);
  try {
    await page.evaluate(renderingSettled);
    return await work();
  } finally {
    await frozen.evaluate((entries) => {
      for (const [node, text] of entries) node.data = text;
    });
    await frozen.dispose();
  }
};

const failureText = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n").slice(0, 8).join("\n");

const failure = (step: string) => (error: unknown) =>
  new JourneyStepFailed({ surface: "browser", step, detail: failureText(error) });

const promise = <A>(step: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: failure(step) });

const indentOf = (line: string) => line.length - line.trimStart().length;

export const sortSiblings = (tree: string, items: string) => {
  const lines = tree.split("\n");
  const output: Array<string> = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trimStart().startsWith(`- ${items}`)) {
      output.push(line);
      index += 1;
      continue;
    }
    const indent = indentOf(line);
    const blocks: Array<ReadonlyArray<string>> = [];
    while (
      index < lines.length &&
      indentOf(lines[index]!) === indent &&
      lines[index]!.trimStart().startsWith(`- ${items}`)
    ) {
      const block = [lines[index]!];
      index += 1;
      while (index < lines.length && indentOf(lines[index]!) > indent) {
        block.push(lines[index]!);
        index += 1;
      }
      blocks.push(block);
    }
    output.push(...blocks.toSorted((left, right) => (left[0]! < right[0]! ? -1 : 1)).flat());
  }
  return output.join("\n");
};

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const stampDocument = (image: Buffer, stamp: Stamp, checkpoint: string, behavior: string) =>
  `<!doctype html><html><head><style>
body{margin:0;font:13px/1.4 ui-monospace,monospace;background:#111;color:#eee}
img{display:block;width:${journeyDefaults.viewport.width}px}
footer{display:flex;gap:18px;padding:8px 12px;white-space:nowrap}
b{color:#7dd3fc}
</style></head><body>
<img src="data:image/png;base64,${image.toString("base64")}">
<footer><span>commit <b>${escape(stamp.commit.slice(0, 12))}</b>${stamp.dirty ? " (with uncommitted changes)" : ""}</span><span>behavior <b>${escape(behavior)}</b></span><span>${escape(stamp.journey)} · ${escape(checkpoint)}</span></footer>
</body></html>`;

export const launchBrowser = Effect.acquireRelease(
  promise("launch Chromium", () =>
    chromium.launch({
      args: [
        "--disable-gpu",
        "--font-render-hinting=none",
        "--disable-lcd-text",
        "--force-color-profile=srgb",
        "--disable-partial-raster",
        "--num-raster-threads=1",
        "--disable-skia-runtime-opts",
      ],
    }),
  ),
  (browser) => Effect.promise(() => browser.close()),
);

export type PageRoute = Pick<Route, "fetch" | "fulfill" | "continue" | "abort"> & {
  readonly request: () => Pick<Request, "url" | "method" | "headers" | "resourceType">;
};

export const stylesheetFetch = (request: Pick<Request, "headers">) => ({
  headers: { ...request.headers(), ...freshConnectionHeaders },
});

export const pageRequests = (reachable: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const denied = yield* Ref.make<ReadonlyArray<string>>([]);
    const unserved = yield* Deferred.make<never, string>();
    const handle = async (route: PageRoute) => {
      const request = route.request();
      const url = new URL(request.url());
      if (isLoopbackHost(url.hostname) && request.resourceType() === "stylesheet") {
        const response = await route.fetch(stylesheetFetch(request));
        const body = await response.text();
        return route.fulfill({
          response,
          body: body.replaceAll(/font-display:\s*optional/gu, "font-display:block"),
        });
      }
      if (
        url.protocol === "data:" ||
        url.protocol === "blob:" ||
        isLoopbackHost(url.hostname) ||
        reachable.includes(url.origin)
      )
        return route.continue();
      Effect.runSync(Ref.update(denied, (all) => [...all, url.href]));
      return route.abort("blockedbyclient");
    };
    const unservedFailure = (step: string) =>
      Deferred.await(unserved).pipe(
        Effect.mapError((detail) => new JourneyStepFailed({ surface: "browser", step, detail })),
      );
    return {
      route: (route: PageRoute) =>
        handle(route).catch((error: unknown) => {
          const request = route.request();
          Effect.runSync(
            Deferred.fail(
              unserved,
              `The harness could not pass on the page's request ${request.method()} ${request.url()}: ${failureText(error)}`,
            ),
          );
          return route.abort("failed").catch(() => undefined);
        }),
      watched: <A>(step: string, effect: Effect.Effect<A, JourneyStepFailed>) =>
        Effect.raceFirst(effect, unservedFailure(step)),
      check: (step: string) =>
        Deferred.isDone(unserved).pipe(
          Effect.flatMap((done) => (done ? unservedFailure(step) : Effect.void)),
        ),
      denied: Ref.get(denied),
    };
  });

export const openBrowser = (options: {
  readonly browser: Browser;
  readonly directory: string;
  readonly stamp: Stamp;
  readonly normaliser: Normaliser;
  readonly reachable?: ReadonlyArray<string>;
  readonly product?: string;
  readonly checkpoints?: string;
  readonly hands?: (url: URL) => boolean;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const checkpoints =
      options.checkpoints ?? path.join(options.directory, evidenceFiles.checkpoints);
    const videos = path.join(options.directory, "video-raw");
    yield* fs.makeDirectory(checkpoints, { recursive: true }).pipe(Effect.orDie);
    const steps = yield* Ref.make<ReadonlyArray<string>>([]);
    const stepWaits = yield* Ref.make<
      ReadonlyArray<{
        readonly step: string;
        readonly waitedMs?: number;
        readonly whileLoading?: string;
      }>
    >([]);
    const aborted = yield* Ref.make<ReadonlyArray<string>>([]);
    const poster = yield* Ref.make<string | undefined>(undefined);
    const note = (step: string) => Ref.update(steps, (all) => [...all, step]);
    const requests = yield* pageRequests(options.reachable ?? []);
    const slipped = yield* Ref.make<ReadonlyArray<string>>([]);
    let handTo: ((url: string) => void) | undefined;
    const hands = options.hands;
    const handOff = async (route: Route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (
        hands === undefined ||
        !request.isNavigationRequest() ||
        request.frame().parentFrame() !== null ||
        !isLoopbackHost(url.hostname)
      )
        return route.fallback();
      const handed = (to: URL) => {
        const take = handTo;
        if (take === undefined) Effect.runSync(Ref.update(slipped, (all) => [...all, to.href]));
        else take(to.href);
        return route.abort("aborted");
      };
      if (hands(url)) return handed(url);
      const response = await route.fetch({
        maxRedirects: 0,
        headers: { ...request.headers(), ...freshConnectionHeaders },
      });
      const location = response.headers()["location"];
      const target =
        response.status() >= 300 && response.status() < 400 && location !== undefined
          ? new URL(location, url)
          : undefined;
      if (target !== undefined && hands(target)) return handed(target);
      return route.fulfill({ response });
    };

    const context = yield* Effect.acquireRelease(
      promise("open a browser context", async () => {
        const opened = await openPersonContext(options.browser, {
          viewport: journeyDefaults.viewport,
          deviceScaleFactor: 1,
          locale: journeyDefaults.locale,
          timezoneId: journeyDefaults.timezoneId,
          colorScheme: "light",
          reducedMotion: "reduce",
          serviceWorkers: "block",
          permissions: ["clipboard-read", "clipboard-write"],
          recordVideo: { dir: videos, size: journeyDefaults.viewport },
        });
        opened.setDefaultTimeout(scaled(journeyDefaults.actionWithinSeconds) * 1000);
        opened.setDefaultNavigationTimeout(scaled(journeyDefaults.actionWithinSeconds) * 1000);
        await opened.addInitScript({ content: installStillness });
        await opened.route("**/*", requests.route);
        if (hands !== undefined) await opened.route("**/*", handOff);
        await opened.tracing.start({ screenshots: true, snapshots: true, sources: false });
        return opened;
      }),
      (opened) =>
        Effect.gen(function* () {
          const video = opened.pages()[0]?.video() ?? undefined;
          yield* Effect.promise(() =>
            opened.tracing.stop({ path: path.join(options.directory, evidenceFiles.trace) }),
          );
          yield* Effect.promise(() => opened.close());
          if (video !== undefined)
            yield* Effect.promise(() =>
              video.saveAs(path.join(options.directory, evidenceFiles.video)),
            );
          yield* fs.remove(videos, { recursive: true, force: true }).pipe(Effect.ignore);
          const last = yield* Ref.get(poster);
          if (last !== undefined)
            yield* fs
              .copyFile(last, path.join(options.directory, "poster.png"))
              .pipe(Effect.ignore);
          yield* fs
            .writeFileString(
              path.join(options.directory, evidenceFiles.stepWaits),
              `${JSON.stringify(yield* Ref.get(stepWaits), null, 2)}\n`,
            )
            .pipe(Effect.ignore);
          yield* fs
            .writeFileString(
              path.join(options.directory, evidenceFiles.steps),
              `${(yield* Ref.get(steps)).join("\n")}\n`,
            )
            .pipe(Effect.ignore);
        }),
    );
    let page: Page = yield* promise("open a page", () => context.newPage());
    context.on("requestfailed", (request) => {
      const reason = request.failure()?.errorText ?? "";
      if (reason.includes("ERR_NETWORK_CHANGED"))
        Effect.runSync(Ref.update(aborted, (all) => [...all, request.url()]));
    });
    if (hands !== undefined)
      context.on("request", (request) => {
        if (
          request.redirectedFrom() !== null &&
          request.isNavigationRequest() &&
          request.frame().parentFrame() === null &&
          hands(new URL(request.url()))
        )
          Effect.runSync(Ref.update(slipped, (all) => [...all, request.url()]));
      });

    const watched = requests.watched;

    const egress = (step: string) =>
      Effect.gen(function* () {
        yield* requests.check(step);
        const changed = yield* Ref.get(aborted);
        if (changed.length > 0)
          return yield* new JourneyStepFailed({
            surface: "browser",
            step: hostNetworkChanged,
            detail: networkChangedDetail(changed),
          });
        const loose = yield* Ref.get(slipped);
        if (loose.length > 0)
          return yield* new JourneyStepFailed({
            surface: "browser",
            step,
            detail: `The page loaded ${loose.join(", ")}, which this client takes over instead of loading; only a navigation the harness routes, not a redirect after it or one the page starts by itself, is handed to the client`,
          });
        const urls = yield* requests.denied;
        if (urls.length === 0) return;
        const error = new BrowserEgressDenied({ urls });
        return yield* new JourneyStepFailed({
          surface: "browser",
          step: "egress",
          detail: error.message,
        });
      });

    const settled = watched(
      "wait for the page to settle",
      promise("wait for the page to settle", async () => {
        await page.locator(settledSelector).waitFor({ state: "attached" });
        await page.evaluate(renderingSettled);
      }),
    ).pipe(Effect.andThen(egress("wait for the page to settle")));

    const explain = (error: JourneyStepFailed) =>
      Effect.gen(function* () {
        const tree = yield* Effect.promise(() =>
          page
            .locator("body")
            .ariaSnapshot()
            .then((snapshot) => options.normaliser.text(snapshot))
            .catch(() => "(the page had no accessibility tree)"),
        );
        yield* fs
          .writeFileString(path.join(options.directory, "failure.aria.yml"), `${tree}\n`)
          .pipe(Effect.ignore);
        yield* Effect.promise(() =>
          page
            .screenshot({
              path: path.join(options.directory, "failure.png"),
              animations: "disabled",
            })
            .catch(() => undefined),
        );
        const shown = tree.split("\n");
        const changed = yield* Ref.get(aborted);
        return yield* new JourneyStepFailed({
          surface: error.surface,
          step: changed.length === 0 ? error.step : hostNetworkChanged,
          detail: [
            ...(changed.length === 0
              ? []
              : [networkChangedDetail(changed), `While: ${error.step}`]),
            error.detail,
            `The page at ${options.normaliser.text(page.url())} showed:`,
            ...shown.slice(0, 40),
            ...(shown.length > 40 ? [`… ${shown.length - 40} more lines in failure.aria.yml`] : []),
          ].join("\n"),
        });
      });

    let productOrigin: string | undefined =
      options.product === undefined ? undefined : new URL(options.product).origin;
    const gate: StepGate = {
      page: {
        url: () => page.url(),
        isSettled: async () => (await page.locator(settledSelector).count()) > 0,
        untilSettled: () => page.locator(settledSelector).waitFor({ state: "attached" }),
        untilHydrated: () => page.locator(hydratedSelector).waitFor({ state: "attached" }),
      },
      productOrigin: () => productOrigin,
      now: () => Date.now(),
      record: (wait) => Effect.runSync(Ref.update(stepWaits, (all) => [...all, wait])),
    };

    const stepOn = <A>(
      kind: StepKind,
      step: string,
      action: (page: Page) => Promise<A>,
      because?: string,
    ) =>
      note(step).pipe(
        Effect.andThen(
          watched(
            step,
            promise(step, () => runStep(gate, kind, step, () => action(page), because)),
          ),
        ),
        Effect.tap(() => egress(step)),
        Effect.catchTag("JourneyStepFailed", explain),
      );

    const read = <A>(step: string, action: (page: Page) => Promise<A>) =>
      stepOn("read", step, action);

    const act = (step: string, action: (page: Page) => Promise<unknown>) =>
      stepOn("act", step, action).pipe(Effect.asVoid);

    const readWhileLoading = <A>(
      step: string,
      because: string,
      action: (page: Page) => Promise<A>,
    ) => stepOn("readWhileLoading", step, action, because);

    const actWhileLoading = (
      step: string,
      because: string,
      action: (page: Page) => Promise<unknown>,
    ) => stepOn("actWhileLoading", step, action, because).pipe(Effect.asVoid);

    const opening = async (url: string): Promise<PageOpened> => {
      let handedTo: string | undefined;
      const take = (to: string) => {
        handedTo = to;
      };
      handTo = take;
      try {
        const response = await page.goto(url).catch((error: unknown) => {
          if (handedTo === undefined) throw error;
          return null;
        });
        return handedTo === undefined
          ? { kind: "loaded", status: response?.status() ?? 0 }
          : { kind: "handed", url: handedTo };
      } finally {
        if (handTo === take) handTo = undefined;
      }
    };

    const open = (step: string, url: string) =>
      note(step).pipe(
        Effect.andThen(
          watched(
            step,
            promise(step, () => opening(url)),
          ),
        ),
        Effect.tap(() => egress(step)),
        Effect.catchTag("JourneyStepFailed", explain),
      );

    const followTab = (step: string, action: (page: Page) => Promise<unknown>) =>
      stepOn("act", step, async (current) => {
        const [opened] = await Promise.all([context.waitForEvent("page"), action(current)]);
        await opened.waitForLoadState("domcontentloaded");
        page = opened;
      }).pipe(Effect.asVoid);

    const signIn = (link: Redacted.Redacted<string>) =>
      note("open the sign-in link").pipe(
        Effect.andThen(
          Effect.sync(() => {
            productOrigin = new URL(Redacted.value(link)).origin;
          }),
        ),
        Effect.andThen(
          watched(
            "open the sign-in link",
            promise("open the sign-in link", () => page.goto(Redacted.value(link))),
          ),
        ),
        Effect.andThen(settled),
        Effect.catchTag("JourneyStepFailed", explain),
      );

    const checkpoint = (id: string, behavior: string, unordered?: string) =>
      Effect.gen(function* () {
        yield* note(`checkpoint ${id} (${behavior})`);
        yield* settled.pipe(Effect.catchTag("JourneyStepFailed", explain));
        const snapshot = yield* promise(`read the accessibility tree at ${id}`, () =>
          page.locator(settledSelector).locator("body").ariaSnapshot(),
        );
        const tree = redactCodes(
          options.normaliser.text(
            unordered === undefined ? snapshot : sortSiblings(snapshot, unordered),
          ),
        );
        yield* fs
          .writeFileString(path.join(checkpoints, `${id}.aria.yml`), `${tree}\n`)
          .pipe(Effect.orDie);
        const raw = yield* promise(`screenshot ${id}`, () =>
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
        const stamped = yield* Effect.acquireUseRelease(
          promise("open the stamp page", async () =>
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
        const file = path.join(checkpoints, `${id}.png`);
        yield* fs.writeFile(file, stamped).pipe(Effect.orDie);
        yield* Ref.set(poster, file);
        return { id, behavior, tree } satisfies Checkpoint;
      });

    const networkChanged = Ref.get(aborted);

    return {
      get page() {
        return page;
      },
      open,
      followTab,
      act,
      read,
      actWhileLoading,
      readWhileLoading,
      signIn,
      settled,
      checkpoint,
      networkChanged,
    } satisfies BrowserDriver;
  });
