const monoLogos = new Set(["chatgpt", "codex", "cursor", "github", "x"]);

export const logoClass = (name: string): string | undefined =>
  monoLogos.has(name) ? "logo-mono" : undefined;
