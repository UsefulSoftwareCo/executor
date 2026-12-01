import { networkInterfaces } from "node:os";

const privateRange = /^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/u;

export const privateAddress = () =>
  Object.values(networkInterfaces())
    .flat()
    .find(
      (entry) =>
        entry !== undefined &&
        entry.family === "IPv4" &&
        !entry.internal &&
        privateRange.test(entry.address),
    )?.address;
