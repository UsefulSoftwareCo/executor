/**
 * A proxied remote server's skills (the MCP Skills extension) as the app's own server serves
 * them: every file read through Effect's client, which checks each against the digest the remote
 * listed, and, for a part with a prefix, each skill renamed into the part's namespace so two parts
 * that serve a skill of one name stay apart.
 *
 * A skill `refunds` at `skill://billing/refunds/SKILL.md` under the prefix `Linear` is served as
 * `linear-refunds` at `skill://billing/linear-refunds/SKILL.md`: the namespace is the prefix in
 * the Agent Skills name alphabet (lower case, `-` for anything else), the skill's directory takes
 * the new name, as the Agent Skills specification requires of `name`, and its `SKILL.md`
 * frontmatter says the same. Nothing else in any file changes.
 */
import { Effect, Predicate, type Semaphore } from "effect";
import type { McpClient, McpSchema, McpServer as Base } from "effect/ai";

const SCHEME = "skill://";
const SKILL_FILE = "SKILL.md";
const DIRECTORY_MIME_TYPE = "inode/directory";

/** The Skills extension's per-skill limits, which Effect's server refuses past. */
export const MAX_FILES_PER_SKILL = 512;
export const MAX_BYTES_PER_SKILL = 16 * 1024 * 1024;

const skillName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** A part's skill namespace: its prefix in the Agent Skills name alphabet, `undefined` without a prefix. */
export const namespaceOf = (prefix: string | undefined) =>
  prefix === undefined
    ? undefined
    : prefix
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, "-")
        .replace(/^-+|-+$/gu, "");

/** The name a remote skill is served under. */
export const servedName = (namespace: string | undefined, name: string) =>
  namespace === undefined ? name : `${namespace}-${name}`;

const segmentsOf = (uri: string) =>
  uri.startsWith(SCHEME) ? uri.slice(SCHEME.length).split("/") : undefined;

/**
 * Where the app serves a remote skill's `SKILL.md`: its directory renamed into the namespace.
 * `undefined` for a URI outside `skill://`, which the app's server routes nowhere.
 */
export const servedUri = (namespace: string | undefined, remote: string) => {
  const segments = segmentsOf(remote);
  if (segments === undefined || segments.length < 2 || segments.at(-1) !== SKILL_FILE)
    return undefined;
  const directory = segments.length - 2;
  return `${SCHEME}${segments
    .map((segment, index) => (index === directory ? servedName(namespace, segment) : segment))
    .join("/")}`;
};

/**
 * The remote `SKILL.md` URIs a URI the app serves may belong to, nearest directory first: the
 * one directory before a `SKILL.md`, or for any other file each directory above it, and under a
 * namespace only directories named into it. Empty for a URI no skill of this part can hold.
 */
export const remoteCandidates = (namespace: string | undefined, uri: string) => {
  const segments = segmentsOf(uri);
  if (segments === undefined || segments.length < 2) return [];
  const last = segments.length - 1;
  const directories =
    segments[last] === SKILL_FILE
      ? [last - 1]
      : Array.from({ length: last }, (_, index) => last - 1 - index);
  return directories.flatMap((index) => {
    const segment = segments[index]!;
    const own = namespace === undefined ? segment : segment.slice(namespace.length + 1);
    if (namespace !== undefined && (!segment.startsWith(`${namespace}-`) || own === "")) return [];
    return [`${SCHEME}${[...segments.slice(0, index), own, SKILL_FILE].join("/")}`];
  });
};

const FRONTMATTER = /^(﻿?---\r?\n)([\s\S]*?)(\r?\n---[ \t]*(?:\r?\n|$))/u;

/**
 * `SKILL.md` with its frontmatter's top-level `name` set to `name`, every other byte kept; or
 * `undefined` when it has no frontmatter block or no `name` line in it to set.
 */
export const renamedSkillFile = (markdown: string, name: string) => {
  const block = FRONTMATTER.exec(markdown);
  if (block === null) return undefined;
  let renamed = false;
  const lines = block[2]!.split("\n").map((line) => {
    if (renamed || !/^name[ \t]*:/u.test(line)) return line;
    renamed = true;
    return `name: ${name}${line.endsWith("\r") ? "\r" : ""}`;
  });
  return renamed
    ? `${block[1]}${lines.join("\n")}${block[3]}${markdown.slice(block[0].length)}`
    : undefined;
};

/** Why a remote skill is left out, or `undefined` when it is served. */
export type LeftOut = { readonly uri: string; readonly reason: string };

const isUnsupported = (error: unknown) =>
  Predicate.isTagged(error, "McpClientError") &&
  Predicate.hasProperty(error, "reason") &&
  Predicate.isTagged(error.reason, "UnsupportedError");

/**
 * Every file URI of a skill whose files the remote generates (`resources: "dynamic"`): those the
 * remote's directory reads list under the skill's directory, or only `SKILL.md` when it serves no
 * directory reads.
 */
const dynamicFiles = (
  client: McpClient.McpClient,
  skill: McpSchema.Skill,
  reads: Semaphore.Semaphore,
) =>
  Effect.gen(function* () {
    const root = skill.uri.slice(0, -`/${SKILL_FILE}`.length);
    const files = new Set<string>([skill.uri]);
    const pending = [root];
    while (pending.length > 0 && files.size <= MAX_FILES_PER_SKILL) {
      const directory = pending.shift()!;
      const children = yield* client.readResourceDirectory({ uri: directory }).pipe(
        Effect.catchIf(isUnsupported, () =>
          Effect.succeed([] as ReadonlyArray<McpSchema.Resource>),
        ),
        reads.withPermits(1),
      );
      for (const child of children)
        if (child.mimeType === DIRECTORY_MIME_TYPE) pending.push(child.uri);
        else files.add(child.uri);
    }
    return [...files];
  });

/** How many files are read from the remote at a time: of one skill, and of all of a listing's. */
export const FILES_AT_ONCE = 6;

/** One file of a remote skill, as the app serves it, or why the skill is left out. */
const readSkillFile = (
  client: McpClient.McpClient,
  skill: McpSchema.Skill,
  namespace: string | undefined,
  name: string,
  root: string,
  file: string,
) =>
  Effect.gen(function* () {
    const read = yield* client.readSkillResource({ skill, uri: file });
    const [content] = read.contents;
    if (content === undefined)
      return { uri: skill.uri, reason: `${file} read as nothing` } satisfies LeftOut;
    const path = file.slice(root.length);
    if (path === SKILL_FILE) {
      const text = "text" in content ? content.text : new TextDecoder().decode(content.blob);
      const renamed = namespace === undefined ? text : renamedSkillFile(text, name);
      if (renamed === undefined)
        return {
          uri: skill.uri,
          reason: "its SKILL.md has no frontmatter name to set",
        } satisfies LeftOut;
      return { path, body: renamed, bytes: new TextEncoder().encode(renamed).byteLength };
    }
    const body = "text" in content ? content.text : content.blob;
    return {
      path,
      body: content.mimeType === undefined ? body : { content: body, mimeType: content.mimeType },
      bytes: typeof body === "string" ? new TextEncoder().encode(body).byteLength : body.byteLength,
    };
  });

/**
 * A remote skill as the app serves it, every file read and checked by Effect's client; or why it
 * is left out: a URI outside `skill://`, a served name past the Agent Skills limit, more files or
 * bytes than one skill may have, or a `SKILL.md` whose name cannot be set. Skills read at the same
 * time share `reads`, one permit for each request to the remote.
 */
export const servedSkill = (
  client: McpClient.McpClient,
  namespace: string | undefined,
  skill: McpSchema.Skill,
  reads: Semaphore.Semaphore,
) =>
  Effect.gen(function* () {
    const leftOut = (reason: string) => ({ uri: skill.uri, reason }) satisfies LeftOut;
    const uri = servedUri(namespace, skill.uri);
    if (uri === undefined) return leftOut("its URI is not a skill:// SKILL.md");
    const name = servedName(namespace, skill.frontmatter.name);
    if (name.length > 64 || !skillName.test(name))
      return leftOut(`its served name ${name} breaks the Agent Skills naming rules`);
    if (skill.resources !== "dynamic") {
      if (skill.resources.length > MAX_FILES_PER_SKILL)
        return leftOut(
          `it lists ${skill.resources.length} files; the limit is ${MAX_FILES_PER_SKILL}`,
        );
      const bytes = skill.resources.reduce((sum, resource) => sum + resource.size, 0);
      if (bytes > MAX_BYTES_PER_SKILL)
        return leftOut(`it lists ${bytes} bytes; the limit is ${MAX_BYTES_PER_SKILL}`);
    }
    const uris =
      skill.resources === "dynamic"
        ? yield* dynamicFiles(client, skill, reads)
        : [...new Set([skill.uri, ...skill.resources.map((resource) => resource.uri)])];
    if (uris.length > MAX_FILES_PER_SKILL)
      return leftOut(`it has more than ${MAX_FILES_PER_SKILL} files`);
    const root = skill.uri.slice(0, -SKILL_FILE.length);
    const files: Record<string, Base.SkillFile> = {};
    let bytes = 0;
    for (let start = 0; start < uris.length; start += FILES_AT_ONCE) {
      const batch = uris.slice(start, start + FILES_AT_ONCE);
      const read = yield* Effect.forEach(
        batch,
        (file) =>
          Effect.exit(
            reads.withPermits(1)(readSkillFile(client, skill, namespace, name, root, file)),
          ),
        { concurrency: FILES_AT_ONCE },
      );
      for (const exit of read) {
        const found = yield* exit;
        if ("reason" in found) return found;
        bytes += found.bytes;
        if (bytes > MAX_BYTES_PER_SKILL)
          return leftOut(`it has more than ${MAX_BYTES_PER_SKILL} bytes`);
        files[found.path] = found.body;
      }
    }
    return {
      uri,
      files: files as Base.SkillOptions["files"],
    } satisfies Base.SkillOptions;
  });

/** Whether `uri` is a file of the remote `skill`: its `SKILL.md`, a listed file, or any file of a dynamic one. */
export const holds = (skill: McpSchema.Skill, uri: string) => {
  if (uri === skill.uri) return true;
  if (skill.resources !== "dynamic")
    return skill.resources.some((resource) => resource.uri === uri);
  const root = skill.uri.slice(0, -SKILL_FILE.length);
  return (
    uri.startsWith(root) &&
    uri
      .slice(root.length)
      .split("/")
      .every((segment) => segment !== "" && segment !== "." && segment !== "..")
  );
};

/** A remote URI the app serves at `uri`: the skill's directory renamed back out of the namespace. */
export const remoteFileUri = (remoteSkill: string, servedSkill: string, uri: string) =>
  `${remoteSkill.slice(0, -SKILL_FILE.length)}${uri.slice(servedSkill.length - SKILL_FILE.length)}`;

/** Whether an error is the remote answering a skill request with a JSON-RPC error. */
export const answeredWithError = (error: unknown) =>
  Predicate.isTagged(error, "McpClientError") &&
  Predicate.hasProperty(error, "reason") &&
  Predicate.isTagged(error.reason, "ProtocolError");
