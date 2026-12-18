import { isTextContent } from "@executor-js/sdk/text-content";

export type PreviewKind =
  | "pdf"
  | "markdown"
  | "html"
  | "video"
  | "audio"
  | "image"
  | "text"
  | "csv"
  | "tsv"
  | "xlsx";

export const previewKind = (contentType: string): PreviewKind | undefined => {
  const type = contentType.split(";")[0]?.trim().toLowerCase();
  if (type === "application/pdf" || type === "application/x-pdf") return "pdf";
  if (type === "text/markdown" || type === "text/x-markdown") return "markdown";
  if (type === "text/html" || type === "application/xhtml+xml") return "html";
  if (type === "text/csv" || type === "application/csv" || type === "text/x-csv") return "csv";
  if (type === "text/tab-separated-values" || type === "text/tsv") return "tsv";
  if (type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return "xlsx";
  if (type?.startsWith("image/")) return "image";
  if (isTextContent(contentType)) return "text";
  if (type === "video/mp4" || type === "video/webm" || type === "video/quicktime") return "video";
  if (type === "video/ogg") return "video";
  if (
    type === "audio/mpeg" ||
    type === "audio/mp4" ||
    type === "audio/aac" ||
    type === "audio/wav" ||
    type === "audio/x-wav" ||
    type === "audio/webm" ||
    type === "audio/ogg"
  )
    return "audio";
  return undefined;
};
