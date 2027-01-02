import { expect } from "@effect/vitest";
import { property, tests } from "@executor-js/lab";
import { Effect, Exit, Schema } from "effect";
import { chosenShare } from "../testing/youtube-share/setting.ts";
import { shareReports } from "../src/implementation/youtube-share.ts";
import { startShareWorkers } from "../testing/youtube-share/workerd.ts";
import declarations from "./youtube-share.verifies.ts";

const setup = Effect.acquireRelease(
  Effect.promise(() => startShareWorkers()),
  (workers) => Effect.promise(() => workers.stop()),
);

const api = "https://youtube.googleapis.com/youtube/v3";
const noon = Date.parse("2027-01-02T20:00:00Z");
let organizations = 0;
const organization = () => `organization:${++organizations}`;
const grouped = (units: number) => units.toLocaleString("en-US");
const usedUp = (used: number, needs: number) =>
  `Daily YouTube share used up. This organization has used ${grouped(used)} of its 2,500 YouTube units for today on Executor's shared Google sign-in, and this call needs ${needs}. It was not sent to YouTube. The share starts again at midnight Pacific time. To go on today, use your own Google client: on the app's Accounts tab, open the YouTube account's menu and choose Reconnect, then Advanced, OAuth client, Enter client details.`;

const costs: ReadonlyArray<
  readonly [string, string, "units" | "searches" | "uploads" | undefined, number]
> = [
  ["GET", `${api}/channels?part=id&mine=true`, "units", 1],
  ["HEAD", `${api}/videos`, "units", 1],
  ["GET", "https://www.googleapis.com/youtube/v3/playlistItems?part=id", "units", 1],
  ["GET", "https://youtube.googleapis.com//youtube/v3%2Fplaylists/", "units", 1],
  ["post", "https://YouTube.GoogleAPIs.com:443/x/../youtube/%763/playlistItems#a", "units", 50],
  ["DELETE", "https://content-youtube.googleapis.com/youtube/v3/videos?id=1", "units", 50],
  ["POST", "https://www.googleapis.com/batch/youtube/v3", "units", 50],
  ["POST", `${api}/playlistItems?part=snippet`, "units", 50],
  ["PUT", `${api}/videos?part=snippet`, "units", 50],
  ["DELETE", `${api}/playlists?id=1`, "units", 50],
  ["POST", `${api}/comments/setModerationStatus`, "units", 50],
  ["GET", `${api}/captions?videoId=1`, "units", 50],
  ["GET", `${api}/captions/abc?tfmt=srt`, "units", 200],
  ["POST", "https://www.googleapis.com/upload/youtube/v3/captions?part=snippet", "units", 400],
  ["PUT", "https://www.googleapis.com/upload/youtube/v3/captions?part=snippet", "units", 450],
  ["POST", "https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=1", "units", 50],
  ["GET", `${api}/liveChat/messages?liveChatId=1`, "units", 5],
  ["POST", `${api}/liveChat/bans`, "units", 200],
  ["POST", `${api}/liveBroadcasts/bind?id=1`, "units", 1],
  ["GET", `${api}/somethingNew`, "units", 1],
  ["PATCH", `${api}/somethingNew`, "units", 50],
  ["GET", `${api}/search?q=cats`, "searches", 1],
  ["POST", "https://www.googleapis.com/upload/youtube/v3/videos?part=snippet", "uploads", 1],
  [
    "PUT",
    "https://www.googleapis.com/upload/youtube/v3/captions?uploadType=resumable&upload_id=1",
    undefined,
    0,
  ],
  ["GET", "https://youtubeanalytics.googleapis.com/v2/reports", undefined, 0],
  ["GET", "https://www.googleapis.com/drive/v3/files?q=youtube/v3/videos", undefined, 0],
  ["POST", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send", undefined, 0],
  ["GET", "https://googleapis.com.example/youtube/v3/videos", undefined, 0],
];

tests(declarations, {
  "exact-at-once": property(
    {
      before: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 2_500 })),
      writes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 80 })),
    },
    ({ before, writes }, { setup: workers }) =>
      Effect.gen(function* () {
        const ask = (calls: Parameters<typeof workers.askAtOnce>[0]) =>
          Effect.promise(() => workers.askAtOnce(calls));
        for (const [units, asked] of [
          [before, writes],
          [2_480, 3],
        ] as const) {
          const owner = organization();
          const read = { owner, at: noon, url: `${api}/channels` };
          const write = { ...read, method: "POST", url: `${api}/playlistItems` };
          yield* ask(Array.from({ length: units }, () => read));
          const answers = yield* ask(Array.from({ length: asked }, () => write));
          const fitting = Math.min(asked, Math.floor((2_500 - units) / 50));
          const refused = answers.filter((answer) => !answer.sent);
          expect(answers.length - refused.length).toBe(fitting);
          const text = usedUp(units + fitting * 50, 50);
          for (const answer of refused)
            expect(answer).toMatchObject({
              status: 429,
              challenge: `Bearer error="executor_youtube_share_used_up", error_description="${text}"`,
              body: { error: { code: 429, message: text } },
              counted: { outcome: "refused", cost: 50, used: units + fitting * 50 },
            });
          const rest = 2_500 - units - fitting * 50;
          const reads = yield* ask(Array.from({ length: rest + 2 }, () => read));
          expect(reads.filter(({ sent }) => sent).length).toBe(rest);
          expect(reads.find(({ sent }) => !sent)?.body).toMatchObject({
            error: { message: usedUp(2_500, 1) },
          });
          const [other] = yield* ask([{ ...write, owner: organization() }]);
          expect(other).toMatchObject({ sent: true, counted: { outcome: "counted", used: 0 } });
        }
      }),
    { runs: 6, setup },
  ),
  "starts-again-at-midnight-pacific": property(
    {},
    (_, { setup: workers }) =>
      Effect.gen(function* () {
        for (const midnight of [
          "2027-01-02T08:00:00Z",
          "2027-03-14T08:00:00Z",
          "2027-03-15T07:00:00Z",
          "2027-07-01T07:00:00Z",
          "2027-11-07T07:00:00Z",
          "2027-11-08T08:00:00Z",
        ]) {
          const start = Date.parse(midnight);
          const call = { owner: organization(), method: "POST", url: `${api}/playlistItems` };
          const at = (time: number, calls = 1) =>
            Effect.promise(() =>
              workers.askAtOnce(Array.from({ length: calls }, () => ({ ...call, at: time }))),
            );
          yield* at(start - 22 * 3_600_000, 50);
          expect((yield* at(start - 1))[0]?.sent, midnight).toBe(false);
          expect((yield* at(start))[0], midnight).toMatchObject({
            sent: true,
            counted: { used: 0 },
          });
          expect((yield* at(start - 1))[0], `${midnight}, a clock behind`).toMatchObject({
            sent: true,
            counted: { used: 50 },
          });
        }
      }),
    { runs: 1, setup },
  ),
  "a-fault-stops-nobody": property(
    {},
    (_, { setup: workers }) =>
      Effect.gen(function* () {
        const owner = organization();
        const call = { owner, at: noon, method: "POST", url: `${api}/playlistItems` };
        yield* Effect.promise(() => workers.askAtOnce(Array.from({ length: 50 }, () => call)));
        for (const counter of ["missing", "silent", "failing", "unwritable"] as const) {
          const [answer] = yield* Effect.promise(() => workers.askAtOnce([{ ...call, counter }]));
          expect(answer, counter).toMatchObject({ sent: true, counted: { outcome: "uncounted" } });
          expect(answer?.uncounted, counter).toBeDefined();
          expect(answer?.millis, counter).toBeLessThan(1_000);
        }
        for (const url of [
          "https://www.googleapis.com/drive/v3/files",
          "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        ]) {
          const [answer] = yield* Effect.promise(() =>
            workers.askAtOnce([{ ...call, url, counter: "silent" }]),
          );
          expect(answer?.sent, url).toBe(true);
          expect(answer?.millis, url).toBeLessThan(400);
        }
        const { owner: _, ...ownerless } = call;
        const [unknown, stopped] = yield* Effect.promise(() =>
          workers.askAtOnce([ownerless, call]),
        );
        expect(unknown).toMatchObject({ sent: true, counted: { outcome: "unknown" } });
        expect(stopped?.sent).toBe(false);
      }),
    { runs: 1, setup },
  ),
  "counted-once-before-it-is-sent": property(
    { cancelled: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 49 })) },
    ({ cancelled }, { setup: workers }) =>
      Effect.gen(function* () {
        for (const [when, used] of [
          ["waiting", 50],
          ["counting", 50 + cancelled * 50],
        ] as const) {
          const owner = organization();
          const write = { owner, at: noon, method: "POST", url: `${api}/playlistItems` };
          const ask = (calls: Parameters<typeof workers.askAtOnce>[0]) =>
            Effect.promise(() => workers.askAtOnce(calls));
          yield* ask([write]);
          const gone = yield* ask(
            Array.from({ length: cancelled }, () => ({ ...write, cancelled: when })),
          );
          expect(
            gone.every((answer) => answer.cancelled === true && !answer.sent),
            when,
          ).toBe(true);
          const [next] = yield* ask([write]);
          expect(next?.counted?.["used"], when).toBe(used);
        }
      }),
    { runs: 4, setup },
  ),
  "each-organization-has-its-own": property(
    {
      organizations: Schema.Array(
        Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120 })),
      ).check(Schema.isBetweenLength(2, 5)),
    },
    ({ organizations: writes }, { setup: workers }) =>
      Effect.gen(function* () {
        const calls = writes.map((count) => ({ owner: organization(), count }));
        const write = (owner: string) => ({
          owner,
          at: noon,
          method: "POST",
          url: `${api}/playlistItems`,
        });
        const order = Array.from({ length: Math.max(...writes) }).flatMap((_, turn) =>
          calls.flatMap(({ owner, count }) => (turn < count ? [write(owner)] : [])),
        );
        const answers = yield* Effect.promise(() => workers.askAtOnce(order));
        for (const { owner, count } of calls) {
          const own = answers.filter((_, index) => order[index]?.owner === owner);
          expect(own.filter(({ sent }) => sent).length).toBe(Math.min(count, 50));
          const [next] = yield* Effect.promise(() => workers.askAtOnce([write(owner)]));
          expect(next?.counted?.["used"]).toBe(Math.min(count, 50) * 50);
        }
      }),
    { runs: 8, setup },
  ),
  "faults-are-reported-once-a-minute": property(
    { faults: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 50_000 }))) },
    ({ faults }) =>
      Effect.gen(function* () {
        const reported: Array<unknown> = [];
        const reports = shareReports((error) => {
          reported.push(error);
          return Promise.reject(new Error("Sentry is down"));
        });
        let now = noon;
        const expected: Array<number> = [];
        for (const after of [0, ...faults, 59_999, 1]) {
          now += after;
          if (expected.length === 0 || now - (expected.at(-1) ?? 0) >= 60_000) expected.push(now);
          const at = now;
          yield* Effect.promise(() => reports(at, at));
        }
        expect(reported).toEqual(expected);
      }),
    { runs: 40 },
  ),
  "only-youtube-units": property(
    {},
    (_, { setup: workers }) =>
      Effect.gen(function* () {
        for (const [method, url, kind, cost] of costs) {
          const [answer] = yield* Effect.promise(() =>
            workers.askAtOnce([{ owner: organization(), at: noon, method, url }]),
          );
          expect(answer?.sent, url).toBe(true);
          if (kind === undefined) expect(answer?.counted, url).toBeUndefined();
          else expect(answer?.counted, `${method} ${url}`).toMatchObject({ kind, cost });
        }
        const owner = organization();
        const read = { owner, at: noon, url: `${api}/channels` };
        const search = { ...read, url: `${api}/search?q=cats` };
        const overridden = {
          ...read,
          method: "POST",
          url: `${api}/videos`,
          headers: { "x-http-method-override": "GET" },
        };
        const [, first] = yield* Effect.promise(() => workers.askAtOnce([search, overridden]));
        expect(first?.counted).toMatchObject({ kind: "units", cost: 1, used: 0 });
        yield* Effect.promise(() => workers.askAtOnce(Array.from({ length: 2_499 }, () => read)));
        const after = yield* Effect.promise(() => workers.askAtOnce([read, search]));
        expect(after.map(({ sent }) => sent)).toEqual([false, true]);
      }),
    { runs: 1, setup },
  ),
  "the-setting-is-exact": property(
    {},
    (_, { setup: workers }) =>
      Effect.gen(function* () {
        expect(yield* chosenShare(undefined)).toBe("on");
        for (const setting of ["on", "count", "off"])
          expect(yield* chosenShare(setting)).toBe(setting);
        for (const setting of ["On", "true", "off ", "2500"])
          expect(Exit.isFailure(yield* Effect.exit(chosenShare(setting))), setting).toBe(true);
        const owner = organization();
        const call = { owner, at: noon, method: "POST", url: `${api}/playlistItems` };
        const ask = (mode: "on" | "count" | "off", calls = 1) =>
          Effect.promise(() =>
            workers.askAtOnce(Array.from({ length: calls }, () => ({ ...call, mode }))),
          );
        for (const answer of yield* ask("off", 60)) {
          expect(answer.sent).toBe(true);
          expect(answer.counted).toBeUndefined();
        }
        const counted = yield* ask("count", 60);
        expect(counted.every(({ sent }) => sent)).toBe(true);
        expect(counted.filter((answer) => answer.counted?.would_refuse === true).length).toBe(10);
        expect((yield* ask("on"))[0]?.sent).toBe(false);
        expect((yield* ask("off"))[0]?.sent).toBe(true);
      }),
    { runs: 1, setup },
  ),
});
