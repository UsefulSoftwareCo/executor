import { Cause, Logger, Tracer } from "effect";
import { requireSession } from "./session.ts";

const analyticsOrigin = "https://analytics.invalid";
const cloudOrigin = "https://api.executor.sh";

export const analyticsConfiguration = {
  DO_NOT_TRACK: "0",
  EXECUTOR_DISABLE_ANALYTICS: "0",
  EXECUTOR_POSTHOG_PUBLIC_KEY: "phc_lab",
  EXECUTOR_POSTHOG_HOST: analyticsOrigin,
} as const;

const base64Of = (text: string) =>
  [0, 1, 2].flatMap((offset) => {
    const bytes = Buffer.from(`${" ".repeat(offset)}${text}`);
    const encoded = bytes.toString("base64").replace(/=+$/u, "");
    const own = encoded.slice(
      offset === 0 ? 0 : offset + 1,
      bytes.length % 3 === 0 ? undefined : -1,
    );
    return [own, own.replaceAll("+", "-").replaceAll("/", "_")];
  });

export const textsHolding = (needles: ReadonlyArray<string>) => {
  const forms = needles.flatMap((needle) => [
    needle,
    encodeURIComponent(needle),
    ...base64Of(needle),
  ]);
  return (texts: ReadonlyArray<string>) =>
    texts.filter((text) => forms.some((form) => text.includes(form)));
};

const consoleMethods = ["debug", "error", "info", "log", "warn"] as const;

const shown = (value: unknown) =>
  JSON.stringify(value, (_key, part: unknown) =>
    typeof part === "bigint"
      ? String(part)
      : part instanceof Map
        ? Object.fromEntries(part)
        : part instanceof Error
          ? { ...part, name: part.name, message: part.message, stack: part.stack }
          : part,
  );

const describeSpan = (span: Tracer.NativeSpan) =>
  shown({
    name: span.name,
    attributes: span.attributes,
    events: span.events,
    links: span.links.map(({ attributes }) => attributes),
    failure:
      span.status._tag === "Ended" && span.status.exit._tag === "Failure"
        ? [Cause.pretty(span.status.exit.cause), shown(span.status.exit.cause)]
        : undefined,
  });

export const makeRecording = () => {
  const spans: Array<Tracer.NativeSpan> = [];
  const logs: Array<string> = [];
  const sent: Array<string> = [];
  const tracer = Tracer.make({
    span: (options) => {
      const span = new Tracer.NativeSpan(options);
      spans.push(span);
      return span;
    },
  });
  const logger = Logger.make((entry) => {
    logs.push(Logger.formatJson.log(entry));
  });
  const { egress } = requireSession();
  const recorded = (status: number) => async (request: Request) => {
    sent.push(
      `${request.method} ${request.url} ${shown([...request.headers])} ${await request.text()}`,
    );
    return new Response("{}", { status, headers: { "content-type": "application/json" } });
  };
  const record = () => {
    const printed = consoleMethods.map((method) => {
      const original = console[method];
      console[method] = (...parts: Array<unknown>) => {
        logs.push(parts.map((part) => (typeof part === "string" ? part : shown(part))).join(" "));
        original(...parts);
      };
      return () => {
        console[method] = original;
      };
    });
    const written = [process.stdout, process.stderr].map((stream) => {
      const original = stream.write;
      stream.write = ((chunk: string | Uint8Array, ...rest: Array<unknown>) => {
        logs.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
        return Reflect.apply(original, stream, [chunk, ...rest]);
      }) as typeof stream.write;
      return () => {
        stream.write = original;
      };
    });
    const ended = [
      egress.standIn(analyticsOrigin, recorded(200)),
      egress.standIn(cloudOrigin, recorded(503)),
      ...printed,
      ...written,
    ];
    return () => ended.forEach((end) => end());
  };
  return {
    tracer,
    logger,
    record,
    traces: () => spans.map(describeSpan),
    logs: () => [...logs],
    sent: () => [...sent, ...egress.violations().map(({ target }) => target)],
  };
};
export type Recording = ReturnType<typeof makeRecording>;
