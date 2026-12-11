import { PlatformStopped, platformStopOfTag, platformStops } from "./host-api.ts";
/**
 * How an app's response body crosses from the app host worker to the host
 * client so that an incomplete body stays incomplete.
 *
 * workerd ends a chunked response cleanly (`0\r\n\r\n`) even when the body
 * stream errors, so a body cut off by a redeploy would otherwise reach the
 * client looking complete. The host client asks for framing with
 * {@link BODY_FRAMES_HEADER}; the worker then sends each chunk as a frame and
 * ends with a frame saying whether the body is complete. The client errors
 * the stream on a "cut" frame, and on a body that ends without either.
 *
 * Frame: one type byte, a 4-byte big-endian length, then that many bytes.
 */
export const BODY_FRAMES_HEADER = "x-executor-body-frames";
/** The app's own `content-length`, carried while the framed body has another length. */
export const BODY_LENGTH_HEADER = "x-executor-body-length";

const DATA = 0;
const COMPLETE = 1;
const CUT = 2;
const HEAD = 5;

const frame = (type: number, bytes: Uint8Array) => {
  const out = new Uint8Array(HEAD + bytes.byteLength);
  out[0] = type;
  new DataView(out.buffer).setUint32(1, bytes.byteLength);
  out.set(bytes, HEAD);
  return out;
};

export const dataFrame = (bytes: Uint8Array) => frame(DATA, bytes);
export const completeFrame = () => frame(COMPLETE, new Uint8Array(0));
export const cutFrame = (message: string) => frame(CUT, new TextEncoder().encode(message));

export class BodyCut extends Error {
  override readonly name = "BodyCut";
}

/** Undoes the framing; the result errors with {@link BodyCut} when the body is incomplete. */
export const unframe = (framed: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> => {
  const reader = framed.getReader();
  let buffer = new Uint8Array(0);
  const take = (): { type: number; bytes: Uint8Array } | undefined => {
    if (buffer.byteLength < HEAD) return undefined;
    const length = new DataView(buffer.buffer, buffer.byteOffset).getUint32(1);
    if (buffer.byteLength < HEAD + length) return undefined;
    const taken = { type: buffer[0]!, bytes: buffer.slice(HEAD, HEAD + length) };
    buffer = buffer.subarray(HEAD + length);
    return taken;
  };
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      for (;;) {
        const next = take();
        if (next !== undefined) {
          if (next.type === DATA) {
            if (next.bytes.byteLength === 0) continue;
            return controller.enqueue(next.bytes);
          }
          if (next.type === COMPLETE) {
            const rest = buffer.byteLength > 0 ? { done: false } : await reader.read();
            if (!rest.done)
              return controller.error(new BodyCut("The app host sent bytes after the body ended."));
            return controller.close();
          }
          const text = new TextDecoder().decode(next.bytes);
          const [tag, message] = text.split("\u0000");
          const stop = message === undefined ? undefined : platformStopOfTag(tag ?? "", message);
          return controller.error(
            stop === undefined ? new BodyCut(text) : new PlatformStopped(stop),
          );
        }
        const chunk = await reader.read().catch((error: unknown) => {
          throw new PlatformStopped({
            ...platformStops.restarted(),
            message: `${platformStops.restarted().message} The connection to the app host broke while the app was answering: ${String(error)}`,
          });
        });
        if (chunk.done)
          return controller.error(
            new PlatformStopped({
              ...platformStops.restarted(),
              message: `${platformStops.restarted().message} The app host's answer ended before the app's response did.`,
            }),
          );
        const joined = new Uint8Array(buffer.byteLength + chunk.value.byteLength);
        joined.set(buffer);
        joined.set(chunk.value, buffer.byteLength);
        buffer = joined;
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
};
