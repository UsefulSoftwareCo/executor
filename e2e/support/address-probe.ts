import { Effect } from "effect";
import { Resolver } from "node:dns/promises";
import { connect as tlsConnect } from "node:tls";

const resolver = new Resolver();
resolver.setServers(["1.1.1.1", "8.8.8.8"]);

export const dnsAnswers = (hostname: string) =>
  Effect.tryPromise(() => resolver.resolve4(hostname)).pipe(
    Effect.map((addresses) => addresses.length > 0),
    Effect.orElseSucceed(() => false),
  );

export const tlsAnswers = (hostname: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = tlsConnect({ host: hostname, port: 443, servername: hostname, timeout: 5_000 });
    socket.once("secureConnect", () => {
      socket.end();
      resume(Effect.succeed(socket.authorized));
    });
    socket.once("error", () => resume(Effect.succeed(false)));
    socket.once("timeout", () => {
      socket.destroy();
      resume(Effect.succeed(false));
    });
  });
