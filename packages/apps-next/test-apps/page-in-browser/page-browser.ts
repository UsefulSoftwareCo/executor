/**
 * One page of an app in a real browser, on a small server that stands in for Executor: it serves
 * the bundled page, answers `/_executor/session` and `/_executor/changes`, and lets the test
 * decide what the app's own routes answer.
 */
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import type { Browser } from "./browser.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export const bundle = async (source: string) => {
  const built = await build({
    stdin: {
      contents: source,
      resolveDir: path.join(root, "test-apps/page-in-browser"),
      loader: "tsx",
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    jsx: "automatic",
    write: false,
    outdir: "/page",
    alias: {
      "apps/page": path.join(root, "src/page/index.ts"),
      "apps/theme.css": path.join(root, "src/theme.css"),
    },
    define: { "process.env.NODE_ENV": '"production"' },
    logLevel: "silent",
  });
  const file = (kind: string) =>
    built.outputFiles.find((each) => each.path.endsWith(kind))?.text ?? "";
  return { js: file(".js"), css: file(".css") };
};

export interface Executor {
  /** Whether the person is signed in to the app. */
  signedIn: boolean;
  /** Whether anyone may open the page. */
  public: boolean;
  /** Settles when the page may be served again; the browser waits for it on the old page. */
  opens: Promise<void>;
  /** What the app answers at `/api/notes`, while the person is signed in. */
  notes: ReadonlyArray<{ readonly id: number; readonly text: string }>;
}

export const openPage = async (
  browser: Browser,
  { js, css }: Awaited<ReturnType<typeof bundle>>,
) => {
  const executor: Executor = {
    signedIn: true,
    public: false,
    opens: Promise.resolve(),
    notes: [{ id: 1, text: "Water the plants" }],
  };
  const streams = new Set<ServerResponse>();
  let documents = 0;
  const waiting: Array<() => void> = [];
  const server = createServer((request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://page.invalid");
    const answer = (status: number, type: string, body: string) =>
      response.writeHead(status, { "content-type": type, "cache-control": "no-store" }).end(body);
    const opens = request.headers["sec-fetch-mode"] === "navigate";
    if (pathname === "/" && (opens || executor.signedIn || executor.public)) {
      if (opens) documents += 1;
      if (documents > 1) for (const resolve of waiting.splice(0)) resolve();
      const page = () =>
        answer(
          200,
          "text/html; charset=utf-8",
          `<!doctype html><html><head><link rel="stylesheet" href="/page.css"></head><body><div id="root"></div><script type="module" src="/page.js"></script></body></html>`,
        );
      return void executor.opens.then(page);
    }
    if (pathname === "/page.js") return answer(200, "text/javascript", js);
    if (pathname === "/page.css") return answer(200, "text/css", css);
    if (!executor.signedIn)
      return answer(401, "application/json", JSON.stringify({ _tag: "UiUnauthorized" }));
    if (pathname === "/_executor/session")
      return answer(
        200,
        "application/json",
        JSON.stringify({ user: { id: "maya" }, organization: { id: "org" }, role: "member" }),
      );
    if (pathname === "/_executor/changes") {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write("retry: 50\n\n");
      streams.add(response);
      response.on("close", () => streams.delete(response));
      return;
    }
    if (pathname === "/api/notes" && request.method === "POST") {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        const note = {
          id: executor.notes.length + 1,
          text: (JSON.parse(body) as { text: string }).text,
        };
        executor.notes = [...executor.notes, note];
        answer(200, "application/json", JSON.stringify(note));
      });
      return;
    }
    if (pathname === "/api/notes")
      return answer(200, "application/json", JSON.stringify(executor.notes));
    return answer(404, "text/plain", "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const page = await browser.newPage();
  await page.clock.install();
  await page.goto(origin);
  return {
    page,
    executor,
    /** Resolves once the browser asks for the page a second time. */
    reloaded: () =>
      documents > 1
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            waiting.push(resolve);
          }),
    /** How many times the browser asked for the page itself: one more for each reload. */
    documents: () => documents,
    /** Sends an event on the open change stream, as Executor does. */
    send: (event: string) => {
      for (const stream of streams) stream.write(`event: ${event}\ndata: {}\n\n`);
    },
    /** Ends the open change stream; the browser connects again by itself. */
    cut: () => {
      for (const stream of streams) stream.end();
    },
    close: async () => {
      await page.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
};
