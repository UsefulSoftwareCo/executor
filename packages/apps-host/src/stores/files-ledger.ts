export interface LedgerStorage {
  readonly get: <A>(key: string) => A | undefined;
  readonly put: (key: string, value: unknown) => void;
  readonly delete: (key: string) => void;
}

export interface FilesTicket {
  readonly id: string;
  readonly room: number;
}

interface Pending {
  readonly bytes: number;
  readonly at: number;
}

const USED = "files-used";
const PENDING = "files-pending";
export const FILES_STALE_MS = 15 * 60_000;

export const filesLedger = (options: {
  readonly storage: LedgerStorage;
  readonly recount: () => Promise<number | null>;
  readonly appBytes: number;
  readonly writeBytes: number;
  readonly now: () => number;
  readonly id: () => string;
}) => {
  const { storage } = options;
  let recounting: Promise<number | null> | undefined;

  const used = async (): Promise<number | null> => {
    const pending = storage.get<Record<string, Pending>>(PENDING) ?? {};
    const fresh = Object.fromEntries(
      Object.entries(pending).filter(([, entry]) => entry.at > options.now() - FILES_STALE_MS),
    );
    if (Object.keys(fresh).length !== Object.keys(pending).length) {
      storage.put(PENDING, fresh);
      storage.delete(USED);
    }
    const known = storage.get<number>(USED);
    if (known !== undefined) return known;
    recounting ??= options
      .recount()
      .then((counted) => {
        if (counted !== null) storage.put(USED, counted);
        return counted;
      })
      .catch(() => null)
      .finally(() => {
        recounting = undefined;
      });
    return recounting;
  };

  const reserve = async (copy: boolean): Promise<FilesTicket | null> => {
    const counted = await used();
    if (counted === null) return null;
    const pending = storage.get<Record<string, Pending>>(PENDING) ?? {};
    const reserved = Object.values(pending).reduce((total, entry) => total + entry.bytes, 0);
    const left = Math.max(0, options.appBytes - counted - reserved);
    const room = copy ? left : Math.min(options.writeBytes, left);
    const id = options.id();
    storage.put(PENDING, { ...pending, [id]: { bytes: room, at: options.now() } });
    return { id, room };
  };

  const settle = (ticket: string | null, change: number | null) => {
    const pending = storage.get<Record<string, Pending>>(PENDING) ?? {};
    if (ticket !== null) {
      if (!(ticket in pending)) return;
      const { [ticket]: _settled, ...rest } = pending;
      storage.put(PENDING, rest);
    }
    const counted = storage.get<number>(USED);
    if (counted === undefined) return;
    if (change === null) storage.delete(USED);
    else storage.put(USED, Math.max(0, counted + change));
  };

  const forget = () => storage.delete(USED);

  return { reserve, settle, used, forget };
};
