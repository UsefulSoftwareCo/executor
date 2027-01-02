import { Effect } from "effect";
import {
  giveBackHostData,
  holdHostData,
  saveRestorePoint,
  type HostDataBucket,
  type HostDataBuckets,
} from "../src/implementation/held-host-data.ts";
import { purgeKeeping } from "../src/implementation/kept-app-removals.ts";

interface Stored {
  readonly text: string;
  readonly customMetadata: Readonly<Record<string, string>>;
}

const keyLimit = 1_024;

const bucket = (objects: Map<string, Stored>, fails: () => boolean): HostDataBucket => {
  const call = <A>(work: () => A) => {
    if (fails()) return Promise.reject(new Error("The storage did not answer."));
    return Promise.resolve(work());
  };
  const about = (key: string, { text, customMetadata }: Stored) => ({
    key,
    size: text.length,
    customMetadata,
  });
  return {
    get: (key) =>
      call(() => {
        const stored = objects.get(key);
        return stored === undefined
          ? null
          : {
              ...about(key, stored),
              body: new Response(stored.text).body ?? new ReadableStream(),
              checksums: {},
              text: () => Promise.resolve(stored.text),
            };
      }),
    put: (key, value, options) =>
      new Response(value).text().then((text) =>
        call(() => {
          if (new TextEncoder().encode(key).length > keyLimit)
            throw new Error("The key is too long.");
          objects.set(key, { text, customMetadata: options?.customMetadata ?? {} });
          return { size: text.length };
        }),
      ),
    delete: (keys) => call(() => [keys].flat().forEach((key) => objects.delete(key))),
    list: ({ prefix, limit }) =>
      call(() => {
        const found = [...objects].filter(([key]) => key.startsWith(prefix));
        return {
          objects: found.slice(0, limit).map(([key, stored]) => about(key, stored)),
          truncated: found.length > limit,
        };
      }),
  };
};

export const emptyBuckets = () => {
  const held = new Map<string, Stored>();
  const never = () => false;
  return {
    buckets: {
      files: bucket(new Map(), never),
      platform: bucket(new Map(), never),
      held: bucket(held, never),
    },
    held: () => [...held].map(([key, { text }]) => `${key}: ${text}`),
  };
};

const file = (key: string): readonly [string, Stored] => [
  key,
  { text: `text of ${key}`, customMetadata: key.startsWith("pages/") ? { page: "é" } : {} },
];
const mine = {
  files: [
    `app_1/${"ü".repeat(508)}ab`,
    ...Array.from({ length: 1_100 }, (_, number) => `app_1/mail/${number}.txt`),
  ].map(file),
  platform: ["pages/app_1/v1/index.html", "versions/app_1/v1.json"].map(file),
};
const theirs = {
  files: ["app_10/mail/1.txt", "app_2/notes.txt"].map(file),
  platform: ["pages/app_10/v1/index.html", "builds/bld_shared.json"].map(file),
};
const sorted = (files: Iterable<readonly [string, Stored]>) =>
  [...files].toSorted(([a], [b]) => (a < b ? -1 : 1));

export const heldBefore = {
  others: { files: sorted(theirs.files), platform: sorted(theirs.platform) },
  all: {
    files: sorted([...mine.files, ...theirs.files]),
    platform: sorted([...mine.platform, ...theirs.platform]),
  },
};

const turnsUntilDone = <A extends { readonly left: boolean }, E>(turn: Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    let turns = 1;
    let answer = yield* Effect.eventually(turn);
    while (answer.left) {
      turns += 1;
      answer = yield* Effect.eventually(turn);
    }
    return { turns, answer };
  });

export const held = Effect.gen(function* () {
  const files = new Map([...mine.files, ...theirs.files]);
  const platform = new Map([...mine.platform, ...theirs.platform]);
  const aside = new Map<string, Stored>();
  let calls = 0;
  const fails = () => (calls += 1) % 700 === 0;
  const buckets = {
    files: bucket(files, fails),
    platform: bucket(platform, fails),
    held: bucket(aside, fails),
  };
  yield* saveRestorePoint(buckets, "app_1", "point");
  const { turns } = yield* turnsUntilDone(holdHostData(buckets, "app_1"));
  return {
    buckets,
    turns,
    left: { files: sorted(files), platform: sorted(platform) },
    longestKey: Math.max(...[...aside.keys()].map((key) => key.length)),
    stored: () => ({ files: sorted(files), platform: sorted(platform) }),
  };
});

export const giveBack = ({ buckets, stored }: Effect.Success<typeof held>) =>
  Effect.gen(function* () {
    const { answer } = yield* turnsUntilDone(giveBackHostData(buckets, "app_1"));
    return {
      restorePoint: "restorePoint" in answer ? answer.restorePoint : null,
      stored: stored(),
      unknown: yield* Effect.eventually(giveBackHostData(buckets, "app_3")),
    };
  });

export const askedToSetAside = (
  app: string,
  ask: (buckets: HostDataBuckets) => Promise<Response>,
) =>
  Effect.gen(function* () {
    const files = new Map([file(`${app}/notes.txt`)]);
    const never = () => false;
    const buckets = {
      files: bucket(files, never),
      platform: bucket(new Map(), never),
      held: bucket(new Map(), never),
    };
    const { status } = yield* Effect.promise(() => ask(buckets));
    return { status, left: files.size };
  });

export const purged = ({
  app,
  kept,
  unreachable = false,
  begin = () => Promise.resolve(Response.json({ ok: true })),
}: {
  readonly app: string;
  readonly kept: boolean;
  readonly unreachable?: boolean;
  readonly begin?: (request: Request) => Promise<Response>;
}) =>
  Effect.gen(function* () {
    const own = `${app}/notes.txt`;
    const files = new Map([...mine.files, ...theirs.files, file(own)]);
    const platform = new Map([...mine.platform, ...theirs.platform]);
    let reachable = true;
    const buckets = {
      files: bucket(files, () => false),
      platform: bucket(platform, () => false),
      held: bucket(new Map(), () => !reachable),
    };
    if (kept) yield* saveRestorePoint(buckets, app, "point");
    reachable = !unreachable;
    let deleted = false;
    const purge = () => {
      deleted = true;
      return Promise.resolve(new Response(null, { status: 204 }));
    };
    const asked = Effect.promise(() => purgeKeeping(buckets, app, purge, begin));
    let response = yield* asked;
    while (response.status === 200) {
      const { value } = (yield* Effect.promise(() => response.json())) as {
        readonly value: { readonly left: boolean };
      };
      if (!value.left) break;
      response = yield* asked;
    }
    return {
      status: response.status,
      deleted,
      left: files.has(own),
      others: files.size,
    };
  });
