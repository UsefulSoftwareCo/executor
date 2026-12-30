import { Effect, Option, type Redacted, Schema } from "effect";
import { leaveDocument } from "@executor-js/ui/hooks/settle";
import { ConnectionGrant } from "@executor-js/local-server/account-connections";
import { OAuthCallbackPath } from "@executor-js/local-server/contracts";
import { accountConnectionPage, linkedConnection } from "../contracts/account-connection-link.ts";
import type { ConnectionEntry } from "../contracts/account-connections.ts";
import { oauthCallbackUrl } from "./oauth.ts";

const key = (id: string) => `executor.account-connect.${id}`;
const oauthKey = (state: string) => `executor.account-connect.oauth.${state}`;
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(ConnectionGrant));
export const readAccountConnection = Effect.sync((): ConnectionEntry | undefined => {
  const url = new URL(window.location.href);
  const linked = linkedConnection(url);
  if (linked !== undefined) {
    window.history.replaceState(null, "", url.pathname);
    if (linked.grant !== undefined) {
      sessionStorage.setItem(
        key(linked.connection),
        Schema.encodeSync(Schema.fromJsonString(ConnectionGrant))(linked.grant),
      );
      return linked.grant;
    }
    const saved = sessionStorage.getItem(key(linked.connection));
    return saved === null ? undefined : Option.getOrUndefined(decode(saved));
  }
  const state = url.searchParams.get("state");
  if (url.pathname !== OAuthCallbackPath || state === null) return undefined;
  const saved = sessionStorage.getItem(oauthKey(state));
  if (saved === null) return undefined;
  const grant = decode(saved);
  if (Option.isNone(grant)) return undefined;
  sessionStorage.removeItem(oauthKey(state));
  window.history.replaceState(null, "", `/account-connect/${grant.value.connection}`);
  return { ...grant.value, callbackUrl: oauthCallbackUrl(url) };
});
export const openAccountConnection = (link: Redacted.Redacted<string>) =>
  leaveDocument((here) => here.assign(accountConnectionPage(link)));
export const openConnectionOAuth = (authorizationUrl: string, grant: ConnectionGrant) =>
  Effect.sync(() => {
    const state = new URL(authorizationUrl).searchParams.get("state");
    if (state === null) throw new Error("OAuth authorization URL is missing state");
    sessionStorage.setItem(
      oauthKey(state),
      Schema.encodeSync(Schema.fromJsonString(ConnectionGrant))(grant),
    );
    leaveDocument((here) => here.assign(authorizationUrl));
  });
