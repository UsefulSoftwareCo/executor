import { expect, it } from "@effect/vitest";
import { containsAny, guardRedirects } from "../../src/internal/redirect-guard.ts";

const home = "http://service.example";
const elsewhere = "https://elsewhere.example";

const network = (status: number, locations: ReadonlyArray<string>) => {
  const sent: Array<{
    readonly url: string;
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body: string;
  }> = [];
  const platform = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input as RequestInfo, init);
    const location = locations[sent.length];
    sent.push({
      url: request.url,
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    });
    return location === undefined
      ? new Response("answered")
      : new Response(null, { status, headers: { location } });
  }) as typeof globalThis.fetch;
  return { sent, platform };
};

it("keeps a credential header with its origin and follows the redirect", async () => {
  const { sent, platform } = network(302, [`${elsewhere}/file?signature=1`]);
  const answer = await guardRedirects(platform, () => ["zq7"])(`${home}/a`, {
    headers: {
      "X-Api-Key": "zq7",
      Range: "bytes=0-1",
      "Content-Type": "text/plain; note=zq7",
      "User-Agent": "app/zq7",
    },
  });
  expect(await answer.text()).toBe("answered");
  expect(sent[1]).toMatchObject({
    url: `${elsewhere}/file?signature=1`,
    headers: { range: "bytes=0-1" },
  });
  for (const name of ["x-api-key", "content-type", "user-agent"])
    expect(sent[1]?.headers[name]).toBeUndefined();
});

it("keeps a credential in an address with its origin", async () => {
  for (const secret of ["zq7", "a+b/c= d"])
    for (const location of [
      `${elsewhere}/x?k=${encodeURIComponent(secret)}`,
      `${elsewhere}/x?${new URLSearchParams({ k: secret })}`,
      `${elsewhere}/${encodeURIComponent(secret)}/x`,
      `https://${encodeURIComponent(secret)}@elsewhere.example/x`,
    ]) {
      const { sent, platform } = network(302, [location]);
      const error = await guardRedirects(platform, () => [secret])(`${home}/a`).catch(String);
      expect(sent).toHaveLength(1);
      expect(error).toContain("elsewhere.example");
      expect(containsAny(String(error), [secret])).toBe(false);
    }
});

it("keeps a credential with its origin across a chain, and uses no userinfo", async () => {
  const { sent, platform } = network(302, [
    "http://name:word@service.example/b",
    `${elsewhere}/c`,
    `${home}/d`,
  ]);
  await guardRedirects(platform, () => ["zq7"])(`${home}/a`, { headers: { "X-Api-Key": "zq7" } });
  expect(
    sent.map(({ url, headers }) => [url, headers["x-api-key"], headers["authorization"]]),
  ).toEqual([
    [`${home}/a`, "zq7", undefined],
    [`${home}/b`, "zq7", undefined],
    [`${elsewhere}/c`, undefined, undefined],
    [`${home}/d`, undefined, undefined],
  ]);
});

it("keeps a body on its origin", async () => {
  const same = network(307, ["/b"]);
  await guardRedirects(same.platform, () => ["zq7"])(`${home}/a`, { method: "POST", body: "note" });
  expect(same.sent[1]).toMatchObject({ url: `${home}/b`, method: "POST", body: "note" });
  const cross = network(307, [`${elsewhere}/b`]);
  const answer = await guardRedirects(cross.platform, () => ["zq7"])(`${home}/a`, {
    method: "POST",
    body: "note",
  });
  expect(answer.status).toBe(307);
  expect(cross.sent).toHaveLength(1);
});
