import { loadedCodeLimitBytes } from "../src/contracts/limits.ts";
import { codeBytes, codeTooLarge } from "../src/worker/code-size.ts";

const atLimit = { "index.js": "x".repeat(loadedCodeLimitBytes - 10), "data.json": { json: 1 } };
console.log(
  JSON.stringify({
    limit: loadedCodeLimitBytes,
    small: codeTooLarge({ "index.js": "export default {}" }) ?? null,
    multibyte: codeBytes({ "a.js": "é" }),
    jsonModule: codeBytes({ "a.json": { json: 1 } }),
    atLimitBytes: codeBytes(atLimit),
    atLimit: codeTooLarge(atLimit) ?? null,
    overLimit: codeTooLarge({ ...atLimit, "extra.js": "y" }) ?? null,
  }),
);
