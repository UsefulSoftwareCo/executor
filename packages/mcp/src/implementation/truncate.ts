const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

export const truncateWholeCharacters = (text: string, characters: number) => {
  if (text.length <= characters) return text;
  const end = characters - 1;
  return `${text.slice(0, isHighSurrogate(text.charCodeAt(end - 1)) ? end - 1 : end)}…`;
};
