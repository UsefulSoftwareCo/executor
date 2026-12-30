import { createServer, type AddressInfo, type Socket } from "node:net";
import { Effect } from "effect";

const message = (type: string, body: Uint8Array = new Uint8Array()) => {
  const framed = Buffer.alloc(5 + body.length);
  framed.write(type, 0, "latin1");
  framed.writeInt32BE(4 + body.length, 1);
  framed.set(body, 5);
  return framed;
};
const ready = message("Z", Buffer.from("I"));
const refusal = message("E", Buffer.from("SERROR\0VERROR\0C42P01\0Mmissing\0\0", "latin1"));

interface Bound {
  readonly named: boolean;
  readonly bytes: number;
}

const startupParameters = (startup: Buffer) => {
  const words = startup.toString("utf8", 8, startup.readInt32BE(0) - 2).split("\0");
  return Object.fromEntries(
    Array.from({ length: words.length / 2 }, (_, pair) => [words[2 * pair], words[2 * pair + 1]]),
  );
};

export const recordingPostgres = () => {
  const startups: Array<Readonly<Record<string, string>>> = [];
  const bound: Array<Bound> = [];
  const types = new Set<string>();
  const serve = (socket: Socket) => {
    let pending: Buffer = Buffer.alloc(0);
    let started = false;
    let refusing = false;
    const answer = (type: string, body: Buffer) => {
      types.add(type);
      if (type === "S") {
        refusing = false;
        return ready;
      }
      if (refusing) return undefined;
      if (type === "P" && body.includes("no_such_table")) {
        refusing = true;
        return refusal;
      }
      if (type === "B") bound.push({ named: body[1] !== 0, bytes: body.length });
      const replies: Readonly<Record<string, Buffer>> = {
        P: message("1"),
        B: message("2"),
        C: message("3"),
        D: message("n"),
        E: message("C", Buffer.from("SELECT 0\0")),
      };
      return replies[type];
    };
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (!started && pending.length >= 4 && pending.length >= pending.readInt32BE(0)) {
        started = true;
        startups.push(startupParameters(pending));
        pending = pending.subarray(pending.readInt32BE(0));
        socket.write(Buffer.concat([message("R", Buffer.alloc(4)), ready]));
      }
      while (started && pending.length >= 5 && pending.length > pending.readInt32BE(1)) {
        const end = 1 + pending.readInt32BE(1);
        const reply = answer(pending.toString("latin1", 0, 1), pending.subarray(5, end));
        pending = pending.subarray(end);
        if (reply !== undefined) socket.write(reply);
      }
    });
  };
  return { startups, bound, types, serve };
};

export const listening = (serve: (socket: Socket) => void) =>
  Effect.acquireRelease(
    Effect.callback<ReturnType<typeof createServer>>((resume) => {
      const server = createServer(serve);
      server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
    }),
    (server) => Effect.sync(() => server.close()),
  ).pipe(Effect.map((server) => (server.address() as AddressInfo).port));
