const gitUser = "x-access-token:";

export const hiding = (signIns: ReadonlyArray<string | undefined>) => {
  const forms = [
    ...new Set(
      signIns
        .filter((signIn): signIn is string => signIn !== undefined && signIn.length >= 6)
        .flatMap((signIn) => [
          signIn,
          encodeURIComponent(signIn),
          Buffer.from(signIn).toString("base64"),
          Buffer.from(`${gitUser}${signIn}`).toString("base64"),
        ]),
    ),
  ].toSorted((left, right) => right.length - left.length);
  return (text: string) => forms.reduce((shown, form) => shown.replaceAll(form, "***"), text);
};

const signInNames = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "RELEASE_NOTES_GITHUB_TOKEN",
  "NODE_AUTH_TOKEN",
  "NPM_TOKEN",
  "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
];

const inAddress = /(:\/\/[^\s/:@]*:)[^\s/@]+@/gu;

export const hideSignIns = (text: string, others: ReadonlyArray<string | undefined> = []) =>
  hiding([...signInNames.map((name) => process.env[name]), ...others])(text).replaceAll(
    inAddress,
    "$1***@",
  );
