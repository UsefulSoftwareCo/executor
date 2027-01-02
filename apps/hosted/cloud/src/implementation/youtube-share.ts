import {
  type SharedClientRequest,
  youTubeShareCode,
  youTubeShareText,
  type YouTubeShareUsedUp,
} from "@executor-js/sdk/workerd";
import { type YouTubeShareMode, youTubeShareUnits } from "../contracts/youtube-share.ts";
import { pacificDay, type YouTubeCost, youTubeCost } from "./youtube-units.ts";

// external: one object per organization. Cloudflare delivers it no other call between the read and the write of its storage, so calls at once are counted one after another. A day that comes late, from a clock behind the others, counts to the newer one.
export const youTubeShareScript = `import { DurableObject } from "cloudflare:workers";
export default {
  fetch() { return new Response(null, { status: 404 }); }
};
export class YouTubeShare extends DurableObject {
  async take({ day, kind, cost, share }) {
    const kept = await this.ctx.storage.get("today");
    const today = kept !== undefined && kept.day >= day
      ? kept
      : { day, units: 0, searches: 0, uploads: 0, refused: 0 };
    const used = today.units;
    const over = kind === "units" && share !== null && used + cost > share;
    if (over) today.refused += 1;
    else today[kind] += cost;
    await this.ctx.storage.put("today", today);
    return { used, over };
  }
}`;

export interface YouTubeShareTake extends YouTubeCost {
  readonly day: string;
  // external: null counts without a limit.
  readonly share: number | null;
}

export interface YouTubeShareTaken {
  readonly used: number;
  readonly over: boolean;
}

export interface YouTubeShareObjects<Id = unknown> {
  idFromName(name: string): Id;
  get(
    id: Id,
    options?: { readonly locationHint?: string },
  ): { take(call: YouTubeShareTake): Promise<YouTubeShareTaken> };
}

export type YouTubeShareCounted = Readonly<Record<string, string | number | boolean>>;

// external: counting may not hold a request back for longer; it then goes out uncounted.
export const countingLimit = 500;

const answerWithin = async <A>(answer: Promise<A>, millis: number): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      answer,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("The YouTube share did not answer")), millis);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export const youTubeShareRefusal = (usedUp: YouTubeShareUsedUp) => {
  const message = youTubeShareText(usedUp);
  return Response.json(
    {
      error: {
        code: 429,
        message,
        status: "RESOURCE_EXHAUSTED",
        errors: [{ domain: "executor.sh", reason: youTubeShareCode, message }],
      },
    },
    {
      status: 429,
      // external: the installed apps read a service's reason from this header, not from the body.
      headers: {
        "www-authenticate": `Bearer error="${youTubeShareCode}", error_description="${message}"`,
      },
    },
  );
};

// external: a call is counted once, before it is sent, and stays counted when its caller leaves in the moment between.
export const takeYouTubeShare = async (
  { owner, method, url, headers }: SharedClientRequest,
  options: {
    readonly mode: YouTubeShareMode;
    readonly objects: YouTubeShareObjects | undefined;
    readonly locationHint?: string | undefined;
    readonly now: number;
    readonly record: (counted: YouTubeShareCounted) => void;
    readonly uncounted: (error: unknown) => void;
  },
): Promise<Response | undefined> => {
  if (options.mode === "off") return undefined;
  const call = youTubeCost(method, url, headers);
  if (call === undefined) return undefined;
  const started = performance.now();
  const known = { kind: call.kind, cost: call.cost, mode: options.mode };
  // external: for an hour after a deploy, requests can carry credentials sealed before they named their organization.
  if (owner === undefined) {
    options.record({ ...known, outcome: "unknown" });
    return undefined;
  }
  const waited = () => Math.round(performance.now() - started);
  try {
    if (options.objects === undefined) throw new Error("The YouTube share is not bound");
    const stub = options.objects.get(
      options.objects.idFromName(owner),
      options.locationHint === undefined ? {} : { locationHint: options.locationHint },
    );
    const { used, over } = await answerWithin(
      stub.take({
        ...call,
        day: pacificDay(options.now),
        share: options.mode === "on" ? youTubeShareUnits : null,
      }),
      countingLimit,
    );
    options.record({
      ...known,
      outcome: over ? "refused" : "counted",
      used,
      wait_ms: waited(),
      would_refuse: call.kind === "units" && used + call.cost > youTubeShareUnits,
    });
    if (over) return youTubeShareRefusal({ used, share: youTubeShareUnits, needs: call.cost });
  } catch (error) {
    options.record({ ...known, outcome: "uncounted", wait_ms: waited() });
    options.uncounted(error);
  }
  return undefined;
};

// external: a counter that is down fails on every YouTube call, and the traces hold each of them.
export const reportEvery = 60_000;

export const shareReports = (report: (error: unknown) => Promise<unknown>) => {
  let reportedAt = Number.NEGATIVE_INFINITY;
  return (error: unknown, now: number): Promise<unknown> => {
    if (now - reportedAt < reportEvery) return Promise.resolve();
    reportedAt = now;
    return report(error).catch(() => undefined);
  };
};
