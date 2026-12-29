export const exactCookie = (header: string | undefined, name: string): string | undefined => {
  const values = (header ?? "").split(";").flatMap((pair) => {
    const cookie = pair.replace(/^[ \t]+|[ \t]+$/gu, "");
    return cookie.startsWith(`${name}=`) ? [cookie.slice(name.length + 1)] : [];
  });
  return values.length === 1 ? values[0] : undefined;
};
