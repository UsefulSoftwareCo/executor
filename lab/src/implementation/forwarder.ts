import net from "node:net";
import { Effect, Schema } from "effect";

export class ForwarderFailed extends Schema.TaggedError<ForwarderFailed>()("ForwarderFailed", {
  detail: Schema.String,
}) {
  override get message() {
    return `The loopback forwarder could not listen: ${this.detail}`;
  }
}

export type ForwardTarget =
  | { readonly host: string; readonly port: number }
  | { readonly path: string };

export type HostTarget = Extract<ForwardTarget, { readonly host: string }>;

export interface Forwarder {
  readonly port: number;
  readonly target: (target: ForwardTarget) => Effect.Effect<void>;
}

const loopbackPeer = (address: string | undefined) =>
  address !== undefined &&
  (address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127."));

export const forwarder = (options: {
  readonly listen: "loopback-v4" | "loopback-both";
  readonly target?: ForwardTarget;
  readonly admit?: (target: HostTarget) => () => void;
}) =>
  Effect.gen(function* () {
    let target = options.target;
    let admitted: (() => void) | undefined;
    const sockets = new Set<net.Socket>();
    const server = net.createServer((inbound) => {
      sockets.add(inbound);
      inbound.once("close", () => sockets.delete(inbound));
      if (!loopbackPeer(inbound.remoteAddress) || target === undefined) {
        inbound.destroy();
        return;
      }
      const outbound = net.connect(target);
      sockets.add(outbound);
      outbound.once("close", () => sockets.delete(outbound));
      inbound.pipe(outbound);
      outbound.pipe(inbound);
      inbound.once("error", () => outbound.destroy());
      outbound.once("error", () => inbound.destroy());
      inbound.once("close", () => outbound.destroy());
      outbound.once("close", () => inbound.destroy());
    });
    const port = yield* Effect.acquireRelease(
      Effect.callback<number, ForwarderFailed>((resume) => {
        server.once("error", (error) =>
          resume(Effect.fail(new ForwarderFailed({ detail: error.message }))),
        );
        server.listen(
          options.listen === "loopback-both"
            ? { ipv6Only: false, port: 0, exclusive: true }
            : { host: "127.0.0.1", port: 0, exclusive: true },
          () => {
            const address = server.address();
            if (address === null || typeof address === "string")
              resume(Effect.fail(new ForwarderFailed({ detail: "no TCP address" })));
            else resume(Effect.succeed(address.port));
          },
        );
      }),
      () =>
        Effect.callback<void>((resume) => {
          for (const socket of sockets) socket.destroy();
          server.close(() => {
            admitted?.();
            admitted = undefined;
            resume(Effect.void);
          });
        }),
    );
    return {
      port,
      target: (next) =>
        Effect.sync(() => {
          const previous = admitted;
          admitted =
            options.admit !== undefined && "host" in next ? options.admit(next) : undefined;
          previous?.();
          target = next;
        }),
    } satisfies Forwarder;
  });
