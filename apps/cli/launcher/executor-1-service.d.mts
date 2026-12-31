export declare const movedRegistration: (
  platform: "darwin" | "linux" | "win32",
  text: string,
  executable: string,
  launcherRoot: string,
  exists: (file: string) => boolean,
) => string | undefined;
