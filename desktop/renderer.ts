type ThemeMode = "light" | "dark" | "system";
type FontMode = "serif" | "sans";
type Settings = {
  vault: string;
  endpoint: string;
  model: string;
  theme?: ThemeMode;
  font?: FontMode;
};
type Proposal = {
  id: string;
  target: string;
  reason: string;
  diff: string;
  exportOnly?: boolean;
  destination?: string;
};
type ProposalSummary = {
  id: string;
  target: string;
  reason: string;
  exportOnly: boolean;
  destination?: string;
  status: "ready" | "applied" | "stale" | "export";
  updatedAt: number;
};
type MemoryEntry = {
  id: string;
  scope: string;
  rule: string;
  category?: string;
  updatedAt?: string;
};
type SessionMeta = {
  name: string;
  turnCount: number;
  hasLesson: boolean;
  lessonCompleted: boolean;
  updatedAt: number;
};
type VaultTree = { dirs: string[]; notes: string[] };
type PanelMode = "proposals" | "settings" | "note" | null;
type SettingsTab = "model" | "style" | "memory";
type RunOptions = {
  scope?: string;
  target?: string;
  examples?: string[];
  pages?: Record<number, string>;
};
type Citation = { path: string; quote: string };
type Turn = {
  question: string;
  answer: string;
  citations: Citation[];
  sources?: string[];
};
type LessonStep = { explanation: string; question: string };
type Lesson = {
  goal: string;
  sources: { path: string }[];
  step: LessonStep;
  exchanges: { answer: string; step: LessonStep }[];
};
type Reply = { reply?: string; proposal?: Proposal };
type Hit = { path: string; excerpt: string };
type NoteContent = { path: string; body: string; updatedAt?: number };

type Bridge = {
  load(): Promise<Settings>;
  save(settings: Settings): Promise<void>;
  pick(folder: boolean): Promise<string[]>;
  savePath(filename: string, desktop: boolean): Promise<string | undefined>;
  run(
    command: string,
    args: string[],
    session: string,
    key: string,
    extra?: RunOptions,
  ): Promise<string>;
  cancel(): Promise<boolean>;
  onProgress(listener: (stage: string) => void): () => void;
  onSystemTheme(listener: (dark: boolean) => void): () => void;
  filePath(file: File): string;
  pasteImage(bytes?: Uint8Array): Promise<string>;
};

const api = (window as Window & { noteweave?: Bridge }).noteweave!;
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const field = (id: string) => get<HTMLInputElement>(id);
const button = (id: string) => get<HTMLButtonElement>(id);
const input = get<HTMLTextAreaElement>("input");
const feed = get("feed");
const panel = get("panel");
const modes = [
  ...document.querySelectorAll<HTMLButtonElement>("#modes button"),
];

const CANCELLED_MARKER = "@@AGENT_CANCELLED@@";
const BUSY_DELAY_MS = 150;
const SUPPORTED_IMAGE_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".jfif",
  ".jpe",
  ".png",
  ".webp",
  ".heic",
  ".heif",
  ".hif",
  ".heics",
  ".avif",
  ".gif",
  ".apng",
  ".tif",
  ".tiff",
  ".bmp",
  ".dib",
  ".ico",
  ".cur",
  ".icns",
  ".jp2",
  ".j2c",
  ".j2k",
  ".jxl",
  ".dng",
  ".cr2",
  ".cr3",
  ".nef",
  ".arw",
  ".raf",
  ".orf",
  ".rw2",
  ".srw",
  ".pef",
  ".psd",
  ".psb",
  ".tga",
  ".exr",
  ".hdr",
  ".svg",
  ".svgz",
  ".pbm",
  ".pgm",
  ".ppm",
  ".pnm",
  ".pcx",
  ".xcf",
  ".emf",
  ".wmf",
]);
const SUPPORTED_ATTACHMENT_EXTS = new Set([
  ...SUPPORTED_IMAGE_EXTS,
  ".pdf",
  ".pptx",
  ".ppt",
  ".docx",
  ".doc",
  ".xlsx",
  ".xls",
  ".wav",
  ".mp3",
  ".m4a",
  ".mp4",
  ".webm",
  ".ogg",
  ".flac",
  ".txt",
  ".md",
  ".srt",
  ".vtt",
  ".csv",
]);

const proposalStatusLabels: Record<
  ProposalSummary["status"],
  { text: string; cls: string }
> = {
  ready: { text: "可写入", cls: "badge-ready" },
  applied: { text: "已写入", cls: "badge-applied" },
  stale: { text: "原文已变更", cls: "badge-stale" },
  export: { text: "待导出", cls: "badge-export" },
};
const memoryCategoryLabels: Record<string, string> = {
  preference: "偏好",
  mistake: "易错点",
  convention: "约定",
  profile: "背景",
};
const basename = (file: string) => file.split(/[\\/]/).at(-1) ?? file;
const extname = (file: string) => {
  const base = basename(file);
  const idx = base.lastIndexOf(".");
  return idx >= 0 ? base.slice(idx).toLowerCase() : "";
};
const isSupportedAttachment = (file: string) =>
  SUPPORTED_ATTACHMENT_EXTS.has(extname(file));

let settings: Settings = {
  vault: "",
  endpoint: "",
  model: "",
  theme: "system",
  font: "serif",
};
let lastSavedSettingsJson = "";
let systemDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
let apiKey = "",
  showApiKey = false;
let session = "日常";
let sessionMetas: SessionMeta[] = [];
let editingSession: string | null = null;
let confirmDeleteSession: string | null = null;
let namingNewSession = false;
let pendingDefaultName = "新会话";
let files: string[] = [];
let filePages: Record<string, string> = {};
let vaultTree: VaultTree = { dirs: [], notes: [] };
let selectedScope = "",
  targetNote = "",
  exampleNotes: string[] = [];
let panelMode: PanelMode = null;
let previewNote: NoteContent | null = null;
let previewQuote = "";
let settingsTab: SettingsTab = "model";
let styleText = "",
  styleEditing = false,
  styleFilter = "";
const styleSelected = new Set<string>();
let memoryItems: MemoryEntry[] = [];
let lesson: Lesson | null = null;
let proposal: Proposal | undefined;
let mode = "chat";
let working = false;
let busy = false;
let cancellableRun = false;
let stageText = "";
let busyTimer: number | undefined;
let stageResetTimer: number | undefined;
let dragDepth = 0;

const layoutSheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, layoutSheet];
let customAsideWidth: number | null = null;
let manualInputHeight: number | null = null;
let customInputHeight: number | null = null;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function maxAsideWidth(): number {
  return Math.max(180, Math.min(440, Math.floor(window.innerWidth * 0.44)));
}

function maxInputHeight(): number {
  return Math.max(52, Math.min(280, Math.floor(window.innerHeight * 0.38)));
}

function syncLayoutVars() {
  const vars: string[] = [];
  if (customAsideWidth !== null) vars.push(`--aside-w: ${customAsideWidth}px;`);
  if (customInputHeight !== null) vars.push(`--input-h: ${customInputHeight}px;`);
  layoutSheet.replaceSync(vars.length ? `:root { ${vars.join(" ")} }` : "");
}

function autoGrowInput() {
  if (manualInputHeight !== null) {
    customInputHeight = clamp(manualInputHeight, 52, maxInputHeight());
    syncLayoutVars();
    return;
  }
  if (!input.value) {
    if (customInputHeight !== null) {
      customInputHeight = null;
      syncLayoutVars();
    }
    return;
  }
  customInputHeight = 52;
  syncLayoutVars();
  const autoLimit = Math.min(168, maxInputHeight());
  const next = clamp(input.scrollHeight, 52, autoLimit);
  customInputHeight = next > 52 ? next : null;
  syncLayoutVars();
}

declare function markdownit(options: { html: boolean }): {
  render(text: string): string;
  disable(rules: string[]): unknown;
};
const markdown = markdownit({ html: false });
markdown.disable(["image", "link", "autolink"]);

get("date").textContent = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "long",
  day: "numeric",
  weekday: "long",
}).format(new Date());

function effectiveDark(): boolean {
  const t = settings.theme ?? "system";
  return t === "dark" || (t === "system" && systemDark);
}

function applyThemeAttribute() {
  const dark = effectiveDark();
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  const toggleBtn = button("theme-toggle");
  toggleBtn.title = dark
    ? "当前：暗夜书斋（点击切换浅色）"
    : "当前：日间宣纸（点击切换暗夜）";
  toggleBtn.setAttribute(
    "aria-label",
    dark ? "切换到浅色模式" : "切换到暗夜书斋模式",
  );
}

function applyFontAttribute() {
  document.documentElement.dataset.font = settings.font === "sans" ? "sans" : "serif";
}

async function persistSettingsIfChanged() {
  const payload: Settings = {
    vault: settings.vault,
    endpoint: settings.endpoint,
    model: settings.model,
    theme: settings.theme ?? "system",
    font: settings.font ?? "serif",
  };
  const serialized = JSON.stringify(payload);
  if (serialized === lastSavedSettingsJson) return;
  lastSavedSettingsJson = serialized;
  await api.save(payload);
}

function setFontMode(next: FontMode) {
  settings.font = next;
  applyFontAttribute();
  void persistSettingsIfChanged();
  if (panelMode === "settings" && settingsTab === "model") {
    for (const btn of panel.querySelectorAll<HTMLButtonElement>(
      ".font-option",
    )) {
      btn.setAttribute("aria-pressed", String(btn.dataset.fontMode === next));
    }
  }
}

function setThemeMode(next: ThemeMode) {
  settings.theme = next;
  applyThemeAttribute();
  void persistSettingsIfChanged();
  if (panelMode === "settings" && settingsTab === "model") {
    for (const btn of panel.querySelectorAll<HTMLButtonElement>(
      ".theme-option",
    )) {
      btn.setAttribute("aria-pressed", String(btn.dataset.themeMode === next));
    }
  }
}

button("theme-toggle").onclick = () => {
  setThemeMode(effectiveDark() ? "light" : "dark");
};

button("toggle").onclick = () => {
  const closed = document.body.classList.toggle("reading");
  button("toggle").setAttribute("aria-expanded", String(!closed));
};
button("choose").onclick = () => button("vault").click();

function showError(message: string) {
  get("error").textContent = message;
  get("error").hidden = false;
}

function clearError() {
  get("error").hidden = true;
  get("error").textContent = "";
}

function setStage(text: string) {
  if (stageResetTimer !== undefined) {
    window.clearTimeout(stageResetTimer);
    stageResetTimer = undefined;
  }
  stageText = text;
  get("status").textContent = stageText || (busy ? "处理中…" : "");
}

function flashStage(text: string, ms = 1400) {
  setStage(text);
  stageResetTimer = window.setTimeout(() => {
    stageResetTimer = undefined;
    if (!working) setStage("");
  }, ms);
}

function makeIconSvg(d: string, viewBox = "0 0 24 24"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", viewBox);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", d);
  svg.append(path);
  return svg;
}

function paint() {
  get("vault-path").textContent = basename(settings.vault) || "选择笔记库";
  button("vault").title = settings.vault
    ? "切换笔记库 · " + settings.vault
    : "选择笔记库";
  button("choose").hidden = Boolean(settings.vault);
  button("choose").disabled = busy;
  get("heading").textContent = settings.vault ? session : "Noteweave";
  get("heading").title = session;
  get("hint").textContent = !settings.vault
    ? ""
    : mode === "study"
      ? "今天想学懂什么？"
      : mode === "search"
        ? "查找笔记中的字句"
        : mode === "draft"
          ? "添加素材，写下整理要求"
          : "写下此刻的想法";
  field("session-name").disabled = !settings.vault || busy;
  button("new-session-btn").disabled = !settings.vault || busy;
  button("new-session-btn").hidden = namingNewSession;
  get("session-form").hidden = !namingNewSession;
  get("current").textContent =
    panelMode === "proposals"
      ? "历史提案"
      : panelMode === "settings"
        ? "设置"
        : panelMode === "note" && previewNote
          ? previewNote.path
          : session;
  get("status").textContent = stageText || (busy ? "处理中…" : "");

  const stoppable = working && cancellableRun;
  const composeVisible = !panelMode && !proposal;
  button("stop-top").hidden = !stoppable || composeVisible;
  button("stop-top").disabled = !stoppable;

  const enabled = !busy && Boolean(settings.vault);
  button("vault").disabled = busy;
  button("open-settings").disabled = busy;
  button("open-settings").setAttribute(
    "aria-pressed",
    String(panelMode === "settings"),
  );
  button("open-proposals").disabled = !enabled;
  button("open-proposals").setAttribute(
    "aria-pressed",
    String(panelMode === "proposals"),
  );
  const studying = mode === "study";
  const complete = studying && lesson?.exchanges.at(-1)?.step.question === "";
  button("distill").textContent = studying ? "学习转笔记" : "讨论转笔记";
  button("distill").disabled =
    !enabled ||
    (studying ? !lesson?.exchanges.length : !feed.hasChildNodes());
  button("close-panel").hidden = !panelMode;
  button("close-panel").disabled = busy;
  button("attach").disabled = !enabled || studying || mode === "search";
  const scopeSelect = get<HTMLSelectElement>("scope");
  scopeSelect.hidden = !settings.vault || studying || mode === "draft";
  scopeSelect.disabled = !enabled;
  scopeSelect.classList.toggle("active", Boolean(selectedScope));
  get("draft-options").hidden = !settings.vault || mode !== "draft";
  get("examples").hidden =
    !settings.vault || mode !== "draft" || !exampleNotes.length;
  field("target-note").disabled = !enabled;
  button("clear-target").hidden = !targetNote.trim();
  button("clear-target").disabled = !enabled;
  const examplePicker = get<HTMLSelectElement>("example-picker");
  examplePicker.disabled =
    !enabled ||
    exampleNotes.length >= 8 ||
    !vaultTree.notes.some((n) => !exampleNotes.includes(n));

  const sendBtn = button("send");
  if (stoppable) {
    sendBtn.classList.add("stopping");
    sendBtn.disabled = false;
    sendBtn.setAttribute("aria-label", "停止");
    sendBtn.title = "停止当前任务";
  } else {
    sendBtn.classList.remove("stopping");
    sendBtn.disabled =
      !enabled ||
      (studying && (complete || !input.value.trim())) ||
      (!input.value.trim() && (!files.length || mode === "search"));
    const sendLabel = mode === "search" ? "搜索" : "发送";
    sendBtn.setAttribute("aria-label", sendLabel);
    sendBtn.title = sendLabel + " (Enter)";
  }

  input.placeholder = studying
    ? complete
      ? "本课已完成，可整理学习笔记"
      : lesson
        ? "写下你的答案和推理"
        : "输入笔记标题或想学懂的问题"
    : mode === "search"
      ? "输入检索词"
      : "输入问题或整理要求，支持拖入素材、粘贴截图";
  if (!settings.vault) input.placeholder = "选择本地笔记库后开始";
  if (proposal) input.placeholder = "输入修改意见，按回车修订";
  input.disabled = !enabled;
  for (const control of modes) {
    control.disabled = !enabled;
    control.setAttribute("aria-pressed", String(control.dataset.mode === mode));
  }
  for (const control of document.querySelectorAll<HTMLButtonElement>(
    "#proposal button, #session-form button",
  )) {
    control.disabled = !enabled;
  }
  const panelEnabled =
    !busy && (Boolean(settings.vault) || panelMode === "settings");
  for (const control of panel.querySelectorAll<
    HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement
  >("button, input, textarea")) {
    control.disabled = !panelEnabled;
  }
  if (enabled && panelMode === "settings" && settingsTab === "style") {
    syncStyleControls();
  }
  button("revise").disabled = !enabled || !input.value.trim();
}

function nextDefaultSessionName(): string {
  const existing = new Set([
    ...sessionMetas.map((m) => m.name),
    session,
  ]);
  if (!existing.has("新会话")) return "新会话";
  let idx = 2;
  while (existing.has(`新会话 ${idx}`)) idx++;
  return `新会话 ${idx}`;
}

function renderSessions() {
  const metaMap = new Map(sessionMetas.map((m) => [m.name, m]));
  if (!metaMap.has(session)) {
    metaMap.set(session, {
      name: session,
      turnCount: 0,
      hasLesson: Boolean(lesson),
      lessonCompleted: lesson?.exchanges.at(-1)?.step.question === "",
      updatedAt: 0,
    });
  }
  const ordered = [...metaMap.values()].sort((a, b) =>
    a.name.localeCompare(b.name, "zh-CN"),
  );

  get("sessions").replaceChildren(
    ...ordered.map((meta) => {
      const name = meta.name;
      const row = document.createElement("div");
      row.className = "session-item";
      if (!panelMode && name === session) row.classList.add("active");

      if (editingSession === name) {
        const form = document.createElement("form");
        form.className = "session-rename-form";
        const editInput = document.createElement("input");
        editInput.className = "session-rename-input";
        editInput.value = name;
        editInput.maxLength = 80;
        editInput.setAttribute("aria-label", "重命名会话 " + name);
        let settled = false;
        const cancelRename = () => {
          if (settled) return;
          settled = true;
          editingSession = null;
          renderSessions();
        };
        const submitRename = () => {
          if (settled) return;
          settled = true;
          const next = editInput.value.trim();
          editingSession = null;
          if (!next || next === name) {
            renderSessions();
            return;
          }
          void work(async () => {
            await json("rename-session", name, next);
            if (session === name) session = next;
            sessionMetas = await json<SessionMeta[]>("sessions-meta");
            renderSessions();
            paint();
          });
        };
        editInput.onkeydown = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancelRename();
          }
        };
        editInput.onblur = () => {
          window.setTimeout(() => {
            if (editingSession === name) cancelRename();
          }, 120);
        };
        form.onsubmit = (event) => {
          event.preventDefault();
          submitRename();
        };
        form.append(editInput);
        row.append(form);
        queueMicrotask(() => {
          editInput.focus();
          editInput.select();
        });
        return row;
      }

      if (confirmDeleteSession === name) {
        const confirmBar = document.createElement("div");
        confirmBar.className = "session-confirm";
        const label = document.createElement("span");
        label.className = "session-confirm-text";
        label.textContent = `删除「${name}」？`;
        label.title = `删除「${name}」（不删笔记正文）`;
        const actions = document.createElement("div");
        actions.className = "session-confirm-actions";
        const yesBtn = document.createElement("button");
        yesBtn.type = "button";
        yesBtn.className = "session-confirm-del";
        yesBtn.textContent = "删除";
        yesBtn.onclick = () => {
          confirmDeleteSession = null;
          void work(async () => {
            await json("delete-session", name);
            sessionMetas = await json<SessionMeta[]>("sessions-meta");
            if (session === name) {
              session = sessionMetas[0]?.name ?? "日常";
              if (mode === "study") mode = "chat";
              await restore();
            } else {
              renderSessions();
              paint();
            }
          });
        };
        const noBtn = document.createElement("button");
        noBtn.type = "button";
        noBtn.textContent = "取消";
        noBtn.onclick = () => {
          confirmDeleteSession = null;
          renderSessions();
        };
        actions.append(yesBtn, noBtn);
        confirmBar.append(label, actions);
        row.append(confirmBar);
        return row;
      }

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "session-select";
      selectBtn.setAttribute(
        "aria-pressed",
        String(!panelMode && name === session),
      );
      const titleSpan = document.createElement("span");
      titleSpan.className = "session-title";
      titleSpan.textContent = name;
      titleSpan.title = name;
      selectBtn.append(titleSpan);

      if (meta.hasLesson) {
        const badge = document.createElement("span");
        badge.className =
          "session-badge" + (meta.lessonCompleted ? " done" : "");
        badge.textContent = meta.lessonCompleted ? "已学" : "学";
        badge.title = meta.lessonCompleted ? "含已完成学习记录" : "含进行中学习课程";
        selectBtn.append(badge);
      }

      selectBtn.onclick = () => {
        if (working) return;
        editingSession = null;
        confirmDeleteSession = null;
        void work(async () => {
          closePanel();
          session = name;
          await restore();
        });
      };

      const actions = document.createElement("div");
      actions.className = "session-actions";
      const renameBtn = document.createElement("button");
      renameBtn.type = "button";
      renameBtn.className = "session-icon-btn";
      renameBtn.setAttribute("aria-label", "重命名会话 " + name);
      renameBtn.title = "重命名";
      renameBtn.append(
        makeIconSvg(
          "M4 20h4l10.5-10.5a2 2 0 0 0-4-4L4 16v4zM13.5 6.5l4 4",
        ),
      );
      renameBtn.onclick = (event) => {
        event.stopPropagation();
        if (working) return;
        confirmDeleteSession = null;
        editingSession = name;
        renderSessions();
      };

      const deleteBtn = document.createElement("button");
      deleteBtn.type = "button";
      deleteBtn.className = "session-icon-btn danger";
      deleteBtn.setAttribute("aria-label", "删除会话 " + name);
      deleteBtn.title = "删除会话";
      deleteBtn.append(makeIconSvg("M6 6l12 12M18 6 6 18"));
      deleteBtn.onclick = (event) => {
        event.stopPropagation();
        if (working) return;
        editingSession = null;
        confirmDeleteSession = name;
        renderSessions();
      };

      actions.append(renameBtn, deleteBtn);
      row.append(selectBtn, actions);
      return row;
    }),
  );
}

function renderExamplePicker() {
  const picker = get<HTMLSelectElement>("example-picker");
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent =
    exampleNotes.length >= 8 ? "最多选择 8 篇范例" : "＋ 选择库内范例…";
  const choices = vaultTree.notes
    .filter((notePath) => !exampleNotes.includes(notePath))
    .map((notePath) => {
      const option = document.createElement("option");
      option.value = notePath;
      option.textContent = notePath;
      return option;
    });
  picker.replaceChildren(placeholder, ...choices);
  picker.value = "";
}

function renderExamples() {
  get("examples").replaceChildren(
    ...exampleNotes.map((notePath, index) => {
      const chip = document.createElement("div");
      chip.className = "example-chip";
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "example-open";
      openBtn.textContent = "范例：" + notePath;
      openBtn.title = "点击速览 " + notePath;
      openBtn.onclick = () => {
        if (!working) void openNotePreview(notePath);
      };
      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "example-remove";
      removeBtn.textContent = "×";
      removeBtn.setAttribute("aria-label", "移除范例 " + notePath);
      removeBtn.onclick = () => {
        if (!working) {
          exampleNotes.splice(index, 1);
          renderExamplePicker();
          renderExamples();
          paint();
        }
      };
      chip.append(openBtn, removeBtn);
      return chip;
    }),
  );
}

function renderTreeControls() {
  const scopeSelect = get<HTMLSelectElement>("scope");
  if (selectedScope && !vaultTree.dirs.includes(selectedScope)) {
    selectedScope = "";
  }
  const allOption = document.createElement("option");
  allOption.value = "";
  allOption.textContent = "全部目录";
  const dirOptions = vaultTree.dirs.map((dir) => {
    const option = document.createElement("option");
    option.value = dir;
    option.textContent = dir;
    return option;
  });
  scopeSelect.replaceChildren(allOption, ...dirOptions);
  scopeSelect.value = selectedScope;

  get("vault-notes").replaceChildren(
    ...vaultTree.notes.map((notePath) => {
      const option = document.createElement("option");
      option.value = notePath;
      return option;
    }),
  );
  exampleNotes = exampleNotes
    .filter((n) => vaultTree.notes.includes(n))
    .slice(0, 8);
  renderExamplePicker();
  renderExamples();
}

async function refreshTree() {
  vaultTree = settings.vault
    ? await json<VaultTree>("tree")
    : { dirs: [], notes: [] };
  renderTreeControls();
}

function closePanel() {
  panelMode = null;
  previewNote = null;
  previewQuote = "";
  panel.hidden = true;
  panel.replaceChildren();
}

function syncStyleControls() {
  const count = styleSelected.size;
  const countEl = panel.querySelector(".picker-count");
  if (countEl) countEl.textContent = `已选 ${count} / 8 篇`;
  for (const box of panel.querySelectorAll<HTMLInputElement>(
    '.note-picker input[type="checkbox"]',
  )) {
    box.disabled = count >= 8 && !box.checked;
  }
  const learnBtn = panel.querySelector<HTMLButtonElement>("#learn-style-btn");
  if (learnBtn) learnBtn.disabled = count < 1 || count > 8;
}

function renderProposalsPanel(items: ProposalSummary[]) {
  const head = document.createElement("div");
  head.className = "panel-head";
  const h2 = document.createElement("h2");
  h2.textContent = "历史提案";
  const desc = document.createElement("p");
  desc.textContent =
    "保存在 .note-agent/proposals/ 中，可随时回看差异、修订或写入。";
  head.append(h2, desc);

  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "panel-empty";
    empty.textContent =
      "暂无历史提案。在「对话」「学习」或「整理素材」中生成的修改提案会保留在这里。";
    panel.replaceChildren(head, empty);
    return;
  }

  const list = document.createElement("div");
  list.className = "panel-list";
  const fmt = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  for (const item of items) {
    const card = document.createElement("div");
    card.className = "panel-item";
    const row = document.createElement("div");
    row.className = "panel-item-head";
    const title = document.createElement("div");
    title.className = "panel-item-title";
    title.textContent = item.exportOnly
      ? (item.destination === "desktop" ? "系统桌面 · " : "导出 · ") +
        item.target
      : item.target;
    const statusInfo = proposalStatusLabels[item.status] ?? {
      text: item.status,
      cls: "",
    };
    const badge = document.createElement("span");
    badge.className = "badge " + statusInfo.cls;
    badge.textContent = statusInfo.text;
    const time = document.createElement("span");
    time.className = "panel-item-meta";
    time.textContent = fmt.format(new Date(item.updatedAt));
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.textContent = "查看差异";
    openBtn.onclick = () =>
      void work(async () => {
        const loaded = await json<Proposal>("show", item.id);
        closePanel();
        showProposal(loaded);
        renderSessions();
      });
    row.append(title, badge, time, openBtn);
    const reason = document.createElement("div");
    reason.className = "panel-item-meta";
    reason.textContent = item.reason || "未填写修改理由";
    card.append(row, reason);
    list.append(card);
  }
  panel.replaceChildren(head, list);
}

function renderStyleContent(container: HTMLElement) {
  const currentSection = document.createElement("div");
  const currentTitle = document.createElement("h3");
  currentTitle.textContent = "当前风格画像（.note-agent/style.md）";
  currentSection.append(currentTitle);

  if (styleEditing) {
    const editor = document.createElement("textarea");
    editor.className = "style-editor";
    editor.rows = 9;
    editor.value = styleText;
    editor.placeholder = "用 Markdown 写下你的结构、记法、语气或数学符号偏好…";
    const actions = document.createElement("div");
    actions.className = "panel-actions";
    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "primary";
    saveBtn.textContent = "保存修改";
    saveBtn.onclick = () =>
      void work(async () => {
        const res = await json<{ style: string }>("save-style", editor.value);
        styleText = res.style;
        styleEditing = false;
        renderSettingsPanel();
      });
    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = "取消";
    cancelBtn.onclick = () => {
      styleEditing = false;
      renderSettingsPanel();
      paint();
    };
    actions.append(saveBtn, cancelBtn);
    currentSection.append(editor, actions);
  } else if (styleText.trim()) {
    const preview = document.createElement("div");
    preview.className = "prose style-preview";
    try {
      preview.innerHTML = markdown.render(styleText);
    } catch {
      preview.className = "plain style-preview";
      preview.textContent = styleText;
    }
    const actions = document.createElement("div");
    actions.className = "panel-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.textContent = "编辑指南";
    editBtn.onclick = () => {
      styleEditing = true;
      renderSettingsPanel();
      paint();
    };
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "danger-link";
    clearBtn.textContent = "清空";
    clearBtn.onclick = () =>
      void work(async () => {
        const res = await json<{ style: string }>("save-style", "");
        styleText = res.style;
        renderSettingsPanel();
      });
    actions.append(editBtn, clearBtn);
    currentSection.append(preview, actions);
  } else {
    const empty = document.createElement("p");
    empty.className = "panel-empty";
    empty.textContent =
      "尚未设置风格指南。你可以从下方的亲写笔记中提炼，也可以直接手写。";
    const actions = document.createElement("div");
    actions.className = "panel-actions";
    const writeBtn = document.createElement("button");
    writeBtn.type = "button";
    writeBtn.textContent = "手动编写";
    writeBtn.onclick = () => {
      styleEditing = true;
      renderSettingsPanel();
      paint();
    };
    actions.append(writeBtn);
    currentSection.append(empty, actions);
  }

  const learnSection = document.createElement("div");
  learnSection.className = "panel-section";
  const learnTitle = document.createElement("h3");
  learnTitle.textContent = "从亲写笔记归纳风格（1–8 篇）";
  const pickerBar = document.createElement("div");
  pickerBar.className = "picker-bar";
  const filterInput = document.createElement("input");
  filterInput.type = "search";
  filterInput.placeholder = "筛选库内笔记…";
  filterInput.value = styleFilter;
  const countEl = document.createElement("span");
  countEl.className = "picker-count";
  pickerBar.append(filterInput, countEl);

  const pickerList = document.createElement("div");
  pickerList.className = "note-picker";
  const renderRows = () => {
    const q = styleFilter.trim().toLowerCase();
    const matched = vaultTree.notes.filter((n) => n.toLowerCase().includes(q));
    if (!matched.length) {
      const empty = document.createElement("div");
      empty.className = "panel-empty";
      empty.textContent = vaultTree.notes.length
        ? "没有匹配的笔记路径"
        : "当前笔记库中尚无 Markdown 笔记";
      pickerList.replaceChildren(empty);
      return;
    }
    pickerList.replaceChildren(
      ...matched.map((notePath) => {
        const row = document.createElement("label");
        row.className = "pick-row";
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = styleSelected.has(notePath);
        cb.onchange = () => {
          if (cb.checked) {
            if (styleSelected.size < 8) styleSelected.add(notePath);
            else cb.checked = false;
          } else {
            styleSelected.delete(notePath);
          }
          syncStyleControls();
        };
        const text = document.createElement("span");
        text.textContent = notePath;
        row.append(cb, text);
        return row;
      }),
    );
    syncStyleControls();
  };
  filterInput.oninput = () => {
    styleFilter = filterInput.value;
    renderRows();
  };

  const learnActions = document.createElement("div");
  learnActions.className = "panel-actions";
  const learnBtn = document.createElement("button");
  learnBtn.type = "button";
  learnBtn.id = "learn-style-btn";
  learnBtn.className = "primary";
  learnBtn.textContent = "从所选笔记生成风格指南";
  learnBtn.onclick = () =>
    void work(
      async () => {
        const chosen = [...styleSelected];
        const res = await json<{ style: string }>("learn-style", ...chosen);
        styleText = res.style;
        styleEditing = false;
        renderSettingsPanel();
      },
      { cancellable: true, initialStage: "读取范例笔记" },
    );
  learnActions.append(learnBtn);

  learnSection.append(learnTitle, pickerBar, pickerList, learnActions);
  container.replaceChildren(currentSection, learnSection);
  renderRows();
  syncStyleControls();
}

function renderMemoryContent(container: HTMLElement) {
  const form = document.createElement("form");
  form.className = "memory-form";
  const scopeList = document.createElement("datalist");
  scopeList.id = "memory-scopes";
  for (const s of ["全局", ...vaultTree.dirs]) {
    const opt = document.createElement("option");
    opt.value = s;
    scopeList.append(opt);
  }
  const scopeLabel = document.createElement("label");
  scopeLabel.className = "memory-scope-field";
  scopeLabel.textContent = "适用范围";
  const scopeInput = document.createElement("input");
  scopeInput.setAttribute("list", "memory-scopes");
  scopeInput.placeholder = "全局 或 子目录/主题";
  scopeLabel.append(scopeInput);

  const ruleLabel = document.createElement("label");
  ruleLabel.className = "memory-rule-field";
  ruleLabel.textContent = "偏好或约定";
  const ruleInput = document.createElement("input");
  ruleInput.placeholder = "例如：先写适用条件，再给出推导和复杂度";
  ruleInput.required = true;
  ruleLabel.append(ruleInput);

  const addBtn = document.createElement("button");
  addBtn.type = "submit";
  addBtn.className = "primary";
  addBtn.textContent = "添加记忆";
  form.append(scopeLabel, ruleLabel, addBtn, scopeList);
  form.onsubmit = (event) => {
    event.preventDefault();
    const rule = ruleInput.value.trim();
    if (!rule) return;
    const scope = scopeInput.value.trim() || "全局";
    void work(async () => {
      await json("remember", scope, rule);
      memoryItems = await json<MemoryEntry[]>("memory");
      renderSettingsPanel();
    });
  };

  if (!memoryItems.length) {
    const empty = document.createElement("p");
    empty.className = "panel-empty";
    empty.textContent =
      "暂无长期记忆。你可以在上方手动添加，或在对话中直接说明偏好。";
    container.replaceChildren(form, empty);
    return;
  }

  const list = document.createElement("div");
  list.className = "panel-list";
  const fmt = new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
  });
  for (const item of memoryItems) {
    const card = document.createElement("div");
    card.className = "panel-item";
    const row = document.createElement("div");
    row.className = "panel-item-head";
    const scopeBadge = document.createElement("span");
    scopeBadge.className = "badge";
    scopeBadge.textContent = item.scope || "全局";
    row.append(scopeBadge);
    if (item.category && memoryCategoryLabels[item.category]) {
      const catBadge = document.createElement("span");
      catBadge.className = "badge badge-export";
      catBadge.textContent = memoryCategoryLabels[item.category];
      row.append(catBadge);
    }
    const spacer = document.createElement("span");
    spacer.className = "panel-item-title";
    row.append(spacer);
    if (item.updatedAt) {
      const ts = Date.parse(item.updatedAt);
      if (Number.isFinite(ts)) {
        const meta = document.createElement("span");
        meta.className = "panel-item-meta";
        meta.textContent = fmt.format(new Date(ts));
        row.append(meta);
      }
    }
    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "danger-link";
    removeBtn.textContent = "移除";
    removeBtn.onclick = () =>
      void work(async () => {
        await json("forget", item.id);
        memoryItems = await json<MemoryEntry[]>("memory");
        renderSettingsPanel();
      });
    row.append(removeBtn);
    const body = document.createElement("div");
    body.className = "panel-item-body";
    body.textContent = item.rule;
    card.append(row, body);
    list.append(card);
  }
  container.replaceChildren(form, list);
}

function renderModelSettingsContent(container: HTMLElement) {
  const form = document.createElement("div");
  form.className = "model-settings-form";

  const themeGroup = document.createElement("div");
  themeGroup.className = "settings-field";
  const themeLabel = document.createElement("span");
  themeLabel.className = "settings-field-label";
  themeLabel.textContent = "外观主题";
  const themeSegment = document.createElement("div");
  themeSegment.className = "theme-segment";
  const themeOptions: Array<{ id: ThemeMode; label: string }> = [
    { id: "light", label: "浅色 · 日间宣纸" },
    { id: "dark", label: "暗夜 · 书斋星月" },
    { id: "system", label: "跟随系统" },
  ];
  const activeTheme = settings.theme ?? "system";
  for (const opt of themeOptions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "theme-option";
    btn.dataset.themeMode = opt.id;
    btn.textContent = opt.label;
    btn.setAttribute("aria-pressed", String(activeTheme === opt.id));
    btn.onclick = () => setThemeMode(opt.id);
    themeSegment.append(btn);
  }
  themeGroup.append(themeLabel, themeSegment);

  const fontGroup = document.createElement("div");
  fontGroup.className = "settings-field";
  const fontLabel = document.createElement("span");
  fontLabel.className = "settings-field-label";
  fontLabel.textContent = "正文字体";
  const fontSegment = document.createElement("div");
  fontSegment.className = "theme-segment";
  const fontOptions: Array<{ id: FontMode; label: string }> = [
    { id: "serif", label: "书卷衬线 · 温润沉浸" },
    { id: "sans", label: "现代无衬线 · 中英混排清爽" },
  ];
  const activeFont = settings.font === "sans" ? "sans" : "serif";
  for (const opt of fontOptions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "theme-option font-option";
    btn.dataset.fontMode = opt.id;
    btn.textContent = opt.label;
    btn.setAttribute("aria-pressed", String(activeFont === opt.id));
    btn.onclick = () => setFontMode(opt.id);
    fontSegment.append(btn);
  }
  fontGroup.append(fontLabel, fontSegment);

  const makeField = (
    labelText: string,
    value: string,
    type: "url" | "text" | "password",
    placeholder: string,
    onChange: (next: string) => void,
    extraButton?: HTMLButtonElement,
  ) => {
    const wrap = document.createElement("label");
    wrap.className = "settings-field";
    const title = document.createElement("span");
    title.className = "settings-field-label";
    title.textContent = labelText;
    const row = document.createElement("div");
    row.className = "settings-field-row";
    const el = document.createElement("input");
    el.type = type;
    el.value = value;
    el.placeholder = placeholder;
    if (type === "password") el.autocomplete = "off";
    el.oninput = () => onChange(el.value);
    el.onchange = () => {
      if (type !== "password") void persistSettingsIfChanged();
    };
    row.append(el);
    if (extraButton) row.append(extraButton);
    wrap.append(title, row);
    return { wrap, input: el };
  };

  const endpointField = makeField(
    "服务地址",
    settings.endpoint,
    "url",
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
    (val) => {
      settings.endpoint = val.trim();
    },
  );
  const modelField = makeField(
    "模型名称",
    settings.model,
    "text",
    "qwen3.8-max",
    (val) => {
      settings.model = val.trim();
    },
  );

  const toggleBtn = document.createElement("button");
  toggleBtn.type = "button";
  toggleBtn.textContent = showApiKey ? "隐藏" : "显示";
  const keyField = makeField(
    "API Key（本次窗口有效）",
    apiKey,
    showApiKey ? "text" : "password",
    "输入 API Key",
    (val) => {
      apiKey = val;
    },
    toggleBtn,
  );
  toggleBtn.onclick = () => {
    showApiKey = !showApiKey;
    keyField.input.type = showApiKey ? "text" : "password";
    toggleBtn.textContent = showApiKey ? "隐藏" : "显示";
  };

  const hint = document.createElement("p");
  hint.className = "settings-hint";
  hint.textContent =
    "默认兼容阿里云百炼与 OpenAI Chat Completions 接口；API Key 仅保存在当前窗口内存中，不会写入配置文件。";

  form.append(
    themeGroup,
    fontGroup,
    endpointField.wrap,
    modelField.wrap,
    keyField.wrap,
    hint,
  );
  container.replaceChildren(form);
}

function renderNeedVaultNotice(container: HTMLElement) {
  const empty = document.createElement("p");
  empty.className = "panel-empty";
  empty.textContent =
    "请先打开一个本地笔记库，即可管理该库的写作风格指南与长期记忆。";
  const actions = document.createElement("div");
  actions.className = "panel-actions";
  const chooseBtn = document.createElement("button");
  chooseBtn.type = "button";
  chooseBtn.className = "primary";
  chooseBtn.textContent = "选择笔记库";
  chooseBtn.onclick = () => button("vault").click();
  actions.append(chooseBtn);
  container.replaceChildren(empty, actions);
}

function renderSettingsPanel() {
  const head = document.createElement("div");
  head.className = "panel-head";
  const h2 = document.createElement("h2");
  h2.textContent = "设置";
  const desc = document.createElement("p");
  desc.textContent =
    "外观与模型服务配置随应用保存；风格指南与长期记忆保存在当前笔记库的 .note-agent/ 中。";
  head.append(h2, desc);

  const tabs = document.createElement("div");
  tabs.className = "settings-tabs";
  tabs.setAttribute("role", "tablist");
  const tabSpecs: Array<{ id: SettingsTab; label: string }> = [
    { id: "model", label: "外观与模型" },
    { id: "style", label: "风格指南" },
    { id: "memory", label: "长期记忆" },
  ];
  for (const spec of tabSpecs) {
    const tabBtn = document.createElement("button");
    tabBtn.type = "button";
    tabBtn.className = "tab-btn";
    tabBtn.textContent = spec.label;
    tabBtn.setAttribute("aria-pressed", String(settingsTab === spec.id));
    tabBtn.onclick = () => void switchSettingsTab(spec.id);
    tabs.append(tabBtn);
  }

  const body = document.createElement("div");
  if (settingsTab === "model") {
    renderModelSettingsContent(body);
  } else if (!settings.vault) {
    renderNeedVaultNotice(body);
  } else if (settingsTab === "style") {
    renderStyleContent(body);
  } else {
    renderMemoryContent(body);
  }
  panel.replaceChildren(head, tabs, body);
}

async function switchSettingsTab(next: SettingsTab) {
  if (settingsTab === next && panelMode === "settings") return;
  await work(async () => {
    settingsTab = next;
    if (settings.vault) {
      if (next === "style") {
        const [, res] = await Promise.all([
          refreshTree(),
          json<{ style: string }>("style"),
        ]);
        styleText = res.style;
        styleEditing = false;
        styleFilter = "";
        styleSelected.clear();
      } else if (next === "memory") {
        const [, items] = await Promise.all([
          refreshTree(),
          json<MemoryEntry[]>("memory"),
        ]);
        memoryItems = items;
      }
    }
    renderSettingsPanel();
  });
}

async function openPanel(
  next: Exclude<PanelMode, null | "note">,
  preferredTab?: SettingsTab,
) {
  if (panelMode === next && (!preferredTab || settingsTab === preferredTab)) {
    closePanel();
    renderSessions();
    paint();
    return;
  }
  await work(async () => {
    if (next === "proposals") {
      const items = await json<ProposalSummary[]>("proposals");
      showProposal();
      panelMode = next;
      panel.hidden = false;
      renderSessions();
      renderProposalsPanel(items);
    } else {
      const tab = preferredTab ?? settingsTab;
      if (settings.vault && tab === "style") {
        const [, res] = await Promise.all([
          refreshTree(),
          json<{ style: string }>("style"),
        ]);
        styleText = res.style;
        styleEditing = false;
        styleFilter = "";
        styleSelected.clear();
      } else if (settings.vault && tab === "memory") {
        const [, items] = await Promise.all([
          refreshTree(),
          json<MemoryEntry[]>("memory"),
        ]);
        memoryItems = items;
      }
      showProposal();
      panelMode = "settings";
      settingsTab = tab;
      panel.hidden = false;
      renderSessions();
      renderSettingsPanel();
    }
  });
}

function collectTextNodes(container: HTMLElement): Text[] {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  let cur = walker.nextNode();
  while (cur) {
    if (cur instanceof Text && cur.nodeValue) nodes.push(cur);
    cur = walker.nextNode();
  }
  return nodes;
}

function buildCollapsedIndex(nodes: Text[]) {
  let text = "";
  const offsets: Array<{ node: Text; offset: number }> = [];
  let prevSpace = true;
  for (const node of nodes) {
    const val = node.nodeValue ?? "";
    for (let i = 0; i < val.length; i++) {
      const ch = val[i];
      if (/\s/.test(ch)) {
        if (!prevSpace) {
          text += " ";
          offsets.push({ node, offset: i });
          prevSpace = true;
        }
      } else {
        text += ch;
        offsets.push({ node, offset: i });
        prevSpace = false;
      }
    }
  }
  return { text, offsets };
}

function buildCoreCharIndex(nodes: Text[]) {
  const keepRe = /[\p{L}\p{N}]/u;
  let text = "";
  const offsets: Array<{ node: Text; offset: number }> = [];
  for (const node of nodes) {
    const val = node.nodeValue ?? "";
    for (let i = 0; i < val.length; i++) {
      const ch = val[i];
      if (keepRe.test(ch)) {
        text += ch.toLowerCase();
        offsets.push({ node, offset: i });
      }
    }
  }
  return { text, offsets };
}

function wrapMatchedSpan(
  startRef: { node: Text; offset: number },
  endRef: { node: Text; offset: number },
): HTMLElement | null {
  try {
    const range = document.createRange();
    range.setStart(startRef.node, startRef.offset);
    range.setEnd(endRef.node, endRef.offset + 1);
    const nodesInRange: Text[] = [];
    const walker = document.createTreeWalker(
      range.commonAncestorContainer,
      NodeFilter.SHOW_TEXT,
    );
    let cur = walker.currentNode;
    if (cur instanceof Text && range.intersectsNode(cur)) {
      nodesInRange.push(cur);
    }
    let next = walker.nextNode();
    while (next) {
      if (next instanceof Text && range.intersectsNode(next)) {
        nodesInRange.push(next);
      }
      next = walker.nextNode();
    }
    let firstMark: HTMLElement | null = null;
    for (const node of nodesInRange) {
      const len = node.nodeValue?.length ?? 0;
      if (!len) continue;
      const from = node === startRef.node ? startRef.offset : 0;
      const to = node === endRef.node ? endRef.offset + 1 : len;
      if (from >= to) continue;
      const piece = node.splitText(from);
      if (to - from < piece.length) piece.splitText(to - from);
      const mark = document.createElement("mark");
      mark.className = "note-cite-highlight";
      piece.parentNode?.insertBefore(mark, piece);
      mark.append(piece);
      firstMark ??= mark;
    }
    return firstMark;
  } catch {
    return null;
  }
}

function highlightQuoteInProse(container: HTMLElement, rawQuote: string) {
  const quote = rawQuote.trim();
  if (!quote) return;
  const nodes = collectTextNodes(container);
  if (!nodes.length) return;

  const collapsed = buildCollapsedIndex(nodes);
  const needle = quote.replace(/\s+/g, " ");
  let idx = collapsed.text.indexOf(needle);
  if (idx >= 0 && needle.length > 0) {
    const mark = wrapMatchedSpan(
      collapsed.offsets[idx],
      collapsed.offsets[idx + needle.length - 1],
    );
    mark?.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  const core = buildCoreCharIndex(nodes);
  const coreNeedle = quote
    .replace(/[^\p{L}\p{N}]+/gu, "")
    .toLowerCase();
  if (!coreNeedle) return;
  idx = core.text.indexOf(coreNeedle);
  if (idx < 0 && coreNeedle.length > 24) {
    idx = core.text.indexOf(coreNeedle.slice(0, 24));
  }
  if (idx >= 0) {
    const len =
      core.text.indexOf(coreNeedle) === idx
        ? coreNeedle.length
        : Math.min(24, coreNeedle.length);
    const mark = wrapMatchedSpan(
      core.offsets[idx],
      core.offsets[idx + len - 1],
    );
    mark?.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

function renderNotePreviewPanel(noteData: NoteContent, quote: string) {
  const head = document.createElement("div");
  head.className = "panel-head note-preview-head";

  const meta = document.createElement("div");
  meta.className = "note-preview-meta";
  const h2 = document.createElement("h2");
  h2.textContent = basename(noteData.path);
  const sub = document.createElement("p");
  sub.textContent = noteData.path + " · 只读速览";
  meta.append(h2, sub);

  const actions = document.createElement("div");
  actions.className = "note-preview-actions";
  const askBtn = document.createElement("button");
  askBtn.type = "button";
  askBtn.textContent = "围绕此篇提问";
  askBtn.onclick = () => {
    const pathRef = noteData.path;
    closePanel();
    showProposal();
    mode = "chat";
    input.value = `请结合笔记《${pathRef}》：`;
    renderSessions();
    paint();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };

  const studyBtn = document.createElement("button");
  studyBtn.type = "button";
  studyBtn.className = "primary";
  studyBtn.textContent = "围绕此篇学习";
  studyBtn.onclick = () => {
    const pathRef = noteData.path;
    const stem = basename(pathRef).replace(/\.md$/i, "");
    void work(async () => {
      closePanel();
      showProposal();
      if (lesson) {
        session = `学习 · ${stem}`.slice(0, 80);
      }
      mode = "study";
      await restore(false);
      input.value = pathRef;
      paint();
      input.focus();
      input.setSelectionRange(0, input.value.length);
    });
  };
  actions.append(askBtn, studyBtn);
  head.append(meta, actions);

  const body = document.createElement("div");
  body.className = "prose note-preview-body";
  try {
    body.innerHTML = markdown.render(noteData.body);
  } catch {
    body.className = "plain note-preview-body";
    body.textContent = noteData.body;
  }

  panel.replaceChildren(head, body);
  panel.scrollTop = 0;
  if (quote.trim()) {
    requestAnimationFrame(() => highlightQuoteInProse(body, quote));
  }
}

async function openNotePreview(relPath: string, quote = "") {
  if (!settings.vault) return;
  await work(async () => {
    const loaded = await json<NoteContent>("read-note", relPath);
    showProposal();
    previewNote = loaded;
    previewQuote = quote;
    panelMode = "note";
    panel.hidden = false;
    renderSessions();
    renderNotePreviewPanel(loaded, previewQuote);
  });
}

function renderFiles() {
  get("attachments").replaceChildren(
    ...files.map((file, index) => {
      const chip = document.createElement("div");
      chip.className = "attachment-chip";
      const name = document.createElement("span");
      name.className = "attachment-name";
      name.textContent = basename(file);
      name.title = file;
      chip.append(name);

      if (/\.(pdf|pptx|ppt)$/i.test(file)) {
        const sep = document.createElement("span");
        sep.className = "page-sep";
        sep.textContent = "·";
        const pageInput = document.createElement("input");
        pageInput.type = "text";
        pageInput.className = "page-range-input";
        pageInput.placeholder = "全部页";
        pageInput.title = "可选填写页码范围，例如 1-15 或 3, 8-12";
        pageInput.setAttribute("aria-label", basename(file) + " 页码范围");
        pageInput.value = filePages[file] ?? "";
        pageInput.oninput = () => {
          filePages[file] = pageInput.value;
        };
        pageInput.onkeydown = (event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            input.focus();
          }
        };
        chip.append(sep, pageInput);
      }

      const removeBtn = document.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "chip-remove";
      removeBtn.textContent = "×";
      removeBtn.setAttribute("aria-label", "移除 " + basename(file));
      removeBtn.onclick = () => {
        if (!working) {
          files.splice(index, 1);
          delete filePages[file];
          renderFiles();
          paint();
        }
      };
      chip.append(removeBtn);
      return chip;
    }),
  );
}

function attachIncomingPaths(incomingPaths: string[]) {
  const accepted: string[] = [];
  const rejected: string[] = [];
  for (const p of incomingPaths) {
    if (!p) continue;
    if (isSupportedAttachment(p)) accepted.push(p);
    else rejected.push(basename(p));
  }
  if (accepted.length) {
    if (panelMode) closePanel();
    if (mode === "study" || mode === "search") mode = "chat";
    files = [...new Set([...files, ...accepted])];
    renderFiles();
    renderSessions();
    paint();
    input.focus();
  }
  if (rejected.length) {
    showError("暂不支持挂载此格式：" + rejected.join("、"));
  } else if (accepted.length) {
    clearError();
  }
}

function showProposal(next?: Proposal) {
  proposal = next;
  get("proposal").hidden = !next;
  if (!next) return;
  get("proposal-title").textContent = next.exportOnly
    ? next.destination === "desktop"
      ? "系统桌面 · " + next.target
      : "导出 · " + next.target
    : "笔记库 · " + next.target;
  get("reason").textContent = next.reason;
  const diff = get("diff");
  const fragment = document.createDocumentFragment();
  const rows = next.diff.split("\n");
  const headerEnd = rows.findIndex((row) => row.startsWith("@@ "));
  for (const row of rows.slice(Math.max(0, headerEnd))) {
    const span = document.createElement("span");
    span.className = row.startsWith("+")
      ? "addition"
      : row.startsWith("-")
        ? "deletion"
        : "";
    span.textContent = row + "\n";
    if (row.startsWith("@@ ")) span.className = "location";
    fragment.append(span);
  }
  diff.replaceChildren(fragment);
  diff.scrollTop = 0;
  button("apply").hidden = next.exportOnly === true;
}

function line(name: string, text: string) {
  const article = document.createElement("article");
  const label = document.createElement("h3");
  const body = document.createElement("div");
  label.textContent = name;
  if (name === "笔记助手" || name === "老师") {
    body.className = "prose";
    try {
      body.innerHTML = markdown.render(text);
    } catch {
      body.className = "plain";
      body.textContent = text;
    }
  } else {
    body.className = "plain";
    body.textContent = text;
  }
  article.append(label, body);
  feed.append(article);
  article.scrollIntoView({
    block: article.offsetHeight > feed.clientHeight ? "start" : "nearest",
  });
}

function renderAssistantMessage(
  answer: string,
  citations: Citation[],
  sources: string[] = [],
  toolPrefix?: string,
) {
  const article = document.createElement("article");
  const label = document.createElement("h3");
  label.textContent = toolPrefix ? `笔记助手 · ${toolPrefix}` : "笔记助手";
  const body = document.createElement("div");
  body.className = "prose";
  try {
    body.innerHTML = markdown.render(answer);
  } catch {
    body.className = "plain";
    body.textContent = answer;
  }
  article.append(label, body);

  if (citations.length) {
    const list = document.createElement("div");
    list.className = "citation-list";
    for (const c of citations) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "citation-chip";
      chip.title = "点击打开笔记原文并高亮引用";
      const pathEl = document.createElement("span");
      pathEl.className = "citation-path";
      pathEl.textContent = c.path;
      const quoteEl = document.createElement("span");
      quoteEl.className = "citation-quote";
      quoteEl.textContent = "「" + c.quote + "」";
      chip.append(pathEl, quoteEl);
      chip.onclick = () => {
        if (!working) void openNotePreview(c.path, c.quote);
      };
      list.append(chip);
    }
    article.append(list);
  }

  if (sources.length) {
    const src = document.createElement("div");
    src.className = "message-sources";
    src.textContent = "素材：" + sources.join("、");
    article.append(src);
  }

  feed.append(article);
  article.scrollIntoView({
    block: article.offsetHeight > feed.clientHeight ? "start" : "nearest",
  });
}

function renderSearchResults(
  queryText: string,
  scopeText: string,
  hits: Hit[],
) {
  const article = document.createElement("article");
  const label = document.createElement("h3");
  label.textContent =
    "检索 · " + queryText + (scopeText ? "（" + scopeText + "）" : "");
  article.append(label);

  if (!hits.length) {
    const empty = document.createElement("div");
    empty.className = "plain";
    empty.textContent = "没有匹配的笔记";
    article.append(empty);
  } else {
    const list = document.createElement("div");
    list.className = "search-hits";
    for (const hit of hits) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "search-hit-card";
      card.title = "点击速览 " + hit.path;
      const pathEl = document.createElement("span");
      pathEl.className = "search-hit-path";
      pathEl.textContent = hit.path;
      card.append(pathEl);
      if (hit.excerpt) {
        const excerptEl = document.createElement("span");
        excerptEl.className = "search-hit-excerpt";
        excerptEl.textContent = hit.excerpt;
        card.append(excerptEl);
      }
      card.onclick = () => {
        if (!working) void openNotePreview(hit.path, hit.excerpt);
      };
      list.append(card);
    }
    article.append(list);
  }

  feed.append(article);
  article.scrollIntoView({
    block: article.offsetHeight > feed.clientHeight ? "start" : "nearest",
  });
}

async function runWith(
  command: string,
  extra: RunOptions | undefined,
  ...args: string[]
) {
  return api.run(command, args, session, apiKey, extra);
}
async function run(command: string, ...args: string[]) {
  return runWith(command, undefined, ...args);
}
async function jsonWith<T>(
  command: string,
  extra: RunOptions | undefined,
  ...args: string[]
): Promise<T> {
  return JSON.parse(await runWith(command, extra, ...args)) as T;
}
async function json<T>(command: string, ...args: string[]): Promise<T> {
  return jsonWith<T>(command, undefined, ...args);
}

async function work(
  action: () => Promise<void>,
  opts: { cancellable?: boolean; initialStage?: string } = {},
) {
  if (working) return;
  working = true;
  cancellableRun = Boolean(opts.cancellable);
  let wasCancelled = false;
  clearError();
  setStage(opts.initialStage ?? "");

  if (busyTimer !== undefined) window.clearTimeout(busyTimer);
  busyTimer = window.setTimeout(() => {
    busyTimer = undefined;
    if (working) {
      busy = true;
      paint();
    }
  }, BUSY_DELAY_MS);

  if (cancellableRun) paint();

  try {
    await action();
  } catch (error) {
    const rawMsg =
      error instanceof Error
        ? error.message.replace(
            /^Error invoking remote method '[^']+': Error: /,
            "",
          )
        : String(error);
    if (rawMsg.includes(CANCELLED_MARKER)) {
      wasCancelled = true;
    } else {
      showError(rawMsg);
    }
  } finally {
    if (busyTimer !== undefined) {
      window.clearTimeout(busyTimer);
      busyTimer = undefined;
    }
    working = false;
    busy = false;
    cancellableRun = false;
    if (wasCancelled) {
      flashStage("已停止", 1400);
    } else {
      setStage("");
    }
    paint();
    if (document.activeElement === document.body) input.focus();
  }
}

function drawLesson() {
  feed.replaceChildren();
  if (!lesson) return;
  const article = document.createElement("article");
  const label = document.createElement("h3");
  label.textContent = "学习目标";
  const goal = document.createElement("div");
  goal.className = "plain";
  goal.textContent = lesson.goal;
  const srcWrap = document.createElement("div");
  srcWrap.className = "lesson-sources";
  const srcLabel = document.createElement("span");
  srcLabel.textContent = "依据：";
  srcWrap.append(srcLabel);
  for (const s of lesson.sources) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "inline-note-chip";
    chip.textContent = s.path;
    chip.title = "点击速览 " + s.path;
    chip.onclick = () => {
      if (!working) void openNotePreview(s.path);
    };
    srcWrap.append(chip);
  }
  article.append(label, goal, srcWrap);
  feed.append(article);

  const step = (s: LessonStep) =>
    line("老师", [s.explanation, s.question].filter(Boolean).join("\n\n"));
  step(lesson.step);
  for (const exchange of lesson.exchanges) {
    line("我", exchange.answer);
    step(exchange.step);
  }
}

async function restore(autoStudy = true) {
  input.value = "";
  autoGrowInput();
  files = [];
  filePages = {};
  renderFiles();
  showProposal();
  feed.replaceChildren();
  if (settings.vault) {
    const [tree, metas, loadedLesson, turns] = await Promise.all([
      json<VaultTree>("tree"),
      json<SessionMeta[]>("sessions-meta"),
      json<Lesson | null>("lesson"),
      json<Turn[]>("history"),
    ]);
    vaultTree = tree;
    renderTreeControls();
    sessionMetas = metas;
    lesson = loadedLesson;
    if (autoStudy && lesson) mode = "study";
    if (mode === "study") {
      drawLesson();
    } else {
      for (const turn of turns) {
        line("我", turn.question);
        renderAssistantMessage(turn.answer, turn.citations ?? [], turn.sources ?? []);
      }
    }
  } else {
    vaultTree = { dirs: [], notes: [] };
    sessionMetas = [];
    lesson = null;
    renderTreeControls();
  }
  renderSessions();
}

button("vault").onclick = () =>
  void work(async () => {
    const [vault] = await api.pick(true);
    if (vault) {
      settings.vault = vault;
      session = "日常";
      selectedScope = "";
      targetNote = "";
      field("target-note").value = "";
      exampleNotes = [];
      editingSession = null;
      confirmDeleteSession = null;
      closePanel();
      await persistSettingsIfChanged();
      await restore();
    }
  });

button("attach").onclick = () =>
  void work(async () => {
    const picked = await api.pick(false);
    if (picked.length) attachIncomingPaths(picked);
  });

get<HTMLSelectElement>("scope").onchange = () => {
  selectedScope = get<HTMLSelectElement>("scope").value;
  paint();
};
field("target-note").oninput = () => {
  targetNote = field("target-note").value;
  paint();
};
button("clear-target").onclick = () => {
  targetNote = "";
  field("target-note").value = "";
  paint();
};
get<HTMLSelectElement>("example-picker").onchange = () => {
  const picker = get<HTMLSelectElement>("example-picker");
  const chosen = picker.value;
  if (chosen && !exampleNotes.includes(chosen) && exampleNotes.length < 8) {
    exampleNotes.push(chosen);
    renderExamplePicker();
    renderExamples();
    paint();
  }
  picker.value = "";
};
button("close-panel").onclick = () => {
  closePanel();
  renderSessions();
  paint();
};
button("open-settings").onclick = () => {
  void openPanel("settings");
};
button("open-proposals").onclick = () => {
  void openPanel("proposals");
};
button("stop-top").onclick = () => {
  if (working && cancellableRun) void api.cancel();
};

button("new-session-btn").onclick = () => {
  if (!settings.vault || working) return;
  editingSession = null;
  confirmDeleteSession = null;
  pendingDefaultName = nextDefaultSessionName();
  namingNewSession = true;
  const nameInput = field("session-name");
  nameInput.value = "";
  nameInput.placeholder = `取个标题？（留空默认「${pendingDefaultName}」）`;
  paint();
  nameInput.focus();
};

function commitNewSession(rawTitle: string, focusComposer: boolean) {
  if (!namingNewSession) return;
  namingNewSession = false;
  const nextName = rawTitle.trim() || pendingDefaultName;
  field("session-name").value = "";
  closePanel();
  session = nextName;
  if (mode === "study") mode = "chat";
  if (!sessionMetas.some((m) => m.name === nextName)) {
    sessionMetas = [
      ...sessionMetas,
      {
        name: nextName,
        turnCount: 0,
        hasLesson: false,
        lessonCompleted: false,
        updatedAt: Date.now(),
      },
    ];
  }
  renderSessions();
  paint();
  void work(async () => {
    await restore();
    if (focusComposer) input.focus();
  });
}

field("session-name").onkeydown = (event) => {
  if (event.key === "Escape") {
    event.preventDefault();
    namingNewSession = false;
    field("session-name").value = "";
    paint();
    button("new-session-btn").focus();
  }
};

field("session-name").onblur = () => {
  window.setTimeout(() => {
    if (!namingNewSession) return;
    const form = get<HTMLFormElement>("session-form");
    if (form.contains(document.activeElement)) return;
    commitNewSession(
      field("session-name").value,
      document.activeElement === document.body,
    );
  }, 120);
};

get<HTMLFormElement>("session-form").onsubmit = (event) => {
  event.preventDefault();
  if (!settings.vault || working) return;
  commitNewSession(field("session-name").value, true);
};

for (const control of modes) {
  control.onclick = () => {
    if (working) return;
    const next = control.dataset.mode!;
    if ((mode === "study") !== (next === "study")) {
      mode = next;
      paint();
      void work(async () => {
        await restore(false);
      });
    } else {
      mode = next;
      paint();
    }
  };
}

input.oninput = () => {
  autoGrowInput();
  paint();
};
input.onkeydown = (event) => {
  if (event.key === "Enter" && !event.isComposing && !event.shiftKey) {
    event.preventDefault();
    if (working && cancellableRun) return;
    get<HTMLFormElement>("compose").requestSubmit();
  }
};

input.addEventListener("paste", (event) => {
  if (!settings.vault || working || mode === "study" || mode === "search") {
    return;
  }
  const dt = event.clipboardData;
  if (!dt) return;

  const filePaths: string[] = [];
  let imageFile: File | null = null;
  for (const file of dt.files) {
    const p = api.filePath(file);
    if (p) filePaths.push(p);
    else if (!imageFile && file.type.startsWith("image/")) imageFile = file;
  }
  if (!imageFile) {
    for (const item of dt.items) {
      if (item.kind === "file" && item.type.startsWith("image/")) {
        const f = item.getAsFile();
        if (f) {
          imageFile = f;
          break;
        }
      }
    }
  }
  if (filePaths.length) {
    event.preventDefault();
    attachIncomingPaths(filePaths);
    return;
  }
  if (imageFile && !dt.getData("text/plain")) {
    event.preventDefault();
    const targetFile = imageFile;
    void work(async () => {
      const bytes = new Uint8Array(await targetFile.arrayBuffer());
      const stagedPath = await api.pasteImage(bytes);
      attachIncomingPaths([stagedPath]);
    });
  }
});

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && panelMode === "note" && !working) {
    closePanel();
    renderSessions();
    paint();
  }
});

function hasExternalFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

function setDropVisible(visible: boolean) {
  get("drop-overlay").hidden = !visible;
}

window.addEventListener("dragenter", (event) => {
  if (!settings.vault || working || !hasExternalFiles(event)) return;
  event.preventDefault();
  dragDepth += 1;
  setDropVisible(true);
});

window.addEventListener("dragover", (event) => {
  if (!settings.vault || working || !hasExternalFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
});

window.addEventListener("dragleave", (event) => {
  if (!hasExternalFiles(event)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) setDropVisible(false);
});

window.addEventListener("drop", (event) => {
  dragDepth = 0;
  setDropVisible(false);
  if (!settings.vault || working || !hasExternalFiles(event)) return;
  event.preventDefault();
  const dropped = Array.from(event.dataTransfer?.files ?? [])
    .map((f) => api.filePath(f))
    .filter(Boolean);
  if (dropped.length) {
    attachIncomingPaths(dropped);
  }
});

window.addEventListener("blur", () => {
  dragDepth = 0;
  setDropVisible(false);
});

get<HTMLFormElement>("compose").onsubmit = (event) => {
  event.preventDefault();
  if (working && cancellableRun) {
    void api.cancel();
    return;
  }
  if (proposal) {
    button("revise").click();
    return;
  }
  if (button("send").disabled) return;

  const text = input.value.trim();
  const currentFiles = [...files];
  const currentPagesMap = { ...filePages };
  const initialStage =
    mode === "study"
      ? "准备学习指导"
      : mode === "search"
        ? "检索笔记"
        : mode === "draft"
          ? "准备整理素材"
          : "检索相关笔记";

  void work(
    async () => {
      const pages: Record<number, string> = {};
      currentFiles.forEach((f, idx) => {
        const spec = currentPagesMap[f]?.trim();
        if (spec) pages[idx] = spec;
      });
      if (mode === "study") {
        lesson = await json<Lesson>(
          "study",
          String(lesson ? lesson.exchanges.length + 1 : 0),
          text,
        );
        drawLesson();
        sessionMetas = await json<SessionMeta[]>("sessions-meta");
        renderSessions();
      } else if (mode === "search") {
        const scopeSnap = selectedScope;
        const hits = await jsonWith<Hit[]>(
          "search",
          scopeSnap ? { scope: scopeSnap } : undefined,
          text,
        );
        renderSearchResults(text, scopeSnap, hits);
      } else if (mode === "draft") {
        if (!currentFiles.length) throw Error("请先添加素材");
        const draftExtra: RunOptions = {
          ...(targetNote.trim() ? { target: targetNote.trim() } : {}),
          ...(exampleNotes.length ? { examples: [...exampleNotes] } : {}),
          ...(Object.keys(pages).length ? { pages } : {}),
        };
        showProposal(
          await jsonWith<Proposal>(
            "draft",
            draftExtra,
            text || "按个人风格整理素材",
            ...currentFiles,
          ),
        );
        targetNote = "";
        field("target-note").value = "";
        exampleNotes = [];
        renderExamplePicker();
        renderExamples();
      } else {
        const question = text || "请结合我的笔记整理这些素材";
        const askExtra: RunOptions | undefined =
          selectedScope || Object.keys(pages).length
            ? {
                ...(selectedScope ? { scope: selectedScope } : {}),
                ...(Object.keys(pages).length ? { pages } : {}),
              }
            : undefined;
        const prevTurns = await json<Turn[]>("history");
        const result = await jsonWith<Reply>(
          "ask",
          askExtra,
          question,
          ...currentFiles,
        );
        line(
          "我",
          [
            question,
            ...currentFiles.map(
              (f) =>
                basename(f) +
                (currentPagesMap[f]?.trim()
                  ? `（第 ${currentPagesMap[f].trim()} 页）`
                  : ""),
            ),
          ].join("\n"),
        );
        if (result.reply) {
          const updatedTurns = await json<Turn[]>("history");
          const latest =
            updatedTurns.length > prevTurns.length
              ? updatedTurns.at(-1)
              : undefined;
          if (latest && latest.question === question) {
            const prefix =
              result.reply.startsWith("头脑风暴\n")
                ? "头脑风暴"
                : result.reply.startsWith("联网检索\n")
                  ? "联网检索"
                  : undefined;
            renderAssistantMessage(
              latest.answer,
              latest.citations ?? [],
              latest.sources ?? [],
              prefix,
            );
          } else {
            line("笔记助手", result.reply);
          }
        }
        if (result.proposal) showProposal(result.proposal);
        sessionMetas = await json<SessionMeta[]>("sessions-meta");
        renderSessions();
      }
      input.value = "";
      autoGrowInput();
      files = [];
      filePages = {};
      renderFiles();
    },
    { cancellable: true, initialStage },
  );
};

button("distill").onclick = () =>
  void work(
    async () =>
      showProposal(
        await json<Proposal>(mode === "study" ? "study-note" : "distill"),
      ),
    {
      cancellable: true,
      initialStage: mode === "study" ? "整理学习小结" : "整理对话记录",
    },
  );

button("revise").onclick = () =>
  void work(
    async () => {
      if (proposal) {
        showProposal(
          await json<Proposal>("revise", proposal.id, input.value.trim()),
        );
        input.value = "";
      }
    },
    { cancellable: true, initialStage: "修订待审提案" },
  );

button("dismiss").onclick = () => {
  showProposal();
  paint();
};

button("apply").onclick = () =>
  void work(async () => {
    if (proposal && !proposal.exportOnly) {
      const result = await run("apply", proposal.id);
      showProposal();
      await refreshTree();
      line("笔记库", result);
    }
  });

button("export").onclick = () =>
  void work(async () => {
    if (!proposal) return;
    const target = await api.savePath(
      basename(proposal.target),
      proposal.destination === "desktop",
    );
    if (target) {
      const result = await run("export", proposal.id, target);
      showProposal();
      line("导出", result);
    }
  });

api.onProgress((stage) => {
  if (working) setStage(stage);
});

api.onSystemTheme((dark) => {
  systemDark = dark;
  applyThemeAttribute();
});

window
  .matchMedia?.("(prefers-color-scheme: dark)")
  .addEventListener("change", (event) => {
    systemDark = event.matches;
    applyThemeAttribute();
  });

void work(async () => {
  settings = await api.load();
  settings.theme = settings.theme ?? "system";
  settings.font = settings.font === "sans" ? "sans" : "serif";
  lastSavedSettingsJson = JSON.stringify({
    vault: settings.vault,
    endpoint: settings.endpoint,
    model: settings.model,
    theme: settings.theme,
    font: settings.font,
  });
  applyThemeAttribute();
  applyFontAttribute();
  await restore();
});

const asideResizer = get("aside-resizer");
let asideRaf: number | undefined;
let pendingAsideX = 0;
let asideActive = false;

asideResizer.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || document.body.classList.contains("reading")) return;
  event.preventDefault();
  asideActive = true;
  pendingAsideX = event.clientX;
  asideResizer.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing-col");
});

asideResizer.addEventListener("pointermove", (event) => {
  if (!asideActive) return;
  pendingAsideX = event.clientX;
  if (asideRaf !== undefined) return;
  asideRaf = window.requestAnimationFrame(() => {
    asideRaf = undefined;
    if (!asideActive) return;
    customAsideWidth = clamp(pendingAsideX, 180, maxAsideWidth());
    syncLayoutVars();
  });
});

function stopAsideResize(event?: PointerEvent) {
  if (!asideActive) return;
  asideActive = false;
  if (asideRaf !== undefined) {
    window.cancelAnimationFrame(asideRaf);
    asideRaf = undefined;
  }
  document.body.classList.remove("resizing-col");
  if (event && asideResizer.hasPointerCapture(event.pointerId)) {
    asideResizer.releasePointerCapture(event.pointerId);
  }
}

asideResizer.addEventListener("pointerup", stopAsideResize);
asideResizer.addEventListener("pointercancel", stopAsideResize);
asideResizer.addEventListener("lostpointercapture", () => stopAsideResize());
asideResizer.addEventListener("dblclick", () => {
  customAsideWidth = null;
  syncLayoutVars();
});

const composeResizer = get("compose-resizer");
let composeRaf: number | undefined;
let composeStartY = 0;
let composeStartH = 52;
let pendingComposeY = 0;
let composeActive = false;

composeResizer.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  event.preventDefault();
  composeActive = true;
  composeStartY = event.clientY;
  pendingComposeY = event.clientY;
  composeStartH = input.getBoundingClientRect().height || 52;
  composeResizer.setPointerCapture(event.pointerId);
  document.body.classList.add("resizing-row");
});

composeResizer.addEventListener("pointermove", (event) => {
  if (!composeActive) return;
  pendingComposeY = event.clientY;
  if (composeRaf !== undefined) return;
  composeRaf = window.requestAnimationFrame(() => {
    composeRaf = undefined;
    if (!composeActive) return;
    const next = clamp(
      composeStartH + (composeStartY - pendingComposeY),
      52,
      maxInputHeight(),
    );
    manualInputHeight = next;
    customInputHeight = next;
    syncLayoutVars();
  });
});

function stopComposeResize(event?: PointerEvent) {
  if (!composeActive) return;
  composeActive = false;
  if (composeRaf !== undefined) {
    window.cancelAnimationFrame(composeRaf);
    composeRaf = undefined;
  }
  document.body.classList.remove("resizing-row");
  if (event && composeResizer.hasPointerCapture(event.pointerId)) {
    composeResizer.releasePointerCapture(event.pointerId);
  }
}

composeResizer.addEventListener("pointerup", stopComposeResize);
composeResizer.addEventListener("pointercancel", stopComposeResize);
composeResizer.addEventListener("lostpointercapture", () => stopComposeResize());
composeResizer.addEventListener("dblclick", () => {
  manualInputHeight = null;
  autoGrowInput();
});

window.addEventListener("resize", () => {
  let changed = false;
  if (customAsideWidth !== null) {
    const nextW = clamp(customAsideWidth, 180, maxAsideWidth());
    if (nextW !== customAsideWidth) {
      customAsideWidth = nextW;
      changed = true;
    }
  }
  if (manualInputHeight !== null) {
    const nextH = clamp(manualInputHeight, 52, maxInputHeight());
    if (nextH !== manualInputHeight) {
      manualInputHeight = nextH;
      customInputHeight = nextH;
      changed = true;
    }
  }
  if (changed) syncLayoutVars();
});
