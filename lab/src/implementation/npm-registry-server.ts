import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface PackedPackage {
  readonly manifest: { readonly name: string; readonly version: string } & Record<string, unknown>;
  readonly tarball: Uint8Array;
}

export interface Served {
  readonly method: string;
  readonly path: string;
  readonly accept: string | null;
  readonly status: number;
  readonly contentType: string | null;
  readonly bytes: number;
  readonly sha256: string | null;
  readonly document?: unknown;
}

export const npmRegistryPort = 4873;
export const readyLine = "npm registry stand-in listening";
const abbreviated = "application/vnd.npm.install-v1+json";

export const packageIntegrity = (tarball: Uint8Array) => ({
  integrity: `sha512-${createHash("sha512").update(tarball).digest("base64")}`,
  shasum: createHash("sha1").update(tarball).digest("hex"),
});

const sha256 = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

const hostOf = (request: IncomingMessage) => {
  const host = request.headers.host;
  return host !== undefined &&
    /^[A-Za-z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-fA-F:.]+\](?::\d{1,5})?$/u.test(host)
    ? host
    : undefined;
};

export const npmRegistryHandler = (packed: PackedPackage, served: (entry: Served) => void) => {
  const { name, version } = packed.manifest;
  const packagePath = `/${name}`;
  const tarballPath = `/${name}/-/${name}-${version}.tgz`;
  const dist = packageIntegrity(packed.tarball);
  const document = (origin: string, short: boolean) => {
    const tarball = `${origin}${tarballPath}`;
    const entry = short
      ? {
          name,
          version,
          ...(packed.manifest.dependencies === undefined
            ? {}
            : { dependencies: packed.manifest.dependencies }),
          ...(packed.manifest.peerDependencies === undefined
            ? {}
            : { peerDependencies: packed.manifest.peerDependencies }),
          dist: { ...dist, tarball },
        }
      : { ...packed.manifest, _id: `${name}@${version}`, dist: { ...dist, tarball } };
    return {
      ...(short ? {} : { _id: name }),
      name,
      "dist-tags": { latest: version },
      versions: { [version]: entry },
    };
  };
  return (request: IncomingMessage, response: ServerResponse) => {
    const method = request.method ?? "GET";
    const path = (request.url ?? "/").split("?")[0] ?? "/";
    const accept = request.headers.accept ?? null;
    const host = hostOf(request);
    const answer = (
      status: number,
      contentType: string | null,
      body: Uint8Array,
      shown?: unknown,
    ) => {
      response.writeHead(status, {
        ...(contentType === null ? {} : { "content-type": contentType }),
        "content-length": String(body.byteLength),
      });
      response.end(method === "HEAD" ? undefined : body);
      served({
        method,
        path,
        accept,
        status,
        contentType,
        bytes: method === "HEAD" ? 0 : body.byteLength,
        sha256: method === "HEAD" || body.byteLength === 0 ? null : sha256(body),
        ...(shown === undefined ? {} : { document: shown }),
      });
    };
    const readable = method === "GET" || method === "HEAD";
    if (readable && path === packagePath && host !== undefined) {
      const short = accept !== null && accept.includes(abbreviated);
      const shown = document(`http://${host}`, short);
      answer(
        200,
        short ? abbreviated : "application/json",
        new TextEncoder().encode(JSON.stringify(shown)),
        shown,
      );
      return;
    }
    if (readable && path === tarballPath) {
      answer(200, "application/octet-stream", packed.tarball);
      return;
    }
    answer(404, "application/json", new TextEncoder().encode('{"error":"Not found"}'));
  };
};

export const readPacked = (directory: string): PackedPackage => ({
  manifest: JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
  tarball: readFileSync(join(directory, "package.tgz")),
});

export const serveNpmRegistry = (
  packed: PackedPackage,
  served: (entry: Served) => void,
  listen: { readonly host: string; readonly port: number },
) =>
  new Promise<Server>((resolve, reject) => {
    const server = createServer(npmRegistryHandler(packed, served));
    server.once("error", reject);
    server.listen(listen, () => resolve(server));
  });

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2] ?? "/registry";
  const server = await serveNpmRegistry(
    readPacked(directory),
    (entry) => process.stdout.write(`${JSON.stringify(entry)}\n`),
    { host: "0.0.0.0", port: npmRegistryPort },
  );
  process.stdout.write(`${readyLine} on ${npmRegistryPort}\n`);
  process.once("SIGTERM", () => server.close(() => process.exit(0)));
}
