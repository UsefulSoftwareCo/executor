/**
 * Who is signed in, in the browser. The same `Session` value the server sees,
 * read from Executor's own `/_executor/session` on the app's address. The
 * session cookie is the app's alone and `HttpOnly`, so the page never sees it.
 */
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { Atom } from "effect/reactivity";
import { Session } from "../Session.ts";
import { NotSignedIn, PageRequestFailed } from "./errors.ts";
import { SESSION_PATH } from "./paths.ts";
import { pageHttpClient } from "./http.ts";

export { Session };

const decode = Schema.decodeUnknownEffect(Session);

/** The signed-in caller, or `NotSignedIn`. */
export const current: Effect.Effect<
  Session,
  NotSignedIn | PageRequestFailed,
  HttpClient.HttpClient
> = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client
    .execute(HttpClientRequest.get(SESSION_PATH))
    .pipe(Effect.mapError((error) => new PageRequestFailed({ message: error.message })));
  if (response.status === 401) return yield* new NotSignedIn({ message: "Nobody is signed in" });
  if (response.status !== 200) {
    return yield* new PageRequestFailed({
      message: `Executor answered ${response.status} for the session`,
      status: response.status,
    });
  }
  const body = yield* response.json.pipe(
    Effect.mapError((error) => new PageRequestFailed({ message: error.message })),
  );
  return yield* decode(body).pipe(
    Effect.mapError(() => new PageRequestFailed({ message: "The session could not be read" })),
  );
});

/** {@link current} as an atom, for a component: `useAtomValue(session)`. */
export const session: Atom.Atom<
  import("effect/reactivity").AsyncResult.AsyncResult<Session, NotSignedIn | PageRequestFailed>
> = Atom.make(current.pipe(Effect.provide(pageHttpClient)));
