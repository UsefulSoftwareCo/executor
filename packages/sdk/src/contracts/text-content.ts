export type TextFormat = "json" | "yaml" | "toml";

const mediaType = (contentType: string) => contentType.split(";")[0]!.trim().toLowerCase();

/** The structured format a content type names, from its registered type, its older `x-` spelling or its suffix. */
export const textFormat = (contentType: string): TextFormat | undefined => {
  const subtype = /^(?:text|application)\/(?:x-)?(json|yaml|toml)$/u.exec(mediaType(contentType));
  const suffix = /\+(json|yaml)$/u.exec(mediaType(contentType));
  return (subtype?.[1] ?? suffix?.[1]) as TextFormat | undefined;
};

/** Whether a file of this content type is read and shown as text rather than as bytes. */
export const isTextContent = (contentType: string): boolean => {
  const type = mediaType(contentType);
  return (
    type.startsWith("text/") ||
    type === "application/xml" ||
    type === "application/javascript" ||
    type.endsWith("+xml") ||
    textFormat(type) !== undefined
  );
};
