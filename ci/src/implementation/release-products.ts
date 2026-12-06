import type { ProductId } from "../contracts/products.ts";
import { productId } from "./targets.ts";

const ids = (names: ReadonlyArray<string>): ReadonlyArray<ProductId> =>
  names.map((name) => {
    const [base, on] = name.split("@");
    return productId(base ?? name, on);
  });

export const windowsJob = ids(["collector@win32-x64"]);

export const macJob = ids([
  "signed-install@darwin-arm64",
  "signed-install@darwin-x64",
  "desktop-release@darwin-arm64",
  "desktop-release@darwin-x64",
  "cli-archive@darwin-arm64",
  "cli-archive@darwin-x64",
]);

export const macNatives = ids(["collector@darwin-arm64", "collector@darwin-x64", "launcher-stub"]);

export const linuxJob = ids([
  "cli-archive@linux-x64",
  "cli-archive@linux-arm64",
  "cli-archive@win32-x64",
  "desktop@linux-x64",
  "desktop@linux-arm64",
  "desktop@win32-x64",
  "git-sources",
  "image@linux-x64",
  "image@linux-arm64",
]);

export const finishJob = ids([
  "cli-archive@darwin-arm64",
  "cli-archive@darwin-x64",
  "npm-launcher",
]);

export const releaseProducts: ReadonlyArray<ProductId> = [
  ...new Set([...linuxJob, ...macJob, ...finishJob]),
];
