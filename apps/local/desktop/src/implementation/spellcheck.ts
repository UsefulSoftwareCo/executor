import type { App } from "electron";

export const followSpellcheckSwitch = (app: App) => {
  if (process.env.EXECUTOR_DESKTOP_SPELLCHECK === "off")
    app.on("session-created", (created) => {
      created.setSpellCheckerLanguages([]);
      created.setSpellCheckerEnabled(false);
    });
};
