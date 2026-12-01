const files: Record<string, string> = {};

/** This version's text files that `apps/source` serves, by path from the app's root. The host's build replaces this module with the deployed version's files. */
export const sourceFiles: Readonly<Record<string, string>> = files;

/** Replace the files `apps/source` serves; `apps/testing` sets the app's own. */
export const setSourceFiles = (next: Readonly<Record<string, string>>) => {
  for (const path of Object.keys(files)) delete files[path];
  Object.assign(files, next);
};
