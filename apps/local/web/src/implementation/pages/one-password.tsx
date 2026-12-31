import { useAtomRefresh, useAtomSet, useAtomValue } from "@effect/atom-react";
import type { CredentialReference } from "@executor-js/sdk";
import type {
  OnePasswordField,
  OnePasswordItem,
  OnePasswordLogin,
} from "@executor-js/local-server/one-password";
import type { CredentialStore } from "@executor-js/ui/contracts/credentials";
import { Button } from "@executor-js/ui/components/button";
import { CredentialInput } from "@executor-js/ui/components/credential-fields";
import { Input } from "@executor-js/ui/components/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@executor-js/ui/components/select";
import { Spinner } from "@executor-js/ui/components/spinner";
import { useSettled } from "@executor-js/ui/hooks/settle";
import { Exit, Redacted, type Cause } from "effect";
import { AsyncResult, type Atom } from "effect/reactivity";
import { useEffect, useState, type ComponentProps, type ReactNode } from "react";
import type { DashboardError } from "../../contracts/errors.ts";
import {
  addServiceAccountAtom,
  onePasswordFieldsAtom,
  onePasswordItemsAtom,
  onePasswordLoginsAtom,
  onePasswordOffered,
  onePasswordStatusAtom,
  removeServiceAccountAtom,
} from "../../contracts/one-password.ts";
import { Failure } from "../components/common.tsx";

type PickerProps = ComponentProps<CredentialStore["Picker"]>;
type Item = Pick<OnePasswordItem, "id" | "title" | "vault">;

const stores = {
  usable: { name: "1Password", Picker: OnePasswordPicker },
  unpaired: { name: "1Password", Picker: PairFirst },
  missing: { name: "1Password", Picker: SetUpFirst },
  unknown: undefined,
} satisfies Record<string, CredentialStore | undefined>;
export const useOnePassword = (): CredentialStore | undefined =>
  stores[useAtomValue(onePasswordOffered)];

function PairFirst() {
  return (
    <p className="rounded-md border border-input p-3 text-xs leading-relaxed text-muted-foreground">
      To choose from 1Password, open this page in the Executor app, or run{" "}
      <code className="font-mono">executor service pair</code> on this computer and open its link.
    </p>
  );
}

function SetUpFirst({ disabled }: PickerProps) {
  const checking = useAtomValue(onePasswordStatusAtom).waiting;
  const again = useAtomRefresh(onePasswordStatusAtom);
  return (
    <div className="flex flex-col items-start gap-2.5 rounded-md border border-input p-3 text-xs leading-relaxed text-muted-foreground">
      <p>
        Executor reads 1Password through its command line, which is not on this computer yet.{" "}
        <a
          className="text-foreground underline underline-offset-2"
          href="https://www.1password.dev/cli/get-started"
          target="_blank"
          rel="noreferrer"
        >
          Install it
        </a>
        . Then, in the 1Password app, open Settings, then Developer, and turn on the 1Password CLI
        integration.
      </p>
      <Button
        type="button"
        size="xs"
        variant="outline"
        loading={checking}
        disabled={disabled || checking}
        onClick={again}
      >
        Check again
      </Button>
    </div>
  );
}

function Asked<A>({
  read,
  children,
}: {
  readonly read: Atom.Atom<AsyncResult.AsyncResult<A, DashboardError>>;
  readonly children: (value: A) => ReactNode;
}) {
  const result = useAtomValue(read);
  const again = useAtomRefresh(read);
  if (AsyncResult.isInitial(result) || result.waiting)
    return (
      <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
        <Spinner className="size-3.5" />
        Waiting for 1Password. It may ask for your approval.
      </p>
    );
  if (AsyncResult.isFailure(result))
    return <Failure cause={result.cause} retry={again} layout="compact" />;
  return children(result.value);
}

function OnePasswordPicker({ label, service, chosen, onChange, disabled }: PickerProps) {
  const [connection, setConnection] = useState<string>();
  const [item, setItem] = useState<Item>();
  return (
    <div className="flex flex-col gap-2.5 rounded-md border border-input p-3" data-private>
      <Asked read={onePasswordLoginsAtom}>
        {(logins) => {
          const login = logins.find((each) => each.connection === connection) ?? logins[0];
          const start = (next: string | undefined) => {
            setConnection(next);
            setItem(undefined);
            onChange(null);
          };
          return (
            <>
              <Logins logins={logins} login={login} onSelect={start} disabled={disabled} />
              {login !== undefined &&
                (item === undefined ? (
                  <Asked key={login.connection} read={onePasswordItemsAtom(login.connection)}>
                    {(items) => (
                      <Items
                        label={label}
                        service={service}
                        items={items}
                        onSelect={setItem}
                        disabled={disabled}
                      />
                    )}
                  </Asked>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate">
                        {item.title}{" "}
                        <span className="text-muted-foreground">in {item.vault.name}</span>
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={disabled}
                        onClick={() => {
                          setItem(undefined);
                          onChange(null);
                        }}
                      >
                        Change
                      </Button>
                    </div>
                    <Asked
                      read={onePasswordFieldsAtom({
                        connection: login.connection,
                        vault: item.vault.id,
                        item: item.id,
                      })}
                    >
                      {(fields) => (
                        <Fields
                          fields={fields}
                          chosen={chosen}
                          onChange={onChange}
                          disabled={disabled}
                        />
                      )}
                    </Asked>
                  </>
                ))}
            </>
          );
        }}
      </Asked>
    </div>
  );
}

const namedLike = (service: string) => {
  const wanted = service.trim().toLowerCase();
  return ({ title }: OnePasswordItem) => {
    const name = title.trim().toLowerCase();
    return wanted.length > 2 && name.length > 2 && (name.includes(wanted) || wanted.includes(name));
  };
};

function Items({
  label,
  service,
  items,
  onSelect,
  disabled,
}: {
  readonly label: string;
  readonly service: string;
  readonly items: ReadonlyArray<OnePasswordItem>;
  readonly onSelect: (item: Item) => void;
  readonly disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found = items.filter(({ title, vault }) =>
    `${title} ${vault.name}`.toLowerCase().includes(wanted),
  );
  const alike = namedLike(service);
  const shown = [...found.filter(alike), ...found.filter((item) => !alike(item))].slice(0, 50);
  return (
    <>
      <Input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.preventDefault();
        }}
        placeholder="Search your items"
        aria-label={`Search 1Password for ${label}`}
        disabled={disabled}
      />
      <ul className="-mx-1 flex max-h-44 flex-col overflow-y-auto" aria-label="1Password items">
        {shown.map((item) => (
          <li key={`${item.vault.id}/${item.id}`}>
            <button
              type="button"
              className="flex w-full min-w-0 items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left outline-none hover:bg-accent focus-visible:bg-accent max-[740px]:min-h-11"
              disabled={disabled}
              onClick={() => onSelect(item)}
            >
              <span className="min-w-0 truncate">{item.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">{item.vault.name}</span>
            </button>
          </li>
        ))}
      </ul>
      {found.length > shown.length && (
        <p className="text-xs text-muted-foreground">
          Showing {shown.length} of {found.length}. Search to narrow it down.
        </p>
      )}
      {found.length === 0 && <p className="text-xs text-muted-foreground">No items found.</p>}
    </>
  );
}

function Fields({
  fields,
  chosen,
  onChange,
  disabled,
}: {
  readonly fields: ReadonlyArray<OnePasswordField>;
  readonly chosen: CredentialReference | null;
  readonly onChange: (chosen: CredentialReference) => void;
  readonly disabled: boolean;
}) {
  const keys = fields.length === 1 ? fields : fields.filter(({ concealed }) => concealed);
  const only = keys.length === 1 ? keys[0] : undefined;
  useEffect(() => {
    if (chosen === null && only !== undefined) onChange(only.pointer);
  }, [chosen, only, onChange]);
  if (fields.length === 0)
    return <p className="text-xs text-muted-foreground">This item has no field to use.</p>;
  return (
    <Select
      value={chosen?.reference ?? ""}
      disabled={disabled}
      onValueChange={(reference) => {
        const field = fields.find(({ pointer }) => pointer.reference === reference);
        if (field !== undefined) onChange(field.pointer);
      }}
    >
      <SelectTrigger className="w-full" aria-label="Field">
        <SelectValue placeholder="Choose a field" />
      </SelectTrigger>
      <SelectContent className="w-(--radix-select-trigger-width)">
        {fields.map(({ label, section, pointer }) => (
          <SelectItem key={pointer.reference} value={pointer.reference}>
            {section === null || section === "" ? label : `${section} › ${label}`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function Logins({
  logins,
  login,
  onSelect,
  disabled,
}: {
  readonly logins: ReadonlyArray<OnePasswordLogin>;
  readonly login: OnePasswordLogin | undefined;
  readonly onSelect: (connection: string | undefined) => void;
  readonly disabled: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<Cause.Cause<DashboardError>>();
  const remove = useSettled(useAtomSet(removeServiceAccountAtom, { mode: "promiseExit" }));
  const reload = useAtomRefresh(onePasswordLoginsAtom);
  if (adding)
    return (
      <NewService
        disabled={disabled}
        onCancel={() => setAdding(false)}
        onAdded={(connection) => {
          setAdding(false);
          onSelect(connection);
          reload();
        }}
      />
    );
  return (
    <>
      {logins.length === 0 && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          In the 1Password app, open Settings, then Developer, and turn on the 1Password CLI
          integration. On a computer without the app, add a service account.
        </p>
      )}
      {logins.length > 1 && (
        <Select value={login?.connection ?? ""} disabled={disabled} onValueChange={onSelect}>
          <SelectTrigger className="w-full" aria-label="1Password account">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="w-(--radix-select-trigger-width)">
            {logins.map(({ connection, label }) => (
              <SelectItem key={connection} value={connection}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        {logins.length === 1 && <span className="min-w-0 truncate">{login?.label}</span>}
        <Button
          type="button"
          variant="link"
          size="xs"
          className="h-auto p-0 text-muted-foreground"
          disabled={disabled}
          onClick={() => setAdding(true)}
        >
          Add a service account
        </Button>
        {login?.kind === "service" && (
          <Button
            type="button"
            variant="link"
            size="xs"
            className="h-auto p-0 text-muted-foreground"
            disabled={disabled}
            onClick={() => {
              if (!removing) return setRemoving(true);
              setRemoving(false);
              setError(undefined);
              void remove({ payload: { connection: login.connection } }).then((exit) => {
                if (Exit.isFailure(exit)) return setError(exit.cause);
                onSelect(undefined);
                reload();
              });
            }}
          >
            {removing ? "Remove it? Accounts that use it stop working" : "Remove service account"}
          </Button>
        )}
      </div>
      {login?.kind === "account" && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          For schedules, a service account is the better choice: it also works while 1Password is
          locked, such as at night.
        </p>
      )}
      {error && <Failure cause={error} layout="compact" />}
    </>
  );
}

function NewService({
  disabled,
  onCancel,
  onAdded,
}: {
  readonly disabled: boolean;
  readonly onCancel: () => void;
  readonly onAdded: (connection: string) => void;
}) {
  const [name, setName] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<Cause.Cause<DashboardError>>();
  const add = useSettled(useAtomSet(addServiceAccountAtom, { mode: "promiseExit" }));
  const busy = disabled || saving;
  return (
    <div className="flex flex-col gap-2.5">
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Service account name
        <Input value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        Service account token
        <CredentialInput value={token} onValueChange={setToken} disabled={busy} />
      </label>
      {error && <Failure cause={error} layout="compact" />}
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          loading={saving}
          disabled={busy || name.trim() === "" || token.trim() === ""}
          onClick={() => {
            setSaving(true);
            setError(undefined);
            void add({
              payload: { name: name.trim(), token: Redacted.make(token.trim()) },
            }).then((exit) => {
              setSaving(false);
              if (Exit.isFailure(exit)) setError(exit.cause);
              else onAdded(exit.value.connection);
            });
          }}
        >
          Add service account
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
