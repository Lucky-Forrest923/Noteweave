import { contextBridge, ipcRenderer, webUtils } from "electron";

type ThemeMode = "light" | "dark" | "system";
type FontMode = "serif" | "sans";
type Settings = {
  vault: string;
  endpoint: string;
  model: string;
  theme?: ThemeMode;
  font?: FontMode;
};
type RunOptions = {
  scope?: string;
  target?: string;
  examples?: string[];
  pages?: Record<number, string>;
};

contextBridge.exposeInMainWorld("noteweave", {
  load: () => ipcRenderer.invoke("settings:load"),
  save: (settings: Settings) => ipcRenderer.invoke("settings:save", settings),
  pick: (folder: boolean) => ipcRenderer.invoke("files:pick", folder),
  savePath: (name: string, desktop: boolean) =>
    ipcRenderer.invoke("files:save", name, desktop),
  run: (
    command: string,
    args: string[],
    session: string,
    key: string,
    extra?: RunOptions,
  ) => ipcRenderer.invoke("agent:run", command, args, session, key, extra),
  cancel: () => ipcRenderer.invoke("agent:cancel"),
  onProgress: (listener: (stage: string) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, stage: string) =>
      listener(stage);
    ipcRenderer.on("agent:progress", wrapped);
    return () => ipcRenderer.removeListener("agent:progress", wrapped);
  },
  onSystemTheme: (listener: (dark: boolean) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, dark: boolean) =>
      listener(dark);
    ipcRenderer.on("theme:system", wrapped);
    return () => ipcRenderer.removeListener("theme:system", wrapped);
  },
  filePath: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  pasteImage: (bytes?: Uint8Array) =>
    ipcRenderer.invoke("files:paste-image", bytes),
});
