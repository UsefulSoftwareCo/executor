import dns from "node:dns";
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { Effect, Layer } from "effect";
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http";
import { productFrames } from "./call-site.ts";

export class EgressDenied extends Error {
  readonly target: string;
  constructor(target: string) {
    super(
      `Egress denied: ${target}. Tests reach only loopback and registered stand-ins. Register a stand-in with egress.standIn(origin, handler), or give the product a loopback address for this dependency.`,
    );
    this.name = "EgressDenied";
    this.target = target;
  }
}

export interface EgressViolation {
  readonly target: string;
  readonly via: "fetch" | "socket" | "dns" | "http-client";
  readonly site: string;
}

type StandIn = (request: Request) => Response | Promise<Response>;

const loopbackV4 = /^127(?:\.\d{1,3}){3}$/;

export const isLoopbackHost = (host: string) => {
  const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    loopbackV4.test(bare) ||
    bare === "::1" ||
    bare === "::ffff:127.0.0.1" ||
    bare === "localhost" ||
    bare.endsWith(".localhost")
  );
};

const loopbackName = (host: string) =>
  host.toLowerCase().endsWith(".localhost") ? "localhost" : host;

export const egressAdmits = (host: string, port: string | number, sockets: ReadonlySet<string>) =>
  isLoopbackHost(host) || sockets.has(`${host.replace(/^\[|\]$/g, "")}:${String(port)}`);

const defaultPort = (url: URL) => url.port || (url.protocol === "https:" ? "443" : "80");

const requestUrl = (input: string | URL | Request) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

export const installEgressGuard = () => {
  const violations: Array<EgressViolation> = [];
  const standIns = new Map<string, StandIn>();
  const instanceSockets = new Set<string>();
  const standInSockets = new Set<string>();
  const record = (target: string, via: EgressViolation["via"], stack: string | undefined) => {
    violations.push({ target, via, site: productFrames(stack).at(0) ?? "outside product code" });
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const target = new URL(requestUrl(input));
    const standIn = standIns.get(target.origin);
    if (standIn !== undefined) return standIn(new Request(input, init));
    if (egressAdmits(target.hostname, defaultPort(target), standInSockets))
      return realFetch(input, init);
    record(target.href, "fetch", new Error().stack);
    throw new EgressDenied(target.href);
  };
  const realConnect = net.Socket.prototype.connect;
  const destination = (args: ReadonlyArray<unknown>) => {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    if (typeof first === "object" && first !== null) {
      const options = first as { host?: unknown; port?: unknown; path?: unknown };
      if (typeof options.path === "string") return undefined;
      return {
        host: typeof options.host === "string" ? options.host : "localhost",
        port: options.port,
      };
    }
    if (typeof first === "string" && !/^\d+$/.test(first)) return undefined;
    return { host: typeof args[1] === "string" ? args[1] : "localhost", port: first };
  };
  net.Socket.prototype.connect = function (this: net.Socket, ...args: Array<unknown>) {
    const target = destination(args);
    if (
      target === undefined ||
      egressAdmits(target.host, String(target.port), instanceSockets) ||
      egressAdmits(target.host, String(target.port), standInSockets)
    )
      return Reflect.apply(realConnect, this, args) as net.Socket;
    const href = `tcp://${target.host}:${String(target.port)}`;
    record(href, "socket", new Error().stack);
    process.nextTick(() => this.destroy(new EgressDenied(href)));
    return this;
  } as typeof net.Socket.prototype.connect;
  const realLookup = dns.lookup;
  const guardedLookup = function (hostname: string, ...rest: Array<unknown>) {
    if (isLoopbackHost(hostname))
      return Reflect.apply(realLookup, dns, [loopbackName(hostname), ...rest]);
    record(`dns://${hostname}`, "dns", new Error().stack);
    const callback = rest.at(-1);
    if (typeof callback === "function")
      process.nextTick(() => callback(new EgressDenied(`dns://${hostname}`)));
  } as typeof dns.lookup;
  dns.lookup = guardedLookup;
  const realPromisesLookup = dns.promises.lookup;
  dns.promises.lookup = ((hostname: string, ...rest: Array<unknown>) => {
    if (isLoopbackHost(hostname))
      return Reflect.apply(realPromisesLookup, dns.promises, [loopbackName(hostname), ...rest]);
    record(`dns://${hostname}`, "dns", new Error().stack);
    return Promise.reject(new EgressDenied(`dns://${hostname}`));
  }) as typeof dns.promises.lookup;
  syncBuiltinESMExports();
  return {
    violations: () => [...violations],
    take: () => violations.splice(0, violations.length),
    standIn: (origin: string, handler: StandIn) => {
      standIns.set(new URL(origin).origin, handler);
      return () => standIns.delete(new URL(origin).origin);
    },
    instanceSocket: (host: string, port: number) => {
      instanceSockets.add(`${host}:${port}`);
      return () => instanceSockets.delete(`${host}:${port}`);
    },
    standInSocket: (host: string, port: number) => {
      standInSockets.add(`${host}:${port}`);
      return () => standInSockets.delete(`${host}:${port}`);
    },
    record,
  };
};

export type EgressGuard = ReturnType<typeof installEgressGuard>;

export const denyEgressHttpClient = (guard: Pick<EgressGuard, "record">) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      return HttpClient.mapRequestEffect(client, (request) => {
        const target = new URL(request.url);
        if (isLoopbackHost(target.hostname)) return Effect.succeed(request);
        guard.record(target.href, "http-client", new Error().stack);
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: new EgressDenied(target.href),
            }),
          }),
        );
      });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
