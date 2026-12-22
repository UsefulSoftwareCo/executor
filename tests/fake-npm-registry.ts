import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

type Entry = { manifest: Record<string, unknown>; visibleAt: number; tarball: Buffer };
type Answer = "accept" | "accept-then-fail" | "refuse";

/** An npm registry whose accepted versions stay hidden for a while. */
export class FakeRegistry {
  readonly packages = new Map<
    string,
    { tags: Record<string, string>; versions: Map<string, Entry> }
  >();
  readonly events: string[] = [];
  readonly delayMs = new Map<string, number>();
  readonly answers = new Map<string, Answer>();
  refuseTags = false;
  server!: Server;
  url = "";

  add(
    name: string,
    version: string,
    tag: string,
    delay = 0,
    manifest = {},
    tarball = Buffer.from(version),
  ) {
    const pkg = this.packages.get(name) ?? { tags: {}, versions: new Map<string, Entry>() };
    pkg.tags[tag] = version;
    pkg.versions.set(version, { manifest, visibleAt: Date.now() + delay, tarball });
    this.packages.set(name, pkg);
  }

  visible(name: string, version: string) {
    const entry = this.packages.get(name)?.versions.get(version);
    return entry !== undefined && entry.visibleAt <= Date.now();
  }

  published = (name: string) => this.events.filter((event) => event.startsWith(`publish ${name}@`));
  tag = (name: string, tag = "latest") => this.packages.get(name)?.tags[tag];

  async start() {
    this.server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const path = decodeURIComponent(request.url ?? "");
        const body = Buffer.concat(chunks).toString();
        const send = (status: number, value: unknown) => {
          response.writeHead(status, { "content-type": "application/json" });
          response.end(JSON.stringify(value));
        };

        const tagPath = /^\/-\/package\/(.+)\/dist-tags(?:\/(.+))?$/.exec(path);
        if (tagPath) {
          const [, name, tag] = tagPath;
          if (request.method === "GET") return send(200, this.packages.get(name!)?.tags ?? {});
          if (this.refuseTags) return send(403, { error: "cannot manage dist-tags" });
          // oxlint-disable-next-line executor/no-json-parse -- boundary: test server reading npm's own requests
          const version = JSON.parse(body) as string;
          const hidden = [...this.packages].flatMap(([other, pkg]) =>
            [...pkg.versions.keys()]
              .filter((v) => !this.visible(other, v))
              .map((v) => `${other}@${v}`),
          );
          this.events.push(`tag ${name}@${version} ${tag} hidden=${hidden.join(",")}`);
          this.packages.get(name!)!.tags[tag!] = version;
          return send(201, {});
        }

        const tarballPath = /^\/tarballs\/(.+)\/([^/]+)\.tgz$/.exec(path);
        if (tarballPath) {
          const [, name, version] = tarballPath;
          response.writeHead(this.visible(name!, version!) ? 200 : 404);
          return response.end();
        }

        const name = path.slice(1);
        if (request.method === "PUT") {
          // oxlint-disable-next-line executor/no-json-parse -- boundary: test server reading npm's own requests
          const document = JSON.parse(body) as {
            "dist-tags": Record<string, string>;
            versions: Record<string, Record<string, unknown>>;
            _attachments: Record<string, { data: string }>;
          };
          const [version, manifest] = Object.entries(document.versions)[0]!;
          const answer = this.answers.get(name) ?? "accept";
          const dependencies = Object.entries(
            (manifest.dependencies ?? {}) as Record<string, string>,
          );
          const missing = dependencies.filter(([dep, wanted]) => !this.visible(dep, wanted));
          this.events.push(
            `publish ${name}@${version} missing=${missing.map(([dep]) => dep).join(",")}`,
          );
          if (answer === "refuse") return send(403, { error: "not allowed" });
          if (this.packages.get(name)?.versions.has(version)) {
            return send(403, {
              error: "You cannot publish over the previously published versions",
            });
          }
          const tarball = Buffer.from(Object.values(document._attachments)[0]!.data, "base64");
          const tag = Object.keys(document["dist-tags"])[0]!;
          this.add(name, version, tag, this.delayMs.get(name) ?? 0, manifest, tarball);
          return answer === "accept"
            ? send(201, { ok: true })
            : send(502, { error: "bad gateway" });
        }

        const pkg = this.packages.get(name);
        const visible = [...(pkg?.versions ?? [])].filter(([version]) =>
          this.visible(name, version),
        );
        if (!pkg || visible.length === 0) return send(404, { error: "not found" });
        return send(200, {
          name,
          "dist-tags": pkg.tags,
          versions: Object.fromEntries(
            visible.map(([version, entry]) => [
              version,
              {
                ...entry.manifest,
                name,
                version,
                dist: {
                  ...(entry.manifest.dist as object),
                  tarball: `${this.url}/tarballs/${name}/${version}.tgz`,
                },
              },
            ]),
          ),
        });
      });
    });
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
}
