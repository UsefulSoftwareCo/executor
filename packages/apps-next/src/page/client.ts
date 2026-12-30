/**
 * The page's typed client for the app's own backend: Effect's `AtomHttpApi`,
 * made from the same `HttpApi` definition the server implements, so calls and
 * results are typed from it.
 *
 * Two things are added, and nothing else:
 *
 * - Every query mounts the change stream and fetches again when the app's data
 *   changes ({@link dataKey} is invalidated). A change while a read is in flight
 *   lets that read finish and reads once more after it, so changes arriving
 *   faster than a read takes cannot cut every read off and starve the page.
 * - Every mutation invalidates {@link dataKey} once it succeeds, so this tab
 *   refreshes at once instead of waiting for Executor's message.
 */
import type { HttpApi, HttpApiGroup } from "effect/http-api";
import { AsyncResult, Atom, AtomHttpApi, type Reactivity } from "effect/reactivity";
import { changes, dataKey } from "./Changes.ts";
import { pageHttpClient } from "./http.ts";

/** Adds {@link dataKey} to whatever keys the caller gave. */
export const withDataKey = (keys: Reactivity.KeysInput | undefined): Reactivity.KeysInput => {
  if (keys === undefined) return [dataKey];
  if (Array.isArray(keys)) return keys.includes(dataKey) ? keys : [dataKey, ...keys];
  const record = keys as Readonly<Record<string, ReadonlyArray<unknown>>>;
  return dataKey in record ? record : { ...record, [dataKey]: [] };
};

/** A new value each time {@link dataKey} is invalidated: by the change stream, or by a mutation. */
const dataChanged = Atom.readable(() => ({})).pipe(Atom.withReactivity([dataKey]));

const reading = (value: unknown) => AsyncResult.isAsyncResult(value) && value.waiting;

/**
 * A query atom that keeps the change stream open while it is mounted, and fetches
 * again when the app's data changes: at once when it is idle, and once its read
 * finishes when a read is in flight. One wrapper per atom.
 */
const followed = new WeakMap<Atom.Atom<unknown>, Atom.Atom<unknown>>();
const follow = <A extends Atom.Atom<unknown>>(atom: A): A => {
  let wrapped = followed.get(atom);
  if (wrapped === undefined) {
    wrapped = Atom.readable((get) => {
      get.mount(changes);
      let owed = false;
      get.subscribe(dataChanged, () => {
        if (reading(get.once(atom))) owed = true;
        else get.refresh(atom);
      });
      get.subscribe(atom, (value) => {
        get.setSelf(value);
        if (owed && !reading(value)) {
          owed = false;
          get.refresh(atom);
        }
      });
      return get.once(atom);
    });
    followed.set(atom, wrapped);
  }
  return wrapped as A;
};

/** A mutation that invalidates {@link dataKey} once it succeeds. One wrapper per mutation. */
const invalidating = new WeakMap<Atom.Atom<unknown>, Atom.Atom<unknown>>();
const invalidate = <A extends Atom.Atom<unknown>>(atom: A): A => {
  let wrapped = invalidating.get(atom);
  if (wrapped === undefined) {
    const inner = atom as unknown as Atom.Writable<unknown, unknown>;
    wrapped = Atom.writable(
      (get) => get(inner),
      (ctx, value) => {
        const isRequest = typeof value === "object" && value !== null;
        ctx.set(
          inner,
          isRequest
            ? {
                ...(value as Record<string, unknown>),
                reactivityKeys: withDataKey(
                  (value as { reactivityKeys?: Reactivity.KeysInput }).reactivityKeys,
                ),
              }
            : value,
        );
      },
      (refresh) => refresh(inner),
    );
    invalidating.set(atom, wrapped);
  }
  return wrapped as A;
};

/**
 * The typed client for an `HttpApi`:
 *
 * ```ts
 * const notes = client(Api)
 * const list = notes.query("notes", "list", {})
 * const add = notes.mutation("notes", "add")
 * ```
 */
export const client = <const ApiId extends string, Groups extends HttpApiGroup.Constraint>(
  api: HttpApi.HttpApi<ApiId, Groups>,
) => {
  class Client extends AtomHttpApi.Service<Client>()(`apps/page/client/${api.identifier}`, {
    api,
    httpClient: pageHttpClient,
  }) {}
  const query: typeof Client.query = ((
    group: never,
    endpoint: never,
    request: { reactivityKeys?: Reactivity.KeysInput },
  ) => follow(Client.query(group, endpoint, request as never))) as never;
  const mutation: typeof Client.mutation = ((group: never, endpoint: never, options?: never) =>
    invalidate(Client.mutation(group, endpoint, options))) as never;
  return {
    /** Effect's `AtomHttpApi` service, for calling the API from an Effect: `yield* notes.service`. */
    service: Client,
    /** The atom runtime the client runs in, for atoms of your own that call the API. */
    runtime: Client.runtime,
    query,
    mutation,
  };
};
