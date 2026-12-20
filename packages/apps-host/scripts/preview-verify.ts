import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium, type ConsoleMessage, type Frame } from "playwright";
import { PREVIEW_CSP_HEADER, PREVIEW_SQLITE_PATH } from "../../apps-next/src/preview/entry.ts";
import { previewSqliteScript } from "../src/node/preview-sqlite.ts";
import type { PageVendorSet } from "../src/worker/page-built-in.ts";
import type { BuiltPreview } from "../src/worker/preview-build.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const appsNext = path.resolve(here, "../../apps-next");
const vendorRoot = path.join(appsNext, "node_modules");

const walk = (root: string, relative = ""): Array<string> =>
  readdirSync(path.join(root, relative), { withFileTypes: true }).flatMap((entry) => {
    const next = relative === "" ? entry.name : `${relative}/${entry.name}`;
    if (entry.name === "node_modules" || entry.name === ".git") return [];
    return entry.isDirectory() ? walk(root, next) : [next];
  });

const textFile = (file: string) => /\.(?:[cm]?[jt]sx?|json|sql|md|html|css|svg|txt)$/u.test(file);

const appFiles = (appDir: string) =>
  Object.fromEntries(
    walk(appDir)
      .filter(textFile)
      .filter((file) => !file.endsWith(".test.ts"))
      .map((file) => [file, readFileSync(path.join(appDir, file), "utf8")]),
  );

const appsPackage = () => {
  const files: Record<string, string> = {
    "package.json": readFileSync(path.join(appsNext, "package.json"), "utf8"),
  };
  for (const file of walk(path.join(appsNext, "src")))
    if (file.endsWith(".ts") || file.endsWith(".css"))
      files[`src/${file}`] = readFileSync(path.join(appsNext, "src", file), "utf8");
  return files;
};

const shipped = (inside: string) =>
  !inside.endsWith(".map") &&
  !inside.endsWith(".d.ts") &&
  !inside.endsWith(".d.mts") &&
  !inside.startsWith("src/") &&
  !/(?:^|\/)cjs\/[^/]+\.development\.js$/u.test(inside);

const localPageVendor = (): PageVendorSet => {
  const names = ["effect", "react", "react-dom", "scheduler", "@effect/atom-react"];
  const versionOf = (name: string) =>
    (
      JSON.parse(readFileSync(path.join(vendorRoot, name, "package.json"), "utf8")) as {
        readonly version: string;
      }
    ).version;
  return {
    versions: {
      effect: versionOf("effect"),
      react: versionOf("react"),
      "react-dom": versionOf("react-dom"),
      "@effect/atom-react": versionOf("@effect/atom-react"),
    },
    apps: "local",
    css: {},
    packages: Object.fromEntries(
      names.map((name) => [
        name,
        {
          manifest: JSON.parse(readFileSync(path.join(vendorRoot, name, "package.json"), "utf8")),
          files: walk(path.join(vendorRoot, name)).filter(shipped),
        },
      ]),
    ),
  };
};

const until = async <A>(read: () => Promise<A>, done: (value: A) => boolean, what: string) => {
  const started = Date.now();
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() - started > 30_000) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};

const vendorFile = (file: string) => {
  const local = path.join(vendorRoot, file.replace(/^node_modules\//u, ""));
  return existsSync(local) && statSync(local).isFile() && !file.split("/").includes("..")
    ? readFileSync(local)
    : undefined;
};

const listen = (server: Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(
        `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`,
      );
    }),
  );

const freePort = async () => {
  const probe = createServer();
  const origin = await listen(probe);
  probe.close();
  return Number(new URL(origin).port);
};

const workerdBinary = path.resolve(here, "../../../node_modules/.bin/workerd");

export const buildAppPreview = async (appDir: string): Promise<BuiltPreview> => {
  const files = appFiles(appDir);
  const input: Record<string, string> = { ...files };
  for (const [file, content] of Object.entries(appsPackage()))
    input[`node_modules/apps/${file}`] = content;
  const chunks = createServer((request, response) => {
    const body = vendorFile(
      decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname.slice(1)),
    );
    response.writeHead(body === undefined ? 404 : 200);
    response.end(body);
  });
  const chunksOrigin = await listen(chunks);
  const work = mkdtempSync(path.join(tmpdir(), "preview-build-"));
  try {
    const compiled = await build({
      entryPoints: { main: path.join(here, "preview-build-worker.ts") },
      outdir: work,
      bundle: true,
      format: "esm",
      platform: "browser",
      conditions: ["workerd"],
      target: "es2022",
      write: true,
      external: ["cloudflare:*"],
      loader: { ".wasm": "copy" },
      metafile: true,
      logLevel: "silent",
    });
    const outputs = Object.keys(compiled.metafile.outputs).map((file) =>
      path.relative(work, path.resolve(file)),
    );
    const port = await freePort();
    writeFileSync(
      path.join(work, "config.capnp"),
      `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "main", worker = .builder),
    (name = "internet", network = (allow = ["public", "private", "local"])),
  ],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "main")],
);
const builder :Workerd.Worker = (
  modules = [
${outputs
  .sort((a, b) => (a === "main.js" ? -1 : b === "main.js" ? 1 : a.localeCompare(b)))
  .map((file) =>
    file.endsWith(".wasm")
      ? `    (name = ${JSON.stringify(file)}, wasm = embed ${JSON.stringify(file)}),`
      : `    (name = ${JSON.stringify(file)}, esModule = embed ${JSON.stringify(file)}),`,
  )
  .join("\n")}
  ],
  compatibilityDate = "2026-09-08",
  compatibilityFlags = ["nodejs_compat"],
  globalOutbound = "internet",
);
`,
    );
    const workerd = spawn(workerdBinary, ["serve", path.join(work, "config.capnp"), "--verbose"], {
      stdio: ["ignore", "ignore", "pipe"],
    });
    let log = "";
    workerd.stderr.on("data", (chunk: Buffer) => {
      log += chunk.toString();
    });
    try {
      const answer = await until(
        () =>
          fetch(`http://127.0.0.1:${port}/`, {
            method: "POST",
            body: JSON.stringify({
              files,
              input,
              vendor: localPageVendor(),
              chunks: `${chunksOrigin}/`,
            }),
          }).then(
            (response) =>
              response.json() as Promise<{ ok: boolean; built?: BuiltPreview; message?: string }>,
            () => undefined,
          ),
        (value) => value !== undefined,
        "workerd to build the preview",
      );
      if (answer === undefined || !answer.ok || answer.built === undefined)
        throw new Error(`The preview build failed: ${answer?.message ?? log}`);
      return answer.built;
    } finally {
      workerd.kill();
    }
  } finally {
    chunks.close();
    rmSync(work, { recursive: true, force: true });
  }
};

const hostPage = `<!doctype html>
<html><head><meta charset="utf-8"><title>host</title></head>
<body>
<iframe id="preview" sandbox="allow-scripts allow-forms" src="/preview/index.html" style="width:900px;height:700px"></iframe>
<script>
window.previewMessages = [];
window.addEventListener("message", (event) => window.previewMessages.push(event.data));
</script>
</body></html>`;

const contentType = (file: string) =>
  file.endsWith(".html")
    ? "text/html; charset=utf-8"
    : file.endsWith(".js")
      ? "text/javascript; charset=utf-8"
      : file.endsWith(".css")
        ? "text/css; charset=utf-8"
        : file.endsWith(".svg")
          ? "image/svg+xml"
          : "application/octet-stream";

const serve = (preview: BuiltPreview, sqlite: string) =>
  new Promise<{ readonly server: Server; readonly origin: string; readonly seen: Array<string> }>(
    (resolve) => {
      const files = new Map(
        preview.files.map((file) => [file.path, Buffer.from(file.base64, "base64")]),
      );
      const seen: Array<string> = [];
      const server = createServer((request, response) => {
        const url = new URL(request.url ?? "/", "http://localhost");
        seen.push(url.pathname);
        if (url.pathname === "/") {
          response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
          return response.end(hostPage);
        }
        if (url.pathname === PREVIEW_SQLITE_PATH) {
          response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
          return response.end(sqlite);
        }
        const file = url.pathname.startsWith("/preview/")
          ? url.pathname.slice("/preview/".length)
          : "";
        const body = files.get(file);
        if (body === undefined) {
          response.writeHead(404);
          return response.end();
        }
        response.writeHead(200, {
          "content-type": contentType(file),
          "x-content-type-options": "nosniff",
          ...(file === "index.html" ? { "content-security-policy": PREVIEW_CSP_HEADER } : {}),
        });
        return response.end(body);
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resolve({ server, origin: `http://127.0.0.1:${port}`, seen });
      });
    },
  );

export interface PreviewReport {
  readonly files: ReadonlyArray<{ readonly path: string; readonly bytes: number }>;
  readonly bootMs: number;
  readonly who: string;
  readonly profile: string;
  readonly seeded: ReadonlyArray<string>;
  readonly searched: ReadonlyArray<string>;
  readonly added: ReadonlyArray<string>;
  readonly afterReset: ReadonlyArray<string>;
  readonly resetMessage: unknown;
  readonly outboundFetch: string;
  readonly opaqueOrigin: string;
  readonly requests: ReadonlyArray<string>;
  readonly errors: ReadonlyArray<string>;
}

const notes = (frame: Frame) =>
  frame.$$eval("[data-testid=notes] li", (items) => items.map((item) => item.textContent ?? ""));

export const verifyPreview = async (appDir: string): Promise<PreviewReport> => {
  const built = await buildAppPreview(appDir);
  const { server, origin, seen } = await serve(built, await previewSqliteScript());
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors: Array<string> = [];
    page.on("console", (message: ConsoleMessage) => {
      if (message.type() === "error") errors.push(message.text());
    });
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(origin);
    const ready = (await until(
      () =>
        page.evaluate(
          () => (window as unknown as { previewMessages: Array<unknown> }).previewMessages,
        ),
      (messages) =>
        messages.some(
          (message) =>
            typeof message === "object" &&
            message !== null &&
            ((message as { type?: string }).type === "apps-preview:ready" ||
              (message as { type?: string }).type === "apps-preview:error"),
        ),
      "the preview to boot",
    )) as ReadonlyArray<{
      readonly type: string;
      readonly bootMs?: number;
      readonly message?: string;
    }>;
    const booted = ready.find((message) => message.type === "apps-preview:ready");
    if (booted === undefined)
      throw new Error(`The preview failed: ${ready.map((message) => message.message).join("; ")}`);
    const frame = page.frames().find((each) => each.url().endsWith("/preview/index.html"));
    if (frame === undefined) throw new Error("The preview frame is missing");
    const seeded = await until(
      () => notes(frame),
      (items) => items.length > 0,
      "seeded notes",
    );
    const who = await until(
      () => frame.$eval("[data-testid=who]", (node) => node.textContent ?? ""),
      (text) => text !== "…",
      "the session",
    );
    const profile = await until(
      () => frame.$eval("[data-testid=profile]", (node) => node.textContent ?? ""),
      (text) => text !== "…",
      "the profile",
    );
    await frame.fill("input[aria-label=Search]", "launch");
    const searched = await until(
      () => notes(frame),
      (items) => items.length !== seeded.length,
      "search results",
    );
    await frame.fill("input[aria-label=Search]", "");
    await until(
      () => notes(frame),
      (items) => items.length === seeded.length,
      "all notes",
    );
    await frame.fill("input[aria-label='New note']", "Written in the preview");
    await frame.click("button[type=submit]");
    const added = await until(
      () => notes(frame),
      (items) => items.includes("Written in the preview"),
      "the added note",
    );
    await frame.click("[data-apps-preview=reset]");
    const afterReset = await until(
      () => notes(frame),
      (items) => items.length === seeded.length && !items.includes("Written in the preview"),
      "the reset",
    );
    await page.evaluate(() =>
      (document.getElementById("preview") as HTMLIFrameElement).contentWindow?.postMessage(
        { type: "apps-preview:reset" },
        "*",
      ),
    );
    const resetMessage = (
      (await until(
        () =>
          page.evaluate(
            () => (window as unknown as { previewMessages: Array<unknown> }).previewMessages,
          ),
        (messages) =>
          messages.some(
            (message) => (message as { type?: string }).type === "apps-preview:reset-done",
          ),
        "the reset message",
      )) as ReadonlyArray<{ readonly type: string }>
    ).find((message) => message.type === "apps-preview:reset-done");
    const outboundFetch = await frame.evaluate(() =>
      fetch("https://example.com/").then(
        () => "reached",
        (error: unknown) => `refused: ${String(error)}`,
      ),
    );
    const opaqueOrigin = await frame.evaluate(() => String(self.origin));
    return {
      files: built.files.map((file) => ({
        path: file.path,
        bytes: Buffer.from(file.base64, "base64").length,
      })),
      bootMs: booted.bootMs ?? -1,
      who,
      profile,
      seeded,
      searched,
      added,
      afterReset,
      resetMessage,
      outboundFetch,
      opaqueOrigin,
      requests: [...new Set(seen)],
      errors: errors.filter((text) => !text.includes("Content Security Policy")),
    };
  } finally {
    await browser.close();
    server.close();
  }
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const appDir = path.resolve(process.argv[2] ?? path.join(appsNext, "test-apps/preview-notes"));
  console.log(JSON.stringify(await verifyPreview(appDir), null, 2));
}
