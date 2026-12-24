import { randomUUID } from "node:crypto";
import type { Page } from "playwright";
import { lookup } from "node:dns/promises";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import ipaddr from "ipaddr.js";
import { allowsDestination, publicSignIn, type OriginPolicy } from "./policy.ts";

const publicAddress = (address: string) => ipaddr.process(address).range() === "unicast";

// external: With Internet disabled, Cloudflare supplies synthetic addresses for the HTTPS intercept.
export const publicAddresses = async (
  host: string,
  intercepted = process.env.BROWSER_CLOUDFLARE_EGRESS === "1",
) => {
  const found = await lookup(host, { all: true, family: intercepted ? 4 : 0 });
  // external: IPv6-only networks can answer with translated addresses next to usable ones.
  const addresses = found.filter((row) => row.family === 4 || publicAddress(row.address));
  const [first] = addresses;
  if (!first || (!intercepted && !addresses.every((row) => publicAddress(row.address))))
    throw new Error("Private address");
  return { first, addresses };
};

export const startProxy = async (origins: OriginPolicy) => {
  let allowed = origins;
  let challenge: string | undefined;
  let confirmed = false;
  const connections = new Set<Duplex>();
  const tunnels = new Map<Duplex, string>();
  const server = createServer({ headersTimeout: 5000 }, (_request, response) => {
    response.writeHead(403, { connection: "close" }).end();
  });
  const track = (stream: Duplex) => {
    connections.add(stream);
    stream.on("error", () => stream.destroy());
    stream.once("close", () => connections.delete(stream));
  };
  server.maxConnections = 128;
  server.on("connection", (socket) => {
    track(socket);
    socket.setTimeout(60000, () => socket.destroy());
  });
  server.on("connect", (request, socket, head) => {
    const host = request.url?.match(/^([a-z0-9.-]+):443$/u)?.[1];
    if (host && host === challenge) {
      confirmed = true;
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    if (!host || !allowsDestination(allowed, "https://" + host)) return socket.destroy();
    tunnels.set(socket, "https://" + host);
    socket.once("close", () => tunnels.delete(socket));
    void publicAddresses(host, allowed === publicSignIn ? false : undefined)
      .then(({ addresses }) => {
        if (socket.destroyed) return;
        const peer = connect({
          host,
          port: 443,
          autoSelectFamily: true,
          // external: DNS answers can change between lookups, so only the checked addresses are used.
          lookup: (_host, _options, found) => found(null, addresses),
        });
        track(peer);
        peer.setTimeout(60000, () => peer.destroy());
        socket.once("close", () => peer.destroy());
        peer.once("close", () => socket.destroy());
        peer.once("connect", () => {
          socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length) peer.write(head);
          socket.pipe(peer).pipe(socket);
        });
      })
      .catch(() => socket.destroy());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No browser proxy address");
  return {
    server: "http://127.0.0.1:" + address.port,
    port: address.port,
    allow(policy: OriginPolicy) {
      allowed = policy;
      for (const [socket, origin] of tunnels)
        if (!allowsDestination(policy, origin)) socket.destroy();
    },
    async verify(page: Page) {
      if (challenge || confirmed) throw new Error("Proxy already assigned");
      challenge = randomUUID() + ".test";
      try {
        if (!/^about:blank(?:#.*)?$/u.test(page.url()))
          throw new Error("Expected a fresh partition");
        const probe = "https://" + randomUUID() + ".test/";
        await page.route(probe, (route) =>
          route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Probe</title>" }),
        );
        await page.goto(probe, { timeout: 5000 });
        await page.evaluate(async (host) => {
          await fetch("https://" + host + "/", {
            credentials: "omit",
            redirect: "error",
            signal: AbortSignal.timeout(3000),
          }).catch(() => undefined);
        }, challenge);
        if (!confirmed) throw new Error("Partition proxy verification failed");
      } finally {
        challenge = undefined;
      }
    },
    close: () => {
      server.close();
      for (const stream of connections) stream.destroy();
    },
  };
};
