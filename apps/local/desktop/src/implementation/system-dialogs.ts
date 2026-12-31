import { createConnection } from "node:net";
import { type BaseWindow, dialog } from "electron";
import { Schema } from "effect";
import { DialogAnswer, type DialogShown } from "../contracts/system-dialogs.ts";

const decodeAnswer = Schema.decodeUnknownSync(Schema.fromJsonString(DialogAnswer));

const ask = (channel: string, shown: DialogShown) =>
  new Promise<DialogAnswer>((resolve, reject) => {
    const socket = createConnection(channel);
    let received = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      received += chunk;
      const end = received.indexOf("\n");
      if (end === -1) return;
      socket.end();
      try {
        resolve(decodeAnswer(received.slice(0, end)));
      } catch (error) {
        reject(error);
      }
    });
    socket.once("error", reject);
    socket.once("close", () => reject(new Error("The dialog channel closed without an answer.")));
    socket.write(`${JSON.stringify(shown)}\n`);
  });

const shownParent = (parent: BaseWindow | undefined) =>
  parent === undefined || parent.isDestroyed() ? null : parent.getTitle();

export const showMessageBox = (
  options: Electron.MessageBoxOptions,
  parent?: BaseWindow,
): Promise<Electron.MessageBoxReturnValue> => {
  const channel = process.env.EXECUTOR_DESKTOP_SYSTEM_DIALOGS;
  if (channel === undefined)
    return parent === undefined || parent.isDestroyed()
      ? dialog.showMessageBox(options)
      : dialog.showMessageBox(parent, options);
  return ask(channel, {
    kind: "message",
    parent: shownParent(parent),
    type: options.type ?? "none",
    title: options.title ?? "",
    message: options.message,
    detail: options.detail ?? "",
    buttons: options.buttons ?? [],
    defaultId: options.defaultId ?? null,
    cancelId: options.cancelId ?? null,
    checkboxLabel: options.checkboxLabel ?? null,
  }).then((answer) => ({ response: answer.response, checkboxChecked: answer.checkboxChecked }));
};

export const showErrorBox = (title: string, content: string) => {
  const channel = process.env.EXECUTOR_DESKTOP_SYSTEM_DIALOGS;
  if (channel === undefined) return dialog.showErrorBox(title, content);
  void ask(channel, {
    kind: "error",
    parent: null,
    type: "error",
    title,
    message: title,
    detail: content,
    buttons: [],
    defaultId: null,
    cancelId: null,
    checkboxLabel: null,
  }).catch(() => undefined);
};
