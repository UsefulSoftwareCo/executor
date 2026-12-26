import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import { AccountSettingPending, accountSettingClass } from "@executor-js/hosted-web/account";
import { AuthFailed } from "@executor-js/hosted-web/contracts/auth";
import { Button } from "@executor-js/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@executor-js/ui/components/card";
import { Input } from "@executor-js/ui/components/input";
import { Label } from "@executor-js/ui/components/label";
import { useSettled } from "@executor-js/ui/hooks/settle";
import { Cause, Exit } from "effect";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { encode } from "uqr";
import {
  confirmTwoFactorAtom,
  disableTwoFactorAtom,
  renewBackupCodesAtom,
  startTwoFactorAtom,
  twoFactorAtom,
  type TwoFactorSetup,
} from "../../contracts/two-factor.ts";

const title = "Authenticator app";
const description = "Ask for a code from your phone after your password when you sign in.";
const inputClass =
  "w-[min(100%,_520px)] h-9 rounded-[6px] bg-transparent shadow-none max-[640px]:h-10 max-[640px]:text-[16px]";
const actionClass =
  "flex items-center gap-2.5 text-[12px] [&_>_button]:h-7.5 [&_>_button]:py-0 [&_>_button]:px-[12px] [&_>_button]:text-[12px] [&_>_button]:bg-transparent [&_>_button]:shadow-none max-[640px]:[&_>_button]:min-h-10";

const failureMessage = (cause: Cause.Cause<AuthFailed>) => {
  const failure = Cause.squash(cause);
  return failure instanceof AuthFailed ? failure.message : "Something went wrong. Try again.";
};

export function TwoFactorPending() {
  return <AccountSettingPending title={title} description={description} action="Set up" />;
}

function Setting({
  error,
  hint,
  actions,
  children,
}: {
  readonly error: string | undefined;
  readonly hint?: string;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <>
      <CardContent className="flex flex-col gap-3 text-[13px]">
        {children}
        {error !== undefined && (
          <p role="alert" className="auth-error text-destructive text-[13px]">
            {error}
          </p>
        )}
      </CardContent>
      <CardFooter>
        <p>{hint}</p>
        <div className={actionClass}>{actions}</div>
      </CardFooter>
    </>
  );
}

function PasswordField({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="two-factor-password" className="text-[12px]">
        Your password
      </Label>
      <Input
        id="two-factor-password"
        type="password"
        className={inputClass}
        value={value}
        autoComplete="current-password"
        maxLength={128}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function TwoFactor() {
  const state = useAtomValue(twoFactorAtom);
  const retry = useAtomRefresh(twoFactorAtom);
  const [backupCodes, setBackupCodes] = useState<ReadonlyArray<string>>();
  if (AsyncResult.isInitial(state)) return <TwoFactorPending />;
  if (AsyncResult.isSuccess(state) && !state.value.password) return null;
  return (
    <Card className={accountSettingClass}>
      <CardHeader>
        <CardTitle>
          <h2>{title}</h2>
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      {AsyncResult.isFailure(state) ? (
        <CardContent className="flex items-center justify-between gap-2 text-[13px] text-destructive">
          <span role="alert">Could not load your sign-in methods.</span>
          <Button variant="ghost" size="sm" onClick={retry}>
            Retry
          </Button>
        </CardContent>
      ) : backupCodes !== undefined ? (
        <BackupCodes codes={backupCodes} onDone={() => setBackupCodes(undefined)} />
      ) : state.value.enabled ? (
        <TurnedOn onCodes={setBackupCodes} />
      ) : (
        <TurnedOff onCodes={setBackupCodes} />
      )}
    </Card>
  );
}

function TurnedOff({ onCodes }: { readonly onCodes: (codes: ReadonlyArray<string>) => void }) {
  const start = useSettled(useAtomSet(startTwoFactorAtom, { mode: "promiseExit" }));
  const starting = useAtomValue(startTwoFactorAtom);
  const [password, setPassword] = useState("");
  const [setup, setSetup] = useState<TwoFactorSetup>();
  const [error, setError] = useState<string>();
  if (setup !== undefined)
    return <Confirm setup={setup} onCancel={() => setSetup(undefined)} onCodes={onCodes} />;
  return (
    <form
      className="contents"
      onSubmit={async (event) => {
        event.preventDefault();
        if (password === "") return;
        setError(undefined);
        const result = await start(password);
        if (Exit.isFailure(result)) return setError(failureMessage(result.cause));
        setPassword("");
        setSetup(result.value);
      }}
    >
      <Setting
        error={error}
        hint="Works with any authenticator app or password manager."
        actions={
          <Button variant="outline" loading={starting.waiting} disabled={password === ""}>
            Set up
          </Button>
        }
      >
        <PasswordField value={password} onChange={setPassword} />
      </Setting>
    </form>
  );
}

function QrCode({ value }: { readonly value: string }) {
  const { data, size } = encode(value, { border: 4 });
  const path = data
    .flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])))
    .join("");
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label="QR code for your authenticator app"
      shapeRendering="crispEdges"
      className="size-44 rounded-[6px] border bg-white"
    >
      <path d={path} fill="#000" />
    </svg>
  );
}

function Confirm({
  setup,
  onCancel,
  onCodes,
}: {
  readonly setup: TwoFactorSetup;
  readonly onCancel: () => void;
  readonly onCodes: (codes: ReadonlyArray<string>) => void;
}) {
  const confirm = useSettled(useAtomSet(confirmTwoFactorAtom, { mode: "promiseExit" }));
  const confirming = useAtomValue(confirmTwoFactorAtom);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string>();
  const key = new URL(setup.totpURI).searchParams.get("secret") ?? "";
  return (
    <form
      className="contents"
      onSubmit={async (event) => {
        event.preventDefault();
        setError(undefined);
        const result = await confirm(code.replaceAll(/\s/gu, ""));
        if (Exit.isFailure(result)) return setError(failureMessage(result.cause));
        onCodes(setup.backupCodes);
      }}
    >
      <Setting
        error={error}
        actions={
          <>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button variant="outline" loading={confirming.waiting} disabled={code.trim() === ""}>
              Turn on
            </Button>
          </>
        }
      >
        <p>Scan this with your authenticator app, then enter the code it shows.</p>
        <QrCode value={setup.totpURI} />
        <p>
          Can't scan it? Enter this key instead:{" "}
          <code aria-label="Setup key" className="font-mono break-all select-all">
            {key}
          </code>
        </p>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="two-factor-code" className="text-[12px]">
            6-digit code
          </Label>
          <Input
            id="two-factor-code"
            className={inputClass}
            value={code}
            inputMode="numeric"
            autoComplete="one-time-code"
            onChange={(event) => setCode(event.target.value)}
          />
        </div>
      </Setting>
    </form>
  );
}

function BackupCodes({
  codes,
  onDone,
}: {
  readonly codes: ReadonlyArray<string>;
  readonly onDone: () => void;
}) {
  return (
    <Setting
      error={undefined}
      hint="You won't see these codes again."
      actions={
        <Button variant="outline" onClick={onDone}>
          I saved them
        </Button>
      }
    >
      <p>
        Save these backup codes somewhere safe. Each one signs you in once if you lose your phone.
      </p>
      <ul
        aria-label="Backup codes"
        className="grid w-fit grid-cols-2 gap-x-8 gap-y-1 rounded-[6px] border px-3 py-2 font-mono"
      >
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
    </Setting>
  );
}

function TurnedOn({ onCodes }: { readonly onCodes: (codes: ReadonlyArray<string>) => void }) {
  const disable = useSettled(useAtomSet(disableTwoFactorAtom, { mode: "promiseExit" }));
  const disabling = useAtomValue(disableTwoFactorAtom);
  const renew = useSettled(useAtomSet(renewBackupCodesAtom, { mode: "promiseExit" }));
  const renewing = useAtomValue(renewBackupCodesAtom);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const blocked = password === "" || disabling.waiting || renewing.waiting;
  return (
    <Setting
      error={error}
      hint="New backup codes replace the old ones."
      actions={
        <>
          <Button
            variant="outline"
            loading={renewing.waiting}
            disabled={blocked}
            onClick={async () => {
              setError(undefined);
              const result = await renew(password);
              if (Exit.isFailure(result)) return setError(failureMessage(result.cause));
              onCodes(result.value);
            }}
          >
            New backup codes
          </Button>
          <Button
            variant="outline"
            loading={disabling.waiting}
            disabled={blocked}
            onClick={async () => {
              setError(undefined);
              const result = await disable(password);
              if (Exit.isFailure(result)) setError(failureMessage(result.cause));
            }}
          >
            Turn off
          </Button>
        </>
      }
    >
      <p role="status">On. Signing in with your password also asks for a code.</p>
      <PasswordField value={password} onChange={setPassword} />
    </Setting>
  );
}
