export const suiteDockerfiles = ["apps/hosted/self-host/Dockerfile"] as const;

export const suiteImages = [
  "busybox:latest@sha256:a46257e06c82ad85242d0d38077d0a52d9896389ca60a1a59d3463db586e5fa4",
  "node:24.22.1-bookworm-slim@sha256:be8204d4bd327363357f532187b752ff62759c31bedf98e9e18fc08c9cbd605c",
] as const;

export const pullCommand = "bun run images:pull";

export const imageWaitFileVariable = "GATE_IMAGE_WAIT_FILE";

export const dockerfileImages = (text: string): ReadonlyArray<string> => {
  const stages = new Set<string>();
  const images: Array<string> = [];
  for (const line of text.split("\n")) {
    const from = /^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/iu.exec(line.trim());
    if (from !== null) {
      if (
        !stages.has(from[1]!.toLowerCase()) &&
        from[1]!.toLowerCase() !== "scratch" &&
        !from[1]!.includes("$")
      )
        images.push(from[1]!);
      if (from[2] !== undefined) stages.add(from[2].toLowerCase());
      continue;
    }
    const copy = /^COPY\s.*?--from=(\S+)/iu.exec(line.trim());
    if (copy !== null && !stages.has(copy[1]!.toLowerCase()) && !/^\d+$/u.test(copy[1]!))
      images.push(copy[1]!);
  }
  return [...new Set(images)];
};
