/**
 * Starting the page again: when a new version of the app takes traffic, and
 * when the person's sign-in ended (the reload sends them through sign-in and
 * back). A reload loses text the person typed and has not sent, so it waits
 * until there is none: they sent it, emptied the field or left the form.
 */
import { Clock, Context, Effect, Schedule, Schema } from "effect";
import { type HttpBody, HttpClient } from "effect/http";
import { SESSION_PATH } from "./paths.ts";

/** Input types that hold text a person writes. A search box is left out: its text is not work to keep. */
const written = new Set([
  "text",
  "email",
  "url",
  "tel",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

const typed = new Set<HTMLElement>();

const noteTyping = (event: Event) => {
  if (event.target instanceof HTMLElement) typed.add(event.target);
};

/** What a person wrote in a field that is still on the page, or nothing. */
const textIn = (field: HTMLElement) => {
  if (!field.isConnected) return "";
  if (field instanceof HTMLTextAreaElement) return field.value;
  if (field instanceof HTMLInputElement) return written.has(field.type) ? field.value : "";
  return field.isContentEditable ? field.textContent.trim() : "";
};

const followers = new Set<object>();

/** Notes the fields a person types in, for as long as anything follows them. */
export const followTyping = Effect.acquireRelease(
  Effect.sync(() => {
    const follower = {};
    followers.add(follower);
    globalThis.document?.addEventListener("input", noteTyping, true);
    return follower;
  }),
  (follower) =>
    Effect.sync(() => {
      followers.delete(follower);
      if (followers.size === 0) globalThis.document?.removeEventListener("input", noteTyping, true);
    }),
);

/**
 * A write that succeeded carried this body. A field is sent when the body has its whole text as one
 * value, as typed or without the spaces around it; any other text still is not.
 */
export const typingSent = (body: HttpBody.HttpBody) =>
  Effect.sync(() => {
    if (body._tag !== "Uint8Array") return;
    const sent = new TextDecoder().decode(body.body);
    const carries = (text: string) => text !== "" && sent.includes(JSON.stringify(text));
    for (const field of typed) {
      const text = textIn(field);
      if (carries(text) || carries(text.trim())) typed.delete(field);
    }
  });

/** Writes the page sent and has no answer to yet. */
export const writes = { pending: 0 };

/** The person typed something on this page and has not sent it, or it is still being sent. */
export const unsentText = Effect.sync(
  () => writes.pending > 0 || [...typed].some((field) => textIn(field) !== ""),
);

const refuse = (event: Event) => event.preventDefault();

/**
 * Leaves the page for its next load. It takes no more text from here on, since that would be lost;
 * should the browser stay after all, the page takes text again. The focus stays where it is, so an
 * app that saves when a field loses it is not made to.
 */
const leave = Effect.sync(() => {
  globalThis.document?.addEventListener("beforeinput", refuse, true);
  setTimeout(() => globalThis.document?.removeEventListener("beforeinput", refuse, true), 10_000);
  globalThis.location?.reload();
});

/** Reloads the page, once nothing the person typed would be lost. */
export const reload: Effect.Effect<void> = unsentText.pipe(
  Effect.repeat({ while: (unsent) => unsent, schedule: Schedule.spaced("1 second") }),
  Effect.andThen(leave),
);

/** What the page does to start again: {@link reload}. Set it only in tests. */
export const OnDeployed = Context.Reference<Effect.Effect<void>>("apps/page/OnDeployed", {
  defaultValue: () => reload,
});

/** Where the browser opened this page; the app may have moved on to another path since. */
const openedAt = globalThis.location?.pathname ?? "/";

const isExecutorsRefusal = Schema.is(Schema.Struct({ _tag: Schema.Literal("UiUnauthorized") }));

/**
 * The sign-in this page was opened with ended: Executor says nobody is signed in, and refuses the
 * page itself for that. A visitor on a public page never signed in, so theirs did not end.
 */
export const signInEnded: Effect.Effect<boolean, never, HttpClient.HttpClient> = Effect.gen(
  function* () {
    const client = yield* HttpClient.HttpClient;
    const session = yield* client.get(SESSION_PATH);
    if (session.status !== 401) return false;
    const page = yield* client.get(openedAt, { headers: { accept: "application/json" } });
    return page.status === 401 && isExecutorsRefusal(yield* page.json);
  },
).pipe(Effect.orElseSucceed(() => false));

const SIGNED_IN_AGAIN = "executor:signed-in-again";
const MINUTE = 60_000;

/**
 * Takes this tab's one turn per minute to go through sign-in again. A sign-in that does not last
 * then shows as the app's own error, not as a page that keeps reloading.
 */
export const takeSignInTurn = Effect.gen(function* () {
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.try(() => {
    if (now - Number(sessionStorage.getItem(SIGNED_IN_AGAIN)) < MINUTE) return false;
    sessionStorage.setItem(SIGNED_IN_AGAIN, String(now));
    return true;
  });
}).pipe(Effect.orElseSucceed(() => false));
