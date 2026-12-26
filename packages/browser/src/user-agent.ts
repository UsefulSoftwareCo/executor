import { execFile } from "node:child_process";
import { promisify } from "node:util";

export const userAgent = (major: number | string | undefined) =>
  `Mozilla/5.0 (${process.platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "X11; Linux x86_64"}) AppleWebKit/537.36 (KHTML, like Gecko)` +
  (major ? ` Chrome/${major}.0.0.0 Safari/537.36` : "");

const run = promisify(execFile);

// external: Chromium derives its placeholder brand from the major version, and an override has to repeat it.
const brands = (version: string) => {
  const major = Number.parseInt(version, 10);
  const mark = (index: number) => " (:-./);=?_"[index % 11];
  const placeholder = {
    brand: `Not${mark(major)}A${mark(major + 1)}Brand`,
    version: `${[8, 99, 24][major % 3]}.0.0.0`,
  };
  const chromium = { brand: "Chromium", version };
  return major % 2 ? [chromium, placeholder] : [placeholder, chromium];
};

// external: Headless Chromium names itself HeadlessChrome, and overriding that blanks its client hints.
export const headlessIdentity = async (executablePath: string) => {
  const [browser, system] = await Promise.all([
    run(executablePath, ["--version"]),
    run("/usr/bin/sw_vers", ["-productVersion"]),
  ]);
  const version = browser.stdout.match(/\d+(?:\.\d+){3}/u)?.[0];
  if (!version) throw new Error("Unknown browser version");
  return {
    userAgent: userAgent(version.split(".")[0]),
    userAgentMetadata: {
      platform: "macOS",
      platformVersion: [...system.stdout.trim().split("."), "0", "0"].slice(0, 3).join("."),
      architecture: process.arch === "arm64" ? "arm" : "x86",
      bitness: "64",
      model: "",
      mobile: false,
      wow64: false,
      formFactors: ["Desktop"],
      fullVersionList: brands(version),
    },
  };
};
export type Identity = Awaited<ReturnType<typeof headlessIdentity>>;
