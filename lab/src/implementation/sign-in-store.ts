export const runSignInStoreVariable = "JOURNEY_SIGN_IN_STORE";

const keyctl: Readonly<Record<string, number>> = { x64: 250, arm64: 219 };
const joinSessionKeyring = 1;

export interface SignInStoreHost {
  readonly platform: string;
  readonly arch: string;
  readonly perl: boolean;
}

export type SignInStore =
  | { readonly kind: "os" }
  | {
      readonly kind: "run-keyring";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
    }
  | { readonly kind: "refused"; readonly missing: string };

const joined = (syscall: number) =>
  [
    `my $serial = syscall(${syscall}, ${joinSessionKeyring}, 0);`,
    `die "a session keyring of the run's own could not be made: $!\\n" if $serial < 0;`,
    `exec { $ARGV[0] } @ARGV or die "could not start $ARGV[0]: $!\\n";`,
  ].join(" ");

export const signInStore = (
  host: SignInStoreHost,
  command: string,
  args: ReadonlyArray<string>,
): SignInStore => {
  if (host.platform !== "linux") return { kind: "os" };
  const syscall = keyctl[host.arch];
  if (syscall === undefined)
    return {
      kind: "refused",
      missing: `the keyctl system call number for ${host.arch}; only ${Object.keys(keyctl).join(" and ")} are known`,
    };
  if (!host.perl)
    return {
      kind: "refused",
      missing: "perl, which makes the run its own session keyring before any journey starts",
    };
  return { kind: "run-keyring", command: "perl", args: ["-e", joined(syscall), command, ...args] };
};

export const storeProbe = `import { Entry } from "@napi-rs/keyring";
const entry = new Entry("Executor journeys", "sign-in store check");
entry.setPassword("checked");
if (entry.getPassword() !== "checked") throw new Error("the store returned a different value");
entry.deletePassword();`;
