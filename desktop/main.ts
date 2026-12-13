import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
} from "electron";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  execFile,
  execFileSync,
  spawn,
  type ChildProcess,
} from "node:child_process";
import {
  applyProposalLocal,
  atomicWrite,
  cleanTempFiles,
  deleteSessionLocal,
  exportProposalLocal,
  forgetLocal,
  historyLocal,
  lessonLocal,
  memoryLocal,
  proposalsLocal,
  readVaultNoteLocal,
  rememberLocal,
  renameSessionLocal,
  resolveVaultRoot,
  saveStyleLocal,
  sessionsLocal,
  sessionsMetaLocal,
  showProposalLocal,
  stageClipboardPng,
  styleLocal,
  treeLocal,
} from "./vault-local.js";

type ThemeMode = "light" | "dark" | "system";
type FontMode = "serif" | "sans";
type Settings = {
  vault: string;
  endpoint: string;
  model: string;
  theme?: ThemeMode;
  font?: FontMode;
};

const defaults: Settings = {
  vault: "",
  endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "qwen3.8-max",
  theme: "system",
  font: "serif",
};
const STAGE_PREFIX = "@@NOTEWEAVE_STAGE@@";
const CANCELLED_MARKER = "@@AGENT_CANCELLED@@";
const MAX_PASTE_BYTES = 32 * 1024 * 1024;
const LIGHT_BG = "#faf8f2";
const DARK_BG = "#1c1a17";

const settingsFile = () => path.join(app.getPath("userData"), "settings.json");
const pasteTempDir = () =>
  path.join(app.getPath("temp"), "noteweave-paste-" + process.pid);

function normalizeTheme(raw: unknown): ThemeMode {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : "system";
}

function normalizeFont(raw: unknown): FontMode {
  return raw === "sans" || raw === "serif" ? raw : "serif";
}

function normalizeSettings(raw: Partial<Settings> | undefined): Settings {
  return {
    vault: typeof raw?.vault === "string" ? raw.vault : defaults.vault,
    endpoint:
      typeof raw?.endpoint === "string" ? raw.endpoint : defaults.endpoint,
    model: typeof raw?.model === "string" ? raw.model : defaults.model,
    theme: normalizeTheme(raw?.theme),
    font: normalizeFont(raw?.font),
  };
}

let cachedSettingsJson: string | undefined;

function load(): Settings {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(settingsFile(), "utf8"),
    ) as Partial<Settings>;
    const normalized = normalizeSettings(parsed);
    cachedSettingsJson = JSON.stringify(normalized);
    return normalized;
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

function applyThemeToWindow(theme: ThemeMode) {
  nativeTheme.themeSource = theme;
  const dark =
    theme === "dark" || (theme === "system" && nativeTheme.shouldUseDarkColors);
  window?.setBackgroundColor(dark ? DARK_BG : LIGHT_BG);
}

let window: BrowserWindow | undefined;
const localCommands = new Set([
  "tree",
  "sessions",
  "sessions-meta",
  "history",
  "lesson",
  "proposals",
  "show",
  "style",
  "save-style",
  "memory",
  "remember",
  "forget",
  "apply",
  "export",
  "read-note",
  "rename-session",
  "delete-session",
]);
const subprocessCommands = new Set([
  "study",
  "study-note",
  "search",
  "ask",
  "draft",
  "distill",
  "revise",
  "learn-style",
]);
let authorizedExport: string | undefined;

type ActiveRun = {
  id: number;
  child: ChildProcess;
  cancelled: boolean;
  vault: string;
};
let activeRun: ActiveRun | undefined;
let runSeq = 0;

function terminateProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid) return Promise.resolve();
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      execFile(
        "taskkill",
        ["/PID", String(pid), "/T", "/F"],
        { windowsHide: true },
        () => {
          try {
            child.kill();
          } catch {}
          resolve();
        },
      );
    });
  }
  try {
    child.kill("SIGTERM");
  } catch {}
  return new Promise((resolve) => {
    setTimeout(() => {
      try {
        if (!child.killed && child.exitCode === null) child.kill("SIGKILL");
      } catch {}
      resolve();
    }, 450);
  });
}

async function runLocalCommand(
  command: string,
  args: string[],
  session: string,
  vaultPath: string,
): Promise<string> {
  const root = await resolveVaultRoot(vaultPath);
  switch (command) {
    case "tree":
      return JSON.stringify(await treeLocal(root));
    case "sessions":
      return JSON.stringify(await sessionsLocal(root));
    case "sessions-meta":
      return JSON.stringify(await sessionsMetaLocal(root));
    case "history":
      return JSON.stringify(await historyLocal(root, session));
    case "lesson":
      return JSON.stringify(await lessonLocal(root, session));
    case "proposals":
      return JSON.stringify(await proposalsLocal(root));
    case "show":
      return JSON.stringify(await showProposalLocal(root, args[0] ?? ""));
    case "style":
      return JSON.stringify(await styleLocal(root));
    case "save-style":
      return JSON.stringify(await saveStyleLocal(root, args.join(" ")));
    case "memory":
      return JSON.stringify(await memoryLocal(root));
    case "remember":
      if (args.length < 2) throw Error("需要记忆范围和内容");
      return JSON.stringify(
        await rememberLocal(root, args[0], args.slice(1).join(" ")),
      );
    case "forget":
      return JSON.stringify(await forgetLocal(root, args[0] ?? ""));
    case "apply":
      return applyProposalLocal(root, args[0] ?? "");
    case "export":
      if (args.length !== 2) throw Error("需要提案 ID 和保存位置");
      return exportProposalLocal(root, args[0], args[1]);
    case "read-note":
      return JSON.stringify(await readVaultNoteLocal(root, args[0] ?? ""));
    case "rename-session":
      return JSON.stringify(
        await renameSessionLocal(root, args[0] ?? "", args[1] ?? ""),
      );
    case "delete-session":
      return JSON.stringify(await deleteSessionLocal(root, args[0] ?? ""));
    default:
      throw Error("不支持此操作");
  }
}

app.whenReady().then(() => {
  const initial = load();
  nativeTheme.themeSource = normalizeTheme(initial.theme);

  nativeTheme.on("updated", () => {
    const current = load();
    const theme = normalizeTheme(current.theme);
    const dark =
      theme === "dark" ||
      (theme === "system" && nativeTheme.shouldUseDarkColors);
    window?.setBackgroundColor(dark ? DARK_BG : LIGHT_BG);
    window?.webContents.send("theme:system", nativeTheme.shouldUseDarkColors);
  });

  ipcMain.handle("settings:load", () => load());
  ipcMain.handle("settings:save", async (_event, next: Settings) => {
    const normalized = normalizeSettings(next);
    const json = JSON.stringify(normalized);
    if (json === cachedSettingsJson) return;
    cachedSettingsJson = json;
    applyThemeToWindow(normalized.theme ?? "system");
    await atomicWrite(settingsFile(), json);
  });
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
    "files:paste-image",
    async (_event, rawBytes?: Uint8Array) => {
      let image = nativeImage.createEmpty();
      if (rawBytes && rawBytes.byteLength > 0) {
        if (rawBytes.byteLength > MAX_PASTE_BYTES) {
          throw Error("剪贴板图片超过 32 MB 上限");
        }
        image = nativeImage.createFromBuffer(Buffer.from(rawBytes));
      }
      if (image.isEmpty()) {
        const items = await clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith("image/"));
          if (!imgType) continue;
          const payload = await item.getType(imgType);
          if (payload instanceof Blob) {
            const buf = Buffer.from(await payload.arrayBuffer());
            if (buf.byteLength > MAX_PASTE_BYTES) {
              throw Error("剪贴板图片超过 32 MB 上限");
            }
            const parsed = nativeImage.createFromBuffer(buf);
            if (!parsed.isEmpty()) {
              image = parsed;
              break;
            }
          }
        }
      }
      if (image.isEmpty()) {
        throw Error("剪贴板中没有可用的图片");
      }
      const png = image.toPNG();
      return stageClipboardPng(pasteTempDir(), png);
    },
  );
  ipcMain.handle("agent:cancel", async () => {
    const running = activeRun;
    if (!running) return false;
    running.cancelled = true;
    await terminateProcessTree(running.child);
    if (running.vault) {
      await cleanTempFiles(running.vault).catch(() => undefined);
    }
    return true;
  });
  ipcMain.handle(
    "agent:run",
    async (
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
      if (!localCommands.has(command) && !subprocessCommands.has(command)) {
        throw Error("不支持此操作");
      }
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

      if (localCommands.has(command)) {
        return runLocalCommand(command, args, session, settings.vault);
      }

      if (activeRun) {
        throw Error("已有任务正在执行，请等待完成或先停止");
      }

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
        ["ask", "draft", "distill", "revise", "learn-style"].includes(command)
      ) {
        options.push("--json");
      }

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
        NOTE_PROGRESS: "1",
        ...(key ? { NOTE_API_KEY: key } : {}),
      };
      delete env.NODE_OPTIONS;

      return new Promise<string>((resolve, reject) => {
        const child = spawn(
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
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
        const run: ActiveRun = {
          id: ++runSeq,
          child,
          cancelled: false,
          vault: settings.vault,
        };
        activeRun = run;

        const stdoutChunks: Buffer[] = [];
        const errorLines: string[] = [];
        let stderrBuffer = "";

        const flushStderrLine = (rawLine: string) => {
          const line = rawLine.replace(/\r$/, "");
          if (line.startsWith(STAGE_PREFIX)) {
            try {
              const payload = JSON.parse(
                line.slice(STAGE_PREFIX.length),
              ) as { stage?: unknown };
              if (typeof payload.stage === "string" && payload.stage.trim()) {
                window?.webContents.send("agent:progress", payload.stage.trim());
              }
            } catch {}
            return;
          }
          if (line.trim()) errorLines.push(line);
        };

        child.stdout.on("data", (chunk: Buffer) => {
          stdoutChunks.push(chunk);
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderrBuffer += chunk.toString("utf8");
          let idx = stderrBuffer.indexOf("\n");
          while (idx >= 0) {
            flushStderrLine(stderrBuffer.slice(0, idx));
            stderrBuffer = stderrBuffer.slice(idx + 1);
            idx = stderrBuffer.indexOf("\n");
          }
        });
        child.on("error", (error) => {
          if (activeRun?.id === run.id) activeRun = undefined;
          reject(run.cancelled ? Error(CANCELLED_MARKER) : error);
        });
        child.on("close", (code, signal) => {
          if (stderrBuffer) flushStderrLine(stderrBuffer);
          if (activeRun?.id === run.id) activeRun = undefined;
          if (run.cancelled) {
            void cleanTempFiles(run.vault).catch(() => undefined);
            reject(Error(CANCELLED_MARKER));
            return;
          }
          const stdout = Buffer.concat(stdoutChunks).toString("utf8").trim();
          if (code === 0) {
            resolve(stdout);
          } else {
            const errMsg =
              errorLines.join("\n").trim() ||
              `进程退出 (${code ?? signal ?? "unknown"})`;
            reject(Error(errMsg));
          }
        });
      });
    },
  );
  openWindow();
  app.on("activate", () => {
    if (!window) openWindow();
  });
});

function openWindow() {
  const settings = load();
  const theme = normalizeTheme(settings.theme);
  const dark =
    theme === "dark" ||
    (theme === "system" && nativeTheme.shouldUseDarkColors);
  window = new BrowserWindow({
    width: 1120,
    height: 760,
    minWidth: 790,
    minHeight: 560,
    title: "Noteweave",
    autoHideMenuBar: true,
    backgroundColor: dark ? DARK_BG : LIGHT_BG,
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

app.on("will-quit", () => {
  if (activeRun) {
    activeRun.cancelled = true;
    void terminateProcessTree(activeRun.child);
    activeRun = undefined;
  }
  try {
    void fsp.rm(pasteTempDir(), { recursive: true, force: true });
  } catch {}
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
