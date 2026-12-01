import { Accounts } from "apps";
import { Config, Effect, Redacted } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { accounts } from "./accounts.ts";

export const trackerHttp = Effect.map(accounts.user.tracker.mine, (account) => account.http);

const placed = (
  account: Accounts.Account,
  place: (
    request: HttpClientRequest.HttpClientRequest,
    token: string,
  ) => HttpClientRequest.HttpClientRequest,
) =>
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.mapRequestEffect(client, (request) =>
      Effect.map(account.credential, (credential) =>
        place(request, Redacted.value(credential.token)),
      ),
    ),
  );

export const calendarSign = (account: Accounts.Account) =>
  placed(account, (request, token) => HttpClientRequest.setHeader(request, "x-member-key", token));

export const calendarHttp = Effect.flatMap(accounts.user.calendar.mine, calendarSign);

export const calendarInQueryHttp = Effect.flatMap(accounts.user.calendar.mine, (account) =>
  placed(account, (request, token) => HttpClientRequest.setUrlParam(request, "member_key", token)),
);

export const workspaceHttp = Effect.map(accounts.app.workspace, (account) => account.http);

export const trackerWithSharedKeyHttp = Effect.gen(function* () {
  const member = yield* trackerHttp;
  const shared = yield* accounts.app.sharedKey;
  return HttpClient.mapRequestEffect(member, (request) =>
    Effect.map(shared.credential, (credential) =>
      HttpClientRequest.setHeader(request, "x-shared-key", Redacted.value(credential.token)),
    ),
  );
});

export const openHttp = Effect.gen(function* () {
  const key = yield* Config.Redacted("open_key").pipe(Effect.orDie);
  const client = yield* HttpClient.HttpClient;
  return HttpClient.mapRequest(
    client,
    HttpClientRequest.setHeader("x-member-key", Redacted.value(key)),
  );
});
