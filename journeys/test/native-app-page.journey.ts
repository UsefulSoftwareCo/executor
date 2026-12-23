import { expect } from "@effect/vitest";
import type {
  ApiCredential,
  ApiDriver,
  ApiRequestOptions,
  ApiShaping,
  OAuthAgent,
} from "@executor-js/lab";
import { Effect, Schema } from "effect";
import {
  journey,
  type HostedPerson,
  type JourneyWeb,
  type JourneyWebView,
} from "../src/implementation/harness.ts";
import type { Journey } from "../src/contracts/journey.ts";
import { open, refused, signOut } from "../src/journeys/native-app-page.ts";
import { answers, decoded } from "./support/api-apps.ts";
import { addAppWithPage } from "./support/app-page.ts";
import { dashboardSession, grantOf, signInRequest } from "./support/native-client.ts";
import { answerConsent } from "./support/authorize.ts";
import { openSignedIn } from "./support/hosted.ts";

const pathOf = (url: string) => {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}`;
};

const Location = Schema.Struct({ status: Schema.Literal("ready"), url: Schema.String });
const Approved = Schema.Struct({ location: Schema.String });

const bookmarkPath = "/inbox/unread?filter=new#latest";

const oneTimeCode: ApiShaping = {
  redacted: [
    {
      field: "location",
      because: "the approved answer carries a one-time code for the web view's sign-in",
    },
  ],
};
const signInId: ApiShaping = {
  opaqueIds: [{ field: "request", because: "each sign-in attempt has a new random id" }],
};

const signInClient = <J extends Journey>(
  web: JourneyWeb<J>,
  hosted: HostedPerson,
  client: OAuthAgent,
) =>
  Effect.gen(function* () {
    yield* openSignedIn(web, hosted, pathOf(yield* client.authorizationUrl(`${hosted.url}/api`)));
    yield* web.act("see the client's sign-in", (page) =>
      page.getByRole("heading", { level: 1, name: "Connect to Executor" }).waitFor(),
    );
    yield* answerConsent(web, "Connect");
    return yield* client.token;
  });

const appAddress = (api: ApiDriver, app: string, token: ApiCredential) =>
  Effect.gen(function* () {
    const location = yield* api.request("GET", `${api.base}/apps/${app}/ui`, {
      credential: token,
    });
    yield* answers(location, 200);
    return `${(yield* decoded(location, Location)).url}${bookmarkPath}`;
  });

const askToSignIn = <J extends Journey>(view: JourneyWebView<J>, bookmark: string, step: string) =>
  Effect.gen(function* () {
    const opened = yield* view.open(step, bookmark);
    expect(opened.kind).toBe("handed");
    return opened.kind === "handed" ? (new URL(opened.url).searchParams.get("request") ?? "") : "";
  });

const approve = (api: ApiDriver, request: string, options: ApiRequestOptions) =>
  api.request("POST", `${api.base}/app-sign-ins`, {
    body: { request },
    ...signInId,
    ...oneTimeCode,
    ...options,
  });

const signedInPhone = <J extends Journey>(
  api: ApiDriver,
  phone: JourneyWebView<J>,
  bookmark: string,
  token: ApiCredential,
) =>
  Effect.gen(function* () {
    const request = yield* askToSignIn(
      phone,
      bookmark,
      "open the bookmark in the phone's web view",
    );
    const approved = yield* approve(api, request, { credential: token });
    yield* answers(approved, 200);
    const answer = `${(yield* decoded(approved, Approved)).location}${new URL(bookmark).hash}`;
    return { request, answer };
  });

for (const declaration of [open.selfHost, open.cloud])
  journey(declaration, ({ api, client, hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addAppWithPage(hosted, "Notes");
      const token = yield* signInClient(web, hosted, client);
      const identity = yield* api.request("GET", "/api/context/identity", {
        credential: token.credential,
        opaqueIds: [{ field: "userId", because: "The account has a unique ID on each run." }],
      });
      yield* answers(identity, 200);
      const person = yield* decoded(
        identity,
        Schema.Struct({
          userId: Schema.NonEmptyString,
          email: Schema.String,
          organization: Schema.String,
        }),
      );
      expect(person.email).toBe(hosted.email);
      expect(person.organization).toBe(hosted.organization?.id);
      yield* answers(
        yield* api.request("GET", "/api/context/identity", { credential: "journey" }),
        200,
      );
      const bookmark = yield* appAddress(api, app.id, token.credential);
      const hands = signInRequest(hosted);
      const phone = yield* web.webView({ name: "phone", hands });
      const { answer } = yield* signedInPhone(api, phone, bookmark, token.credential);
      const stranger = yield* web.webView({ name: "stranger", hands });
      const strangerOpened = yield* stranger.open(
        "open the approved answer in another web view",
        answer,
      );
      expect(strangerOpened).toEqual({ kind: "loaded", status: 401 });
      const loaded = yield* phone.open("load the approved answer in the phone's web view", answer);
      expect(loaded).toEqual({ kind: "loaded", status: 200 });
      const shown = yield* phone.checkpoint("signed-in");
      expect(shown).toContain(bookmarkPath);
      expect(shown).toContain("status: Signed in");
      expect(yield* phone.read("read the page's address", async (page) => page.url())).toBe(
        bookmark,
      );
    }),
  );

for (const declaration of [refused.selfHost, refused.cloud])
  journey(declaration, ({ api, client, hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addAppWithPage(hosted, "Notes");
      const token = yield* signInClient(web, hosted, client);
      const bookmark = yield* appAddress(api, app.id, token.credential);
      const phone = yield* web.webView({ name: "phone", hands: signInRequest(hosted) });
      const request = yield* askToSignIn(
        phone,
        bookmark,
        "open the bookmark in the phone's web view",
      );
      const origin = { origin: new URL(hosted.url).origin };
      yield* answers(
        yield* approve(api, request, { credential: dashboardSession(hosted), headers: origin }),
        403,
      );
      yield* answers(yield* approve(api, request, { credential: "journey" }), 403);
      const approved = yield* approve(api, request, { credential: token.credential });
      yield* answers(approved, 200);
      const answer = `${(yield* decoded(approved, Approved)).location}${new URL(bookmark).hash}`;
      expect(yield* phone.open("load the approved answer in the phone's web view", answer)).toEqual(
        { kind: "loaded", status: 200 },
      );
      yield* answers(yield* approve(api, request, { credential: token.credential }), 403);
      yield* phone.open("leave the app page", "about:blank");
      const grant = yield* grantOf(hosted, token.clientId);
      yield* answers(
        yield* api.request("POST", "/api/auth/mcp/grants/narrow", {
          credential: dashboardSession(hosted),
          headers: origin,
          body: { id: grant, policy: { kind: "tools", apps: [], approval: "client" } },
          opaqueIds: [{ field: "id", because: "the grant's id is random" }],
        }),
        200,
      );
      const again = yield* askToSignIn(
        phone,
        bookmark,
        "reload the app page after the grant is narrowed",
      );
      yield* answers(yield* approve(api, again, { credential: token.credential }), 403);
    }),
  );

for (const declaration of [signOut.selfHost, signOut.cloud])
  journey(declaration, ({ api, client, hosted, web }) =>
    Effect.gen(function* () {
      const app = yield* addAppWithPage(hosted, "Notes");
      const token = yield* signInClient(web, hosted, client);
      const bookmark = yield* appAddress(api, app.id, token.credential);
      const phone = yield* web.webView({ name: "phone", hands: signInRequest(hosted) });
      const { answer } = yield* signedInPhone(api, phone, bookmark, token.credential);
      expect(yield* phone.open("load the approved answer in the phone's web view", answer)).toEqual(
        { kind: "loaded", status: 200 },
      );
      yield* phone.open("leave the app page", "about:blank");
      yield* answers(
        yield* api.request("POST", "/api/context/revoke", { credential: token.credential }),
        200,
      );
      const again = yield* askToSignIn(phone, bookmark, "reload the app page after signing out");
      yield* answers(yield* approve(api, again, { credential: token.credential }), 401);
    }),
  );
