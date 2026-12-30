import { Effect, Queue, Stream } from "effect";
import * as Scheduler from "effect/Scheduler";
import type { Runtime } from "../src/contracts/runtime.ts";
import {
  AppCodeId,
  AppId,
  BuildId,
  type Json,
  OwnerId,
  VersionId,
} from "../src/contracts/shared.ts";
import { makeAppData } from "../src/implementation/app-storage.ts";
import type { ExecutorDatabase } from "../src/implementation/storage.ts";

const app = AppId.make("app_board");
const code = AppCodeId.make("code_board");
const owner = OwnerId.make("owner_acme");
const version = VersionId.make("dpl_board");
const stored = {
  id: app,
  code,
  repository: null,
  owner,
  name: "board",
  activeDeployment: version,
  copiedFrom: null,
  deploySequence: 1,
  activatedSequence: 1,
  createdAt: new Date(0),
  slug: "board",
  deployment: {
    id: version,
    code,
    owner,
    build: BuildId.make("bld_board"),
    requirements: { accounts: {}, sql: true },
    createdAt: new Date(0),
    sourceCommit: null,
    fileCount: 1,
  },
};
const storage = {
  orm: () => ({ findFirst: () => Effect.succeed(stored) }),
} as unknown as ExecutorDatabase;

export const liveQuery = Effect.fn(function* (answer: (state: number) => Json) {
  const tasks: Array<() => void> = [];
  const scheduler = new Scheduler.MixedScheduler("async", (task) => {
    tasks.push(task);
    return () => {
      const at = tasks.indexOf(task);
      if (at >= 0) tasks.splice(at, 1);
    };
  });
  const runUntilNothingIsLeft = Effect.sync(() => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  });
  const settled = <A, E, R>(work: Effect.Effect<A, E, R>) =>
    work.pipe(
      Effect.provideService(Scheduler.Scheduler, scheduler),
      Effect.forkScoped({ startImmediately: true }),
      Effect.tap(runUntilNothingIsLeft),
    );
  let state = 0;
  let made = 0;
  let revisions: Queue.Queue<number> | undefined;
  const runtime: Pick<Runtime, "changes" | "query"> = {
    changes: () =>
      Stream.unwrap(
        Effect.map(Queue.sliding<number>(1), (queue) => {
          revisions = queue;
          return Stream.fromQueue(queue);
        }),
      ),
    query: ({ observeRevision }) =>
      Effect.sync(() => {
        observeRevision?.(state);
        made += 1;
        return answer(state);
      }),
  };
  const data = makeAppData(
    storage,
    () => Effect.succeed({ accounts: { app: {}, user: {} } } as never),
    runtime as Runtime,
    undefined,
  );
  return {
    answers: yield* data.subscribe({ app, name: "board", input: {} } as never),
    made: () => made,
    settled,
    change: Effect.suspend(() => {
      state += 1;
      return settled(Queue.offer(revisions!, state));
    }),
  };
});
