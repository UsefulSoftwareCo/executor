export interface SnapshotBucket {
  list(options: { prefix: string; limit: number }): Promise<{ objects: { key: string }[] }>;
  delete(keys: string | string[]): Promise<void>;
  head(key: string): Promise<unknown | null>;
  get(key: string): Promise<{
    body: ReadableStream;
    etag: string;
    customMetadata?: Record<string, string>;
  } | null>;
  put(
    key: string,
    body: ReadableStream | string,
    options?: {
      onlyIf?: { etagMatches: string } | { etagDoesNotMatch: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<{ etag: string } | null>;
}

export async function eraseSnapshots(bucket: SnapshotBucket, org: string, scope?: string) {
  await bucket.put("!erased/" + org + (scope ? "/" + scope : ""), "");
  const prefix = org + "/" + (scope ? scope + "." : "");
  for (;;) {
    const { objects } = await bucket.list({ prefix, limit: 1000 });
    if (!objects.length) return;
    await bucket.delete(objects.map((item) => item.key));
  }
}

// external: Cloudflare refuses request bodies over 100 MB.
const uploadLimit = 95 * 1024 * 1024;

const snapshotName =
  /^([a-f0-9]{64})(?:\.([a-f0-9]{64}))?(?:(\.cache|\.session)|\.part\.([a-f0-9]{32}\.[1-5]))?$/u;
export const snapshotTarget = (name: string) => {
  const [, scope, policy, sibling, part] = snapshotName.exec(name) ?? [];
  return scope ? { scope, policy, sibling, part } : undefined;
};
const partKeys = (key: string, parts: string) => {
  const [upload, count] = parts.split(".");
  return Array.from({ length: Number(count) }, (_, n) => `${key}.part.${upload}.${n + 1}`);
};
const joined = (bucket: SnapshotBucket, keys: string[]) => {
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const copy = async () => {
    for (const key of keys) {
      const part = await bucket.get(key);
      if (!part) throw new Error("Missing snapshot part");
      await part.body.pipeTo(writable, { preventClose: true });
    }
    await writable.close();
  };
  void copy().catch((error) => writable.abort(error).catch(() => undefined));
  return readable;
};
const removeOldParts = async (bucket: SnapshotBucket, key: string, current: string[]) => {
  const { objects } = await bucket.list({ prefix: key + ".part.", limit: 1000 });
  const old = objects.map((item) => item.key).filter((item) => !current.includes(item));
  if (old.length) await bucket.delete(old);
};
export const refused = (status = 403) => new Response(null, { status });
export async function snapshotRequest(
  bucket: SnapshotBucket,
  request: Request,
  org: string,
  { scope, policy, sibling, part }: NonNullable<ReturnType<typeof snapshotTarget>>,
) {
  const base = org + "/" + scope + (policy ? "." + policy : "") + (sibling ?? "");
  const key = base + (part ? ".part." + part : "");
  const erased = async () =>
    (await bucket.head("!erased/" + org)) !== null ||
    (await bucket.head("!erased/" + org + "/" + scope)) !== null;
  if (await erased()) return refused(410);
  if (request.method === "GET") {
    const data = await bucket.get(key);
    const parts = data?.customMetadata?.parts;
    if (parts) await data.body.cancel();
    return data
      ? new Response(parts ? joined(bucket, partKeys(key, parts)) : data.body, {
          headers: { "cache-control": "no-store", "x-snapshot-version": data.etag },
        })
      : refused(404);
  }
  if (request.method !== "PUT" || !request.body) return refused();
  const size = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(size) || size < 28 || size > uploadLimit) return refused(413);
  const expected = request.headers.get("x-snapshot-version");
  const versioned = sibling !== ".cache" && !part;
  if (!expected && versioned) return refused(428);
  const parts = versioned ? request.headers.get("x-snapshot-parts") : null;
  if (parts !== null && !/^[a-f0-9]{32}\.[1-5]$/u.test(parts)) return refused();
  const uploaded = parts ? partKeys(key, parts) : [];
  if ((await Promise.all(uploaded.map((item) => bucket.head(item)))).includes(null))
    return refused(409);
  const result = await bucket.put(key, request.body, {
    ...(expected && versioned
      ? { onlyIf: expected === "absent" ? { etagDoesNotMatch: "*" } : { etagMatches: expected } }
      : {}),
    ...(parts ? { customMetadata: { parts } } : {}),
  });
  if (result && (await erased())) {
    await bucket.delete([key, ...uploaded]);
    return refused(410);
  }
  // external: A new version fails every older upload's version check, so its parts are unreachable.
  if (result && versioned && !sibling)
    await removeOldParts(bucket, key, uploaded).catch(() => undefined);
  return result
    ? new Response(null, { status: 204, headers: { "x-snapshot-version": result.etag } })
    : refused(412);
}
