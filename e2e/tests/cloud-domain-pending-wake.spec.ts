import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, FileSystem, Path, Schema, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const probe = (
  status: string,
  records: string,
  pglite: string,
) => `import { DateTime, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { cloudAddressStatus } from ${JSON.stringify(status)};
import { migrateAppDomainRecords, writeAppDomainRecords } from ${JSON.stringify(records)};
import { pgliteLayer } from ${JSON.stringify(pglite)};

let wakes = 0;
const coordinator = { getByName: () => ({ wake: async () => { wakes += 1; } }) };
const team = { id: "org_pending", slug: "acme" };
const answer = await Effect.runPromise(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql\`create table organization (id text primary key)\`;
    yield* sql\`insert into organization (id) values (\${team.id})\`;
    yield* migrateAppDomainRecords;
    yield* writeAppDomainRecords(
      [{ organization: team.id, slug: team.slug, status: "pending" }],
      DateTime.makeUnsafe(Date.now()),
    );
    const statusOf = yield* cloudAddressStatus(coordinator, "https://apps.example");
    return yield* statusOf(sql)(team);
  }).pipe(Effect.provide(pgliteLayer({}))),
);
console.log(JSON.stringify({ answer, wakes }));
`;

const Results = Schema.Struct({ answer: Schema.Unknown, wakes: Schema.Number });

it.live(
  "an app's address asked about while its organisation's domain is still pending wakes Cloud's domain coordinator, so the certificate work does not wait out an idle alarm",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const processes = yield* ChildProcessSpawner.ChildProcessSpawner;
      const directory = yield* fs.makeTempDirectoryScoped({
        directory: path.resolve("apps/hosted/cloud"),
        prefix: ".domain-wake-probe-",
      });
      const file = path.join(directory, "probe.ts");
      yield* fs.writeFileString(
        file,
        probe(
          path.resolve("apps/hosted/cloud/src/infrastructure/app-domain-status-apps.ts"),
          path.resolve("apps/hosted/cloud/src/implementation/app-domain-records.ts"),
          path.resolve("packages/fumadb-effect/src/implementation/pglite.ts"),
        ),
      );
      const child = yield* processes.spawn(
        ChildProcess.make("bun", [file], { cwd: path.resolve("apps/hosted/cloud") }),
      );
      const [stdout, stderr, code] = yield* Effect.all(
        [
          child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.decodeText(), Stream.mkString),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      expect(code, stderr).toBe(0);
      const seen = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Results))(
        stdout.trim().split("\n").at(-1) ?? "",
      );
      expect(seen.answer, "the address is reported as pending").toBe("pending");
      expect(seen.wakes, "the pending record woke the coordinator").toBe(1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  60_000,
);
