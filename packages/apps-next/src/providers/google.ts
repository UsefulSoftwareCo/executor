import { Effect, Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import * as Provider from "../Provider.ts";

const GmailProfile = Schema.Struct({ emailAddress: Schema.String });
const PrimaryCalendar = Schema.Struct({ id: Schema.String });

/** Gmail: the same definition as today's catalog, so its id is `prv_b570538340e0aac99cec141d53dc5258d2e8e4f929860ce795683d93172e18ff`. */
export const Gmail = Provider.make({
  name: "Gmail",
  auth: {
    oauth: {
      type: "oauth2",
      authorizationParams: {
        access_type: "offline",
        prompt: "consent",
      },
      discover: "https://accounts.google.com",
      scopes: ["https://mail.google.com/", "https://www.googleapis.com/auth/gmail.settings.basic"],
      response: {
        type: "object",
        properties: {
          access_token: {
            type: "string",
          },
        },
        required: ["access_token"],
        additionalProperties: true,
        $defs: {},
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    },
  } as const,
  hosts: ["gmail.googleapis.com"],
  check: (account) =>
    account.http.get("https://gmail.googleapis.com/gmail/v1/users/me/profile").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(GmailProfile)),
      Effect.map((profile) => ({ externalId: profile.emailAddress, email: profile.emailAddress })),
    ),
});

/** Google Calendar: the same definition as today's catalog, so its id is `prv_0af167f65698340b50870a052d73a117e62fb1de458c954206c05b99ee880b32`. */
export const GoogleCalendar = Provider.make({
  name: "Google Calendar",
  auth: {
    oauth: {
      type: "oauth2",
      authorizationParams: {
        access_type: "offline",
        prompt: "consent",
      },
      discover: "https://accounts.google.com",
      scopes: ["https://www.googleapis.com/auth/calendar"],
      response: {
        type: "object",
        properties: {
          access_token: {
            type: "string",
          },
        },
        required: ["access_token"],
        additionalProperties: true,
        $defs: {},
        $schema: "https://json-schema.org/draft/2020-12/schema",
      },
    },
  } as const,
  hosts: ["www.googleapis.com"],
  check: (account) =>
    account.http.get("https://www.googleapis.com/calendar/v3/users/me/calendarList/primary").pipe(
      Effect.flatMap(Provider.checkStatus),
      Effect.flatMap(HttpClientResponse.schemaBodyJson(PrimaryCalendar)),
      Effect.map((calendar) => ({ externalId: calendar.id, email: calendar.id })),
    ),
});
