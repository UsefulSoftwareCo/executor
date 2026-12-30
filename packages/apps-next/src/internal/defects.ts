/**
 * A request's first defect, for the host's records: Effect's McpServer (and the HTTP router)
 * report a die or an unexpected failure through `ErrorReporter` before answering the generic
 * "internal server error", and this reporter keeps the first one for the request it came from.
 * The runtime sends it to the host as one response header, which the host strips; the caller's
 * answer is unchanged.
 */
import { Context, ErrorReporter, type Fiber } from "effect";
import { CALL_HEADER } from "../contract.ts";
import { redact } from "./secrets.ts";

export const DEFECT_HEADER = "x-executor-app-defect";

export interface Defect {
  readonly name: string;
  readonly message: string;
  readonly place: string | null;
}

export interface DefectSlot {
  first: Defect | undefined;
  /** The first defect's message, when it is one of `apps`' own that a caller may read. */
  reason?: string;
  toolError?: boolean;
}

export const CurrentDefectSlot = Context.Reference<DefectSlot | undefined>("apps/DefectSlot", {
  defaultValue: () => undefined,
});

// external: a reporter gets a printable copy of the error, so the mark travels as an attribute.
const READABLE = "apps/callerMayRead";
const readableMark = Symbol(READABLE);

/**
 * Mark an error of `apps`' own whose message holds nothing private, so that an app that dies of
 * it can say why. Every other defect stays in the host's records.
 */
export const callerMayRead = <E extends Error>(error: E): E =>
  Object.defineProperty(error, ErrorReporter.attributes, { value: { [READABLE]: readableMark } });

const nameOf = (error: Error): string => {
  const tag = (error as { readonly _tag?: unknown })._tag;
  return typeof tag === "string" ? tag : error.name;
};

const placeOf = (error: Error): string | null => {
  for (const line of (error.stack ?? "").split("\n").slice(1)) {
    const found = /\(?([^\s()]+:\d+:\d+)\)?\s*$/u.exec(line.trim());
    if (found?.[1] !== undefined) return found[1];
  }
  return null;
};

export const reporter = ErrorReporter.make(({ attributes, error, fiber }) => {
  const slot = fiber.getRef(CurrentDefectSlot);
  if (slot === undefined || slot.first !== undefined) return;
  const place = placeOf(error);
  slot.first = {
    name: redact(nameOf(error)),
    message: redact(error.message).slice(0, 1_000),
    place: place === null ? null : redact(place),
  };
  if (attributes[READABLE] === readableMark) slot.reason = slot.first.message;
});

export const encode = (defect: Defect): string => {
  let binary = "";
  for (const byte of new TextEncoder().encode(JSON.stringify(defect)))
    binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
};

/** The response with the request's first defect as a header, or as it was when there was none. */
export const withDefect = (response: Response, slot: DefectSlot): Response => {
  if (slot.first === undefined) return response;
  const marked = new Response(response.body, response);
  marked.headers.set(DEFECT_HEADER, encode(slot.first));
  return marked;
};

export const FAILURE_HEADER = "x-executor-app-failure";

const objectOf = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const failureOf = (
  answer: string,
): { readonly tag: string; readonly message: string } | undefined => {
  const reply = JSON.parse(answer) as {
    readonly result?: {
      readonly isError?: unknown;
      readonly content?: ReadonlyArray<unknown>;
      readonly structuredContent?: unknown;
    };
  };
  const result = reply.result;
  if (result?.isError !== true) return undefined;
  const parts = (result.content ?? []).flatMap((part) => {
    const block = part as { readonly type?: unknown; readonly text?: unknown };
    return block?.type === "text" && typeof block.text === "string" ? [block.text] : [];
  });
  const text = parts.join("\n");
  const structured = objectOf(result.structuredContent) ?? objectOf(parsed(text));
  const tag =
    typeof structured?._tag === "string"
      ? structured._tag
      : structured === undefined
        ? "Error"
        : "Failure";
  const message = typeof structured?.message === "string" ? structured.message : text;
  return { tag: redact(tag).slice(0, 200), message: redact(message).slice(0, 1_000) };
};

export const FAILURE_READ_LIMIT = 1024 * 1024;

/**
 * The `_meta` key of a failed tool result that carries the reason for Executor, with the call's own
 * `invocation`. An answer an app passes on from another server can't hold that id.
 */
export const REASON_META = "io.executor/reason";

/**
 * A failed tool's answer with the reason beside its text, where Executor reads it. The text stays
 * Effect's own "internal server error", so any other client reads what it always did.
 */
export const withReason = async (
  request: Request,
  response: Response,
  until: number | undefined,
  slot: DefectSlot,
): Promise<Response> => {
  if (slot.reason === undefined || response.body === null) return response;
  const call = objectOf(parsed(request.headers.get(CALL_HEADER) ?? ""));
  if (typeof call?.invocation !== "string") return response;
  if (request.headers.get("mcp-method") !== "tools/call") return response;
  if (!(response.headers.get("content-type") ?? "").includes("application/json")) return response;
  const text = await readUpTo(
    response.clone().body ?? new ReadableStream(),
    FAILURE_READ_LIMIT,
    until,
  );
  const reply = objectOf(text === undefined ? undefined : parsed(text));
  const result = objectOf(reply?.result);
  if (result?.isError !== true) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  await response.body.cancel();
  return new Response(
    JSON.stringify({
      ...reply,
      result: {
        ...result,
        _meta: {
          ...objectOf(result._meta),
          [REASON_META]: { invocation: call.invocation, message: slot.reason },
        },
      },
    }),
    { status: response.status, statusText: response.statusText, headers },
  );
};

const encodeHeader = (value: unknown) => {
  let binary = "";
  for (const byte of new TextEncoder().encode(JSON.stringify(value)))
    binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
};

const readUpTo = async (
  body: ReadableStream<Uint8Array>,
  limit: number,
  until: number | undefined,
): Promise<string | undefined> => {
  const reader = body.getReader();
  const chunks: Array<Uint8Array> = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    if (until !== undefined)
      timer = setTimeout(() => resolve("late"), Math.max(0, until - Date.now()));
  });
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), late]);
      if (next === "late") return undefined;
      if (next.done) break;
      size += next.value.byteLength;
      if (size > limit) return undefined;
      chunks.push(next.value);
    }
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => undefined);
  }
  const whole = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.byteLength;
  }
  return new TextDecoder().decode(whole);
};

const marked = (response: Response, value: unknown) => {
  const copy = new Response(response.body, response);
  copy.headers.set(FAILURE_HEADER, encodeHeader(value));
  return copy;
};

export const markToolError = (fiber: Fiber.Fiber<unknown, unknown> | undefined) => {
  const slot = fiber?.getRef(CurrentDefectSlot);
  if (slot !== undefined) slot.toolError = true;
};

export const withRedactedFailure = async (
  request: Request,
  response: Response,
  until: number | undefined,
  slot: DefectSlot,
): Promise<Response> => {
  if (slot.toolError !== true) return response;
  if (request.headers.get("mcp-method") !== "tools/call") return response;
  const type = response.headers.get("content-type") ?? "";
  if (response.body === null || !type.includes("application/json"))
    return marked(response, { unchecked: true });
  const length = Number(response.headers.get("content-length") ?? Number.NaN);
  if (Number.isFinite(length) && length > FAILURE_READ_LIMIT)
    return marked(response, { unchecked: true });
  const text = await readUpTo(
    response.clone().body ?? new ReadableStream(),
    FAILURE_READ_LIMIT,
    until,
  );
  const failure = (() => {
    if (text === undefined) return undefined;
    try {
      return failureOf(text);
    } catch {
      return undefined;
    }
  })();
  return marked(response, failure ?? { unchecked: true });
};
