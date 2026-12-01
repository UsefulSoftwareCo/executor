import { Effect, Layer, Path } from "effect";
import { FileSystem } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { defaultFileLimits } from "../src/contracts/limits.ts";
import { diskServiceFileSystem } from "../src/node/disk-service.ts";
import { makeFileStore } from "../src/node/files.ts";
import { fileCallUrl } from "../src/stores/file-paths.ts";

const stored = new Map<string, Uint8Array>();
const refusing = { deletes: false };
const keyOf = (url: URL) =>
  decodeURIComponent(url.pathname.replace(/^\/+/u, "").replace(/\/+$/u, ""));

const disk = {
  fetch: async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const key = keyOf(url);
    const directory = url.pathname.endsWith("/");
    const method = init?.method ?? "GET";
    const under = [...stored.keys()].filter((name) => key === "" || name.startsWith(`${key}/`));
    if (method === "PUT") {
      stored.set(key, new Uint8Array(await new Response(init?.body ?? null).arrayBuffer()));
      return new Response(null, { status: 201 });
    }
    if (method === "DELETE" && refusing.deletes) return new Response(null, { status: 500 });
    if (method === "DELETE") {
      if (directory) {
        if (under.length === 0) return new Response(null, { status: 404 });
        for (const name of under) stored.delete(name);
        return new Response(null, { status: 200 });
      }
      return stored.delete(key)
        ? new Response(null, { status: 200 })
        : new Response(null, { status: 404 });
    }
    if (directory) {
      if (under.length === 0) return new Response(null, { status: 404 });
      const names = new Map<string, string>();
      for (const name of under) {
        const rest = name.slice(key === "" ? 0 : key.length + 1).split("/");
        names.set(rest[0] ?? "", rest.length > 1 ? "directory" : "file");
      }
      return Response.json([...names].map(([name, type]) => ({ name, type })));
    }
    const file = stored.get(key);
    if (file === undefined) return new Response(null, { status: 404 });
    if (method === "HEAD")
      return new Response(null, {
        status: 200,
        headers: { "content-length": String(file.length) },
      });
    return new Response(file as BodyInit, { status: 200 });
  },
};

const run = Effect.gen(function* () {
  const store = yield* makeFileStore({ directory: "/data", limits: defaultFileLimits });
  const call = (operation: string, query: Record<string, string | boolean>, body?: Uint8Array) =>
    Effect.gen(function* () {
      const href = fileCallUrl("app_a", operation, query);
      const request = new Request(
        href,
        body === undefined ? { method: "POST" } : { method: "PUT", body: body as BodyInit },
      );
      const response = HttpServerResponse.toWeb(
        yield* store.handle("app_a", operation, new URL(href), HttpServerRequest.fromWeb(request)),
      );
      if (operation === "read" && response.headers.get("x-apps-host-error") === null)
        return new TextDecoder().decode(yield* Effect.promise(() => response.arrayBuffer()));
      return (yield* Effect.promise(() => response.json())) as unknown;
    });
  const text = (value: string) => new TextEncoder().encode(value);
  yield* call("write", { path: "/self.txt" }, text("hello"));
  yield* call("write", { path: "/spelled.txt" }, text("spelled"));
  yield* call("write", { path: "/copied.txt" }, text("copied"));
  const tight = yield* makeFileStore({
    directory: "/tight",
    limits: { ...defaultFileLimits, appBytes: 20, writeBytes: 20 },
  });
  const tightCall = (
    operation: string,
    query: Record<string, string | boolean>,
    body?: Uint8Array,
  ) =>
    Effect.gen(function* () {
      const href = fileCallUrl("app_t", operation, query);
      const request = new Request(
        href,
        body === undefined ? { method: "POST" } : { method: "PUT", body: body as BodyInit },
      );
      const response = HttpServerResponse.toWeb(
        yield* tight.handle("app_t", operation, new URL(href), HttpServerRequest.fromWeb(request)),
      );
      return (yield* Effect.promise(() => response.json())) as unknown;
    });
  yield* tightCall("write", { path: "/twelve.txt" }, text("twelve bytes"));
  const copyPastQuota = yield* tightCall("copy", { from: "/twelve.txt", to: "/again.txt" });
  yield* call("write", { path: "/kept.txt" }, text("kept"));
  refusing.deletes = true;
  const removalRefused = yield* Effect.result(store.removeApp("app_a"));
  refusing.deletes = false;
  const keptAfterRefusal = yield* call("read", { path: "/kept.txt" });
  return {
    removalFailed: removalRefused._tag === "Failure",
    keptAfterRefusal,
    copyPastQuota,
    ontoItself: yield* call("rename", { from: "/self.txt", to: "/self.txt" }),
    ontoItselfText: yield* call("read", { path: "/self.txt" }),
    ontoItselfSpelled: yield* call("rename", { from: "/spelled.txt", to: "//spelled.txt" }),
    ontoItselfSpelledText: yield* call("read", { path: "/spelled.txt" }),
    copyOntoItself: yield* call("copy", {
      from: "/copied.txt",
      to: "/copied.txt",
      overwrite: true,
    }),
    copyOntoItselfText: yield* call("read", { path: "/copied.txt" }),
  };
}).pipe(
  Effect.provide(
    Layer.mergeAll(Layer.succeed(FileSystem.FileSystem, diskServiceFileSystem(disk)), Path.layer),
  ),
);

console.log(JSON.stringify(await Effect.runPromise(run)));
