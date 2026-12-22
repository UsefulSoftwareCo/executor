/** Redirects of a new-format app's own requests: credentials stay with the origin they are for. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHost, type RunningHost } from "./workerd.ts";

const listen = (server: Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );

describe("a new-format app's own requests", () => {
  let host: RunningHost;
  let service = "";
  let elsewhere = "";
  const received: Array<string> = [];
  const token = "token-service-user";
  const other = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => {
      received.push(JSON.stringify([request.url, request.headers, body]));
      if (request.url === "/back") response.writeHead(302, { location: `${service}/home` }).end();
      else response.end("elsewhere");
    });
  });
  let home: string | undefined;
  const own = createServer((request, response) => {
    request.resume();
    const url = new URL(request.url ?? "/", "http://service");
    const key = String(request.headers["x-api-key"] ?? url.searchParams.get("api_key") ?? token);
    const to: Record<string, string> = {
      "/signed": `${elsewhere}/file?signature=1`,
      "/key-in-query": `${elsewhere}/x?api_key=${encodeURIComponent(key)}`,
      "/key-in-path": `${elsewhere}/${key}/x`,
      "/userinfo": elsewhere.replace("http://", "http://name:word@"),
      "/chain": `${elsewhere}/back`,
    };
    const location = to[url.pathname];
    if (url.pathname === "/home") home = String(request.headers["x-api-key"]);
    if (location === undefined) response.end("service");
    else response.writeHead(302, { location }).end();
  });
  beforeAll(async () => {
    service = await listen(own);
    elsewhere = await listen(other);
    host = await startHost("redirects", { privateNetwork: true });
  });
  afterAll(async () => {
    await host?.stop();
    own.close();
    other.close();
  });

  const send = (path: string, options: Record<string, string> = {}) => {
    received.length = 0;
    return host.json<{ text?: string; error?: string }>(
      `/send?${new URLSearchParams({ to: `${service}${path}`, ...options })}`,
      { user: "u1" },
    );
  };

  for (const client of ["fetch", "effect"]) {
    it(`follows a signed address and keeps the credential with its origin, with ${client}`, async () => {
      expect(await send("/signed", { client })).toEqual({ text: "elsewhere" });
      expect(received).toHaveLength(1);
      expect(received[0]).not.toContain("token-");
      expect(received[0]).toContain("/file?signature=1");
    });

    it(`keeps a credential in an address with its origin, with ${client}`, async () => {
      for (const path of ["/key-in-query", "/key-in-path"]) {
        const answer = await send(path, { client, by: "query" });
        expect(answer.error).toBeDefined();
        expect(received).toEqual([]);
      }
    });

    it(`keeps the credential with its origin across a chain, and uses no userinfo, with ${client}`, async () => {
      await send("/userinfo", { client });
      expect(received[0]).not.toMatch(/authorization|token-/u);
      expect(await send("/chain", { client })).toEqual({ text: "service" });
      expect(home).toBe("undefined");
      expect(received[0]).not.toContain("token-");
    });
  }

  it("keeps an uploaded file with its origin", async () => {
    await send("/signed", { by: "form" });
    expect(received[0] ?? "").not.toContain("token-");
  });
});
