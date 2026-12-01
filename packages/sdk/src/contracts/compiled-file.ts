/**
 * The most bytes one of the app's own files the build compiles as JavaScript or TypeScript may
 * hold. Files of the npm packages it imports are not limited and compile however large they are.
 * esbuild compiles each file in a single synchronous stretch on the thread that serves the host's
 * requests; this bounds the work it does on any one of the app's files, not a whole build, which
 * with several large files, or a large package file, can still hold that thread for seconds. JSON files are outside this limit on purpose: the app's own server JSON imports
 * become modules of their own, and JSON in packages or the browser build goes through esbuild's
 * JSON loader. `ui/public/` files are never compiled. `sourceLimits` still bounds the whole source.
 */
export const compiledFileLimit = 2_000_000;

const utf8Bytes = (text: string, stop = Number.POSITIVE_INFINITY) => {
  let bytes = 0;
  for (let at = 0; at < text.length && bytes <= stop; at++) {
    const code = text.charCodeAt(at);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code < 0xdc00) {
      const next = text.charCodeAt(at + 1);
      if (next >= 0xdc00 && next < 0xe000) {
        bytes += 4;
        at++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
};

/** The UTF-8 size of a file's text, in bytes. */
export const compiledFileBytes = (text: string) => utf8Bytes(text);

/** Whether the build refuses this file of the app's own: not JSON, CSS or a package's file, and over the limit. */
export const compiledFileTooLarge = (path: string, text: string) =>
  !path.endsWith(".json") &&
  !path.endsWith(".css") &&
  !path.startsWith("node_modules/") &&
  (text.length > compiledFileLimit ||
    (text.length * 3 > compiledFileLimit &&
      utf8Bytes(text, compiledFileLimit) > compiledFileLimit));
