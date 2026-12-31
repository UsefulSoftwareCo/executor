export const clientLeftStatus = 499;

const messageOf = (error: unknown) => (error instanceof Error ? error.message : "");

export const namesClientLeft = (error: unknown) =>
  /\bclient (?:has )?disconnected\b/.test(messageOf(error));

// external: workerd fails the read with "Network connection lost." when the client leaves before its body ends, and often does not abort the request. The body has no other source, so the lost connection is the client's. The same message from anywhere else is a failure of ours.
export const endedWithClient = (error: unknown) =>
  namesClientLeft(error) || messageOf(error).startsWith("Network connection lost");
