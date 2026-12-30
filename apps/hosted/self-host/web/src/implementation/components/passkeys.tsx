import { useAtomValue } from "@effect/atom-react";
import { Passkeys } from "@executor-js/hosted-web/passkeys";
import { AsyncResult } from "effect/reactivity";
import { configurationAtom } from "../../contracts/auth.ts";

export function SelfHostPasskeys() {
  const configuration = useAtomValue(configurationAtom);
  if (!AsyncResult.isSuccess(configuration) || !configuration.value.passkeys) return null;
  return <Passkeys hint="A passkey signs you in without your password or an authenticator code." />;
}
