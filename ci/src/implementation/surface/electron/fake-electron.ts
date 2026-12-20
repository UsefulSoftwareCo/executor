import { recordIpc, serverReply } from "./ipc-record.ts";

export const ipcRenderer = {
  sendSync: (channel: string, ...args: ReadonlyArray<unknown>) => {
    recordIpc({ kind: "sendSync", channel, args });
    return serverReply(channel);
  },
  send: (channel: string, ...args: ReadonlyArray<unknown>) => {
    recordIpc({ kind: "send", channel, args });
  },
  invoke: (channel: string, ...args: ReadonlyArray<unknown>) => {
    recordIpc({ kind: "invoke", channel, args });
    return Promise.resolve({ ok: true, value: undefined });
  },
  on: (channel: string) => {
    recordIpc({ kind: "on", channel, args: [] });
    return ipcRenderer;
  },
};

export const contextBridge = {
  exposeInMainWorld: (name: string, api: unknown) => {
    recordIpc({ kind: "expose", channel: name, args: [api] });
  },
  executeInMainWorld: (script: { readonly args?: ReadonlyArray<unknown> }) => {
    recordIpc({ kind: "execute", channel: "", args: script.args ?? [] });
  },
};
