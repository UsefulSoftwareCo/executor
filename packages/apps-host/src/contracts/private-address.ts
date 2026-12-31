import { parseUrl } from "@executor-js/utils/url";
import { isLoopbackHostname } from "@executor-js/utils/url-policy";

export const privateOriginsSetting = "EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS";

export interface AddressAnswer {
  readonly refused: ReadonlyArray<string>;
  readonly canBeAllowed: boolean;
}

export const originOf = (url: URL) => `${url.protocol.replace("ws", "http")}//${url.host}`;

const asIpv4 = (hostname: string) => {
  const mapped = /^\[::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})\]$/u.exec(hostname);
  if (mapped === null) return undefined;
  const halves = [mapped[1], mapped[2]].map((half) => Number.parseInt(half ?? "0", 16));
  return halves.flatMap((half) => [half >> 8, half & 255]).join(".");
};

export const privateAddressAdvice = (origins: ReadonlyArray<string>, canBeAllowed: boolean) => {
  if (!canBeAllowed)
    return "Apps on this Executor reach public addresses only, and no setting changes that: the service needs a public address.";
  const urls = origins.flatMap((origin) => parseUrl(origin) ?? []);
  const ipv4 = asIpv4(urls[0]?.hostname ?? "");
  const entries = urls.map((url) =>
    JSON.stringify(ipv4 === undefined ? url.origin : url.origin.replace(url.hostname, ipv4)),
  );
  const allow = `add ${entries.join(" or ")}${entries.length > 1 ? ", whichever the app calls," : ""} to ${privateOriginsSetting} and restart Executor.`;
  if (ipv4 !== undefined)
    return `Change the app to call ${ipv4}, the usual form of this address. An administrator of this Executor can then allow it: ${allow}`;
  const own = urls.find(({ hostname }) => isLoopbackHostname(hostname))?.hostname;
  const loopback =
    own === undefined
      ? ""
      : ` There, ${own} is the machine or container that Executor itself runs in.`;
  return `An administrator of this Executor can allow it: ${allow} The app needs no change.${loopback}`;
};
