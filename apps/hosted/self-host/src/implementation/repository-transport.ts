import { gitRepositories, protectGit, type GitHost } from "@executor-js/app-source/host";
import { AppCodeId, SourceError, type RepositoryBackend } from "@executor-js/sdk/core";
import { Effect, Redacted } from "effect";

export interface Remote {
  readonly url: string;
  readonly authorization: Redacted.Redacted<string>;
}
export type Endpoint = Remote | { readonly local: AppCodeId };
export type Network = (request: Request) => Promise<Response>;
const failure = () => new SourceError({ reason: "git" });
const conflict = () => new SourceError({ reason: "conflict" });
const environment = (endpoint: Endpoint) =>
  "local" in endpoint
    ? {}
    : {
        GIT_CONFIG_COUNT: "2",
        GIT_CONFIG_KEY_0: "http.extraHeader",
        GIT_CONFIG_VALUE_0: "Authorization: " + Redacted.value(endpoint.authorization),
        GIT_CONFIG_KEY_1: "http.followRedirects",
        GIT_CONFIG_VALUE_1: "false",
      };
const path = (host: GitHost, endpoint: Endpoint) =>
  "local" in endpoint ? host.directory + "/" + endpoint.local + ".git" : endpoint.url;
const command = (host: GitHost, args: string[], endpoint?: Endpoint) =>
  host
    .git(args, undefined, endpoint && environment(endpoint))
    .pipe(
      Effect.flatMap(({ code, output }) =>
        code === 0
          ? Effect.succeed(new TextDecoder().decode(output).trimEnd())
          : Effect.fail(failure()),
      ),
    );

const refs = (host: GitHost, endpoint: Endpoint) =>
  command(
    host,
    ["ls-remote", "--refs", path(host, endpoint), "refs/heads/*", "refs/tags/*"],
    endpoint,
  ).pipe(Effect.map((out) => out.split("\n").filter(Boolean).toSorted()));
const same = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((entry, i) => entry === right[i]);

const snapshot = (host: GitHost, endpoint: Endpoint) =>
  Effect.gen(function* () {
    const index = yield* host.temporaryIndex;
    const directory = index.slice(0, Math.max(index.lastIndexOf("/"), index.lastIndexOf("\\")));
    const id = AppCodeId.make("code_snapshot");
    const repo = directory + "/" + id + ".git";
    yield* command(host, ["init", "--bare", "--initial-branch=main", "--template=", repo]);
    const git = (...args: string[]) => command(host, ["--git-dir", repo, ...args], endpoint);
    yield* git(
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "--update-head-ok",
      path(host, endpoint),
      "refs/heads/*:refs/heads/*",
      "refs/tags/*:refs/tags/*",
    );
    const backend = gitRepositories({ ...host, directory, createDirectory: () => Effect.void });
    return { repo, id, backend, git };
  });

export const migrateRepository = (
  host: GitHost,
  source: Endpoint,
  target: Endpoint,
  expected: string,
  preview: boolean,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const before = yield* refs(host, source);
      if (!before.includes(expected + "\trefs/heads/main")) return yield* conflict();
      const copy = yield* snapshot(host, source);
      yield* copy.git("fsck", "--strict", "--full");
      const actual = (yield* copy.git("for-each-ref", "--format=%(objectname)%09%(refname)"))
        .split("\n")
        .toSorted();
      if (!same(actual, before)) return yield* conflict();
      if (preview) return before.length;
      if ("local" in target) yield* gitRepositories(host).create(target.local);
      const existing = yield* refs(host, target);
      if (existing.some((line) => !before.includes(line))) return yield* conflict();
      const main = expected + "\trefs/heads/main";
      for (const entry of [main, ...before.filter((line) => line !== main)]) {
        if (existing.includes(entry)) continue;
        const ref = entry.slice(entry.indexOf("\t") + 1);
        yield* command(
          host,
          [
            "--git-dir",
            copy.repo,
            "push",
            "--force-with-lease=" + ref + ":",
            path(host, target),
            ref + ":" + ref,
          ],
          target,
        );
      }
      const restored = yield* snapshot(host, target);
      yield* restored.git("fsck", "--strict", "--full");
      const checked = (yield* restored.git("for-each-ref", "--format=%(objectname)%09%(refname)"))
        .split("\n")
        .toSorted();
      if (
        !same(checked, before) ||
        !same(yield* refs(host, target), before) ||
        !same(yield* refs(host, source), before)
      )
        return yield* conflict();
      return before.length;
    }),
  );

export const remoteBackend = (
  host: GitHost,
  remote: Remote,
  network: Network,
): RepositoryBackend => {
  const withCopy = <A>(
    f: (backend: RepositoryBackend, id: AppCodeId) => Effect.Effect<A, SourceError>,
  ) => Effect.scoped(Effect.flatMap(snapshot(host, remote), ({ backend, id }) => f(backend, id)));
  return protectGit({
    create: () => Effect.void,
    history: () => withCopy((git, id) => git.history(id)),
    head: (_, branch) => withCopy((git, id) => git.head(id, branch)),
    read: (_, ref) => withCopy((git, id) => git.read(id, ref)),
    file: (_, revision, name) => withCopy((git, id) => git.file(id, revision, name)),
    blob: (_, object) => withCopy((git, id) => git.blob(id, object)),
    commit: (input) =>
      Effect.scoped(
        Effect.gen(function* () {
          const { backend, id, git } = yield* snapshot(host, remote);
          const current = yield* backend.head(id, input.branch);
          if (current !== input.expected) return yield* conflict();
          const result = yield* backend.commit({ ...input, id });
          const ref = "refs/heads/" + input.branch;
          const pushed = yield* git(
            "push",
            "--force-with-lease=" + ref + ":" + (current ?? ""),
            remote.url,
            result.commit + ":" + ref,
          ).pipe(Effect.result);
          const observed = yield* refs(host, remote);
          if (observed.includes(result.commit + "\t" + ref)) return result;
          if (
            pushed._tag === "Failure" &&
            (current === null
              ? !observed.some((line) => line.endsWith("\t" + ref))
              : observed.includes(current + "\t" + ref))
          )
            return yield* failure();
          return yield* conflict();
        }),
      ),
    request: (_, request) =>
      Effect.tryPromise({
        try: async () => {
          const url = new URL(request.url);
          const service = url.pathname.endsWith("/info/refs")
            ? url.searchParams.get("service")
            : url.pathname.split("/").at(-1);
          if (service !== "git-upload-pack" && service !== "git-receive-pack")
            return new Response(null, { status: 404 });
          const info = url.pathname.endsWith("/info/refs");
          if (request.method !== (info ? "GET" : "POST"))
            return new Response(null, { status: 405 });
          const headers = new Headers({
            authorization: Redacted.value(remote.authorization),
            "user-agent": "executor-self-host",
          });
          if (!info) headers.set("content-type", "application/x-" + service + "-request");
          for (const key of ["git-protocol", "content-encoding"]) {
            const value = request.headers.get(key);
            if (value) headers.set(key, value);
          }
          const init: RequestInit & { duplex: "half" } = {
            method: request.method,
            headers,
            body: request.body,
            duplex: "half",
            redirect: "manual",
          };
          const response = await network(
            new Request(remote.url + (info ? "/info/refs?service=" : "/") + service, init),
          );
          if (!response.ok) throw failure();
          return new Response(response.body, {
            headers: {
              "content-type": response.headers.get("content-type") ?? "application/octet-stream",
              "cache-control": "no-store",
            },
          });
        },
        catch: failure,
      }),
  });
};
