import { EventEmitter } from "node:events";
import { expect, it } from "@effect/vitest";
import { vi } from "vitest";
import type { Page } from "playwright";
import { record } from "../../packages/browser/src/recorder.ts";

const site = "https://app.example.com";
const secret = "s3cret-0123456789";
const neighbour = "neighbour-abcdefghij";

interface Sent {
  readonly path: string;
  readonly kind?: string;
  readonly method?: string;
  readonly headers?: Record<string, string>;
  readonly body?: string;
  readonly type?: string;
  readonly reply?: string;
}
const recorded = async (requests: readonly Sent[], localStorage: [string, string][] = []) => {
  const events = new EventEmitter();
  const page = Object.assign(events, {
    evaluate: async () => ({ localStorage, sessionStorage: [] }),
    mainFrame: () => undefined,
  });
  const network = record(page as unknown as Page, [site]);
  for (const {
    path,
    kind = "fetch",
    method = "GET",
    headers = {},
    body,
    type,
    reply,
  } of requests) {
    const request = {
      url: () => site + path,
      method: () => method,
      resourceType: () => kind,
      isNavigationRequest: () => false,
      frame: () => undefined,
      headers: () => headers,
      allHeaders: async () => headers,
      headerValue: async (name: string) => headers[name] ?? null,
      postDataBuffer: () => (body === undefined ? null : Buffer.from(body)),
      response: async () => ({
        status: () => 200,
        headers: () => ({ "content-type": type ?? "application/json" }),
        body: async () => Buffer.from(reply ?? "{}"),
      }),
    };
    events.emit("request", request);
    events.emit("requestfinished", request);
  }
  return network.list();
};
const using = { path: "/api", headers: { "x-api-key": secret } };

it("names where a credential is kept without repeating the text around it", async () => {
  const sourceOf = async (reply: string) => {
    const { credentials } = await recorded([
      { path: "/page", kind: "document", type: "text/html" },
      { path: "/app.js", kind: "script", type: "text/javascript", reply },
      using,
    ]);
    expect(JSON.stringify(credentials)).not.toContain(neighbour);
    return credentials;
  };
  const script = (found: string) => [
    { name: "<credential-1>", sources: [`script ${site}/app.js: ${found}`] },
  ];
  for (const [text, found] of [
    [`start({a:"${neighbour}",apiKey:"${secret}"})`, "apiKey"],
    [`push("{\\"a\\":\\"${neighbour}\\",\\"apiKey\\":\\"${secret}\\"}")`, "apiKey"],
    [`load("/x?a=${neighbour}&key=${secret}")`, "key"],
    [`headers={authorization:"Bearer ${secret}"}`, "authorization"],
    [`["${neighbour}","${secret}"]+1`, "in its text"],
    [`login("${neighbour}:${secret}")`, "in its text"],
    [`${neighbour} ${secret}`, "in its text"],
    [`${"x".repeat(200)}${neighbour}=${secret}`, "in its text"],
  ] as const)
    expect(await sourceOf(text)).toEqual(script(found));
});

it("keeps the path of a credential found in JSON", async () => {
  const { credentials } = await recorded(
    [{ path: "/session", reply: JSON.stringify({ user: { token: secret } }) }, using],
    [["auth", JSON.stringify({ state: JSON.stringify({ accessToken: secret }) })]],
  );
  expect(credentials).toEqual([
    {
      name: "<credential-1>",
      sources: [
        "localStorage key auth: state.accessToken",
        `response of GET ${site}/session: user.token`,
      ],
    },
  ]);
});

it("names and masks form fields whatever content type carries them", async () => {
  const sent = (body: string) => ({
    path: "/send",
    method: "POST",
    headers: { "content-type": "text/plain;charset=UTF-8" },
    body,
  });
  const { requests } = await recorded([sent(`channel=C1&token=${secret}&text=a%20b`)]);
  expect(requests).toMatchObject([
    { form: { channel: "C1", token: "<credential-1>", text: "a b" } },
  ]);
  for (const text of ["plain words = not a form", "aGVsbG8=", "aGVsbG8gdA=="])
    expect((await recorded([sent(text)])).requests).toMatchObject([{ text }]);
  const known = await recorded([using, sent(`${secret}=1&b=2`)]);
  expect(JSON.stringify(known)).not.toContain(secret);
});

it("parses each large text once", async () => {
  const large = JSON.stringify({ note: "x".repeat(50_000), token: secret });
  const parse = vi.spyOn(JSON, "parse");
  try {
    await recorded([
      { path: "/large", reply: large },
      using,
      { path: "/other", headers: { "x-api-key": "another-0123456789" } },
    ]);
    expect(parse.mock.calls.filter(([text]) => text === large)).toHaveLength(1);
  } finally {
    parse.mockRestore();
  }
});
