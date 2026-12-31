/** Whether an entry of a provider's `hosts` covers an address: its name, or one level of subdomain, and its port. */
export const hostMatches = (pattern: string, url: URL) => {
  const separator = pattern.lastIndexOf(":");
  const [host, port] =
    separator > 0 && /^\d+$/u.test(pattern.slice(separator + 1))
      ? [pattern.slice(0, separator), pattern.slice(separator + 1)]
      : [pattern, ""];
  if (port !== url.port) return false;
  const hostname = url.hostname.toLowerCase();
  if (!host.startsWith("*.")) return hostname === host.toLowerCase();
  const domain = host.slice(2).toLowerCase();
  if (!hostname.endsWith(`.${domain}`)) return false;
  const label = hostname.slice(0, -(domain.length + 1));
  return label.length > 0 && !label.includes(".");
};
