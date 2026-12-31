import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { Effect } from "effect";

export const REGISTRY_ANSWER_BYTES = 32 * 1024 * 1024;
export const REGISTRY_REQUEST_MS = 180_000;

const TARBALLS_HELD_BYTES = 256 * 1024 * 1024;
const TARBALL_BYTES = 32 * 1024 * 1024;
const TARBALLS_KEPT_AT_ONCE_BYTES = 64 * 1024 * 1024;

interface CachedTarball {
  readonly type: string;
  readonly bytes: Uint8Array;
}

const tarballs = new Map<string, CachedTarball>();
// external: a page build's registry proxy runs in this host process, and a version tarball is the same bytes for every build that asks for its URL, so the process keeps the last of them for later builds.
// oxlint-disable-next-line executor/no-module-level-mutable-state -- public tarball bytes and their running total, shared by every page build in this process
let tarballsHeld = 0;
// oxlint-disable-next-line executor/no-module-level-mutable-state -- bytes of tarballs being kept right now, shared by every page build in this process
let tarballsKeptAtOnce = 0;

const tarballUrl = (target: URL) =>
  /\.(?:tgz|tar\.gz)$/u.test(target.pathname) ? target.href : undefined;

const keepTarballOf = (bytes: number) => {
  if (tarballsKeptAtOnce + bytes > TARBALLS_KEPT_AT_ONCE_BYTES) return undefined;
  tarballsKeptAtOnce += bytes;
  return () => {
    tarballsKeptAtOnce -= bytes;
  };
};

const holdTarball = (url: string, type: string, bytes: Uint8Array) => {
  if (tarballs.has(url)) return;
  while (tarballsHeld + bytes.byteLength > TARBALLS_HELD_BYTES) {
    const oldest = tarballs.keys().next();
    if (oldest.done === true) break;
    const entry = tarballs.get(oldest.value);
    tarballs.delete(oldest.value);
    tarballsHeld -= entry?.bytes.byteLength ?? 0;
  }
  if (tarballsHeld + bytes.byteLength > TARBALLS_HELD_BYTES) return;
  tarballs.set(url, { type, bytes });
  tarballsHeld += bytes.byteLength;
};

export interface RegistryProxy {
  readonly url: string;
  readonly port: number;
  readonly refused: () => ReadonlyArray<string>;
}

const boundedText = async (body: ReadableStream<Uint8Array>, limit: number) => {
  const reader = body.getReader();
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
};

const forward = (
  upstream: URL,
  base: () => string,
  refused: Array<string>,
  request: IncomingMessage,
  response: ServerResponse,
) => {
  const method = request.method ?? "GET";
  const path = request.url ?? "";
  const refuse = (status: number, why: string) => {
    refused.push(`${method} ${path}: ${why}`);
    if (response.headersSent) return response.destroy();
    response.statusCode = status;
    response.end(why);
  };
  const unfinished = () => refuse(502, "The package registry's answer did not finish.");
  if (method !== "GET" && method !== "HEAD")
    return refuse(405, "Only GET and HEAD reach the package registry.");
  if (!path.startsWith("/") || path.startsWith("//"))
    return refuse(400, "Only paths on the package registry are forwarded.");
  const target = new URL(path.slice(1), upstream);
  if (target.origin !== upstream.origin || !target.pathname.startsWith(upstream.pathname))
    return refuse(400, "Only paths on the package registry are forwarded.");
  const held = tarballUrl(target);
  const cached = held === undefined ? undefined : tarballs.get(held);
  if (cached !== undefined) {
    response.statusCode = 200;
    if (cached.type !== "") response.setHeader("content-type", cached.type);
    response.setHeader("content-length", String(cached.bytes.byteLength));
    return response.end(method === "HEAD" ? undefined : cached.bytes);
  }
  const forwarding = fetch(target, {
    method,
    headers: { accept: request.headers.accept ?? "*/*", "accept-encoding": "identity" },
    redirect: "manual",
    signal: AbortSignal.timeout(REGISTRY_REQUEST_MS),
  }).then(
    (answer) => {
      if (answer.status >= 300 && answer.status < 400)
        return refuse(502, `The package registry sent ${target.pathname} elsewhere.`);
      const type = answer.headers.get("content-type") ?? "";
      if (method === "HEAD" || answer.body === null) {
        response.statusCode = answer.status;
        if (type !== "") response.setHeader("content-type", type);
        return response.end();
      }
      if (!type.includes("json")) {
        response.statusCode = answer.status;
        if (type !== "") response.setHeader("content-type", type);
        const length = Number(answer.headers.get("content-length") ?? "");
        const release =
          held !== undefined &&
          answer.status === 200 &&
          answer.headers.get("content-encoding") === null &&
          Number.isInteger(length) &&
          length > 0 &&
          length <= TARBALL_BYTES
            ? keepTarballOf(length)
            : undefined;
        const room = release === undefined ? undefined : new Uint8Array(length);
        let received = 0;
        const body = answer.body;
        const streamed =
          room === undefined
            ? body
            : body.pipeThrough(
                new TransformStream<Uint8Array, Uint8Array>({
                  transform: (chunk, controller) => {
                    if (received + chunk.byteLength <= room.byteLength) room.set(chunk, received);
                    received += chunk.byteLength;
                    controller.enqueue(chunk);
                  },
                  flush: () => {
                    if (held !== undefined && received === room.byteLength)
                      holdTarball(held, type, room);
                  },
                }),
              );
        const forwarded = Readable.fromWeb(
          streamed as unknown as NodeReadableStream<Uint8Array>,
        ).on("error", unfinished);
        if (release !== undefined) {
          let finished = false;
          const done = () => {
            if (finished) return;
            finished = true;
            release();
          };
          forwarded.once("end", done);
          forwarded.once("close", done);
        }
        response.once("close", () => {
          if (!response.writableFinished) forwarded.destroy();
        });
        return forwarded.pipe(response);
      }
      return boundedText(answer.body, REGISTRY_ANSWER_BYTES).then((text) => {
        if (text === undefined)
          return refuse(
            502,
            `The package registry's answer for ${target.pathname} is larger than ${REGISTRY_ANSWER_BYTES / 1024 / 1024} MB.`,
          );
        response.statusCode = answer.status;
        response.setHeader("content-type", type);
        response.end(text.replaceAll(upstream.href, base()));
      });
    },
    () => refuse(502, "The package registry did not answer in time."),
  );
  forwarding.catch(unfinished);
};

export const registryProxy = (registry: string) => {
  const upstream = new URL(registry.endsWith("/") ? registry : `${registry}/`);
  const refused: Array<string> = [];
  let base = "";
  const server = createServer((request, response) =>
    forward(upstream, () => base, refused, request, response),
  );
  return Effect.acquireRelease(
    Effect.callback<RegistryProxy, Error>((resume) => {
      server.once("error", (error) => resume(Effect.fail(error)));
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        if (address === null || typeof address === "string")
          return resume(Effect.fail(new Error("The registry proxy has no port.")));
        base = `http://127.0.0.1:${address.port}/`;
        resume(Effect.succeed({ url: base, port: address.port, refused: () => [...refused] }));
      });
    }).pipe(
      Effect.tap((proxy) =>
        Effect.logInfo("A page's install reaches the package registry through a proxy", {
          port: proxy.port,
        }),
      ),
    ),
    (proxy) =>
      Effect.callback<void>((resume) => {
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }).pipe(
        Effect.andThen(
          Effect.logInfo("A page's registry proxy closed", {
            port: proxy.port,
            refused: proxy.refused(),
          }),
        ),
      ),
  );
};
