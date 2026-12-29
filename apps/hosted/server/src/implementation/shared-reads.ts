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

export const SharedCallReads = Context.Reference<SharedReads | undefined>(
  "hosted/SharedCallReads",
  { defaultValue: () => undefined },
);

type Ended =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "failed" }
  | { readonly kind: "late" }
  | { readonly kind: "left" };

interface Round {
  readonly begin: Handoff<void>;
  readonly ended: Handoff<Ended>;
}

interface Line {
  running: number;
  readonly next: Map<string, Round>;
}

interface LineRules {
  readonly sideBySide: number;
  readonly lineOf: (key: string) => string;
  readonly noted: string;
  readonly missed?: string;
  readonly triesMillis: ReadonlyArray<number | undefined>;
}
const perKey: LineRules = {
  sideBySide,
  lineOf: (key) => key,
  noted: "executor.mcp.list.shared",
  triesMillis: [undefined],
};

export const callLine = (connections: number): LineRules => ({
  sideBySide: connections,
  lineOf: () => "calls",
  noted: "executor.mcp.call.reads_shared",
  missed: "executor.mcp.call.shared_read_missed",
  // external: A connection can go silent, and the pool sets no limit for a read somebody waits for.
  triesMillis: [1_000, 5_000],
});

export const makeSharedReads = ({
  sideBySide,
  lineOf,
  noted,
  missed,
  triesMillis,
}: LineRules = perKey): SharedReads => {
  const lines = new Map<string, Line>();
  const release = (name: string, line: Line) => {
    const [longest] = line.next;
    if (longest !== undefined) {
      const [key, next] = longest;
      line.next.delete(key);
      return Effect.asVoid(next.begin.settle(undefined));
    }
    line.running -= 1;
    if (line.running === 0) lines.delete(name);
    return Effect.void;
  };
  const endOf = ({ begin, ended }: Round, longest: number | undefined): Effect.Effect<Ended> =>
    longest === undefined
      ? ended.await
      : Effect.raceFirst(
          ended.await,
          begin.await.pipe(
            Effect.andThen(Effect.sleep(longest)),
            Effect.as({ kind: "late" } as const),
          ),
        );
  const missing = (kind: "failed" | "late") =>
    missed === undefined ? Effect.void : Effect.annotateCurrentSpan(missed, kind);
  const enter = <A, E, R>(
    key: string,
    alone: Effect.Effect<A, E, R>,
    together: Effect.Effect<A, E, R>,
    misses: number,
  ): Effect.Effect<A, E, R> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        const name = lineOf(key);
        const line = lines.get(name) ?? { running: 0, next: new Map<string, Round>() };
        lines.set(name, line);
        const joined = line.next.get(key);
        if (joined !== undefined)
          return restore(
            Effect.flatMap(endOf(joined, triesMillis[misses]), (ended) => {
              if (ended.kind === "read")
                return Effect.as(Effect.annotateCurrentSpan(noted, true), ended.value as A);
              if (ended.kind === "left") return enter(key, alone, together, misses);
              return Effect.andThen(
                missing(ended.kind),
                misses + 1 < triesMillis.length
                  ? enter(key, alone, together, misses + 1)
                  : together,
              );
            }),
          );
        const round: Round = { begin: makeHandoff(), ended: makeHandoff() };
        const waits = line.running >= sideBySide;
        if (waits) line.next.set(key, round);
        else line.running += 1;
        return restore(waits ? Effect.andThen(round.begin.await, together) : alone).pipe(
          Effect.onExit((exit) => {
            const ended: Ended = Exit.isSuccess(exit)
              ? { kind: "read", value: exit.value }
              : Cause.hasInterrupts(exit.cause)
                ? { kind: "left" }
                : { kind: "failed" };
            return Effect.suspend(() => {
              if (line.next.get(key) !== round) return release(name, line);
              line.next.delete(key);
              return Effect.void;
            }).pipe(
              Effect.andThen(round.ended.settle(ended)),
              Effect.andThen(waits && ended.kind === "failed" ? missing("failed") : Effect.void),
            );
          }),
        );
      }),
    );
  return { share: (key, alone, together) => enter(key, alone, together, 0) };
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
