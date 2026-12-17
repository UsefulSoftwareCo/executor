import { Option, Schema } from "effect";
import type { ApiShaping } from "../contracts/journey.ts";
import { apiRedactedFields, type HttpExchange, redactFields } from "./http-recorder.ts";
import type { Normaliser } from "./normalise.ts";

export interface ApiSecret {
  readonly value: string;
  readonly label: string;
}

export interface ApiExchange {
  readonly method: string;
  readonly path: string;
  readonly credential: { readonly label: string; readonly scheme: "bearer" | "cookie" } | undefined;
  readonly headers: Readonly<Record<string, string>>;
  readonly requestText: string | undefined;
  readonly status: number;
  readonly responseText: string;
}

const parseJson = (text: string): Option.Option<unknown> =>
  text.length === 0
    ? Option.none()
    : Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))(text);

export const hideSecrets = (text: string, secrets: ReadonlyArray<ApiSecret>) =>
  secrets
    .filter((secret) => secret.value.length > 0)
    .toSorted((left, right) => right.value.length - left.value.length)
    .reduce((shown, secret) => shown.replaceAll(secret.value, `<${secret.label}>`), text);

const replaceFields = (value: unknown, fields: ReadonlyArray<string>, shown: string): unknown => {
  if (fields.length === 0) return value;
  if (Array.isArray(value)) return value.map((item) => replaceFields(item, fields, shown));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        fields.includes(key) ? shown : replaceFields(inner, fields, shown),
      ]),
    );
  return value;
};

const sortKey = (item: unknown, key: string) =>
  typeof item === "object" && item !== null && key in item ? String(Reflect.get(item, key)) : "";

const sorted = (items: ReadonlyArray<unknown>, key: string) =>
  items.toSorted((left, right) => (sortKey(left, key) < sortKey(right, key) ? -1 : 1));

const reorder = (value: unknown, unordered: ApiShaping["unorderedBy"]): unknown => {
  if (unordered === undefined) return value;
  if (unordered.at === undefined)
    return Array.isArray(value) ? sorted(value, unordered.key) : value;
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const inner: unknown = Reflect.get(value, unordered.at);
  return Array.isArray(inner) ? { ...value, [unordered.at]: sorted(inner, unordered.key) } : value;
};

const itemsAt = (value: unknown, at: string | undefined): unknown =>
  at === undefined
    ? value
    : value !== null && typeof value === "object" && !Array.isArray(value)
      ? Reflect.get(value, at)
      : undefined;

const withItemsAt = (value: unknown, at: string | undefined, items: ReadonlyArray<unknown>) =>
  at === undefined ? items : Object.assign({}, value, { [at]: items });

export const leftOutLine = (label: string) => `<left out: ${label}>`;

const leaveOut = (value: unknown, leftOut: ApiShaping["leftOut"]) =>
  (leftOut ?? []).reduce((shown, entry) => {
    const items = itemsAt(shown, entry.at);
    return Array.isArray(items)
      ? withItemsAt(
          shown,
          entry.at,
          items.filter((item) => !entry.matches(item, value)),
        )
      : shown;
  }, value);

const markLeftOut = (value: unknown, leftOut: ApiShaping["leftOut"]) =>
  (leftOut ?? []).reduce((shown, entry) => {
    const items = itemsAt(shown, entry.at);
    return Array.isArray(items)
      ? withItemsAt(shown, entry.at, [leftOutLine(entry.label), ...items])
      : shown;
  }, value);

const opaque = (value: unknown, fields: ReadonlyArray<string>, normaliser: Normaliser): unknown => {
  if (fields.length === 0) return value;
  if (Array.isArray(value)) return value.map((item) => opaque(item, fields, normaliser));
  if (value !== null && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        fields.includes(key) && typeof inner === "string"
          ? normaliser.id(inner)
          : opaque(inner, fields, normaliser),
      ]),
    );
  return value;
};

export const shapeJson = (value: unknown, shaping: ApiShaping, normaliser: Normaliser) =>
  redactFields(
    replaceFields(
      replaceFields(
        opaque(
          markLeftOut(
            reorder(leaveOut(value, shaping.leftOut), shaping.unorderedBy),
            shaping.leftOut,
          ),
          (shaping.opaqueIds ?? []).map((entry) => entry.field),
          normaliser,
        ),
        (shaping.unsettled ?? []).map((entry) => entry.field),
        "<unsettled>",
      ),
      (shaping.redacted ?? []).map((entry) => entry.field),
      "<redacted>",
    ),
    apiRedactedFields,
  );

const indented = (text: string) =>
  text
    .replace(/\n$/u, "")
    .split("\n")
    .map((line) => `  ${line}`);

const shownBody = (
  text: string,
  shaping: ApiShaping,
  normaliser: Normaliser,
  secrets: ReadonlyArray<ApiSecret>,
) => {
  const visible = hideSecrets(text, secrets);
  const json = parseJson(visible);
  if (Option.isNone(json)) return visible.length === 0 ? [] : indented(normaliser.text(visible));
  return indented(
    JSON.stringify(normaliser.value(shapeJson(json.value, shaping, normaliser)), null, 2),
  );
};

export const shapingNotes = (shaping: ApiShaping) => [
  ...(shaping.leftOut ?? []).map(
    (entry) =>
      `(${leftOutLine(entry.label)} stands in for it whether or not it is there yet: ${entry.because})`,
  ),
  ...(shaping.unorderedBy === undefined
    ? []
    : [
        `(${shaping.unorderedBy.at ?? "the list"} is in the product's own order; shown sorted by ${shaping.unorderedBy.key})`,
      ]),
  ...(shaping.unsettled ?? []).map(
    (entry) => `(${entry.field} is shown as <unsettled>: ${entry.because})`,
  ),
  ...(shaping.redacted ?? []).map(
    (entry) => `(${entry.field} is shown as <redacted>: ${entry.because})`,
  ),
  ...(shaping.opaqueIds ?? []).map(
    (entry) => `(${entry.field} is shown as an <id:N>: ${entry.because})`,
  ),
];

const requestShaping = (shaping: ApiShaping): ApiShaping => ({
  ...(shaping.unsettled === undefined ? {} : { unsettled: shaping.unsettled }),
  ...(shaping.redacted === undefined ? {} : { redacted: shaping.redacted }),
  ...(shaping.opaqueIds === undefined ? {} : { opaqueIds: shaping.opaqueIds }),
});

export const exchangeLines = (
  exchange: ApiExchange,
  shaping: ApiShaping,
  normaliser: Normaliser,
  secrets: ReadonlyArray<ApiSecret>,
) => [
  `→ ${exchange.method} ${normaliser.text(hideSecrets(exchange.path, secrets))}`,
  ...(exchange.credential === undefined
    ? ["  (no authorization header)"]
    : exchange.credential.scheme === "cookie"
      ? ["  (no authorization header)", `  cookie: <${exchange.credential.label}>`]
      : [`  authorization: Bearer <${exchange.credential.label}>`]),
  ...Object.entries(exchange.headers).map(
    ([name, value]) => `  ${name}: ${normaliser.text(hideSecrets(value, secrets))}`,
  ),
  ...(exchange.requestText === undefined
    ? []
    : shownBody(exchange.requestText, requestShaping(shaping), normaliser, secrets)),
  `← ${exchange.status}`,
  ...shapingNotes(shaping),
  ...shownBody(exchange.responseText, shaping, normaliser, secrets),
  "",
];

export const recordedExchange = (
  exchange: ApiExchange,
  shaping: ApiShaping,
  normaliser: Normaliser,
  secrets: ReadonlyArray<ApiSecret>,
): HttpExchange => {
  const body = (text: string | undefined, shape: ApiShaping) => {
    if (text === undefined) return undefined;
    const visible = hideSecrets(text, secrets);
    const json = parseJson(visible);
    return Option.isNone(json)
      ? normaliser.text(visible)
      : normaliser.value(shapeJson(json.value, shape, normaliser));
  };
  const requestBody = body(exchange.requestText, requestShaping(shaping));
  const response = body(exchange.responseText, shaping);
  return {
    from: "api",
    method: exchange.method,
    path: normaliser.text(hideSecrets(exchange.path, secrets)),
    status: exchange.status,
    ...(requestBody === undefined ? {} : { requestBody }),
    ...(response === undefined || response === "" ? {} : { response }),
  };
};
