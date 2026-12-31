import { parseUrl } from "@executor-js/utils/url";
import { privateOriginAccess } from "@executor-js/utils/url-policy";
import {
  originOf,
  privateAddressAdvice,
  type AddressAnswer,
} from "../contracts/private-address.ts";

export interface AddressRule {
  readonly APPS_PRIVATE_FETCH?: boolean;
  readonly APPS_PRIVATE_ORIGINS?: ReadonlyArray<string>;
}

export const addressesAsked = 1_000;

export const addressAccess = (rule: AddressRule, url: URL) =>
  rule.APPS_PRIVATE_FETCH === true
    ? "open"
    : privateOriginAccess(url, rule.APPS_PRIVATE_ORIGINS ?? []);

const canBeAllowed = (rule: AddressRule) => rule.APPS_PRIVATE_ORIGINS !== undefined;

export const refusedAddresses = (
  rule: AddressRule,
  addresses: ReadonlyArray<string>,
): AddressAnswer => ({
  refused: addresses.slice(0, addressesAsked).filter((address) => {
    const url = parseUrl(address);
    return url !== null && addressAccess(rule, url) === "refused";
  }),
  canBeAllowed: canBeAllowed(rule),
});

export const privateAddressRefusal = (rule: AddressRule, url: URL) =>
  `it is a loopback, link-local or private address, which apps on this Executor may not reach. ${privateAddressAdvice([originOf(url)], canBeAllowed(rule))}`;
