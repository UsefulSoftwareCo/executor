import type { ChildProcess } from "node:child_process";
import { subscribe } from "node:diagnostics_channel";
import { writeSync } from "node:fs";

// external: workerd exits by itself on an incomplete configuration. Its first control
// message proves it finished reading stdin and bound a socket, before Local is ready.
subscribe("child_process", (message) => {
  const child = (message as { readonly process: ChildProcess }).process;
  child.once("spawn", () => {
    if (!child.spawnargs.includes("--control-fd=3")) return;
    child.stdio[3]?.once("data", () => {
      writeSync(1, "workerd listening\n");
      process.kill(process.pid, "SIGSTOP");
    });
  });
});
