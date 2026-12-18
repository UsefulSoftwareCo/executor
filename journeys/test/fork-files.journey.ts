import { expect } from "@effect/vitest";
import type { ApiDriver, ApiLeftOut } from "@executor-js/lab";
import { Effect, FileSystem, Path, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { leftOutItems } from "../src/contracts/left-out.ts";
import { frameworkVersion } from "../src/implementation/fixtures.ts";
import { journey } from "../src/implementation/harness.ts";
import {
  cliGet,
  cliPut,
  cliPutSelfHost,
  cliPutType,
  lifetimeCloud,
  lifetimeSelfHost,
  linksCloud,
  linksLocal,
  linksSelfHost,
  manageCloud,
  manageSelfHost,
  mcpResource,
  mcpResourceCloud,
  transferCloud,
  transferLocal,
  transferSelfHost,
} from "../src/journeys/fork-files.ts";
import { answers, decoded } from "./support/api-apps.ts";
import {
  filesAppSource,
  filesPath,
  Handle,
  Link,
  linkTarget,
  note,
  sha256,
  upload,
} from "./support/fork-files.ts";
import { createSource } from "./support/hosted-apps.ts";
import { addSource } from "./support/notebook.ts";

const Failure = Schema.Struct({ _tag: Schema.String });
const failedWith = (response: { readonly body: unknown }, tag: string) =>
  Schema.decodeUnknownEffect(Failure)(response.body).pipe(
    Effect.map((failure) => expect(failure._tag).toBe(tag)),
  );

const bearerSecret = (field: string) => ({
  redacted: [{ field, because: "a signed link is a bearer secret and differs every run" }],
});

const transferBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const handle = yield* upload(api, note, "text/plain");
    expect(handle).toMatchObject({
      sha256: sha256(note),
      size: Buffer.byteLength(note),
      contentType: "text/plain",
    });
    const again = yield* upload(api, note, "text/plain");
    expect(again.id).toBe(handle.id);

    const whole = yield* api.request("GET", `${filesPath(api)}/${handle.id}`, {
      showsHeaders: ["etag", "content-type", "accept-ranges", "content-length"],
    });
    yield* answers(whole, 200);
    expect(whole.text).toBe(note);
    expect(whole.headers.etag).toBe(`"sha256-${sha256(whole.text)}"`);

    const part = yield* api.request("GET", `${filesPath(api)}/${handle.id}`, {
      headers: { range: "bytes=16-30" },
      showsHeaders: ["etag", "content-range", "content-length"],
    });
    yield* answers(part, 206);
    expect(part.text).toBe(note.slice(16, 31));
    expect(part.headers["content-range"]).toBe(`bytes 16-30/${Buffer.byteLength(note)}`);
    expect(part.headers.etag).toBe(whole.headers.etag);

    const other = yield* upload(api, `${note}One more line.\n`, "text/plain");
    expect(other.id).not.toBe(handle.id);

    const missing = yield* api.request("GET", `${filesPath(api)}/a-handle-no-file-has`);
    yield* answers(missing, 404);
    yield* failedWith(missing, "BlobNotFound");
  });

journey(transferLocal, ({ api }) => transferBody(api));
journey(transferCloud, ({ api }) => transferBody(api));
journey(transferSelfHost, ({ api }) => transferBody(api));

const linksBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const handle = yield* upload(api, note, "text/plain");

    const minted = yield* api.request("POST", `${filesPath(api)}/${handle.id}/download-url`, {
      body: { expiresInSeconds: 600, filename: "notes.txt" },
      ...bearerSecret("url"),
    });
    yield* answers(minted, 200);
    const download = linkTarget(api, yield* decoded(minted, Link), "the download link's token");
    const fetched = yield* api.request("GET", download.path, {
      credential: "none",
      hides: [download.secret],
      showsHeaders: ["content-type", "content-disposition", "etag"],
    });
    yield* answers(fetched, 200);
    expect(fetched.text).toBe(note);
    expect(fetched.headers.etag).toBe(`"sha256-${sha256(note)}"`);
    expect(fetched.headers["content-disposition"]).toContain("notes.txt");

    const offered = yield* api.request("POST", `${filesPath(api)}/upload-url`, {
      body: { expiresInSeconds: 600, contentType: "text/plain" },
      ...bearerSecret("url"),
    });
    yield* answers(offered, 200);
    const target = linkTarget(api, yield* decoded(offered, Link), "the upload link's token");
    const sent = "A file put through an upload link.\n";
    const put = yield* api.request("PUT", target.path, {
      credential: "none",
      hides: [target.secret],
      text: sent,
    });
    yield* answers(put, 201);
    const stored = yield* decoded(put, Handle);
    expect(stored).toMatchObject({ sha256: sha256(sent), contentType: "text/plain" });
    const back = yield* api.request("GET", `${filesPath(api)}/${stored.id}`);
    yield* answers(back, 200);
    expect(back.text).toBe(sent);
  });

journey(linksLocal, ({ api }) => linksBody(api));
journey(linksCloud, ({ api }) => linksBody(api));
journey(linksSelfHost, ({ api }) => linksBody(api));

const Page = Schema.Struct({
  files: Schema.Array(Schema.Struct({ id: Schema.String, app: Schema.NullOr(Schema.Unknown) })),
  next: Schema.NullOr(Schema.String),
  canDelete: Schema.Boolean,
});
const Settings = Schema.Struct({
  ttlSeconds: Schema.Int,
  defaultTtlSeconds: Schema.Int,
  minTtlSeconds: Schema.Int,
  maxTtlSeconds: Schema.Int,
  canEdit: Schema.Boolean,
});

const managedExecutor = (): ApiLeftOut => ({
  ...leftOutItems["managed-app"],
  at: "apps",
  matches: (item) =>
    typeof item === "object" && item !== null && Reflect.get(item, "name") === "Executor",
});

const manageBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const files = `${api.base}/files`;
    const kept = yield* upload(api, note, "text/plain");
    const gone = yield* upload(api, `${note}Delete me.\n`, "text/plain");
    const shaping = { leftOut: [managedExecutor()] };

    const listed = yield* api.request("GET", files, shaping);
    yield* answers(listed, 200);
    const page = yield* decoded(listed, Page);
    expect(page.files.map((file) => file.id).toSorted()).toEqual([kept.id, gone.id].toSorted());
    expect(page.canDelete).toBe(true);

    const details = yield* api.request("GET", `${files}/${gone.id}/details`);
    yield* answers(details, 200);
    expect(details.body).toMatchObject({ id: gone.id, sha256: gone.sha256, size: gone.size });

    const removed = yield* api.request("DELETE", `${files}/${gone.id}`);
    yield* answers(removed, 204);
    const after = yield* api.request("GET", files, shaping);
    expect((yield* decoded(after, Page)).files.map((file) => file.id)).toEqual([kept.id]);
    const readGone = yield* api.request("GET", `${files}/${gone.id}/details`);
    yield* answers(readGone, 404);
    yield* failedWith(readGone, "FileNotFound");
    const download = yield* api.request("GET", `${files}/${gone.id}`);
    yield* answers(download, 404);

    const before = yield* api.request("GET", `${api.base}/blob-settings`);
    yield* answers(before, 200);
    const initial = yield* decoded(before, Settings);
    expect(initial).toMatchObject({ canEdit: true, minTtlSeconds: 3600, maxTtlSeconds: 31536000 });
    const changed = yield* api.request("PUT", `${api.base}/blob-settings`, {
      body: { ttlSeconds: 7200 },
    });
    yield* answers(changed, 200);
    expect((yield* decoded(changed, Settings)).ttlSeconds).toBe(7200);
    const reread = yield* api.request("GET", `${api.base}/blob-settings`);
    expect((yield* decoded(reread, Settings)).ttlSeconds).toBe(7200);
  });

journey(manageCloud, ({ api }) => manageBody(api));
journey(manageSelfHost, ({ api }) => manageBody(api));

const lifetimeBody = (api: ApiDriver) =>
  Effect.gen(function* () {
    const settings = `${api.base}/blob-settings`;
    const saved = yield* api.request("PUT", settings, { body: { ttlSeconds: 7200 } });
    yield* answers(saved, 200);
    for (const ttlSeconds of [3599, 31_536_001]) {
      const refused = yield* api.request("PUT", settings, { body: { ttlSeconds } });
      yield* answers(refused, 400);
      yield* failedWith(refused, "BlobTtlOutOfRange");
      const unchanged = yield* api.request("GET", settings);
      expect((yield* decoded(unchanged, Settings)).ttlSeconds).toBe(7200);
    }
  });

journey(lifetimeCloud, ({ api }) => lifetimeBody(api));
journey(lifetimeSelfHost, ({ api }) => lifetimeBody(api));

const sourceFile = (cliDirectory: string, name: string, content: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const file = path.join(cliDirectory, name);
    yield* fs.writeFileString(file, content);
    return file;
  });

const Put = Schema.fromJsonString(Handle);
const Saved = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.String,
    path: Schema.String,
    size: Schema.Int,
    sha256: Schema.String,
  }),
);

journey(cliPut, ({ cli }) =>
  Effect.gen(function* () {
    const source = yield* sourceFile(cli.directory, "notes.txt", note);
    const put = yield* cli.run(["files", "put", source, "--content-type", "text/plain"]);
    expect(put.exitCode).toBe(0);
    const handle = yield* Schema.decodeUnknownEffect(Put)(put.rawStdout);
    expect(handle).toMatchObject({
      sha256: sha256(note),
      size: Buffer.byteLength(note),
      contentType: "text/plain",
    });
    const get = yield* cli.run(["files", "get", handle.id]);
    expect(get.exitCode).toBe(0);
    expect(get.rawStdout).toBe(note);
  }),
);

journey(cliPutType, ({ cli }) =>
  Effect.gen(function* () {
    const stored = [
      ["config.yml", "name: executor\n", "application/yaml"],
      ["config.toml", 'name = "executor"\n', "application/toml"],
      ["config.json", '{"name":"executor"}\n', "application/json"],
      ["config.unknown", "executor\n", "application/octet-stream"],
    ] as const;
    for (const [name, text, contentType] of stored) {
      const put = yield* cli.run(["files", "put", yield* sourceFile(cli.directory, name, text)]);
      expect(put.exitCode).toBe(0);
      expect(yield* Schema.decodeUnknownEffect(Put)(put.rawStdout)).toMatchObject({ contentType });
    }
  }),
);

journey(cliPutSelfHost, ({ cli, hosted }) =>
  Effect.gen(function* () {
    const organization = hosted.organization?.slug ?? "";
    expect(hosted.apiKey).toBeDefined();
    const token = hosted.apiKey === undefined ? "" : Redacted.value(hosted.apiKey);
    const signed = { environment: { EXECUTOR_ACCESS_TOKEN: token } };
    const source = yield* sourceFile(cli.directory, "notes.txt", note);
    const put = yield* cli.run(
      ["files", "put", source, "--content-type", "text/plain", "--organization", organization],
      signed,
    );
    expect(put.exitCode).toBe(0);
    const handle = yield* Schema.decodeUnknownEffect(Put)(put.rawStdout);
    expect(handle).toMatchObject({
      sha256: sha256(note),
      size: Buffer.byteLength(note),
      contentType: "text/plain",
    });
    const get = yield* cli.run(["files", "get", handle.id, "--organization", organization], signed);
    expect(get.exitCode).toBe(0);
    expect(get.rawStdout).toBe(note);
  }),
);

journey(cliGet, ({ cli }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const content = `${note.repeat(20)}`;
    const source = yield* sourceFile(cli.directory, "report.txt", content);
    const put = yield* cli.run(["files", "put", source, "--content-type", "text/plain"]);
    const handle = yield* Schema.decodeUnknownEffect(Put)(put.rawStdout);

    const path = yield* Path.Path;
    const whole = path.join(cli.directory, "whole.txt");
    const saved = yield* cli.run(["files", "get", handle.id, "--output", whole]);
    expect(saved.exitCode).toBe(0);
    const shown = yield* Schema.decodeUnknownEffect(Saved)(saved.rawStdout);
    expect(shown).toMatchObject({ id: handle.id, size: Buffer.byteLength(content) });
    expect(shown.sha256).toBe(handle.sha256);
    expect(sha256(yield* fs.readFileString(whole))).toBe(shown.sha256);

    const partial = yield* sourceFile(cli.directory, "partial.txt", content.slice(0, 500));
    const resumed = yield* cli.run(["files", "get", handle.id, "--output", partial, "--resume"]);
    expect(resumed.exitCode).toBe(0);
    const finished = yield* Schema.decodeUnknownEffect(Saved)(resumed.rawStdout);
    expect(finished.sha256).toBe(handle.sha256);
    expect(yield* fs.readFileString(partial)).toBe(content);
  }),
);

const ResourceLink = Schema.Struct({
  type: Schema.Literal("resource_link"),
  uri: Schema.String,
  mimeType: Schema.String,
  size: Schema.Int,
});
const Contents = Schema.Array(Schema.Struct({ uri: Schema.String, text: Schema.String }));

journey(mcpResource, ({ cli, mcp }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const version = yield* frameworkVersion(cli);
    yield* addSource(cli, { name: "Files", files: filesAppSource(version), deploy: true });
    const stored = yield* mcp.call("call", {
      calls: { path: "tools.files.store", input: { text: note } },
    });
    expect(stored.isError).toBe(false);
    const links = yield* Schema.decodeUnknownEffect(Schema.Array(ResourceLink))(stored.links);
    expect(links).toHaveLength(1);
    const [link] = links;
    expect(link).toMatchObject({ mimeType: "text/plain", size: Buffer.byteLength(note) });
    const read = yield* mcp.read(link?.uri ?? "");
    expect(read.error).toBeUndefined();
    const [contents] = yield* Schema.decodeUnknownEffect(Contents)(read.contents);
    expect(contents?.text).toBe(note);

    const big = yield* sourceFile(cli.directory, "big.bin", "");
    yield* fs.writeFile(big, new Uint8Array(9 * 1024 * 1024).fill(65));
    const put = yield* cli.run(["files", "put", big]);
    const large = yield* Schema.decodeUnknownEffect(Put)(put.rawStdout);
    const tooLarge = yield* mcp.read((link?.uri ?? "").replace(/[^/]+$/u, large.id), {
      masked: [
        {
          pattern: /file-links\/[\w.-]+/gu,
          as: "file-links/<token>",
          because: "the signed link's token, which differs every run",
        },
      ],
    });
    expect(tooLarge.error?.message).toContain("over this server's resource read limit");
    expect(tooLarge.error?.message).toContain("/file-links/");
    expect(tooLarge.contents).toEqual([]);
  }),
);

const tooLargeMask = {
  masked: [
    {
      pattern: /file-links\/[\w.-]+/gu,
      as: "file-links/<token>",
      because: "the signed link's token, which differs every run",
    },
  ],
};

journey(mcpResourceCloud, ({ hosted, mcp }) =>
  Effect.gen(function* () {
    const organization = hosted.organization?.id ?? "";
    yield* createSource(hosted, {
      name: "Files",
      files: filesAppSource,
      deploy: true,
    });
    const stored = yield* mcp.call("call", {
      calls: { path: "tools.files.store", input: { text: note } },
    });
    expect(stored.isError).toBe(false);
    const links = yield* Schema.decodeUnknownEffect(Schema.Array(ResourceLink))(stored.links);
    expect(links).toHaveLength(1);
    const [link] = links;
    expect(link).toMatchObject({ mimeType: "text/plain", size: Buffer.byteLength(note) });
    const read = yield* mcp.read(link?.uri ?? "");
    expect(read.error).toBeUndefined();
    const [contents] = yield* Schema.decodeUnknownEffect(Contents)(read.contents);
    expect(contents?.text).toBe(note);

    const client = yield* HttpClient.HttpClient;
    const uploaded = yield* client.execute(
      HttpClientRequest.put(`${hosted.url}/api/organizations/${organization}/files`).pipe(
        HttpClientRequest.setHeaders({
          authorization: `Bearer ${hosted.apiKey === undefined ? "" : Redacted.value(hosted.apiKey)}`,
          "x-executor-content-type": "application/octet-stream",
        }),
        HttpClientRequest.bodyUint8Array(new Uint8Array(9 * 1024 * 1024).fill(65)),
      ),
    );
    expect(uploaded.status).toBe(201);
    const large = yield* Schema.decodeUnknownEffect(Handle)(yield* uploaded.json);
    const tooLarge = yield* mcp.read((link?.uri ?? "").replace(/[^/]+$/u, large.id), tooLargeMask);
    expect(tooLarge.error?.message).toContain("over this server's resource read limit");
    expect(tooLarge.error?.message).toContain("/file-links/");
    expect(tooLarge.contents).toEqual([]);
  }),
);
