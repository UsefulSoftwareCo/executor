import { gitRepositories, type GitHost } from "@executor-js/app-source/host";
import { AppCodeId, SourceError, type RepositoryBackend } from "@executor-js/sdk/core";
import { Data, Effect, Semaphore } from "effect";
import { SqlClient } from "effect/sql";
import { configuration, connect } from "./repository-providers.ts";
import {
  migrateRepository,
  remoteBackend,
  type Endpoint,
  type Network,
} from "./repository-transport.ts";

export const repositorySchema = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`create table if not exists self_host_repositories (
    code text not null, generation integer not null, owner text not null,
    profile text not null, identity text not null, name text not null, remote_id text not null,
    expected_head text, complete boolean not null default false,
    primary key(code,generation), unique(identity,remote_id), unique(identity,name)
  )`;
});
type Binding = {
  code: string;
  generation: number;
  owner: string;
  profile: string;
  identity: string;
  name: string;
  remote_id: string;
  expected_head: string | null;
  complete: boolean;
};
class ErrorForMove extends Data.TaggedError("RepositoryMigrationError")<{
  readonly code: string;
  readonly message: string;
}> {}
const refused = () => new SourceError({ reason: "storage" });
const key = (name: string) => AppCodeId.make(name);
const original = (id: AppCodeId, owner: string): Binding => ({
  code: id,
  owner,
  generation: 0,
  profile: "local",
  identity: "local",
  remote_id: id,
  name: id,
  complete: true,
  expected_head: null,
});

export const configuredRepositories = (host: GitHost, network: Network) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { settings, connections } = yield* configuration;
    const local = gitRepositories(host);
    if (
      settings.moves.length === 0 &&
      Object.keys(settings.defaults).length === 0 &&
      (yield* sql`select code from self_host_repositories limit 1`).length === 0
    )
      return local;
    const provisioning = Semaphore.makeUnsafe(1);
    const scope = (profile: string) => {
      const value = connections.get(profile)?.profile;
      if (!value) return undefined;
      return value.kind === "github"
        ? "github/" + value.account
        : "artifacts/" + value.account + "/" + value.namespace;
    };
    const open = (row: Binding): Effect.Effect<Endpoint, SourceError> =>
      Effect.gen(function* () {
        if (row.profile === "local") return { local: key(row.name) };
        const connection = connections.get(row.profile);
        if (!connection || scope(row.profile) !== row.identity) return yield* refused();
        return (yield* connect(connection, network, row.name, {
          name: row.name,
          id: row.remote_id,
        })).remote;
      });
    const state = (id: AppCodeId) =>
      Effect.gen(function* () {
        const apps = yield* sql<{
          owner: string;
          repository: string | null;
        }>`select distinct owner,repository from executor_apps where code=${id}`;
        const rows =
          yield* sql<Binding>`select * from self_host_repositories where code=${id} order by generation desc`;
        const app = apps[0];
        const current = rows.find((row) => row.complete);
        if (
          rows.length &&
          (!app || apps.length !== 1 || rows.some((row) => row.owner !== app.owner))
        )
          return yield* refused();
        return {
          app,
          current,
          pending: rows.find((row) => !row.complete),
          shared: apps.length > 1,
        };
      });
    const reserve = (
      id: AppCodeId,
      owner: string,
      generation: number,
      profile: string,
      head: string | null,
      existing?: { name: string; id: string },
    ) =>
      Effect.gen(function* () {
        const connection = connections.get(profile);
        const identity = scope(profile) ?? "local";
        if ((profile !== "local" && !connection) || (profile === "local" && existing))
          return yield* refused();
        const name =
          existing?.name ??
          (profile === "local" ? "code_" + crypto.randomUUID() : id + "-" + generation);
        const destination = connection
          ? (yield* connect(connection, network, name, existing)).destination
          : { name, id: name };
        const [row] = yield* sql<Binding>`insert into self_host_repositories
      (code,generation,owner,profile,identity,name,remote_id,expected_head,complete)
      values (${id},${generation},${owner},${profile},${identity},${destination.name},${destination.id},${head},${head === null}) returning *`;
        if (!row) return yield* refused();
        return row;
      });

    const moving = new Set<string>();
    for (const instruction of settings.moves) {
      const to =
        instruction.to === "configured" ? settings.defaults[instruction.owner] : instruction.to;
      if (!to || moving.has(instruction.code))
        return yield* new ErrorForMove({
          code: instruction.code,
          message: "Missing owner default or more than one move for this code ID",
        });
      moving.add(instruction.code);
      const move = { ...instruction, to };
      const id = key(move.code);
      const { app, current, pending, shared } = yield* state(id);
      if (
        !app ||
        shared ||
        app.owner !== move.owner ||
        app.repository !== id ||
        move.from === move.to
      )
        return yield* new ErrorForMove({
          code: id,
          message: "check owner, initialized source and distinct providers",
        });
      const from = current ?? original(id, app.owner);
      if (
        from.generation === move.generation + 1 &&
        from.expected_head === move.head &&
        from.profile === move.to
      )
        continue;
      if (
        from.generation !== move.generation ||
        from.profile !== move.from ||
        (move.to !== "local" && !connections.has(move.to))
      )
        return yield* new ErrorForMove({
          code: id,
          message: "stale generation or unknown provider",
        });
      if (
        pending &&
        (pending.profile !== move.to ||
          pending.expected_head !== move.head ||
          (move.existing &&
            (pending.name !== move.existing.name || pending.remote_id !== move.existing.id)))
      )
        return yield* new ErrorForMove({ code: id, message: "different incomplete migration" });
      const source = yield* open(from);
      const count = yield* migrateRepository(host, source, source, move.head, true);
      if (!move.apply) {
        yield* Effect.logInfo("Repository migration preview", {
          code: id,
          refs: count,
          from: move.from,
          to: move.to,
        });
        continue;
      }
      const target =
        pending ??
        (yield* reserve(id, app.owner, move.generation + 1, move.to, move.head, move.existing));
      yield* migrateRepository(host, source, yield* open(target), move.head, false);
      yield* sql`update self_host_repositories set complete=true where code=${id} and generation=${target.generation}`;
      yield* Effect.logInfo("Repository migration verified", {
        code: id,
        refs: count,
        generation: target.generation,
      });
    }

    const resolve = (id: AppCodeId) =>
      Effect.gen(function* () {
        const { app, current, shared } = yield* state(id);
        if (current) return current;
        if (
          !app ||
          shared ||
          app.repository !== null ||
          !Object.hasOwn(settings.defaults, app.owner)
        )
          return undefined;
        const profile = settings.defaults[app.owner];
        if (!profile || profile === "local") return undefined;
        return yield* reserve(id, app.owner, 0, profile, null);
      }).pipe(
        provisioning.withPermits(1),
        Effect.mapError(() => refused()),
      );

    const run = <A>(
      id: AppCodeId,
      f: (backend: RepositoryBackend, code: AppCodeId) => Effect.Effect<A, SourceError>,
    ) =>
      Effect.gen(function* () {
        const binding = yield* resolve(id);
        if (!binding) return yield* f(local, id);
        const endpoint = yield* open(binding);
        return "local" in endpoint
          ? yield* f(local, endpoint.local)
          : yield* f(remoteBackend(host, endpoint, network), id);
      });
    return {
      create: (id) => run(id, (git, code) => git.create(code)),
      history: (id) => run(id, (git, code) => git.history(code)),
      head: (id, branch) => run(id, (git, code) => git.head(code, branch)),
      read: (id, ref) => run(id, (git, code) => git.read(code, ref)),
      file: (id, commit, path) => run(id, (git, code) => git.file(code, commit, path)),
      blob: (id, object) => run(id, (git, code) => git.blob(code, object)),
      commit: (input) => run(input.id, (git, id) => git.commit({ ...input, id })),
      request: (id, request) => run(id, (git, code) => git.request(code, request)),
    } satisfies RepositoryBackend;
  });
