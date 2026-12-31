import { BrowserWindow, session } from "electron";
import { Effect } from "effect";
import type { CommandQuestion } from "../../../server/src/contracts/local-commands.ts";
import { commandPage, commandScheme, pageAction } from "./pages.ts";

export const askAboutCommand = (question: CommandQuestion) =>
  Effect.callback<boolean | undefined>((resume) => {
    const window = new BrowserWindow({
      width: 560,
      height: 460,
      minWidth: 420,
      minHeight: 320,
      useContentSize: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      closable: false,
      title: "Executor",
      show: false,
      webPreferences: {
        session: session.fromPartition("executor-desktop-settings"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        devTools: false,
      },
    });
    window.setMenu(null);
    let answered = false;
    const answer = (allow: boolean | undefined) => {
      if (answered) return;
      answered = true;
      if (!window.isDestroyed()) window.destroy();
      resume(Effect.succeed(allow));
    };
    window.on("page-title-updated", (event) => event.preventDefault());
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-attach-webview", (event) => event.preventDefault());
    window.webContents.on("will-navigate", (event, url) => {
      event.preventDefault();
      const chosen = pageAction(commandScheme, url)?.action;
      if (chosen === "allow" || chosen === "refuse") answer(chosen === "allow");
    });
    window.once("ready-to-show", () => window.show());
    window.once("closed", () => answer(undefined));
    void window.loadURL(commandPage(question)).catch(() => answer(undefined));
    return Effect.sync(() => answer(undefined));
  });
