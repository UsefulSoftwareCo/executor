import { appOutboundRoutes, directLimit } from "../../src/implementation/app-outbound-routes.ts";
import {
  takeYouTubeShare,
  type YouTubeShareCounted,
  type YouTubeShareObjects,
} from "../../src/implementation/youtube-share.ts";
import type { YouTubeShareMode } from "../../src/contracts/youtube-share.ts";

export interface ShareCall {
  readonly owner?: string;
  readonly url: string;
  readonly at: number;
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly mode?: YouTubeShareMode;
  readonly counter?: "missing" | "silent" | "failing" | "unwritable";
  readonly cancelled?: "waiting" | "counting";
}

export interface ShareAnswer {
  readonly sent: boolean;
  readonly status?: number;
  readonly challenge?: string | null;
  readonly body?: unknown;
  readonly counted?: YouTubeShareCounted;
  readonly uncounted?: string;
  readonly cancelled?: true;
  readonly millis: number;
}

interface Environment {
  readonly SHARE: YouTubeShareObjects;
  readonly UNWRITABLE: YouTubeShareObjects;
}

const answering = (take: () => Promise<never>): YouTubeShareObjects => ({
  idFromName: (name) => name,
  get: () => ({ take }),
});

const counters = ({
  SHARE,
  UNWRITABLE,
}: Environment): Readonly<
  Record<NonNullable<ShareCall["counter"]>, YouTubeShareObjects | undefined>
> & { readonly working: YouTubeShareObjects } => ({
  working: SHARE,
  missing: undefined,
  silent: answering(() => new Promise(() => undefined)),
  failing: answering(() => Promise.reject(new Error("internal error; reference = 1"))),
  unwritable: UNWRITABLE,
});

const cancelledAfterCounting = (
  objects: YouTubeShareObjects,
  cancel: () => void,
): YouTubeShareObjects => ({
  idFromName: (name) => objects.idFromName(name),
  get: (id, options) => ({
    take: async (call) => {
      const taken = await objects.get(id, options).take(call);
      cancel();
      return taken;
    },
  }),
});

let programs = 0;

const ask = async (call: ShareCall, environment: Environment): Promise<ShareAnswer> => {
  let counted: YouTubeShareCounted | undefined;
  let uncounted: string | undefined;
  let sent = false;
  const kept: Array<Promise<unknown>> = [];
  const keepAlive = (ended: Promise<unknown>) => void kept.push(ended);
  const caller = new AbortController();
  const cancel = () => caller.abort(new Error("The caller has gone"));
  const bound = counters(environment)[call.counter ?? "working"];
  const objects =
    bound !== undefined && call.cancelled === "counting"
      ? cancelledAfterCounting(bound, cancel)
      : bound;
  const routes = appOutboundRoutes();
  const program = `program-${++programs}`;
  const release = routes.hold(program);
  const places =
    call.cancelled === "waiting"
      ? await Promise.all(
          Array.from({ length: directLimit }, () =>
            routes.take(program, false, new AbortController().signal),
          ),
        )
      : [];
  const request = new Request("https://service.example/", { signal: caller.signal });
  const started = Date.now();
  const answer = routes
    .send(
      program,
      request,
      {
        direct: async () => {
          sent = true;
          return new Response("from YouTube");
        },
        relay: () => Promise.reject(new Error("Nothing here is relayed")),
      },
      [],
      keepAlive,
      () =>
        takeYouTubeShare(
          {
            owner: call.owner,
            method: call.method ?? "GET",
            url: new URL(call.url),
            headers: new Headers(call.headers),
          },
          {
            mode: call.mode ?? "on",
            objects,
            now: call.at,
            record: (share) => {
              counted = share;
            },
            uncounted: (error) => {
              uncounted = String(error);
            },
          },
        ),
    )
    .catch((error: unknown) => {
      if (!caller.signal.aborted) throw error;
      return undefined;
    });
  if (call.cancelled === "waiting") cancel();
  const response = await answer;
  const millis = Date.now() - started;
  for (const place of places) place.release();
  release();
  while (kept.length > 0) await Promise.all(kept.splice(0));
  return {
    sent,
    ...(response === undefined ? { cancelled: true } : {}),
    ...(sent || response === undefined
      ? {}
      : {
          status: response.status,
          challenge: response.headers.get("www-authenticate"),
          body: await response.json(),
        }),
    ...(counted === undefined ? {} : { counted }),
    ...(uncounted === undefined ? {} : { uncounted }),
    millis,
  };
};

export default {
  async fetch(request: Request, environment: Environment): Promise<Response> {
    const calls = (await request.json()) as ReadonlyArray<ShareCall>;
    return Response.json(await Promise.all(calls.map((call) => ask(call, environment))));
  },
};
