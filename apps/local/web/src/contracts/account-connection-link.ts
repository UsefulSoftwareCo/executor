import { ConnectionGrant } from "@executor-js/local-server/account-connections";
import { AccountConnectionId } from "@executor-js/sdk";
import { Option, Redacted, Schema } from "effect";

export const accountConnectionPage = (link: Redacted.Redacted<string>) => {
  const { pathname, hash } = new URL(Redacted.value(link));
  return `${pathname}${hash}`;
};

export const linkedConnection = (
  url: URL,
):
  | { readonly connection: AccountConnectionId; readonly grant: ConnectionGrant | undefined }
  | undefined => {
  const match = /^\/account-connect\/([^/]+)$/.exec(url.pathname);
  if (!match?.[1]) return undefined;
  const connection = Schema.decodeUnknownOption(AccountConnectionId)(match[1]);
  if (Option.isNone(connection)) return undefined;
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  return {
    connection: connection.value,
    grant:
      token === null ? undefined : { connection: connection.value, token: Redacted.make(token) },
  };
};
