import { Duration, Effect } from "effect";

interface Slot {
  readonly released: Promise<void>;
  readonly alone: boolean;
  expires: number;
}

export const makeBuildAdmission = (slots: number, lease: Duration.Input) => {
  const leaseMillis = Duration.toMillis(lease);
  const held = new Set<Slot>();
  const others = (own?: Slot) => {
    const now = Date.now();
    for (const slot of held) if (slot.expires <= now) held.delete(slot);
    return Array.from(held).filter((slot) => slot !== own);
  };
  const changed = async (waitedFor: ReadonlyArray<Slot>) => {
    const first = Math.min(...waitedFor.map((slot) => slot.expires));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      ...waitedFor.map((slot) => slot.released),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, Math.max(0, first - Date.now()));
      }),
    ]);
    clearTimeout(timer);
  };
  const acquire = async (alone: boolean): Promise<() => void> => {
    for (;;) {
      const running = others();
      if (running.length < slots && !running.some((slot) => slot.alone)) break;
      await changed(running);
    }
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slot: Slot = { released, alone, expires: Date.now() + leaseMillis };
    held.add(slot);
    if (alone) {
      for (let running = others(slot); running.length > 0; running = others(slot))
        await changed(running);
      slot.expires = Date.now() + leaseMillis;
      held.add(slot);
    }
    return () => {
      held.delete(slot);
      release();
    };
  };
  return <A, E, R>(build: Effect.Effect<A, E, R>, alone = false) =>
    Effect.acquireUseRelease(
      Effect.promise(() => acquire(alone)).pipe(Effect.withSpan("compiler.admission")),
      () => build,
      (release) => Effect.sync(release),
    );
};
