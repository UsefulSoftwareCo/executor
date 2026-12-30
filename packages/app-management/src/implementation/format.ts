export const ignoredSource = [".git", "node_modules", ".DS_Store"];

export const formatBytes = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${Number((bytes / (1024 * 1024)).toFixed(1))} MiB`
    : bytes >= 1024
      ? `${Number((bytes / 1024).toFixed(1))} KiB`
      : `${bytes} bytes`;

export const formatCount = (count: number) => count.toLocaleString("en-US");
