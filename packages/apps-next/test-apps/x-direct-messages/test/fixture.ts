import * as Testing from "apps/testing";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { app } from "../index.ts";
import { type FakeX, makeFakeX, type RateWindow } from "./x-fake.ts";

export { clientSecret, friend, me } from "./fixture-users.ts";
import { clientSecret, friend, me } from "./fixture-users.ts";

export const setup = (
  options: {
    readonly messages?: number;
    readonly rateLimits?: Readonly<Record<string, RateWindow>>;
    readonly database?: string;
    readonly x?: FakeX;
    readonly appUrl?: string;
  } = {},
) =>
  Effect.gen(function* () {
    if (options.x === undefined) yield* TestClock.setTime(Date.UTC(2026, 10, 26, 9));
    const x = options.x ?? seeded(options);
    const dms = yield* Testing.make(app, {
      migrations: new URL("../migrations", import.meta.url),
      http: x.client,
      tokens: { "x:u1": me.token, xApp: "app-bearer" },
      settings: { X_CLIENT_SECRET: clientSecret },
      appUrl: options.appUrl ?? "https://x-dms.apps.example",
      ...(options.database === undefined ? {} : { database: options.database }),
    });
    return { x, dms };
  });

const seeded = (options: {
  readonly messages?: number;
  readonly rateLimits?: Readonly<Record<string, RateWindow>>;
}) => {
  const x = makeFakeX({
    users: [me, friend],
    appBearer: "app-bearer",
    clientSecret,
    ...(options.rateLimits === undefined ? {} : { rateLimits: options.rateLimits }),
  });
  for (let index = 0; index < (options.messages ?? 5); index++)
    x.addMessage({
      from: index % 2 === 0 ? friend.id : me.id,
      to: index % 2 === 0 ? me.id : friend.id,
      text: `message ${index}`,
      createdAt: new Date(Date.UTC(2026, 10, 1, 12) + index * 60_000).toISOString(),
    });
  return x;
};

export const texts = (structured: unknown) =>
  (structured as ReadonlyArray<{ readonly text: string }>).map((message) => message.text);
