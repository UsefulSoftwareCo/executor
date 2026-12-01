const shortest = 6;

export const credentialPlaceholder = "[credential]";

export const withoutCredentials = (text: string, values: ReadonlyArray<string>) =>
  [...new Set(values.filter((value) => value.length >= shortest))]
    .sort((a, b) => b.length - a.length)
    .reduce((current, value) => current.split(value).join(credentialPlaceholder), text);
