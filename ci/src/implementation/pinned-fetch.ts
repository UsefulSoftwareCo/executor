import { createHash } from "node:crypto";

export type PinnedFile = { readonly url: string; readonly sha256: string };

export type Fetch = (url: string, init: { readonly signal: AbortSignal }) => Promise<Response>;

export const sha256Of = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

// external: a release host under load answers a rate limit with 403 or 429.
export const retriedStatus = (status: number) => status === 403 || status === 429 || status >= 500;

export const checkedPinned = (bytes: Uint8Array, file: PinnedFile, from: string) => {
  const digest = sha256Of(bytes);
  if (digest !== file.sha256)
    throw new Error(`${from} has SHA-256 ${digest}; the pin is ${file.sha256}`);
  return bytes;
};

type Attempt = { readonly bytes: Uint8Array } | { readonly transient: string };

const attempt = async (file: PinnedFile, fetch: Fetch, attemptMs: number): Promise<Attempt> => {
  const response = await fetch(file.url, { signal: AbortSignal.timeout(attemptMs) }).catch(
    (error: Error) => error,
  );
  if (response instanceof Error)
    return {
      transient:
        response.name === "TimeoutError"
          ? `no answer within ${attemptMs / 1000} s`
          : `${response.name}: ${response.message}`,
    };
  if (retriedStatus(response.status))
    return { transient: `${response.status} ${response.statusText}` };
  if (!response.ok) throw new Error(`${file.url}: ${response.status} ${response.statusText}`);
  const bytes = await response.arrayBuffer().then(
    (buffer) => new Uint8Array(buffer),
    (error: Error) => error,
  );
  if (bytes instanceof Error) return { transient: `${bytes.name}: ${bytes.message}` };
  return { bytes };
};

export const fetchPinned = async (
  file: PinnedFile,
  options: {
    readonly attempts: number;
    readonly attemptMs: number;
    readonly fetch?: Fetch;
    readonly log?: (line: string) => void;
  },
): Promise<{ readonly bytes: Uint8Array; readonly attempt: number }> => {
  const fetch = options.fetch ?? (globalThis.fetch as Fetch);
  const failures: Array<string> = [];
  for (let tried = 1; tried <= options.attempts; tried++) {
    const result = await attempt(file, fetch, options.attemptMs);
    if ("bytes" in result)
      return { bytes: checkedPinned(result.bytes, file, file.url), attempt: tried };
    failures.push(`attempt ${tried}: ${result.transient}`);
    options.log?.(`${file.url}: ${failures.at(-1)}`);
  }
  throw new Error(
    `${file.url} did not answer in ${options.attempts} attempts (${failures.join("; ")})`,
  );
};
