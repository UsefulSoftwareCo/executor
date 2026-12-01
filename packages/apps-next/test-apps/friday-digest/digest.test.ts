import { expect, it } from "@effect/vitest";
import * as Testing from "apps/testing";
import { Clock, Cron, Effect, Option } from "effect";
import { readFileSync } from "node:fs";
import { HttpClient, HttpClientResponse, UrlParams } from "effect/http";
import { app } from "./index.ts";

interface Post {
  readonly at: number;
  readonly channel: string;
  readonly text: string;
}

const upstream = (options: { readonly slackFailures?: number } = {}) => {
  const posts: Array<Post> = [];
  const searches: Record<string, number> = {};
  let slackFailures = options.slackFailures ?? 0;
  const logins: Record<string, string> = { "Bearer gh-u1": "asha", "Bearer gh-u2": "bo" };
  const pulls: Record<string, ReadonlyArray<unknown>> = {
    asha: [
      {
        title: "Faster search",
        html_url: "https://github.com/acme/web/pull/1",
        body: "Search answers in half the time.",
        closed_at: "2026-11-25T12:00:00Z",
      },
    ],
    bo: [
      {
        title: "Dark mode",
        html_url: "https://github.com/acme/web/pull/2",
        body: "The dashboard follows the system theme.",
        closed_at: "2026-11-25T13:00:00Z",
      },
    ],
  };
  const http = HttpClient.make((request) =>
    Effect.gen(function* () {
      const url = new URL(request.url);
      const answer = (response: Response) => HttpClientResponse.fromWeb(request, response);
      const auth = request.headers["authorization"] ?? "";
      if (url.host === "api.github.com") {
        const login = logins[auth];
        if (login === undefined) return answer(new Response("unauthorized", { status: 401 }));
        if (url.pathname === "/user") return answer(Response.json({ login }));
        searches[login] = (searches[login] ?? 0) + 1;
        if (
          Option.getOrUndefined(UrlParams.getFirst(request.urlParams, "q")) !==
          `is:pr is:merged author:${login}`
        )
          return answer(Response.json({ items: [] }));
        return answer(Response.json({ items: pulls[login] ?? [] }));
      }
      if (url.host === "api.openai.com") {
        const body = request.body;
        const text = body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "";
        const asked = /Summarise what shipped this week in one line: ([^"]*)/u.exec(text)?.[1];
        return answer(
          Response.json({
            id: "resp_1",
            object: "response",
            model: "gpt-5-mini",
            created_at: 0,
            output: [
              {
                id: "msg_1",
                type: "message",
                role: "assistant",
                status: "completed",
                content: [{ type: "output_text", text: `in short: ${asked}`, annotations: [] }],
              },
            ],
          }),
        );
      }
      if (url.host === "slack.com" && url.pathname === "/api/chat.postMessage") {
        if (auth !== "Bearer xoxb-test")
          return answer(Response.json({ ok: false, error: "invalid_auth" }));
        if (slackFailures > 0) {
          slackFailures -= 1;
          return answer(Response.json({ ok: false, error: "ratelimited" }));
        }
        const body = request.body;
        const sent = JSON.parse(
          body._tag === "Uint8Array" ? new TextDecoder().decode(body.body) : "{}",
        ) as { channel: string; text: string };
        posts.push({ at: yield* Clock.currentTimeMillis, ...sent });
        return answer(Response.json({ ok: true, ts: "1.000001" }));
      }
      return answer(new Response("not found", { status: 404 }));
    }),
  );
  return { http, posts, searches };
};

const tokens = {
  "github:u1": "gh-u1",
  "github:u2": "gh-u2",
  slack: "xoxb-test",
  openai: "sk-test",
};

const settings = { DEFAULT_TIME_ZONE: "America/New_York", POST_AT: "17:00:00" };
const at = (iso: string) => Date.parse(iso);
const thursday = at("2026-11-26T00:00:00Z");

it.effect(
  "posts each member's week at 5pm in their own time zone, the organisation's for a member who set none",
  () =>
    Effect.gen(function* () {
      const service = upstream();
      const digest = yield* Testing.make(app, {
        migrations: new URL("./migrations", import.meta.url),
        now: thursday,
        http: service.http,
        tokens,
        settings,
      });
      const set = yield* digest.callTool(
        "set_time_zone",
        { timeZone: "Asia/Kolkata" },
        { as: "u1" },
      );
      expect(set.structured).toEqual({ timeZone: "Asia/Kolkata" });
      expect((yield* digest.callTool("time_zone", {}, { as: "u2" })).structured).toEqual({
        timeZone: "America/New_York",
      });

      yield* digest.advance("35 hours");
      expect(service.posts).toEqual([]);
      yield* digest.advance("1 hour");
      expect(service.posts.map((post) => post.at)).toEqual([at("2026-11-27T11:30:00Z")]);
      expect(service.posts[0]?.text).toContain("Faster search");
      expect(service.posts[0]?.text).toContain("in short: Faster search.");
      expect(service.posts[0]?.text).toContain("Asia/Kolkata");
      expect(service.posts[0]?.channel).toBe("#shipped");
      yield* digest.advance("11 hours");
      expect(service.posts.map((post) => post.at)).toEqual([
        at("2026-11-27T11:30:00Z"),
        at("2026-11-27T22:00:00Z"),
      ]);
      expect(service.posts[1]?.text).toContain("Dark mode");
      expect(service.posts[1]?.text).toContain("America/New_York");
    }).pipe(Effect.scoped),
);

it.effect("a refused post is tried again after a pause on the durable clock", () =>
  Effect.gen(function* () {
    const service = upstream({ slackFailures: 1 });
    const digest = yield* Testing.make(app, {
      migrations: new URL("./migrations", import.meta.url),
      now: thursday,
      http: service.http,
      tokens: { "github:u1": "gh-u1", slack: "xoxb-test", openai: "sk-test" },
      settings: { ...settings, DEFAULT_TIME_ZONE: "UTC" },
    });
    yield* digest.advance("41 hours");
    expect(service.posts).toEqual([]);
    yield* digest.advance("10 seconds");
    expect(service.posts.map((post) => post.at)).toEqual([at("2026-11-27T17:00:10Z")]);
  }).pipe(Effect.scoped),
);

const theCronLine = '  cron: Cron.parseUnsafe("0 0 6 * * 5", "UTC"),';

it.effect(
  "the app's one schedule is Friday at 06:00 UTC, and members in two zones post at their own 17:00, 15 minutes apart",
  () =>
    Effect.gen(function* () {
      const job = readFileSync(new URL("./job.ts", import.meta.url), "utf8");
      const lines = job.split("\n").filter((line) => line.includes("cron:"));
      expect(lines, "job.ts declares one schedule, on the line the scenarios rewrite").toEqual([
        theCronLine,
      ]);
      const [, expression, zone] = /Cron\.parseUnsafe\("([^"]+)", "([^"]+)"\)/u.exec(lines[0]!)!;
      const cron = Cron.parseUnsafe(expression!, zone!);
      const first = Cron.next(cron, new Date(thursday));
      const second = Cron.next(cron, first);
      expect([first.toISOString(), second.toISOString()]).toEqual([
        "2026-11-27T06:00:00.000Z",
        "2026-12-04T06:00:00.000Z",
      ]);
      expect([first.getUTCDay(), second.getUTCDay()], "both are Fridays").toEqual([5, 5]);

      const service = upstream();
      const digest = yield* Testing.make(app, {
        migrations: new URL("./migrations", import.meta.url),
        now: thursday,
        http: service.http,
        tokens,
        settings: { ...settings, POST_AT: "17:00:00" },
      });
      yield* digest.callTool("set_time_zone", { timeZone: "Asia/Kolkata" }, { as: "u1" });
      yield* digest.callTool("set_time_zone", { timeZone: "Asia/Kathmandu" }, { as: "u2" });
      yield* digest.advance("30 hours");
      expect(service.posts, "nothing posts before the Friday occurrence").toEqual([]);
      yield* digest.advance("6 hours");
      const wakes = yield* digest.sql<{ deliver_at: number }>`
        SELECT deliver_at FROM cluster_messages
        WHERE entity_type = 'Workflow/-/DurableClock' AND deliver_at IS NOT NULL
        ORDER BY deliver_at`;
      expect(
        wakes.map((row) => new Date(Number(row.deliver_at)).toISOString()),
        "each member's 17:00 is its own instant: Kathmandu at 11:15 UTC, Kolkata at 11:30 UTC",
      ).toEqual(["2026-11-27T11:15:00.000Z", "2026-11-27T11:30:00.000Z"]);
      const posted = (zone: string) => service.posts.find((post) => post.text.includes(zone));
      for (const [zone, wake] of [
        ["Asia/Kathmandu", at("2026-11-27T11:15:00Z")],
        ["Asia/Kolkata", at("2026-11-27T11:30:00Z")],
      ] as const) {
        const post = posted(zone);
        expect(post, `${zone}'s digest is posted`).toBeDefined();
        expect(
          post!.at,
          `${zone} posts at its wake, within the test runtime's ten-minute delivery`,
        ).toBeGreaterThanOrEqual(wake);
        expect(post!.at - wake).toBeLessThan(10 * 60_000);
      }
      expect(service.posts).toHaveLength(2);
    }).pipe(Effect.scoped),
);
