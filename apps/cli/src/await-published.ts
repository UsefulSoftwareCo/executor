// npm accepts a large package before it can be installed: `npm publish` succeeds
// and the version answers 404 until npm has processed it, which took 14 minutes
// for one platform of 1.6.12. The wrapper only installs once its platform
// packages do, so publishing waits here, and fails rather than move `latest`.

export interface AwaitPublishedOptions {
  /** Whether a version can be installed right now. */
  readonly isAvailable: (version: string) => Promise<boolean>;
  readonly timeoutMs: number;
  readonly intervalMs: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (message: string) => void;
}

/** Resolves once every version is available; rejects naming those that are not. */
export const awaitPublished = async (
  versions: ReadonlyArray<string>,
  options: AwaitPublishedOptions,
): Promise<void> => {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms) => new Promise<void>((done) => setTimeout(done, ms)));
  const deadline = now() + options.timeoutMs;
  let missing = versions;
  while (true) {
    const available = await Promise.all(missing.map(options.isAvailable));
    missing = missing.filter((_, index) => !available[index]);
    if (missing.length === 0) return;
    if (now() >= deadline) {
      throw new Error(
        `npm has not made these versions available: ${missing.join(", ")}. The main package was not published. Re-run this job once they are.`,
      );
    }
    options.log?.(`Waiting for npm to process ${missing.join(", ")}`);
    await sleep(options.intervalMs);
  }
};

/** Asks the registry for a version's metadata and tarball. The query keeps a
 *  cached 404 from an earlier attempt from answering. */
export const isInstallable = async (name: string, version: string): Promise<boolean> => {
  const fresh = `?t=${Date.now()}`;
  const base = `https://registry.npmjs.org/${name}`;
  const responses = await Promise.all([
    fetch(`${base}/${version}${fresh}`),
    fetch(`${base}/-/${name}-${version}.tgz${fresh}`, { method: "HEAD" }),
  ]).catch(() => []);
  return responses.length > 0 && responses.every((response) => response.ok);
};
