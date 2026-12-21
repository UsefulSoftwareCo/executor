export interface SnapshotBucket {
  list(options: { prefix: string; limit: number }): Promise<{ objects: { key: string }[] }>;
  delete(keys: string | string[]): Promise<void>;
  head(key: string): Promise<unknown | null>;
  get(key: string): Promise<{ body: ReadableStream; etag: string } | null>;
  put(
    key: string,
    body: ReadableStream | string,
    options?: { onlyIf: { etagMatches: string } | { etagDoesNotMatch: string } },
  ): Promise<{ etag: string } | null>;
}

export async function eraseSnapshots(
  bucket: SnapshotBucket,
  org: string,
  scope?: string,
  legacy: readonly string[] = [],
) {
  await bucket.put("!erased/" + org + (scope ? "/" + scope : ""), "");
  const prefix = org + "/" + (scope ? scope + "." : "");
  for (let start = 0; start < legacy.length; start += 1000)
    await bucket.delete(legacy.slice(start, start + 1000).map((id) => org + "/" + id));
  for (;;) {
    const { objects } = await bucket.list({ prefix, limit: 1000 });
    if (!objects.length) return;
    await bucket.delete(objects.map((item) => item.key));
  }
}

const refused = (status = 403) => new Response(null, { status });
export async function snapshotRequest(
  bucket: SnapshotBucket,
  request: Request,
  org: string,
  scope: string,
  legacy?: string,
) {
  const key = org + "/" + scope + (legacy ? "." + legacy : "");
  const erased = async () =>
    (await bucket.head("!erased/" + org)) !== null ||
    (await bucket.head("!erased/" + org + "/" + scope)) !== null;
  if (await erased()) return refused(410);
  if (request.method === "GET") {
    const data = await bucket.get(key);
    return data
      ? new Response(data.body, {
          headers: { "cache-control": "no-store", "x-snapshot-version": data.etag },
        })
      : refused(404);
  }
  if (request.method !== "PUT" || !request.body) return refused();
  const size = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(size) || size < 28 || size > 64 * 1024 * 1024) return refused(413);
  const expected = request.headers.get("x-snapshot-version");
  if (!expected) return refused(428);
  const result = await bucket.put(key, request.body, {
    onlyIf: expected === "absent" ? { etagDoesNotMatch: "*" } : { etagMatches: expected },
  });
  if (result && (await erased())) {
    await bucket.delete(key);
    return refused(410);
  }
  if (result && legacy && expected === "absent") await bucket.delete(org + "/" + legacy);
  return result
    ? new Response(null, { status: 204, headers: { "x-snapshot-version": result.etag } })
    : refused(412);
}
