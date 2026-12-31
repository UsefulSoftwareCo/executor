import { Schema } from "effect";
import {
  UpdateFiles,
  updateDetail,
  type ProductFile,
  type ProductManifest,
} from "../contracts/products.ts";
import { targets, type Target } from "./targets.ts";
import { archiveName, cloudOrigin } from "./recipes/cli.ts";
import { currentDestination } from "./destination.ts";
import { channelOf, releaseChannels, type Channel } from "../contracts/release-channels.ts";
import { desktopApp, installerNames, updateFile } from "./recipes/desktop.ts";
import { gitSourcesArchive } from "./recipes/sources.ts";
import { NotesHistory, notesHistoryProblem } from "../../../scripts/releases/notes-history.ts";

export const releaseTag = (version: string) => currentDestination().releaseTag(version);

export const assetBase = (version: string) => currentDestination().assetBase(version);

const macAssets = (version: string, target: Target) => {
  const prefix = `${desktopApp.artifactPrefix}-${version}-mac-${target.arch}`;
  return [`${prefix}.dmg`, `${prefix}.zip`, `${prefix}.zip.blockmap`];
};

export const expectedAssets = (version: string): ReadonlyArray<string> =>
  [
    ...targets.map((target) => archiveName(version, target)),
    `executor-${version}.tgz`,
    ...targets.flatMap((target) => {
      if (target.platform === "darwin") return macAssets(version, target);
      const names = installerNames(version, target);
      return "appImage" in names
        ? [names.appImage, names.deb]
        : "installer" in names
          ? [names.installer, names.blockmap]
          : [];
    }),
    gitSourcesArchive,
    `${gitSourcesArchive}.sha256`,
  ].toSorted();

type Published = Extract<ProductFile, { kind: "file" }>;

export const publishedFiles = (manifest: ProductManifest) => {
  const files = new Map<string, Published & { readonly final: boolean }>();
  for (const product of manifest.products)
    for (const file of product.files)
      if (file.kind === "file" && (file.role === "release-asset" || file.role === "npm-package"))
        files.set(file.path, { ...file, final: product.finish === "final" });
  return files;
};

export interface Publication<A> {
  readonly value: A | undefined;
  readonly problems: ReadonlyArray<string>;
}

export const sha256Sums = (manifest: ProductManifest): Publication<string> => {
  const files = publishedFiles(manifest);
  const problems: Array<string> = [];
  const lines: Array<string> = [];
  for (const name of expectedAssets(manifest.version)) {
    const file = files.get(name);
    if (file === undefined) problems.push(`${name} is not in the manifest`);
    else if (!file.final) problems.push(`${name} is not final yet (it needs signing)`);
    else lines.push(`${file.sha256}  ./${name}\n`);
  }
  for (const name of files.keys())
    if (!expectedAssets(manifest.version).includes(name))
      problems.push(`${name} is not a release asset`);
  return problems.length === 0
    ? { value: lines.join(""), problems }
    : { value: undefined, problems };
};

const SumLine = /^([0-9a-f]{64}) [ *](?:\.\/)?(.+)$/u;

export const parseSums = (text: string) => {
  const listed = new Map<string, string>();
  for (const line of text.split("\n")) {
    const match = SumLine.exec(line.trim());
    if (match?.[1] !== undefined && match[2] !== undefined) listed.set(match[2], match[1]);
  }
  return listed;
};

const formulaClasses = {
  beta: "ExecutorBeta",
  next: "ExecutorNext",
  latest: "Executor",
} as const satisfies Readonly<Record<Channel, string>>;

const conflictsWith: Readonly<Record<Channel, ReadonlyArray<Channel>>> = {
  beta: [],
  next: ["latest", "beta"],
  latest: ["beta"],
};

export const homebrewFormula = (
  version: string,
  sums: string,
  channel: Channel = channelOf(version),
): Publication<string> => {
  const listed = parseSums(sums);
  const problems: Array<string> = [];
  const block = (name: Target["name"]) => {
    const target = targets.find((entry) => entry.name === name);
    if (target === undefined) return "";
    const file = archiveName(version, target);
    const digest = listed.get(file);
    if (digest === undefined) problems.push(`SHA256SUMS does not list ${file}`);
    return [
      `    ${target.arch === "arm64" ? "on_arm" : "on_intel"} do`,
      `      url "${assetBase(version)}/${file}"`,
      `      sha256 "${digest ?? ""}"`,
      "    end",
    ].join("\n");
  };
  const formula = [
    "# Generated from the release manifest by ci/src/implementation/publication.ts in the Executor repository.",
    `class ${formulaClasses[channel]} < Formula`,
    '  desc "Run Executor locally and connect your agents to your apps"',
    `  homepage "${cloudOrigin}"`,
    `  version "${version}"`,
    '  license "MIT"',
    "",
    ...conflictsWith[channel].map(
      (other) =>
        `  conflicts_with "${releaseChannels[other].formula}", because: "both install an executor command"`,
    ),
    ...(conflictsWith[channel].length === 0 ? [] : [""]),
    "  on_macos do",
    block("darwin-arm64"),
    block("darwin-x64"),
    "  end",
    "",
    "  on_linux do",
    block("linux-arm64"),
    block("linux-x64"),
    "  end",
    "",
    "  def install",
    "    if OS.mac?",
    "      # Homebrew relocates Mach-O libraries and replaces their Developer ID signatures.",
    "      # Keep native modules and their libraries packed until that pass has finished.",
    '      libraries = Dir["runtime/node_modules/**/*.{node,dylib}"]',
    '      system "/usr/bin/tar", "-cf", "signed-libraries.tar", *libraries',
    "      rm libraries",
    "    end",
    "    # The executable finds the files beside it from its real path, through this symlink.",
    '    libexec.install Dir["*"]',
    '    bin.install_symlink libexec/"executor"',
    "  end",
    "",
    "  def post_install",
    '    archive = libexec/"signed-libraries.tar"',
    "    return unless OS.mac? && archive.exist?",
    "",
    '    system "/usr/bin/tar", "-xf", archive, "-C", libexec',
    "    rm archive",
    "  end",
    "",
    "  test do",
    '    assert_equal "executor v#{version}", shell_output("#{bin}/executor --version").strip',
    "    if OS.mac?",
    '      keyring = libexec.glob("runtime/node_modules/@napi-rs/keyring-darwin-*/keyring.*.node").fetch(0)',
    '      teams = [libexec/"executor", keyring].map do |file|',
    '        system "/usr/bin/codesign", "--verify", "--strict", file',
    '        shell_output("/usr/bin/codesign -dvv #{file} 2>&1")[/^TeamIdentifier=([A-Z0-9]+)$/, 1]',
    "      end",
    "      refute_nil teams.first",
    "      assert_equal teams.first, teams.last",
    "    end",
    "  end",
    "end",
    "",
  ].join("\n");
  return problems.length === 0 ? { value: formula, problems } : { value: undefined, problems };
};

export const formulaPath = (version: string, channel: Channel = channelOf(version)) =>
  `Formula/${releaseChannels[channel].formula}.rb`;

export const formulaVersion = (formula: string) => /^\s*version "([^"]+)"/mu.exec(formula)?.[1];

export const feedNamesOf = (channel: Channel) =>
  new Set(targets.map((target) => updateFile(target, channel)));

export interface FeedNotes {
  readonly releaseNotes: ReadonlyArray<{ readonly version: string; readonly note: string | null }>;
  readonly since: string;
}

const desktopAreas = new Set(["All installs", "CLI and desktop"]);

export const NotesHistoryJson = Schema.fromJsonString(NotesHistory);

export const feedNotesOf = (
  history: NotesHistory,
  version: string,
): { readonly value: FeedNotes | undefined; readonly problems: ReadonlyArray<string> } => {
  const problem = Schema.is(NotesHistory.fields.since)(version)
    ? notesHistoryProblem(history, version)
    : `names ${version}, which is not a release version`;
  if (problem !== undefined)
    return { value: undefined, problems: [`the notes history ${problem}`] };
  return {
    value: {
      since: history.since,
      releaseNotes: history.releases.map((entry) => {
        const lines = entry.notes
          .filter((note) => desktopAreas.has(note.area))
          .map((note) => note.text);
        return { version: entry.version, note: lines.length === 0 ? null : lines.join("\n") };
      }),
    },
    problems: [],
  };
};

export interface FeedRequest {
  readonly manifest: ProductManifest;
  readonly releaseDate: string;
  readonly notes: FeedNotes | undefined;
  readonly channels: ReadonlyArray<Channel>;
}

export const feedFiles = (request: FeedRequest): Publication<Readonly<Record<string, string>>> => {
  const { manifest } = request;
  const version = manifest.version;
  const problems: Array<string> = [];
  const byFeed = new Map<Target, UpdateFiles>();
  const files = publishedFiles(manifest);
  for (const target of targets) {
    const product = manifest.products.find(
      (record) =>
        record.target === target.name &&
        record.details?.[updateDetail] !== undefined &&
        record.finish === "final",
    );
    if (product === undefined) {
      problems.push(`No final desktop product for ${target.name} records its update files`);
      continue;
    }
    const entries = Schema.decodeUnknownSync(Schema.fromJsonString(UpdateFiles))(
      product.details?.[updateDetail] ?? "[]",
    );
    for (const entry of entries) {
      const file = files.get(entry.url);
      if (file === undefined || file.sha512 !== entry.sha512 || file.bytes !== entry.size)
        problems.push(`${entry.url} in ${target.name}'s update files is not the manifest's file`);
    }
    byFeed.set(target, entries);
  }
  const output: Record<string, string> = {};
  for (const channel of request.channels) {
    const merged = new Map<string, UpdateFiles>();
    for (const [target, entries] of byFeed) {
      const name = updateFile(target, channel);
      merged.set(name, [...(merged.get(name) ?? []), ...entries]);
    }
    for (const [name, entries] of merged) {
      const feed = {
        version,
        files: entries.map((entry) => ({ ...entry, url: `${assetBase(version)}/${entry.url}` })),
        releaseDate: request.releaseDate,
        ...(request.notes === undefined
          ? {}
          : { releaseNotes: request.notes.releaseNotes, releaseNotesSince: request.notes.since }),
      };
      output[name] = `${JSON.stringify(feed, null, 2)}\n`;
    }
  }
  return problems.length === 0 ? { value: output, problems } : { value: undefined, problems };
};

export const launcherRuntimes = (
  manifest: ProductManifest,
): Publication<Record<string, string>> => {
  const files = publishedFiles(manifest);
  const runtimes: Record<string, string> = {};
  const problems: Array<string> = [];
  for (const target of targets) {
    const file = files.get(archiveName(manifest.version, target));
    if (file === undefined)
      problems.push(`${archiveName(manifest.version, target)} is not in the manifest`);
    else if (!file.final) problems.push(`${file.path} is not final yet`);
    else runtimes[target.name] = file.sha256;
  }
  return problems.length === 0 ? { value: runtimes, problems } : { value: undefined, problems };
};
