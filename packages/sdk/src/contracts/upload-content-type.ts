import { publicFileContentType } from "./public-files.ts";

// external: browsers download `application/yaml` instead of showing it, so the public-file map apps are served from leaves these out.
const uploadOnly: Readonly<Record<string, string>> = {
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
};

/** The content type an uploaded file is stored with when its sender names none, from its extension. */
export const uploadedFileContentType = (path: string) => {
  const name = path.slice(Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
  const dot = name.lastIndexOf(".");
  const extension = name.slice(dot + 1).toLowerCase();
  return publicFileContentType(
    name,
    dot > 0 && Object.hasOwn(uploadOnly, extension) ? uploadOnly[extension] : undefined,
  );
};
