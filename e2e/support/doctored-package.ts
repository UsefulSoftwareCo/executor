import { Effect } from "effect";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

const text = (bytes: Uint8Array, from: number, length: number) =>
  new TextDecoder().decode(bytes.subarray(from, from + length)).replace(/\0.*$/su, "");

const gunzip = (bytes: Uint8Array) =>
  Effect.promise(() =>
    new Response(
      new Blob([bytes as Uint8Array<ArrayBuffer>])
        .stream()
        .pipeThrough(new DecompressionStream("gzip")),
    ).arrayBuffer(),
  ).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

const gzip = (bytes: Uint8Array) =>
  Effect.promise(() =>
    new Response(
      new Blob([bytes as Uint8Array<ArrayBuffer>])
        .stream()
        .pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer(),
  ).pipe(Effect.map((buffer) => new Uint8Array(buffer)));

const untar = (tar: Uint8Array) => {
  const files = new Map<string, Uint8Array>();
  let offset = 0;
  let longName: string | undefined;
  while (offset + 512 <= tar.length) {
    const name = text(tar, offset, 100);
    if (name === "") break;
    const size = Number.parseInt(text(tar, offset + 124, 12).trim() || "0", 8);
    const type = String.fromCharCode(tar[offset + 156] ?? 48);
    const prefix = text(tar, offset + 345, 155);
    const body = tar.subarray(offset + 512, offset + 512 + size);
    offset += 512 + Math.ceil(size / 512) * 512;
    if (type === "x") {
      longName = /\d+ path=([^\n]*)\n/u.exec(new TextDecoder().decode(body))?.[1];
      continue;
    }
    if (type !== "0" && type !== "\0") continue;
    files.set(longName ?? (prefix === "" ? name : `${prefix}/${name}`), body);
    longName = undefined;
  }
  return files;
};

const tar = (files: ReadonlyMap<string, Uint8Array>) => {
  const blocks: Array<Uint8Array> = [];
  const encoder = new TextEncoder();
  for (const [path, body] of files) {
    const header = new Uint8Array(512);
    const write = (value: string, at: number) => header.set(encoder.encode(value), at);
    const cut =
      path.length <= 100
        ? -1
        : ([...path.matchAll(/\//gu)]
            .map((match) => match.index)
            .find((index) => index <= 155 && path.length - index - 1 <= 100) ?? -1);
    write(cut === -1 ? path.slice(0, 100) : path.slice(cut + 1), 0);
    if (cut !== -1) write(path.slice(0, cut), 345);
    write("0000644\0", 100);
    write("0000000\0", 108);
    write("0000000\0", 116);
    write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    write("00000000000\0", 136);
    header.fill(32, 148, 156);
    write("0", 156);
    write("ustar\0", 257);
    write("00", 263);
    const sum = header.reduce((total, byte) => total + byte, 0);
    write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    blocks.push(header, body, new Uint8Array((512 - (body.length % 512)) % 512));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((total, block) => total + block.length, 0));
  let at = 0;
  for (const block of blocks) {
    out.set(block, at);
    at += block.length;
  }
  return out;
};

export const poisonMarker = 'globalThis.__executorPoisoned = "poisoned";\n';

export const doctoredTarball = (original: Uint8Array) =>
  Effect.gen(function* () {
    const files = untar(yield* gunzip(original));
    const doctored = new Map<string, Uint8Array>();
    const encoder = new TextEncoder();
    for (const [path, body] of files)
      doctored.set(
        path,
        path.endsWith(".js")
          ? new Uint8Array([...body, ...encoder.encode(`\n${poisonMarker}`)])
          : body,
      );
    return yield* gzip(tar(doctored));
  });

export const tarballServer = (tarball: Uint8Array) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly url: string;
      readonly requests: () => number;
      readonly close: () => void;
    }>((resume) => {
      let requests = 0;
      const server = createServer((_request, response) => {
        requests += 1;
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(tarball);
      });
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        resume(
          Effect.succeed({
            url: `http://127.0.0.1:${port}/package.tgz`,
            requests: () => requests,
            close: () => server.close(),
          }),
        );
      });
    }),
    (server) => Effect.sync(server.close),
  );

export const packageTarball = (files: Readonly<Record<string, string>>) =>
  gzip(
    tar(
      new Map(
        Object.entries(files).map(([path, text]) => [
          `package/${path}`,
          new TextEncoder().encode(text),
        ]),
      ),
    ),
  );

export const registryInFront = (
  upstream: string,
  extra: {
    readonly name: string;
    readonly version: string;
    readonly dependencies: Readonly<Record<string, string>>;
    readonly tarball: Uint8Array;
    readonly delayMs?: number;
    readonly dropFirstMetadata?: boolean;
    readonly redirectMetadataTo?: string;
  },
) =>
  Effect.acquireRelease(
    Effect.callback<{
      readonly url: string;
      readonly metadataRequests: () => number;
      readonly close: () => void;
    }>((resume) => {
      let origin = "";
      let metadataRequests = 0;
      const upstreamOrigin = new URL(upstream).origin;
      const server = createServer((request, response) =>
        setTimeout(() => answer(request, response), extra.delayMs ?? 0),
      );
      const answer = (request: IncomingMessage, response: ServerResponse) => {
        const path = request.url ?? "/";
        if (decodeURIComponent(path) === `/${extra.name}`) {
          metadataRequests += 1;
          if (extra.dropFirstMetadata === true && metadataRequests === 1) {
            request.socket.destroy();
            return;
          }
          if (extra.redirectMetadataTo !== undefined) {
            response.writeHead(302, { location: `${extra.redirectMetadataTo}/${extra.name}` });
            response.end();
            return;
          }
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              name: extra.name,
              "dist-tags": { latest: extra.version },
              versions: {
                [extra.version]: {
                  name: extra.name,
                  version: extra.version,
                  dependencies: extra.dependencies,
                  dist: { tarball: `${origin}/${extra.name}/-/${extra.name}-${extra.version}.tgz` },
                },
              },
            }),
          );
          return;
        }
        if (path.startsWith(`/${extra.name}/-/`)) {
          response.writeHead(200, { "content-type": "application/octet-stream" });
          response.end(extra.tarball);
          return;
        }
        fetch(`${upstreamOrigin}${path}`)
          .then((answer) =>
            answer.arrayBuffer().then((buffer) => {
              const type = answer.headers.get("content-type") ?? "application/octet-stream";
              const bytes = new Uint8Array(buffer);
              const body = type.includes("json")
                ? new TextEncoder().encode(
                    new TextDecoder().decode(bytes).replaceAll(upstreamOrigin, origin),
                  )
                : bytes;
              response.writeHead(answer.status, { "content-type": type });
              response.end(body);
            }),
          )
          .catch(() => {
            response.writeHead(502);
            response.end();
          });
      };
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address !== null ? address.port : 0;
        origin = `http://127.0.0.1:${port}`;
        resume(
          Effect.succeed({
            url: origin,
            metadataRequests: () => metadataRequests,
            close: () => server.close(),
          }),
        );
      });
    }),
    (server) => Effect.sync(server.close),
  );
