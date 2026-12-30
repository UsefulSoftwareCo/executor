import { expect } from "@effect/vitest";
import { NodeServices } from "@effect/platform-node";
import { property, tests } from "@executor-js/lab";
import { nativeGitHost, systemGit } from "@executor-js/app-source/node";
import { AppCodeId, SourceFilePath } from "@executor-js/sdk/core";
import { ConfigProvider, Effect, FileSystem, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { pgliteLayer } from "fumadb-effect/pglite";
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import {
  configuredRepositories,
  repositorySchema,
} from "../src/implementation/repository-routing.ts";
import declarations from "./repository-providers.verifies.ts";

const account = "a".repeat(32);
const owner = "organization:fixture";
const id = AppCodeId.make("code_fixture");
const profiles = {
  GH: { kind: "github", account: 123, appId: 1, organization: "fixture", installation: 22 },
  CF: { kind: "artifacts", account, namespace: "test" },
};
const files = (content: string) => [{ path: SourceFilePath.make("index.ts"), content }];

tests(declarations, {
  "preserves-refs": property(
    {},
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped();
          const native = nativeGitHost(root, systemGit, false);
          const sql = yield* SqlClient.SqlClient;
          yield* repositorySchema;
          yield* sql`create table executor_apps(code text,owner text,repository text,active_deployment text)`;
          yield* sql`insert into executor_apps values (${id},${owner},${id},'dpl_initial')`;
          const secret = generateKeyPairSync("rsa", { modulusLength: 2048 })
            .privateKey.export({ format: "der", type: "pkcs8" })
            .toString("base64");
          const repos = new Map<string, string>();
          const ids = new Map<string, number>();
          let unavailable = false;
          let pushesBeforeFailure = -1;
          const request = async (req: Request) => {
            const url = new URL(req.url);
            if (unavailable) return new Response(null, { status: 503 });
            if (url.pathname.endsWith("/installations/22"))
              return Response.json({ account: { id: 123, login: "fixture" } });
            if (url.pathname.endsWith("/access_tokens"))
              return Response.json({ token: "installation" });
            if (url.pathname.endsWith("/tokens"))
              return Response.json({ success: true, result: { plaintext: "repo-token" } });
            const github = url.hostname === "api.github.com";
            const name =
              req.method === "POST"
                ? JSON.parse(await req.text()).name
                : url.pathname.split("/").at(-1);
            const remote = github
              ? "https://github.com/fixture/" + name + ".git"
              : "https://" + account + ".artifacts.cloudflare.net/git/test/" + name + ".git";
            if (req.method === "POST") {
              const repo = root + "/provider-" + name + ".git";
              execFileSync("git", ["init", "--bare", "--initial-branch=main", repo]);
              repos.set(remote, repo);
              ids.set(name, ids.size + 1);
            }
            return Response.json(
              github
                ? {
                    id: ids.get(name),
                    owner: { id: 123 },
                    name,
                    private: true,
                    disabled: false,
                    archived: false,
                  }
                : { success: true, result: { id: "repo_" + ids.get(name), remote } },
            );
          };
          const host: typeof native = {
            ...native,
            git: (args, input, env) => {
              if (args.includes("push") && pushesBeforeFailure-- === 0)
                return Effect.succeed({ code: 1, output: new Uint8Array() });
              const actual = args.map((arg) => repos.get(arg) ?? arg);
              if (actual.some((arg) => arg.startsWith("https://")))
                return Effect.die("unexpected remote");
              return native.git(actual, input, env);
            },
          };
          const start = (moves: object[], defaults: Record<string, string> = {}) =>
            configuredRepositories(host, request).pipe(
              Effect.provideService(
                ConfigProvider.ConfigProvider,
                ConfigProvider.fromUnknown({
                  EXECUTOR_REPOSITORY_PROVIDERS: JSON.stringify({ profiles, moves, defaults }),
                  EXECUTOR_REPOSITORY_SECRET_GH: secret,
                  EXECUTOR_REPOSITORY_SECRET_CF: "test",
                }),
              ),
            );
          let backend = yield* start([]);
          let head = (yield* backend.commit({
            id,
            branch: "main",
            expected: null,
            message: "first",
            files: files("original"),
          })).commit;
          const tag = "refs/tags/v1";
          const retained = "__executor/sources/fixture";
          for (const ref of [tag, "refs/heads/" + retained]) {
            execFileSync("git", ["--git-dir", root + "/" + id + ".git", "update-ref", ref, head]);
          }
          const initial = head;
          const route = ["GH", "CF", "local", "CF", "GH", "local"];
          let from = "local";
          for (const [generation, to] of route.entries()) {
            const move = { code: id, owner, from, to, generation, head, apply: true };
            const size = repos.size;
            yield* start([{ ...move, apply: false }]);
            expect(repos.size).toBe(size);
            expect(yield* Effect.isFailure(start([{ ...move, owner: "user:wrong" }]))).toBe(true);
            expect(yield* Effect.isFailure(start([{ ...move, head: "0".repeat(40) }]))).toBe(true);
            if (generation === 0) {
              pushesBeforeFailure = 1;
              expect(
                yield* Effect.isFailure(start([{ ...move, to: "configured" }], { [owner]: to })),
              ).toBe(true);
              expect((yield* sql`select complete from self_host_repositories`)[0]?.complete).toBe(
                false,
              );
              expect(yield* backend.head(id, "main")).toBe(head);
            }
            yield* start([move]);
            backend = yield* start([move]);
            expect(yield* backend.head(id, "main")).toBe(head);
            expect(yield* backend.head(id, retained)).toBe(initial);
            const [binding] = yield* sql<{
              name: string;
            }>`select name from self_host_repositories where code=${id} and complete order by generation desc limit 1`;
            expect(binding).toBeDefined();
            const destination =
              root + "/" + (to === "local" ? "" : "provider-") + binding?.name + ".git";
            expect(
              execFileSync("git", ["--git-dir", destination, "rev-parse", tag], {
                encoding: "utf8",
              }).trim(),
            ).toBe(initial);
            expect((yield* backend.history(id)).length).toBe(generation + 1);
            expect((yield* backend.read(id, initial)).files).toEqual(files("original"));
            const input = {
              id,
              branch: "main",
              expected: head,
              message: "edit",
              files: files("edit " + generation),
            };
            head = (yield* backend.commit(input)).commit;
            expect(yield* Effect.isFailure(backend.commit(input))).toBe(true);
            expect((yield* backend.read(id, "main")).files).toEqual(input.files);
            if (to !== "local") {
              unavailable = true;
              expect(yield* Effect.isFailure(backend.read(id, "main"))).toBe(true);
              unavailable = false;
            }
            from = to;
          }
          expect(
            (yield* sql`select active_deployment from executor_apps`)[0]?.active_deployment,
          ).toBe("dpl_initial");
          expect(repos.size).toBe(4);
          const fresh = AppCodeId.make("code_new");
          yield* sql`insert into executor_apps values (${fresh},${owner},null,null)`;
          const defaults = yield* start([], { [owner]: "CF" });
          const first = yield* defaults.commit({
            id: fresh,
            branch: "main",
            expected: null,
            message: "new",
            files: files("hello"),
          });
          expect(yield* (yield* start([])).head(fresh, "main")).toBe(first.commit);
          expect(repos.size).toBe(5);
        }),
      ).pipe(Effect.provide(Layer.merge(NodeServices.layer, pgliteLayer()))),
    { runs: 1 },
  ),
});
