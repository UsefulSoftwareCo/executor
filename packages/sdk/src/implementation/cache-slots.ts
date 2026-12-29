import type { CacheCommand } from "@executor-js/app-cache/contracts";
import { Semaphore, type Effect } from "effect";

export const makeCacheSlots = ({
  all,
  writes,
}: {
  readonly all: number;
  readonly writes?: number | undefined;
}) => {
  const slots = Semaphore.makeUnsafe(all);
  const writing = Semaphore.makeUnsafe(writes ?? all);
  return <A, E, R>(
    { operation }: Pick<CacheCommand, "operation">,
    call: Effect.Effect<A, E, R>,
  ) => {
    const sent = slots.withPermits(1)(call);
    return operation === "write" ? writing.withPermits(1)(sent) : sent;
  };
};
