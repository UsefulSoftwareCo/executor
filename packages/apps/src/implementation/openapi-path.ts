/** Fixed query placeholders are filled before adding query parameters. Fragments are never sent. */
export function declaredPath(path: string) {
  const [declared = path] = path.split("#");
  const at = declared.indexOf("?");
  return at === -1
    ? { route: declared, query: "" }
    : { route: declared.slice(0, at), query: declared.slice(at + 1) };
}

/** A `{name}` placeholder, which the request builder fills with the path parameter `name`. */
export const placeholderPattern = /\{[^{}]+\}/g;

/** The names of a template's `{name}` placeholders, in order. */
export const placeholdersOf = (template: string): string[] =>
  [...template.matchAll(placeholderPattern)].map(([placeholder]) => placeholder.slice(1, -1));
