export type DesktopDownloadOs = "mac-arm64" | "mac-x64" | "win-x64" | "linux-x64" | "linux-arm64";

export interface DesktopDownloadTarget {
  readonly os: DesktopDownloadOs;
  readonly asset: string;
  readonly label: string;
}

export interface DesktopReleaseSource {
  readonly repositoryApi: string;
  readonly tagPrefix: string;
}

type ReleaseAsset = { readonly name: string; readonly url: string };
export type PublishedRelease = {
  readonly tag: string;
  readonly assets: ReadonlyArray<ReleaseAsset>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const readAsset = (value: unknown): ReleaseAsset | null =>
  isRecord(value) &&
  typeof value.name === "string" &&
  typeof value.browser_download_url === "string"
    ? { name: value.name, url: value.browser_download_url }
    : null;

const readRelease = (value: unknown): PublishedRelease | null =>
  isRecord(value) &&
  value.draft !== true &&
  typeof value.tag_name === "string" &&
  Array.isArray(value.assets)
    ? {
        tag: value.tag_name,
        assets: value.assets.flatMap((asset: unknown) => readAsset(asset) ?? []),
      }
    : null;

const versionParts = (version: string) => {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/u.exec(version);
  return match === null
    ? null
    : { stable: match[4] === undefined, parts: match.slice(1).map((part) => Number(part ?? 0)) };
};

export const desktopReleaseTags = (
  refs: unknown,
  { tagPrefix }: Pick<DesktopReleaseSource, "tagPrefix">,
): ReadonlyArray<string> => {
  const product = tagPrefix.slice(0, tagPrefix.indexOf("@") + 1);
  return (Array.isArray(refs) ? refs : [])
    .flatMap((value: unknown) => {
      if (!isRecord(value) || typeof value.ref !== "string") return [];
      const tag = value.ref.replace(/^refs\/tags\//u, "");
      const version = tag.startsWith(tagPrefix) ? versionParts(tag.slice(product.length)) : null;
      return version === null ? [] : [{ tag, ...version }];
    })
    .sort((left, right) => {
      if (left.stable !== right.stable) return left.stable ? -1 : 1;
      const index = left.parts.findIndex((part, position) => part !== right.parts[position]);
      return index === -1 ? 0 : (right.parts[index] ?? 0) - (left.parts[index] ?? 0);
    })
    .map(({ tag }) => tag);
};

export const assetUrl = (release: PublishedRelease, suffix: string): string | null =>
  release.assets.find((asset) => asset.name.endsWith(suffix))?.url ?? null;

const readCachedRelease = (value: unknown): PublishedRelease | null =>
  isRecord(value) && typeof value.tag === "string" && Array.isArray(value.assets)
    ? {
        tag: value.tag,
        assets: value.assets.flatMap((asset: unknown) =>
          isRecord(asset) && typeof asset.name === "string" && typeof asset.url === "string"
            ? [{ name: asset.name, url: asset.url }]
            : [],
        ),
      }
    : null;

const cacheKey = (source: DesktopReleaseSource) =>
  `executor-desktop-release:${source.repositoryApi}:${source.tagPrefix}`;

const releasesToTry = 3;
const cacheMillis = 60 * 60 * 1000;

const readCache = (key: string): PublishedRelease | null => {
  const entry: unknown = JSON.parse(sessionStorage.getItem(key) ?? "null");
  if (!isRecord(entry) || typeof entry.savedAt !== "number") return null;
  const age = Date.now() - entry.savedAt;
  return age >= 0 && age < cacheMillis ? readCachedRelease(entry.release) : null;
};

const requestGitHub = (url: string) =>
  fetch(url, { headers: { Accept: "application/vnd.github+json" } });

export const fetchDesktopRelease = async (
  source: DesktopReleaseSource,
): Promise<PublishedRelease | null> => {
  const key = cacheKey(source);
  const cached = readCache(key);
  if (cached !== null) return cached;
  const listed = await requestGitHub(
    `${source.repositoryApi}/git/matching-refs/tags/${source.tagPrefix}`,
  );
  if (!listed.ok) return null;
  for (const tag of desktopReleaseTags(await listed.json(), source).slice(0, releasesToTry)) {
    const response = await requestGitHub(
      `${source.repositoryApi}/releases/tags/${encodeURIComponent(tag)}`,
    );
    if (response.status === 404) continue;
    if (!response.ok) return null;
    const release = readRelease(await response.json());
    if (release?.tag !== tag) return null;
    sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), release }));
    return release;
  }
  return null;
};

type UserAgentData = {
  readonly platform: string;
  readonly mobile?: boolean;
  readonly getHighEntropyValues?: (
    hints: ReadonlyArray<string>,
  ) => Promise<{ readonly architecture?: string }>;
};

const userAgentData = () =>
  (navigator as Navigator & { readonly userAgentData?: UserAgentData }).userAgentData;

export const handheldDevice = () => {
  const ua = navigator.userAgent;
  if (userAgentData()?.mobile === true) return true;
  if (/\b(?:iPhone|iPad|iPod|Android)\b/u.test(ua)) return true;
  return /\bMacintosh\b/u.test(ua) && navigator.maxTouchPoints > 1;
};

const architecture = async (data: UserAgentData | undefined) => {
  if (data?.getHighEntropyValues === undefined) return undefined;
  try {
    return (await data.getHighEntropyValues(["architecture"])).architecture;
  } catch {
    return undefined;
  }
};

export const detectDesktopOs = async (): Promise<DesktopDownloadOs | null> => {
  if (handheldDevice()) return null;
  const data = userAgentData();
  const platform = (data?.platform ?? navigator.platform ?? "").toLowerCase();
  const ua = navigator.userAgent.toLowerCase();
  if (platform.includes("win") || ua.includes("windows")) return "win-x64";
  if (platform.includes("linux") || ua.includes("linux")) {
    if ((await architecture(data)) === "arm") return "linux-arm64";
    return ua.includes("aarch64") ? "linux-arm64" : "linux-x64";
  }
  if (platform.includes("mac") || ua.includes("mac")) {
    if ((await architecture(data)) === "x86") return "mac-x64";
    return "mac-arm64";
  }
  return null;
};

export const desktopReleaseRepository = "UsefulSoftwareCo/executor";

export const desktopReleaseSource = (major: string): DesktopReleaseSource => ({
  repositoryApi: `https://api.github.com/repos/${desktopReleaseRepository}`,
  tagPrefix: `executor@${major}.`,
});

export const desktopDownloadTargets: ReadonlyArray<DesktopDownloadTarget> = [
  { os: "mac-arm64", asset: "-mac-arm64.dmg", label: "Download for Mac" },
  { os: "mac-x64", asset: "-mac-x64.dmg", label: "Download for Mac (Intel)" },
  { os: "linux-x64", asset: "-linux-x86_64.AppImage", label: "Download for Linux (x64)" },
  { os: "linux-arm64", asset: "-linux-arm64.AppImage", label: "Download for Linux (ARM64)" },
  { os: "win-x64", asset: "-win-x64.exe", label: "Download for Windows" },
];
