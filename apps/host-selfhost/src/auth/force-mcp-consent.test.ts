import { describe, expect, it } from "@effect/vitest";

import {
  consentRedirectClientId,
  withClientName,
  withForcedMcpConsent,
  withoutMcpFlowCookies,
} from "./force-mcp-consent";

describe("withForcedMcpConsent", () => {
  const authorize = (qs: string) => new Request(`https://host.example/api/auth/mcp/authorize${qs}`);

  it("injects prompt=consent on MCP authorize", () => {
    const out = withForcedMcpConsent(authorize("?client_id=abc&response_type=code"));
    expect(new URL(out.url).searchParams.get("prompt")).toBe("consent");
  });

  it("sends exactly one prompt and keeps the other parameters", () => {
    for (const prompt of ["", "&prompt=login", "&prompt=consent", "&prompt=a&prompt=b"]) {
      const out = new URL(withForcedMcpConsent(authorize(`?client_id=abc${prompt}&state=s`)).url);
      expect(out.searchParams.getAll("prompt")).toEqual(["consent"]);
      expect(out.searchParams.get("client_id")).toBe("abc");
      expect(out.searchParams.get("state")).toBe("s");
    }
  });

  it("never touches non-authorize or non-GET requests", () => {
    const other = new Request("https://host.example/api/auth/mcp/token", { method: "POST" });
    expect(withForcedMcpConsent(other)).toBe(other);
    const consent = new Request("https://host.example/api/auth/oauth2/consent", { method: "POST" });
    expect(withForcedMcpConsent(consent)).toBe(consent);
  });
});

describe("withoutMcpFlowCookies", () => {
  const signIn = (cookie?: string) =>
    new Request("https://host.example/api/auth/sign-in/email", {
      method: "POST",
      headers: cookie === undefined ? {} : { cookie },
      body: "{}",
    });

  it("drops the flow cookies and keeps the rest of the request", async () => {
    const out = withoutMcpFlowCookies(
      signIn("oidc_login_prompt=a.b; session=s; oidc_consent_prompt=c; theme=dark"),
    );
    expect(out.headers.get("cookie")).toBe("session=s; theme=dark");
    expect(out.method).toBe("POST");
    expect(await out.text()).toBe("{}");
    const bare = withoutMcpFlowCookies(signIn("oidc_login_prompt=a"));
    expect(bare.headers.has("cookie")).toBe(false);
  });

  it("keeps a body that arrives as a stream, and a request without one", async () => {
    const url = "https://host.example/api/auth/oauth2/consent";
    const headers = { cookie: "oidc_consent_prompt=c", "content-type": "application/json" };
    const streamed = new Request(url, {
      method: "POST",
      headers,
      body: new Blob(['{"accept":true}']).stream(),
      duplex: "half",
    } as RequestInit);
    const out = withoutMcpFlowCookies(streamed);
    expect(out.headers.get("content-type")).toBe("application/json");
    expect(await out.json()).toEqual({ accept: true });

    // Nothing is read before the route that wants the body does.
    let read = 0;
    const waiting = new ReadableStream({ pull: () => void (read += 1) }, { highWaterMark: 0 });
    withoutMcpFlowCookies(
      new Request(url, { method: "POST", headers, body: waiting, duplex: "half" } as RequestInit),
    );
    expect(read).toBe(0);

    const get = withoutMcpFlowCookies(new Request(url, { headers }));
    expect([get.method, get.url, get.body]).toEqual(["GET", url, null]);
  });

  it("leaves every other request alone (same instance)", () => {
    for (const request of [signIn(), signIn("session=s")]) {
      expect(withoutMcpFlowCookies(request)).toBe(request);
    }
  });
});

describe("consentRedirectClientId", () => {
  it("returns the client id of a consent redirect lacking a name", () => {
    expect(consentRedirectClientId("/mcp-consent?consent_code=c&client_id=abc&scope=openid")).toBe(
      "abc",
    );
  });
  it("returns null when the name is already present, or it isn't a consent redirect", () => {
    expect(consentRedirectClientId("/mcp-consent?client_id=abc&client_name=Codex")).toBeNull();
    expect(consentRedirectClientId("/login?client_id=abc")).toBeNull();
    expect(consentRedirectClientId(null)).toBeNull();
  });
});

describe("withClientName", () => {
  it("appends client_name to a consent redirect (path+query only)", () => {
    expect(withClientName("/mcp-consent?consent_code=c&client_id=abc", "Claude Code")).toBe(
      "/mcp-consent?consent_code=c&client_id=abc&client_name=Claude+Code",
    );
  });
});
