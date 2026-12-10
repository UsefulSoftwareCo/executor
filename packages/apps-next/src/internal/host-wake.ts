/**
 * What the app knows of the wake its host keeps, so it sends `clock.setWake` only for an earlier
 * one. The app holds a bound: a time by which the host is sure to call into it (its stored wake is
 * at or before it, or already due), or none.
 *
 * The host keeps `at` from `setWake` only while it is still ahead of the host's clock, and keeps an
 * answer's `next` only on some paths (its alarm, a deploy) and not others (a read, letting the app
 * go, a late answer): so an answer can only loosen the bound, and a send that overlapped another
 * send or an answer leaves the host with either value.
 */

/** The later of two wakes, `null` being never. */
const later = (a: number | null, b: number | null): number | null =>
  a === null || b === null ? null : Math.max(a, b);

export interface WakeSend {
  readonly epoch: number;
  readonly alone: boolean;
}

export interface HostWake {
  /** Whether the host must hear of `at`, the app's next wake: it is earlier than the bound. */
  readonly needs: (at: number | null) => boolean;
  /** A send of `setWake` starts; hand the result to `told` or `untold`. */
  readonly telling: () => WakeSend;
  /** The host took `at`; `now` is the app's clock once the host has answered. */
  readonly told: (send: WakeSend, at: number, now: number) => void;
  /** The send failed: the host's wake is as it was. */
  readonly untold: (send: WakeSend) => void;
  /** The host read `next` in an answer (`settle()`, `wake()`, `cleanup()`), and may have kept it. */
  readonly answered: (next: number | null) => void;
}

export const makeHostWake = (): HostWake => {
  let bound: number | null = null;
  let epoch = 0;
  let sending = 0;
  return {
    needs: (at) => at !== null && (bound === null || at < bound),
    telling: () => {
      sending += 1;
      epoch += 1;
      return { epoch, alone: sending === 1 };
    },
    told: (send, at, now) => {
      sending -= 1;
      const kept = at > now && send.alone && send.epoch === epoch;
      bound = kept ? at : later(bound, at);
    },
    untold: () => {
      sending -= 1;
    },
    answered: (next) => {
      epoch += 1;
      bound = later(bound, next);
    },
  };
};
