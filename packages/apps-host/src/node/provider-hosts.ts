import { parseUrl } from "@executor-js/utils/url";
import { isPrivateHostname } from "@executor-js/utils/url-policy";
import type { AppDescription, ProviderDescription } from "../../../apps-next/src/contract.ts";

export type PrivateReach = "all" | "listed" | "none";

export interface HostPolicy {
  readonly allowLoopbackHttp: boolean;
  readonly privateReach: PrivateReach;
}

const ipv4 = /^\d{1,3}(?:\.\d{1,3}){3}$/u;

const isAddressLiteral = (hostname: string) =>
  ipv4.test(hostname) || hostname.startsWith("[") || hostname.includes(":");

const isLoopback = (hostname: string) =>
  hostname === "localhost" ||
  hostname.endsWith(".localhost") ||
  hostname === "[::1]" ||
  /^127(?:\.\d{1,3}){3}$/u.test(hostname);

const splitPort = (pattern: string) => {
  const separator = pattern.lastIndexOf(":");
  return separator > 0 && /^\d+$/u.test(pattern.slice(separator + 1))
    ? { host: pattern.slice(0, separator), port: pattern.slice(separator + 1) }
    : { host: pattern, port: "" };
};

const insteadOf = (address: string, port: string, reach: PrivateReach) => {
  if (!isPrivateHostname(address) || reach === "all") return "Use the service's host name instead.";
  if (reach === "none")
    return "Apps on this Executor cannot reach private addresses, so use the host name of a service on the public internet instead.";
  const example = parseUrl(
    port === "443" ? "https://service.internal" : `http://service.internal:${port}`,
  );
  return `Use the service's host name instead. An administrator of this Executor also has to allow that host name: its address exactly as the app calls it, such as "${example?.origin ?? "http://service.internal"}", goes into EXECUTOR_APPS_ALLOW_PRIVATE_ORIGINS.`;
};

const isIpv6 = (text: string) => parseUrl(`http://[${text}]/`) !== null;

const refusalOf = (written: string, name: string, port: string, { privateReach }: HostPolicy) => {
  const said = "an IP address, not a host name.";
  if (isIpv6(written)) return `${said} ${insteadOf(`[${written}]`, "", privateReach)}`;
  return ipv4.test(name) || isIpv6(name.slice(1, -1))
    ? `${said} ${insteadOf(name, port, privateReach)}`
    : "not a host name.";
};

const hostName =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/u;

const hostProblem = (pattern: string, policy: HostPolicy): string | undefined => {
  const { host, port } = splitPort(pattern.toLowerCase());
  const name = host.startsWith("*.") ? host.slice(2) : host;
  if (name === "" || !/^[a-z0-9.\-[\]:]+$/u.test(name)) return `"${pattern}" is not a host name.`;
  if (host.startsWith("*.") && name.split(".").filter((label) => label !== "").length < 2)
    return `"${pattern}" covers too much: a wildcard needs at least two labels after "*.".`;
  if (isAddressLiteral(name) && !(policy.allowLoopbackHttp && isLoopback(name)))
    return `"${pattern}" is ${refusalOf(pattern.toLowerCase(), name, port, policy)}`;
  if (port.length > 5 || !(isAddressLiteral(name) || hostName.test(name)))
    return `"${pattern}" is not a host name.`;
  return undefined;
};

export const providerProblems = (
  provider: ProviderDescription,
  policy: HostPolicy,
): ReadonlyArray<string> => {
  const hosts = provider.hosts ?? [];
  const problems = hosts.flatMap((pattern) => {
    const problem = hostProblem(pattern, policy);
    return problem === undefined ? [] : [`A host of "${provider.name}": ${problem}`];
  });
  return problems;
};

export const hostProblems = (description: AppDescription, policy: HostPolicy) =>
  description.accounts.flatMap((account) =>
    providerProblems(account.provider, policy).map(
      (problem) => `Account "${account.name}": ${problem}`,
    ),
  );
