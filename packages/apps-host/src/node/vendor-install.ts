import { InMemoryFileSystem, installDependencies } from "@cloudflare/worker-bundler";

const INSTALL_ATTEMPTS = 3;
const INSTALL_PAUSE_MS = 5_000;
const TRANSIENT =
  /timed out after \d+ms|fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|other side closed|terminated/u;

const transient = (warnings: ReadonlyArray<string>) =>
  warnings.length > 0 && warnings.every((warning) => TRANSIENT.test(warning));

export const installWithRetries = async (
  name: string | undefined,
  dependencies: Readonly<Record<string, string>>,
  options: { readonly registry: string; readonly transitive: boolean },
): Promise<InMemoryFileSystem> => {
  const attempts: Array<string> = [];
  for (let attempt = 1; ; attempt++) {
    const files = new InMemoryFileSystem({
      "package.json": JSON.stringify({
        ...(name === undefined ? {} : { name, private: true }),
        dependencies,
      }),
    });
    const installed = await installDependencies(files, options);
    if (installed.warnings.length === 0) return files;
    attempts.push(`attempt ${attempt}: ${installed.warnings.join("; ")}`);
    if (!transient(installed.warnings) || attempt === INSTALL_ATTEMPTS)
      throw new Error(
        `Dependencies could not be installed from ${options.registry} (${attempts.length} attempt${attempts.length === 1 ? "" : "s"}):\n${attempts.join("\n")}`,
      );
    await new Promise((resolve) => setTimeout(resolve, INSTALL_PAUSE_MS * attempt));
  }
};
