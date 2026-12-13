import { app, BrowserWindow, dialog, ipcMain } from "electron";
import fs from "node:fs";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";

type Settings = { vault: string; endpoint: string; model: string };
const defaults: Settings = {
  vault: "",
  endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "qwen3.8-max",
};
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
function load(): Settings {
  try {
    return {
      ...defaults,
      ...JSON.parse(fs.readFileSync(settingsFile(), "utf8")),
    };
  } catch {}
  const settings = { ...defaults };
  if (process.platform === "darwin") {
    for (const [key, old] of [
      ["vault", "noteVault"],
      ["endpoint", "noteEndpoint"],
      ["model", "noteModel"],
    ] as const) {
      try {
        settings[key] = execFileSync(
          "/usr/bin/defaults",
          ["read", "local.notesteward.desktop", old],
          { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
        ).trim();
      } catch {}
    }
  }
  return settings;
}
let window: BrowserWindow | undefined;
const commands = new Set([
  "sessions",
  "lesson",
  "study",
  "study-note",
  "history",
  "search",
  "ask",
  "draft",
  "distill",
  "revise",
  "apply",
  "export",
  "tree",
  "style",
  "learn-style",
  "save-style",
  "memory",
  "remember",
  "forget",
  "proposals",
  "show",
]);
let authorizedExport: string | undefined;

app.whenReady().then(() => {
  ipcMain.handle("settings:load", () => load());
  ipcMain.handle(
    "settings:save",
    (_event, { vault, endpoint, model }: Settings) => {
      fs.writeFileSync(
        settingsFile(),
        JSON.stringify({ vault, endpoint, model }),
        { mode: 0o600 },
      );
    },
  );
  ipcMain.handle("files:pick", async (_event, folder: boolean) => {
    if (!window) return [];
    const result = await dialog.showOpenDialog(window, {
      properties: folder ? ["openDirectory"] : ["openFile", "multiSelections"],
    });
    return result.filePaths;
  });
  ipcMain.handle(
    "files:save",
    async (_event, name: string, desktop: boolean) => {
      if (!window) return;
      const filename = path.basename(name.replaceAll("\\", "/"));
      const result = await dialog.showSaveDialog(window, {
        defaultPath: desktop
          ? path.join(app.getPath("desktop"), filename)
          : filename,
        filters: [{ name: "Markdown", extensions: ["md"] }],
      });
      authorizedExport = result.canceled ? undefined : result.filePath;
      return authorizedExport;
    },
  );
  ipcMain.handle(
    "agent:run",
    (
      _event,
      command: string,
      args: string[],
      session: string,
      key: string,
      extra?: {
        scope?: string;
        target?: string;
        examples?: string[];
        pages?: Record<number, string>;
      },
    ) => {
      if (!commands.has(command)) throw Error("不支持此操作");
      if (command === "export") {
        if (
          !authorizedExport ||
          args.length !== 2 ||
          args[1] !== authorizedExport
        )
          throw Error("请先选择导出位置");
        authorizedExport = undefined;
      }
      const settings = load();
      if (!settings.vault) throw Error("请先选择笔记库");
      const options: string[] = [];
      let positional = args;
      if (command === "ask" || command === "draft") {
        const [text, ...files] = args;
        positional = command === "ask" ? [text] : files;
        if (command === "ask")
          options.push(...files.flatMap((file) => ["--file", file]));
        else options.push("--task", text);
      }
      if (extra?.scope?.trim() && ["search", "ask"].includes(command)) {
        options.push("--scope", extra.scope.trim());
      }
      if (extra?.target?.trim() && ["draft", "distill"].includes(command)) {
        options.push("--target", extra.target.trim());
      }
      if (Array.isArray(extra?.examples) && command === "draft") {
        for (const ex of extra.examples) {
          if (typeof ex === "string" && ex.trim()) {
            options.push("--example", ex.trim());
          }
        }
      }
      if (extra?.pages && ["ask", "draft"].includes(command)) {
        for (const [idx, spec] of Object.entries(extra.pages)) {
          if (/^\d+$/.test(idx) && typeof spec === "string" && spec.trim()) {
            options.push("--pages", `${idx}=${spec.trim()}`);
          }
        }
      }
      if (
        [
          "ask",
          "draft",
          "distill",
          "revise",
          "style",
          "learn-style",
          "save-style",
          "show",
          "remember",
          "forget",
        ].includes(command)
      )
        options.push("--json");
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ...(process.platform === "darwin"
          ? {
              PATH:
                "/opt/homebrew/bin:/usr/local/bin:" + (process.env.PATH ?? ""),
            }
          : {}),
        NOTE_API_BASE: settings.endpoint,
        NOTE_MODEL: settings.model,
        ...(key ? { NOTE_API_KEY: key } : {}),
      };
      delete env.NODE_OPTIONS;
      return new Promise<string>((resolve, reject) => {
        execFile(
          process.execPath,
          [
            path.join(app.getAppPath(), "src", "cli.ts"),
            "--vault",
            settings.vault,
            "--session",
            session,
            command,
            ...options,
            "--",
            ...positional,
          ],
          {
            env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
            windowsHide: true,
            maxBuffer: 32_000_000,
          },
          (error, stdout, stderr) => {
            if (error) reject(Error(stderr.trim() || error.message));
            else resolve(stdout.trim());
          },
        );
      });
    },
  );
  openWindow();
  app.on("activate", () => {
    if (!window) openWindow();
  });
});
function openWindow() {
  window = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 790,
    minHeight: 560,
    title: "Noteweave",
    autoHideMenuBar: true,
    backgroundColor: "#faf8f2",
    webPreferences: {
      preload: path.join(import.meta.dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.on("closed", () => {
    window = undefined;
  });
  void window.loadFile(path.join(app.getAppPath(), "desktop", "index.html"));
}
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
