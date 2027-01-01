import { subscribe, unsubscribe } from "node:diagnostics_channel";
import type { Socket } from "node:net";
import { Effect } from "effect";

const turnsOfThisProcess = 20;

// external: the product and the test's database are in this process, but what one end of a connection
// does reaches the other through the kernel, which takes longer on a busy machine.
export const settledSockets = (
  served: { readonly size: number },
  isServed: (port: number) => boolean,
) =>
  Effect.gen(function* () {
    const clients = new Set<Socket>();
    const waiting = new Set<() => void>();
    const changed = () => {
      for (const resume of waiting) resume();
      waiting.clear();
    };
    const created = (message: unknown) => {
      const { socket } = message as { readonly socket: Socket };
      socket.once("connectionAttempt", (_ip: string, port: number) => {
        if (!isServed(port)) return;
        clients.add(socket);
        socket.once("connect", changed);
        socket.once("close", () => {
          clients.delete(socket);
          changed();
        });
      });
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => subscribe("net.client.socket", created)),
      () => Effect.sync(() => unsubscribe("net.client.socket", created)),
    );
    const bothEndsAgree = () =>
      clients.size === served.size && [...clients].every(({ readyState }) => readyState === "open");
    return {
      changed,
      settle: Effect.promise(async () => {
        do {
          if (!bothEndsAgree()) await new Promise<void>((resume) => waiting.add(resume));
          for (let turn = 0; turn < turnsOfThisProcess; turn += 1)
            await new Promise<void>((resolve) => setImmediate(resolve));
        } while (!bothEndsAgree());
      }),
    };
  });
