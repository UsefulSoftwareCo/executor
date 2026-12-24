import { makeHandoff, type Handoff } from "@executor-js/sdk/core";
import { withRequestLookups } from "@executor-js/apps-host/portable";
import type { McpBackend } from "@executor-js/mcp";
import type { McpAddress } from "@executor-js/mcp-auth";
import { Cause, Context, Effect, Exit } from "effect";
import type { McpAccess } from "../contracts/mcp.ts";

const sideBySide = 2;

export interface SharedReads {
  readonly share: <A, E, R>(
    key: string,
    alone: Effect.Effect<A, E, R>,
    together: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

export const SharedListReads = Context.Reference<SharedReads | undefined>(
  "hosted/SharedListReads",
  { defaultValue: () => undefined },
);

type Ended =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "failed" }
  | { readonly kind: "left" };

interface Round {
  readonly begin: Handoff<void>;
  readonly ended: Handoff<Ended>;
}

interface Line {
  running: number;
  next: Round | undefined;
}

export const makeSharedReads = (): SharedReads => {
  const lines = new Map<string, Line>();
  const release = (key: string, line: Line) => {
    const { next } = line;
    line.next = undefined;
    if (next !== undefined) return Effect.asVoid(next.begin.settle(undefined));
    line.running -= 1;
    if (line.running === 0) lines.delete(key);
    return Effect.void;
  };
  const share = <A, E, R>(
    key: string,
    alone: Effect.Effect<A, E, R>,
    together: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        const line = lines.get(key) ?? { running: 0, next: undefined };
        lines.set(key, line);
        const joined = line.next;
        if (joined !== undefined)
          return restore(
            Effect.flatMap(joined.ended.await, (ended) =>
              ended.kind === "read"
                ? Effect.as(
                    Effect.annotateCurrentSpan("executor.mcp.list.shared", true),
                    ended.value as A,
                  )
                : ended.kind === "left"
                  ? share(key, alone, together)
                  : together,
            ),
          );
        const round: Round = { begin: makeHandoff(), ended: makeHandoff() };
        const waits = line.running >= sideBySide;
        if (waits) line.next = round;
        else line.running += 1;
        return restore(waits ? Effect.andThen(round.begin.await, together) : alone).pipe(
          Effect.onExit((exit) =>
            Effect.suspend(() => {
              if (line.next !== round) return release(key, line);
              line.next = undefined;
              return Effect.void;
            }).pipe(
              Effect.andThen(
                round.ended.settle(
                  Exit.isSuccess(exit)
                    ? { kind: "read", value: exit.value }
                    : Cause.hasInterrupts(exit.cause)
                      ? { kind: "left" }
                      : { kind: "failed" },
                ),
              ),
            ),
          ),
        );
      }),
    );
  return { share };
};

export interface CallerReads {
  readonly share: <A, E, R>(
    name: string,
    alone: Effect.Effect<A, E, R>,
    together: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
}

const ownReads: CallerReads = { share: (_name, alone) => alone };

type NativeApps<E extends Error> = NonNullable<McpBackend<E>["nativeApps"]>;

export const CurrentCallerReads = Context.Reference<CallerReads>("hosted/CurrentCallerReads", {
  defaultValue: () => ownReads,
});

export const callerReads = (
  reads: SharedReads,
  access: McpAccess,
  address: McpAddress,
): CallerReads => {
  const caller = JSON.stringify([access, address]);
  return {
    share: (name, alone, together) =>
      reads.share(JSON.stringify([caller, name]), alone, withRequestLookups(together)),
  };
};

export const sharingServedApps = <E extends Error, E2, R>(
  make: Effect.Effect<McpBackend<E>, E2, R>,
  reads: CallerReads,
) =>
  Effect.gen(function* () {
    const backend = yield* make.pipe(Effect.provideService(CurrentCallerReads, reads));
    const native = backend.nativeApps;
    if (reads === ownReads || native === undefined) return backend;
    const context = yield* Effect.context<R>();
    const share = <A>(name: string, read: (native: NativeApps<E>) => Effect.Effect<A, E>) =>
      reads.share(
        name,
        read(native),
        make.pipe(
          Effect.provideService(CurrentCallerReads, ownReads),
          Effect.orDie,
          Effect.flatMap((fresh) => read(fresh.nativeApps ?? native)),
          Effect.provideContext(context),
        ),
      );
    return {
      ...backend,
      nativeApps: {
        ...native,
        declared: share("declared", ({ declared }) => declared),
        visible: share("visible", ({ visible }) => visible),
        served: share("served", ({ served }) => served),
        resources: share("resources", ({ resources }) => resources),
        resourceTemplates: share("resourceTemplates", ({ resourceTemplates }) => resourceTemplates),
        prompts: share("prompts", ({ prompts }) => prompts),
      },
    } satisfies McpBackend<E>;
  });
