export interface NoteCorrection {
  readonly pullRequest: number;
  readonly from: string;
  readonly to: string;
}

export const noteCorrections: ReadonlyArray<NoteCorrection> = [
  {
    pullRequest: 6597,
    from: "An app that names its own sign-in address now uses an OAuth client saved for that address, and asks for one when there is none.",
    to: "When an app names a sign-in address that its service does not publish, Executor no longer uses an OAuth client saved for that service. You may need to enter the client once more when you connect a new account. Existing accounts keep working.",
  },
];

export const correctedNote = (
  title: string,
  text: string,
  corrections: ReadonlyArray<NoteCorrection> = noteCorrections,
): string => {
  const number = /\(#(\d+)\)$/u.exec(title.trim())?.[1];
  if (number === undefined) return text;
  return (
    corrections.find((entry) => entry.pullRequest === Number(number) && entry.from === text)?.to ??
    text
  );
};
