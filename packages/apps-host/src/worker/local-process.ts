import type { Fetcher, ReadableStream as WorkerStream } from "@cloudflare/workers-types";
import type { HostProcess } from "../../../apps-next/src/contract.ts";

export const hostProcess = (
  binding: Fetcher,
  wait: (task: Promise<unknown>) => void,
  app: string,
): HostProcess => ({
  async spawn({ stdin, command, args, cwd, env, extendEnv }) {
    const started = await binding.fetch("http://process.internal/spawn", {
      method: "POST",
      body: JSON.stringify({ app, command, args, cwd, env, extendEnv }),
    });
    if (!started.ok) {
      const code = await started.text();
      const reason =
        code === "ENOENT" ? "NotFound" : code === "EACCES" ? "PermissionDenied" : "Unavailable";
      return { ok: false, error: { reason, message: `Cannot start process (${reason}).` } };
    }
    const url = "http://process.internal/" + started.headers.get("x-process");
    const exited = started.text().then(Number);
    const output = (name: string) => {
      const reader = binding.fetch(url + "/" + name).then((result) => {
        if (!result.ok || !result.body) throw new Error(`Cannot read process ${name}`);
        return result.body.getReader();
      });
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await (await reader).read();
          if (next.done) controller.close();
          else controller.enqueue(next.value);
        },
        async cancel() {
          await (await reader).cancel();
        },
      });
    };
    wait(
      binding.fetch(url + "/stdin", {
        method: "POST",
        body: (stdin ?? null) as WorkerStream<Uint8Array> | null,
      }),
    );
    return {
      ok: true,
      value: {
        pid: Number(started.headers.get("x-pid")),
        stdout: output("stdout"),
        stderr: output("stderr"),
        exitCode: () => exited,
        async kill(signal = "SIGTERM") {
          const result = await binding.fetch(url + "/kill", {
            method: "POST",
            headers: { "x-signal": signal },
          });
          if (!result.ok && result.status !== 404) throw new Error("Cannot signal process");
        },
      },
    };
  },
});
