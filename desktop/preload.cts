import { contextBridge, ipcRenderer } from "electron";

type RunOptions = {
  scope?: string;
  target?: string;
  examples?: string[];
  pages?: Record<number, string>;
};

contextBridge.exposeInMainWorld("noteweave", {
  load: () => ipcRenderer.invoke("settings:load"),
  save: (settings: { vault: string; endpoint: string; model: string }) =>
    ipcRenderer.invoke("settings:save", settings),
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
});
