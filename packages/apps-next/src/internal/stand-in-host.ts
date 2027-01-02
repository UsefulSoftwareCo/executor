import type {
  AccountCredential,
  AccountList,
  AccountOwnerEntry,
  AccountRef,
  FileInfo,
  HostCapabilities,
  HostFiles,
  Result,
} from "../contract.ts";
import * as Accounts from "../Accounts.ts";

export interface TestCredential {
  /** The provider's `auth` key the member signed in with. Defaults to the first method the provider declares. */
  readonly method?: string | undefined;
  readonly token: string;
  readonly fields?: Readonly<Record<string, string>> | undefined;
  readonly expiresAt?: number | null | undefined;
  readonly scopes?: ReadonlyArray<string> | undefined;
  readonly label?: string | undefined;
}

export const ok = <A>(value: A): Result<A> => ({ ok: true, value });
export const fail = (reason: string, message: string): Result<never> => ({
  ok: false,
  error: { reason, message },
});

/**
 * Files in memory. Each file is kept as the chunks it was written in, joined only
 * when it is read whole, so appending and streaming stay linear in the file's size.
 */
export const memoryFiles = (): HostFiles => {
  const files = new Map<string, { chunks: Array<Uint8Array>; size: number }>();
  const directories = new Set<string>(["/"]);
  const parent = (file: string) => file.slice(0, file.lastIndexOf("/")) || "/";
  const info = (file: string): Result<FileInfo> =>
    directories.has(file)
      ? ok({ type: "Directory", size: 0, mtime: null })
      : files.has(file)
        ? ok({ type: "File", size: files.get(file)!.size, mtime: null })
        : fail("NotFound", file);
  const whole = (file: string): Uint8Array => {
    const entry = files.get(file)!;
    if (entry.chunks.length === 1) return entry.chunks[0]!;
    const joined = new Uint8Array(entry.size);
    let at = 0;
    for (const chunk of entry.chunks) {
      joined.set(chunk, at);
      at += chunk.length;
    }
    entry.chunks = [joined];
    return joined;
  };
  return {
    read: async (file) => (files.has(file) ? ok(whole(file).slice()) : fail("NotFound", file)),
    stream: async (file, options) => {
      const entry = files.get(file);
      if (entry === undefined) return fail("NotFound", file);
      const start = options?.offset ?? 0;
      const end = Math.min(
        entry.size,
        options?.length === undefined ? entry.size : start + options.length,
      );
      const pieces: Array<Uint8Array> = [];
      let at = 0;
      for (const chunk of entry.chunks) {
        const from = Math.max(start - at, 0);
        const to = Math.min(end - at, chunk.length);
        if (to > from) pieces.push(chunk.slice(from, to));
        at += chunk.length;
      }
      return ok(
        new ReadableStream<Uint8Array>({
          pull: (controller) => {
            const next = pieces.shift();
            if (next === undefined) controller.close();
            else controller.enqueue(next);
          },
        }),
      );
    },
    write: async (file, data, options) => {
      if (!directories.has(parent(file))) return fail("NotFound", parent(file));
      if (options?.exclusive === true && files.has(file)) return fail("AlreadyExists", file);
      const entry =
        options?.append === true && files.has(file)
          ? files.get(file)!
          : { chunks: new Array<Uint8Array>(), size: 0 };
      const add = (chunk: Uint8Array) => {
        entry.chunks.push(chunk.slice());
        entry.size += chunk.length;
      };
      if (data instanceof Uint8Array) add(data);
      else {
        const reader = data.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          add(value);
        }
      }
      files.set(file, entry);
      return ok(null);
    },
    stat: async (file) => info(file),
    list: async (dir) => {
      if (!directories.has(dir)) return fail("NotFound", dir);
      const prefix = dir === "/" ? "/" : `${dir}/`;
      const names = new Set<string>();
      for (const key of [...files.keys(), ...directories]) {
        if (key !== dir && key.startsWith(prefix))
          names.add(key.slice(prefix.length).split("/")[0]!);
      }
      return ok([...names].sort());
    },
    makeDirectory: async (dir) => {
      let current = "";
      for (const part of dir.split("/").filter(Boolean)) {
        current += `/${part}`;
        directories.add(current);
      }
      return ok(null);
    },
    copy: async (from, to) => {
      if (!files.has(from)) return fail("NotFound", from);
      const source = files.get(from)!;
      files.set(to, { chunks: [...source.chunks], size: source.size });
      return ok(null);
    },
    rename: async (from, to) => {
      if (!files.has(from)) return fail("NotFound", from);
      files.set(to, files.get(from)!);
      files.delete(from);
      return ok(null);
    },
    remove: async (file) =>
      files.delete(file) || directories.delete(file) ? ok(null) : fail("NotFound", file),
  };
};

export const parseEntry = (entry: string): AccountRef => {
  const mark = entry.lastIndexOf("#");
  const base = mark === -1 ? entry : entry.slice(0, mark);
  const separator = base.indexOf(":");
  const ref: AccountRef =
    separator === -1
      ? { name: base, owner: { kind: "app" } }
      : {
          name: base.slice(0, separator),
          owner: { kind: "user", userId: base.slice(separator + 1) },
        };
  return { ...ref, accountId: mark === -1 ? `test:${entry}` : entry.slice(mark + 1) };
};

export interface StandInOptions {
  readonly settings?: Readonly<Record<string, string>> | undefined;
  readonly settingsVersion: string;
  readonly accountsUrl: (name: string) => string;
  readonly pagesChanged?: (() => void) | undefined;
}

export const standInCapabilities = (
  options: StandInOptions,
  tokens: Map<string, string | TestCredential>,
  ended: ReadonlySet<string>,
): HostCapabilities => {
  const rejected = new Set<string>();
  const ownerKey = (account: AccountRef) =>
    account.owner.kind === "app" ? account.name : `${account.name}:${account.owner.userId}`;
  const key = (account: AccountRef) => {
    const owned = ownerKey(account);
    const one = account.accountId === undefined ? undefined : `${owned}#${account.accountId}`;
    if (one !== undefined && tokens.has(one)) return one;
    if (tokens.has(owned)) return owned;
    const named = [...tokens.keys()].filter((entry) => entry.startsWith(`${owned}#`));
    return named.length === 1 ? (named[0] ?? owned) : owned;
  };
  const credential = (entry: string): TestCredential | undefined => {
    const value = tokens.get(entry);
    return typeof value === "string" ? { token: value } : value;
  };
  return {
    accounts: {
      token: async (account): Promise<Result<AccountCredential>> => {
        const found = credential(key(account));
        if (found === undefined) return fail("NotLinked", `${key(account)} is not linked`);
        if (rejected.has(key(account)))
          return fail("NeedsReconnection", `${key(account)} needs to be reconnected`);
        const methods = Object.keys(
          Accounts.declarations.find((declaration) => declaration.name === account.name)?.provider
            .auth ?? {},
        );
        const method = found.method ?? methods[0];
        if (method === undefined)
          return fail("Unavailable", `The provider of ${key(account)} declares no sign-in method`);
        return ok({
          method,
          label: found.label ?? "Default",
          token: found.token,
          fields: found.fields ?? {},
          expiresAt: found.expiresAt ?? null,
          scopes: found.scopes ?? [],
          accountId: parseEntry(key(account)).accountId,
        });
      },
      owners: async (name): Promise<Result<ReadonlyArray<AccountOwnerEntry>>> =>
        ok(
          [...tokens.keys()].flatMap((entry): ReadonlyArray<AccountOwnerEntry> => {
            const ref = parseEntry(entry);
            if (ref.name !== name || ended.has(entry)) return [];
            const label = credential(entry)?.label;
            return [
              {
                owner: ref.owner,
                label: label ?? (ref.owner.kind === "app" ? "Default" : ref.owner.userId),
                accountId: ref.accountId,
              },
            ];
          }),
        ),
      list: async (name, owner): Promise<Result<AccountList>> =>
        ok({
          accounts: [...tokens.keys()].flatMap((entry) => {
            const ref = parseEntry(entry);
            if (
              ended.has(entry) ||
              ref.name !== name ||
              ownerKey(ref) !== ownerKey({ name, owner })
            )
              return [];
            return [
              {
                accountId: ref.accountId ?? `test:${entry}`,
                label: credential(entry)?.label ?? ref.accountId ?? entry,
              },
            ];
          }),
          url: options.accountsUrl(name),
        }),
      rejected: async (account) => {
        rejected.add(key(account));
        return ok({ renewed: false });
      },
    },
    settings: {
      read: async () =>
        ok({ values: { ...options.settings }, version: options.settingsVersion, url: null }),
    },
    files: memoryFiles(),
    telemetry: { export: async () => {} },
    ...(options.pagesChanged === undefined
      ? {}
      : { pages: { changed: async () => options.pagesChanged?.() } }),
  };
};
