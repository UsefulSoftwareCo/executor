/**
 * Linking an account from a page. Linking happens on Executor's own pages,
 * never in the app's: the page sends the person there, and Executor sends them
 * back to `returnTo` once the account is linked or they gave up.
 */
import { Context, Effect } from "effect";
import { LINK_ACCOUNT_PATH } from "./paths.ts";

/** Where the page goes. Set it only in tests. */
export const Navigate = Context.Reference<(url: string) => void>("apps/page/Navigate", {
  defaultValue: () => (url) => globalThis.location?.assign(url),
});

/** The address that starts linking the account the app declared as `name`. */
export const linkUrl = (name: string, returnTo?: string): string => {
  const back =
    returnTo ??
    (globalThis.location === undefined ? "/" : `${location.pathname}${location.search}`);
  return `${LINK_ACCOUNT_PATH}?${new URLSearchParams({ name, return: back })}`;
};

/** Leave the page to link the account the app declared as `name`, then come back. */
export const link = (name: string, options?: { readonly returnTo?: string }): Effect.Effect<void> =>
  Effect.gen(function* () {
    const navigate = yield* Navigate;
    navigate(linkUrl(name, options?.returnTo));
  });
