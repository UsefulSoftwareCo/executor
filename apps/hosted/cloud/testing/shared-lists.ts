import {
  callerReads,
  makeSharedReads,
  McpAccess,
  type SharedReads,
  sharingServedApps,
} from "@executor-js/hosted-server";
import type { McpBackend } from "@executor-js/mcp";
import { StorageError } from "@executor-js/sdk/core";
import { Effect, Schema, Semaphore } from "effect";
import { HttpServerResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { makeListingQueue } from "../src/implementation/mcp-listing-queue.ts";

export const caller = (person: {
  readonly user: string;
  readonly organization: string;
  readonly connection: string;
  readonly role: "member" | "admin";
  readonly apps: ReadonlyArray<string> | "all";
}) =>
  Schema.decodeUnknownSync(McpAccess)({
    userId: person.user,
    clientId: "client",
    access: {
      organization: person.organization,
      owner: `organization:${person.organization}`,
      role: person.role,
    },
    grant: {
      id: person.connection,
      policy:
        person.apps === "all"
          ? { kind: "all" }
          : {
              kind: "tools",
              approval: "client",
              apps: person.apps.map((app) => ({ app, tools: { kind: "all" } })),
            },
      target: { kind: "mcp", mode: "model" },
    },
  });

export const readMillis = 100;

interface Saw {
  readonly reader: string;
  readonly list: string;
  readonly changes: number;
}

export const lists = ["declared", "prompts"] as const;

export const changingWorld = () => {
  const world = { changes: 0, reads: 0, failing: false };
  const reads = makeSharedReads();
  const backendOf = (access: McpAccess) =>
    Effect.sync(() => {
      const remembered: { changes: number | undefined } = { changes: undefined };
      const read = (list: string) =>
        Effect.gen(function* () {
          world.reads += 1;
          const { failing } = world;
          const changes = (remembered.changes ??= world.changes);
          yield* Effect.sleep(readMillis);
          if (failing) return yield* new StorageError();
          return [{ reader: JSON.stringify(access), list, changes }];
        });
      return {
        nativeApps: Object.fromEntries(lists.map((list) => [list, read(list)])),
      } as unknown as McpBackend<StorageError>;
    });
  const ask = (
    access: McpAccess,
    asks: ReadonlyArray<(typeof lists)[number]>,
    mode: "model" | "browser",
  ) =>
    Effect.forkChild(
      Effect.flatMap(
        sharingServedApps(backendOf(access), callerReads(reads, access, { mode })),
        (backend) =>
          Effect.forEach(
            asks,
            (list) =>
              (backend.nativeApps?.[list] ?? Effect.die("no apps")) as unknown as Effect.Effect<
                ReadonlyArray<Saw>,
                StorageError
              >,
          ),
      ).pipe(Effect.map((answers) => answers.flat())),
      { startImmediately: true },
    );
  return { world, ask, pass: (millis: number) => TestClock.adjust(millis) };
};

const connections = 4;
const queryMillis = 100;
const queriesPerList = 5;

export const listStorm = (requests: number, shared: boolean) =>
  Effect.gen(function* () {
    const pool = yield* Semaphore.make(connections);
    const query = pool.withPermits(1)(Effect.sleep(queryMillis));
    const counted = { reads: 0, answered: 0, refused: 0 };
    const reads: SharedReads = shared ? makeSharedReads() : { share: (_key, alone) => alone };
    const queue = makeListingQueue();
    const list = Effect.gen(function* () {
      yield* query;
      const read = Effect.suspend(() => {
        counted.reads += 1;
        return Effect.repeat(query, { times: queriesPerList - 1 });
      });
      yield* reads.share("one caller", read, read);
      return HttpServerResponse.text("listed");
    });
    yield* Effect.forEach(
      Array.from({ length: requests }),
      () =>
        Effect.forkChild(
          queue(list).pipe(
            Effect.tap((response) =>
              Effect.sync(() => {
                if (response.status === 200) counted.answered += 1;
                else counted.refused += 1;
              }),
            ),
          ),
          { startImmediately: true },
        ),
      { discard: true },
    );
    yield* Effect.repeat(TestClock.adjust(queryMillis), { times: 600 });
    return counted;
  }).pipe(Effect.scoped);
