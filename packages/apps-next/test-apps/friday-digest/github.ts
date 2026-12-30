import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { accounts, settings } from "./config.ts";

export const Shipped = Schema.Struct({
  title: Schema.String,
  url: Schema.String,
  body: Schema.String,
});

const Me = Schema.Struct({ login: Schema.String });

const Found = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      html_url: Schema.String,
      body: Schema.String,
      closed_at: Schema.NullOr(Schema.String),
    }),
  ),
});

export const shippedSince = (userId: string, since: string) =>
  Effect.gen(function* () {
    const github = yield* accounts.user.github.of(userId);
    const api = yield* settings.GITHUB_API_URL;
    const me = yield* github.http
      .get(`${api}/user`)
      .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Me)));
    const query = `is:pr is:merged author:${me.login}`;
    const found = yield* github.http
      .get(`${api}/search/issues`, { urlParams: { q: query, per_page: "100" } })
      .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Found)));
    return found.items
      .filter((item) => item.closed_at !== null && item.closed_at >= since)
      .map((item) => ({ title: item.title, url: item.html_url, body: item.body }));
  });
