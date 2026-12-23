import { createPeer } from "./peer.ts";
import type { TurnEndpoint } from "./turn.ts";
type Command = {
  start?: TurnEndpoint | null;
  answer?: string;
  audio?: string;
  close?: boolean;
};
function runPeer() {
  const send = (message: object) => {
    if (process.connected) process.send?.(message);
  };
  let peer: Awaited<ReturnType<typeof createPeer>> | undefined;
  function stop() {
    peer?.close();
    process.exit(0);
  }
  async function receive(command: Command) {
    if (command.close) return stop();
    if (command.start !== undefined) {
      peer = await createPeer((event) => send({ event }), stop, command.start ?? undefined);
      peer.channel.onopen = () => send({ ready: true });
      send({ offer: peer.offer, ice: peer.ice });
    }
    if (!peer) return;
    if (command.answer) await peer.answer(command.answer);
    if (command.audio) peer.sound(command.audio);
  }
  process.on("disconnect", stop);
  process.on("message", (command: Command) => {
    void receive(command).catch(stop);
  });
}
runPeer();
