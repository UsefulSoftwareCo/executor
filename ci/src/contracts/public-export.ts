export const publicExportExcludeFile = "scripts/export-public.exclude";

export const publicExportAllowed = {
  directories: [
    "apps/",
    "ci/",
    "journeys/",
    "lab/",
    "packages/",
    "patches/",
    "plans/",
    "playground/",
    "policy/",
    "scripts/",
    "surface/",
  ],
  files: [
    ".dockerignore",
    ".gitattributes",
    ".gitignore",
    ".oxfmtrc.json",
    ".oxlintrc.jsonc",
    "AGENTS.md",
    "CLAUDE.md",
    "CONTEXT.md",
    "DEVELOPMENT.md",
    "LICENSE",
    "README.md",
    "RELEASING.md",
    "SECURITY.md",
    "bun.lock",
    "bunfig.toml",
    "package.json",
    "tsconfig.json",
    "vitest.config.ts",
    "vitest.hosted.config.ts",
    "vitest.journeys.config.ts",
  ],
  modes: ["100644", "100755"],
  publicExceptions: [
    {
      path: "apps/hosted/cloud/certificates/isrg-root-x1.pem",
      why: "Let's Encrypt's public root certificate, read by the Cloud database binding",
    },
    {
      path: "lab/test/breaks/lab-cli-git.git-uses-executor-credentials-only.json",
      why: "Break-patch metadata for the git credential helper test, not a credential file",
    },
    {
      path: "packages/apps-next/test-apps/app-source/fixture/key.pem",
      why: "Placeholder test fixture proving apps/source refuses .pem files",
    },
  ],
} as const;

const secretShaped: ReadonlyArray<RegExp> = [
  /^\.env/u,
  /\.env$/u,
  /^\.dev\.vars/u,
  /\.(?:pem|key|p12|pfx|keystore|ppk|secret)$/u,
  /^\.(?:npmrc|netrc|pypirc|git-credentials)$/u,
  /^(?:secrets|credentials)(?:\.json)?$/u,
  /credentials.*\.json$/u,
  /^\.secrets/u,
  /(?:^|[._-])id_(?:rsa|dsa|ecdsa|ed25519|xmss)/u,
];

const neverInside: ReadonlyArray<string> = [
  ".local/",
  ".reference/",
  ".wrangler/",
  ".ssh/",
  ".aws/",
];

export interface ExportEntry {
  readonly path: string;
  readonly mode: string;
}

export const exportProblems = (entries: ReadonlyArray<ExportEntry>): ReadonlyArray<string> =>
  entries.flatMap(({ path, mode }) => {
    const name = path.split("/").at(-1) ?? path;
    const placed =
      publicExportAllowed.files.some((file) => file === path) ||
      publicExportAllowed.directories.some((directory) => path.startsWith(directory));
    const excepted = publicExportAllowed.publicExceptions.some((entry) => entry.path === path);
    const problems: Array<string> = [];
    if (!placed) problems.push(`${path} is outside the allowed set of public paths`);
    if (!excepted && secretShaped.some((pattern) => pattern.test(name)))
      problems.push(`${path} has a secret-shaped name`);
    if (neverInside.some((directory) => `/${path}`.includes(`/${directory}`)))
      problems.push(`${path} is inside a directory that never leaves`);
    if (!publicExportAllowed.modes.some((allowed) => allowed === mode))
      problems.push(`${path} is not a plain file (mode ${mode})`);
    return problems;
  });

const topVersion = /^(\{\s*\n(?:\s*"[^"]+":[^\n]*\n)*?\s*"version":\s*")([^"]*)(")/u;
const lockWorkspaceVersion =
  /("apps\/cli":\s*\{\s*\n\s*"name":\s*"executor",\s*\n\s*"version":\s*")([^"]*)(")/u;

export interface ExportStamp {
  readonly packageJson: string;
  readonly lock: string;
}

export const stampExport = (
  files: ExportStamp,
  version: string,
): { readonly value: ExportStamp | undefined; readonly problems: ReadonlyArray<string> } => {
  const problems: Array<string> = [];
  if (!topVersion.test(files.packageJson))
    problems.push("apps/cli/package.json has no top-level version to stamp");
  if (!lockWorkspaceVersion.test(files.lock))
    problems.push("bun.lock has no version line for the apps/cli workspace to stamp");
  if (problems.length > 0) return { value: undefined, problems };
  return {
    value: {
      packageJson: files.packageJson.replace(
        topVersion,
        (_, before, _old, after) => `${before}${version}${after}`,
      ),
      lock: files.lock.replace(
        lockWorkspaceVersion,
        (_, before, _old, after) => `${before}${version}${after}`,
      ),
    },
    problems,
  };
};

export const stampedVersions = (files: ExportStamp) => ({
  packageJson: topVersion.exec(files.packageJson)?.[2],
  lock: lockWorkspaceVersion.exec(files.lock)?.[2],
});

export const privateDetails = [
  {
    what: "an account's workers.dev subdomain",
    pattern: /\b[a-z0-9-]+\.[a-z0-9-]+\.workers\.dev\b/iu,
  },
  { what: "a pages.dev project address", pattern: /\b[a-z0-9-]+\.pages\.dev\b/iu },
  { what: "a tailnet address", pattern: /\b[a-z0-9-]+\.[a-z0-9-]+\.ts\.net\b/iu },
  { what: "a home directory", pattern: /(?:\/home|\/Users)\/[a-z][a-z0-9_.-]*\//u },
] as const;

export const privateDetailPrefilter = "workers\\.dev|pages\\.dev|ts\\.net|/home/|/Users/";

export interface ExportLine {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export const privateDetailExamples = [
  {
    path: "ci/test/release-rules.test.ts",
    why: "the rule's own test, whose examples are invented addresses and directories",
  },
  {
    path: "ci/test/public-export-check.test.ts",
    why: "the check step's own test, whose refused line is an invented home directory",
  },
] as const;

export const privateDetailPlaceholders = [
  {
    value: "my-host.tail1234.ts.net",
    why: "the self-host deployment guide's placeholder for a reader's own tailnet",
  },
  { value: "/home/runner/", why: "the home directory of GitHub's hosted runners" },
] as const;

export const privateDetailProblems = (lines: ReadonlyArray<ExportLine>): ReadonlyArray<string> =>
  lines.flatMap(({ path, line, text }) =>
    privateExampleFile(path)
      ? []
      : privateDetails.flatMap(({ what, pattern }) =>
          [...text.matchAll(new RegExp(pattern.source, `${pattern.flags}g`))]
            .map((match) => match[0])
            .filter(
              (found) =>
                !privateDetailPlaceholders.some((placeholder) => placeholder.value === found),
            )
            .map((found) => `${path}:${line} holds ${what}: ${found}`),
        ),
  );

const privateExampleFile = (path: string) =>
  privateDetailExamples.some((example) => example.path === path);
