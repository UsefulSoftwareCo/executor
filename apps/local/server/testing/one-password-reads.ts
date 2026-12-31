import * as NodeServices from "@effect/platform-node/NodeServices";
import type { CredentialsError } from "@executor-js/sdk/core";
import { ConfigProvider, Effect, Fiber, FileSystem, Layer, Redacted } from "effect";
import { openOnePassword } from "../src/implementation/one-password.ts";

interface Item {
  readonly opPath: string;
  readonly connection: string;
  readonly reference: string;
}

const reader = (connection: string) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem;
    const directory = yield* files.makeTempDirectoryScoped();
    const { source } = yield* openOnePassword(directory, Redacted.make("ab".repeat(32)));
    return (reference: string, refused?: string) =>
      source
        .read({
          references: { key: { source: "1password", connection, reference } },
          ...(refused === undefined ? {} : { rejected: { key: Redacted.make(refused) } }),
        })
        .pipe(Effect.map(({ key }) => (key === undefined ? undefined : Redacted.value(key))));
  });

const provided = (opPath: string) =>
  Layer.merge(
    NodeServices.layer,
    ConfigProvider.layer(ConfigProvider.fromUnknown({ EXECUTOR_OP_PATH: opPath })),
  );

const reason = (error: CredentialsError) => Effect.succeed({ failed: error.unavailable?.reason });

export const readsAfterAnOlderRead = <E1, E2>(
  input: Item & {
    readonly asked: Effect.Effect<void, E1>;
    readonly approveOnlyTheOpenQuestion: Effect.Effect<void, E2>;
    readonly refused: string;
  },
) =>
  Effect.gen(function* () {
    const read = yield* reader(input.connection);
    const running = yield* Effect.forkChild(read(input.reference), { startImmediately: true });
    yield* input.asked;
    const fresh = yield* Effect.forkChild(
      Effect.catch(read(input.reference, input.refused), reason),
      { startImmediately: true },
    );
    yield* input.approveOnlyTheOpenQuestion;
    return {
      running: yield* Fiber.join(running),
      refused: yield* Fiber.join(fresh),
      next: yield* Effect.catch(read(input.reference), reason),
    };
  }).pipe(Effect.scoped, Effect.provide(provided(input.opPath)));

export const readsAfterARefusal = <E>(input: Item & { readonly decline: Effect.Effect<void, E> }) =>
  Effect.gen(function* () {
    const read = yield* reader(input.connection);
    const first = yield* read(input.reference);
    yield* input.decline;
    const refused = yield* Effect.catch(read(input.reference, first), reason);
    const next = yield* Effect.catch(read(input.reference), reason);
    return { first, refused, next };
  }).pipe(Effect.scoped, Effect.provide(provided(input.opPath)));

export const readsWhileAValueIsRefused = <E1, E2>(
  input: Item & {
    readonly asked: Effect.Effect<void, E1>;
    readonly approve: Effect.Effect<void, E2>;
    readonly another: string;
    readonly refused: string;
  },
) =>
  Effect.gen(function* () {
    const read = yield* reader(input.connection);
    const reading = (reference: string, refused?: string) =>
      Effect.forkChild(read(reference, refused), { startImmediately: true });
    const running = yield* reading(input.reference);
    yield* input.asked;
    const refused = yield* reading(input.reference, input.refused);
    const joined = yield* reading(input.reference);
    const last = yield* reading(input.another);
    yield* input.approve;
    const answers = {
      running: yield* Fiber.join(running),
      joined: yield* Fiber.join(joined),
      last: yield* Fiber.join(last),
    };
    yield* Effect.yieldNow;
    return {
      ...answers,
      refused: refused.pollUnsafe() === undefined ? "still waiting" : yield* Fiber.join(refused),
    };
  }).pipe(Effect.scoped, Effect.provide(provided(input.opPath)));
