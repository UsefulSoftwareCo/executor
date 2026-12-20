import { desktopChannels } from "../../../../../apps/local/desktop/src/contracts/bridge-channels.ts";

export type IpcRecord = {
  readonly kind: "sendSync" | "send" | "invoke" | "on" | "expose" | "execute";
  readonly channel: string;
  readonly args: ReadonlyArray<unknown>;
};

export const probeServer = "http://127.0.0.1:4999";

const records: Array<IpcRecord> = [];

export const recordIpc = (record: IpcRecord) => {
  records.push(record);
};

export const takeRecords = () => records.splice(0, records.length);

export const serverReply = (channel: string) =>
  channel === desktopChannels.hostServer
    ? probeServer
    : channel === desktopChannels.appHello
      ? true
      : undefined;
