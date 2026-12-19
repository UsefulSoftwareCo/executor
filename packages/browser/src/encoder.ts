import { createPeer } from "./peer.ts";
import type { TurnEndpoint } from "./turn.ts";
type Command = {
  start?: TurnEndpoint | null;
  direct?: boolean;
  answer?: string;
  image?: string;
  audio?: string;
  close?: boolean;
};
function runEncoder() {
  const send = (message: object) => {
    if (process.connected) process.send?.(message);
  };
  let peer: Awaited<ReturnType<typeof createPeer>> | undefined;
  let ready = false;
  function stop() {
    peer?.close();
    process.exit(0);
  }
  async function receive(command: Command) {
    if (command.close) return stop();
    if (command.start !== undefined) {
      peer = await createPeer(
        (event) => send({ event }),
        stop,
        command.start ?? undefined,
        command.direct,
      );
      if (command.direct) peer.channel.onopen = () => send({ ready: true });
      send({ offer: peer.offer, ice: peer.ice });
    }
    if (!peer) return;
    if (command.answer) await peer.answer(command.answer);
    if (command.image) {
      if (peer.frame(command.image) && !ready) {
        ready = true;
        send({ ready: true });
      }
    }
    if (command.audio) peer.sound(command.audio);
  }
  process.on("disconnect", stop);
  process.on("message", (command: Command) => {
    void receive(command).catch(stop);
  });
}
runEncoder();
