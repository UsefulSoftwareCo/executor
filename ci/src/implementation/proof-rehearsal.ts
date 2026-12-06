import { Effect, FileSystem, Path, Schema } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { chromium, type Page } from "playwright-core";
import { type EvidencePlan, type ItemResult } from "../contracts/proof-evidence.ts";
import type { Check, Size, Timing } from "../contracts/proof-manifest.ts";
import { commitOf, git } from "./proof-git.ts";

export const RehearsalScenario = Schema.Literals(["all-pass", "mixed", "inconclusive"]);
export type RehearsalScenario = typeof RehearsalScenario.Type;

export class RehearsalFailed extends Schema.TaggedError<RehearsalFailed>()("RehearsalFailed", {
  message: Schema.String,
}) {}

type Variant = "base" | "head";

const settingsPage = (variant: Variant, options: { readonly overlap: boolean }) => `<!doctype html>
<html><head><meta charset="utf-8"><style>
body { margin:0; font:15px/1.4 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; background:#f6f7f9; color:#1f2328; }
nav { background:#1f2937; color:#fff; padding:12px 18px; font-weight:600; display:flex; justify-content:space-between; }
nav span { font-weight:400; opacity:.8; }
main { max-width:640px; margin:24px auto; padding:0 16px; }
.card { background:#fff; border:1px solid #d0d7de; border-radius:10px; padding:18px; margin-bottom:16px; }
h1 { font-size:20px; margin:0 0 4px; } p { color:#59636e; margin:0 0 14px; }
label { display:block; font-weight:600; margin:12px 0 4px; }
input, select { width:100%; box-sizing:border-box; padding:8px 10px; border:1px solid #d0d7de; border-radius:6px; font:inherit; }
.actions { display:flex; justify-content:flex-end; margin-top:16px; ${options.overlap ? "margin-top:-28px;" : ""} }
button { background:#1f883d; color:#fff; border:0; border-radius:6px; padding:8px 16px; font:inherit; font-weight:600; }
.new { outline:2px solid #2da44e33; }
.toast { display:none; position:fixed; bottom:16px; left:50%; transform:translateX(-50%); background:#1f2328; color:#fff; padding:10px 16px; border-radius:8px; }
.toast.show { display:block; }
</style></head><body>
<nav>Acme Demo <span>demo-user@example.test</span></nav>
<main>
  <div class="card">
    <h1>Connection settings</h1>
    <p>Fixture workspace “demo”. All data on this page is synthetic.</p>
    <label for="name">Connection name</label><input id="name" value="Demo weather API">
    <label for="timeout">Timeout (seconds)</label><input id="timeout" value="30">
    ${
      variant === "head"
        ? `<div class="new"><label for="retry">Retry policy</label>
    <select id="retry"><option>No retries</option><option selected>Retry 3 times with backoff</option></select></div>`
        : ""
    }
    <div class="actions"><button id="save" onclick="document.getElementById('toast').classList.add('show')">Save</button></div>
  </div>
</main>
<div id="toast" class="toast">Saved${variant === "head" ? " · retry policy: 3 attempts" : ""}</div>
</body></html>`;

const sourcesPage = `<!doctype html>
<html><head><meta charset="utf-8"><style>
body { margin:0; font:15px/1.4 -apple-system, "Segoe UI", Helvetica, Arial, sans-serif; background:#f6f7f9; color:#1f2328; }
nav { background:#1f2937; color:#fff; padding:12px 18px; font-weight:600; }
main { max-width:640px; margin:24px auto; padding:0 16px; }
li { background:#fff; border:1px solid #d0d7de; border-radius:8px; padding:12px; margin:8px 0; list-style:none; }
ul { padding:0; }
</style></head><body><nav>Acme Demo</nav><main><h1>Sources</h1><ul>
<li>Demo weather API · OpenAPI · 12 tools</li><li>Fixture CRM · GraphQL · 8 tools</li><li>Sample notes · MCP · 4 tools</li>
</ul></main></body></html>`;

const surfaceBase: ReadonlyArray<readonly [string, string]> = [
  [
    "http.txt",
    [
      "GET /v1/connections -> 200 ConnectionList",
      "GET /v1/connections/{id} -> 200 Connection",
      "PATCH /v1/connections/{id} body ConnectionUpdate{name?,timeoutSeconds?} -> 200 Connection",
      "PATCH /v1/connections/{id} -> 404 ConnectionNotFound",
    ].join("\n"),
  ],
  [
    "mcp.txt",
    [
      "tool connections.get input {id} output Connection",
      "tool connections.list input {} output ConnectionList",
    ].join("\n"),
  ],
  [
    "cli.txt",
    [
      "executor connections list [--json]",
      "executor connections set <id> [--name <text>] [--timeout <seconds>]",
    ].join("\n"),
  ],
];

const surfaceHead: ReadonlyArray<readonly [string, string]> = [
  [
    "http.txt",
    [
      "GET /v1/connections -> 200 ConnectionList",
      "GET /v1/connections/{id} -> 200 Connection",
      "PATCH /v1/connections/{id} body ConnectionUpdate{name?,timeoutSeconds?,retryPolicy?} -> 200 Connection",
      "PATCH /v1/connections/{id} -> 404 ConnectionNotFound",
      "PATCH /v1/connections/{id} -> 422 InvalidRetryPolicy",
    ].join("\n"),
  ],
  [
    "mcp.txt",
    [
      "tool connections.get input {id} output Connection",
      "tool connections.list input {} output ConnectionList",
      "tool connections.set_retry input {id,attempts,backoff} output Connection",
    ].join("\n"),
  ],
  [
    "cli.txt",
    [
      "executor connections list [--json]",
      "executor connections set <id> [--name <text>] [--timeout <seconds>] [--retry <attempts>]",
    ].join("\n"),
  ],
];

const cliTranscript = `$ executor connections set demo-weather --retry 3
Updated connection demo-weather
  name          Demo weather API
  timeout       30s
  retry policy  3 attempts, exponential backoff (fixture)

$ executor connections list --json
[{"id":"demo-weather","name":"Demo weather API","retry":{"attempts":3}},{"id":"fixture-crm","name":"Fixture CRM","retry":null}]
`;

const mcpTranscript = {
  session: "fixture-session-0001",
  calls: [
    {
      tool: "connections.set_retry",
      input: { id: "demo-weather", attempts: 3, backoff: "exponential" },
      output: {
        id: "demo-weather",
        name: "Demo weather API",
        retry: { attempts: 3, backoff: "exponential" },
      },
    },
    {
      tool: "connections.get",
      input: { id: "demo-weather" },
      output: { id: "demo-weather", retry: { attempts: 3, backoff: "exponential" } },
    },
  ],
};

const plan: typeof EvidencePlan.Encoded = {
  features: [
    {
      id: "connections.retry",
      title: "Retry policy on connections",
      plannedBecause: [
        "surface:http PATCH /v1/connections/{id}",
        "surface:mcp connections.set_retry",
        "surface:cli executor connections set",
      ],
    },
    { id: "sources.list", title: "Sources list", plannedBecause: ["file:apps/web/src/sources/**"] },
  ],
  items: [
    {
      id: "retry-settings-desktop",
      feature: "connections.retry",
      type: "screenshot-pair",
      surface: "web",
      caption: "Connection settings show the retry policy",
      viewport: "1280x800",
      pair: { expected: "changed" },
    },
    {
      id: "retry-settings-phone",
      feature: "connections.retry",
      type: "screenshot-pair",
      surface: "web",
      caption: "Retry policy on a phone",
      viewport: "390x844",
      pair: { expected: "changed" },
    },
    {
      id: "sources-unchanged",
      feature: "sources.list",
      type: "screenshot-pair",
      surface: "web",
      caption: "Sources list is unchanged",
      viewport: "1280x800",
      pair: { expected: "unchanged" },
    },
    {
      id: "retry-save-video",
      feature: "connections.retry",
      type: "video",
      surface: "web",
      caption: "Saving a retry policy",
      viewport: "1280x800",
    },
    {
      id: "retry-save-trace",
      feature: "connections.retry",
      type: "trace",
      surface: "web",
      caption: "Trace of saving a retry policy",
    },
    {
      id: "retry-cli",
      feature: "connections.retry",
      type: "cli-transcript",
      surface: "cli",
      caption: "Set the retry policy from the CLI",
    },
    {
      id: "retry-mcp",
      feature: "connections.retry",
      type: "mcp-transcript",
      surface: "mcp",
      caption: "Set and read the retry policy over MCP",
    },
  ],
};

const viewportOf = (value: string) => {
  const [width, height] = value.split("x").map(Number);
  return { width: width!, height: height! };
};

const screenshot = (page: Page, html: string, target: string) =>
  Effect.promise(async () => {
    await page.setContent(html);
    await page.screenshot({ path: target, fullPage: false });
  });

export const writeRehearsalEvidence = (scenario: RehearsalScenario, output: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const evidence = path.join(output, "evidence");
    const itemDirectory = (id: string) => path.join(evidence, "items", id);
    for (const item of plan.items)
      yield* fs.makeDirectory(itemDirectory(item.id), { recursive: true });
    const writeResult = (id: string, result: ItemResult) =>
      fs.writeFileString(
        path.join(itemDirectory(id), "result.json"),
        JSON.stringify(result, null, 2),
      );
    const phoneFails = scenario === "mixed";

    const browser = yield* Effect.acquireRelease(
      Effect.promise(() => chromium.launch()),
      (opened) => Effect.promise(() => opened.close()),
    );
    const pages = [
      {
        id: "retry-settings-desktop",
        viewport: "1280x800",
        base: settingsPage("base", { overlap: false }),
        head: settingsPage("head", { overlap: false }),
      },
      {
        id: "retry-settings-phone",
        viewport: "390x844",
        base: settingsPage("base", { overlap: false }),
        head: settingsPage("head", { overlap: phoneFails }),
      },
      { id: "sources-unchanged", viewport: "1280x800", base: sourcesPage, head: sourcesPage },
    ];
    for (const pair of pages) {
      const started = Date.now();
      const page = yield* Effect.promise(() =>
        browser.newPage({ viewport: viewportOf(pair.viewport) }),
      );
      yield* screenshot(page, pair.base, path.join(itemDirectory(pair.id), "before.png"));
      yield* screenshot(page, pair.head, path.join(itemDirectory(pair.id), "after.png"));
      yield* Effect.promise(() => page.close());
      const failed = pair.id === "retry-settings-phone" && phoneFails;
      yield* writeResult(
        pair.id,
        failed
          ? {
              status: "failed",
              detail: "The Save button overlaps the retry policy field at 390 px wide.",
              durationMs: Date.now() - started,
            }
          : { status: "passed", durationMs: Date.now() - started },
      );
    }

    const videoDirectory = path.join(output, "raw-video");
    const recordStarted = Date.now();
    const context = yield* Effect.promise(() =>
      browser.newContext({
        viewport: { width: 1280, height: 800 },
        recordVideo: { dir: videoDirectory, size: { width: 1280, height: 800 } },
      }),
    );
    yield* Effect.promise(() => context.tracing.start({ screenshots: true, snapshots: true }));
    const page = yield* Effect.promise(() => context.newPage());
    const recorded = yield* Effect.promise(async () => {
      await page.setContent(settingsPage("head", { overlap: false }));
      await page.waitForTimeout(600);
      await page.locator("#retry").selectOption({ index: 0 });
      await page.waitForTimeout(400);
      await page.locator("#retry").selectOption({ index: 1 });
      await page.waitForTimeout(400);
      await page.locator("#save").click();
      await page.waitForTimeout(1200);
      await page.screenshot({ path: path.join(itemDirectory("retry-save-video"), "poster.png") });
      await context.tracing.stop({
        path: path.join(itemDirectory("retry-save-trace"), "trace.zip"),
      });
      const video = page.video();
      await context.close();
      return video === null ? undefined : await video.path();
    });
    if (recorded === undefined)
      return yield* new RehearsalFailed({ message: "Playwright recorded no video" });
    const code = yield* spawner.exitCode(
      ChildProcess.make("ffmpeg", [
        "-loglevel",
        "error",
        "-y",
        "-i",
        recorded,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        "-an",
        path.join(itemDirectory("retry-save-video"), "video.mp4"),
      ]),
    );
    if (Number(code) !== 0)
      return yield* new RehearsalFailed({ message: "ffmpeg could not encode the video" });
    const recordedMs = Date.now() - recordStarted;
    yield* writeResult("retry-save-video", { status: "passed", durationMs: recordedMs });
    yield* writeResult("retry-save-trace", { status: "passed", durationMs: recordedMs });

    yield* fs.writeFileString(
      path.join(itemDirectory("retry-cli"), "transcript.txt"),
      cliTranscript,
    );
    yield* writeResult("retry-cli", { status: "passed", durationMs: 840 });
    if (scenario === "all-pass") {
      yield* fs.writeFileString(
        path.join(itemDirectory("retry-mcp"), "transcript.json"),
        JSON.stringify(mcpTranscript, null, 2),
      );
      yield* writeResult("retry-mcp", { status: "passed", durationMs: 1310 });
    }

    yield* fs.writeFileString(path.join(evidence, "plan.json"), JSON.stringify(plan, null, 2));
    const checks: ReadonlyArray<Check> = [
      { name: "typecheck", status: "passed", durationMs: 48200 },
      { name: "lint", status: "passed", durationMs: 9100 },
      { name: "unit tests", status: "passed", durationMs: 31800 },
    ];
    const timings: ReadonlyArray<Timing> = [
      { name: "Settings page load, median of 5", baseMs: 412, headMs: 398 },
      { name: "CLI cold start, median of 5", baseMs: 180, headMs: 180 },
    ];
    const sizes: ReadonlyArray<Size> = [
      { name: "Web main bundle, gzip", baseBytes: 412000, headBytes: 413900 },
      { name: "CLI binary", baseBytes: 58200000, headBytes: 58200000 },
    ];
    yield* fs.writeFileString(path.join(evidence, "checks.json"), JSON.stringify(checks, null, 2));
    yield* fs.writeFileString(
      path.join(evidence, "timings.json"),
      JSON.stringify(timings, null, 2),
    );
    yield* fs.writeFileString(path.join(evidence, "sizes.json"), JSON.stringify(sizes, null, 2));

    const repository = path.join(output, "surface-repository");
    yield* fs.makeDirectory(path.join(repository, "surface"), { recursive: true });
    const identity = ["-c", "user.name=Proof rehearsal", "-c", "user.email=rehearsal@example.test"];
    yield* git(repository, ["init", "--quiet", "--initial-branch=main"]);
    const commitSurface = (files: ReadonlyArray<readonly [string, string]>, message: string) =>
      Effect.gen(function* () {
        for (const [name, content] of files)
          yield* fs.writeFileString(path.join(repository, "surface", name), `${content}\n`);
        yield* git(repository, ["add", "surface"]);
        yield* git(repository, [...identity, "commit", "--quiet", "-m", message]);
        return yield* commitOf(repository, "HEAD");
      });
    const base = yield* commitSurface(surfaceBase, "Fixture surface at base");
    const head = yield* commitSurface(surfaceHead, "Fixture surface at head");
    return { evidence, surfaceRepository: repository, surfaceBase: base, surfaceHead: head };
  }).pipe(Effect.scoped);
