import type { AppDescription, ProviderDescription } from "../../../apps-next/src/contract.ts";

export interface HostPolicy {
  readonly allowLoopbackHttp: boolean;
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

const hostProblem = (pattern: string, policy: HostPolicy): string | undefined => {
  const { host } = splitPort(pattern.toLowerCase());
  const name = host.startsWith("*.") ? host.slice(2) : host;
  if (name === "" || !/^[a-z0-9.\-[\]:]+$/u.test(name)) return `"${pattern}" is not a host name.`;
  if (host.startsWith("*.") && name.split(".").filter((label) => label !== "").length < 2)
    return `"${pattern}" covers too much: a wildcard needs at least two labels after "*.".`;
  if (isAddressLiteral(name) && !(policy.allowLoopbackHttp && isLoopback(name)))
    return `"${pattern}" is an address, not a host name.`;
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
