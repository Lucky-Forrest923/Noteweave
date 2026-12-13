type Settings = { vault: string; endpoint: string; model: string };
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
type VaultTree = { dirs: string[]; notes: string[] };
type PanelMode = "proposals" | "settings" | null;
type SettingsTab = "model" | "style" | "memory";
type RunOptions = {
  scope?: string;
  target?: string;
  examples?: string[];
  pages?: Record<number, string>;
};
type Turn = {
  question: string;
  answer: string;
  citations: { path: string; quote: string }[];
  sources?: string[];
};
type LessonStep = { explanation: string; question: string };
type Lesson = { goal: string; sources: {path: string}[]; step: LessonStep; exchanges: {answer: string; step: LessonStep}[] };
let lesson: Lesson | null = null;
type Reply = { reply?: string; proposal?: Proposal };
type Hit = { path: string; excerpt: string };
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

let settings: Settings = { vault: "", endpoint: "", model: "" };
let apiKey = "",
  showApiKey = false;
let session = "日常",
  sessions = [session],
  files: string[] = [];
let filePages: Record<string, string> = {};
let vaultTree: VaultTree = { dirs: [], notes: [] };
let selectedScope = "",
  targetNote = "",
  exampleNotes: string[] = [];
let panelMode: PanelMode = null;
let settingsTab: SettingsTab = "model";
let styleText = "",
  styleEditing = false,
  styleFilter = "";
const styleSelected = new Set<string>();
let memoryItems: MemoryEntry[] = [];
let proposal: Proposal | undefined;
let mode = "chat",
  busy = false;

declare function markdownit(options: { html: boolean }): {
  render(text: string): string;
  disable(rules: string[]): unknown;
};
const markdown = markdownit({ html: false });
markdown.disable(["image", "link", "autolink"]);
get("date").textContent = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "long", day: "numeric", weekday: "long",
}).format(new Date());
button("toggle").onclick = () => {
  const closed = document.body.classList.toggle("reading");
  button("toggle").setAttribute("aria-expanded", String(!closed));
};
button("choose").onclick = () => button("vault").click();
function paint() {
  get("vault-path").textContent = basename(settings.vault) || "选择笔记库";
  button("vault").title = settings.vault ? "切换笔记库 · " + settings.vault : "选择笔记库";
  button("choose").hidden = Boolean(settings.vault);
  button("choose").disabled = busy;
  get("heading").textContent = settings.vault ? session : "Noteweave";
  get("heading").title = session;
  get("hint").textContent = !settings.vault ? "" : mode === "study" ? "今天想学懂什么？"
    : mode === "search" ? "查找笔记中的字句" : mode === "draft" ? "添加素材，写下整理要求" : "写下此刻的想法";
  field("session-name").disabled = !settings.vault || busy;
  get("current").textContent =
    panelMode === "proposals"
      ? "历史提案"
      : panelMode === "settings"
        ? "设置"
        : session;
  get("status").textContent = busy ? "处理中…" : "";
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
  button("distill").disabled = !enabled || (studying ? !lesson?.exchanges.length : !feed.hasChildNodes());
  button("close-panel").hidden = !panelMode;
  button("close-panel").disabled = busy;
  button("attach").disabled = !enabled || studying || mode === "search";
  const scopeSelect = get<HTMLSelectElement>("scope");
  scopeSelect.hidden = !settings.vault || studying || mode === "draft";
  scopeSelect.disabled = !enabled;
  scopeSelect.classList.toggle("active", Boolean(selectedScope));
  get("draft-options").hidden = !settings.vault || mode !== "draft";
  get("examples").hidden = !settings.vault || mode !== "draft" || !exampleNotes.length;
  field("target-note").disabled = !enabled;
  button("clear-target").hidden = !targetNote.trim();
  button("clear-target").disabled = !enabled;
  const examplePicker = get<HTMLSelectElement>("example-picker");
  examplePicker.disabled =
    !enabled ||
    exampleNotes.length >= 8 ||
    !vaultTree.notes.some((n) => !exampleNotes.includes(n));
  button("send").disabled =
    !enabled || (studying && (complete || !input.value.trim())) || (!input.value.trim() && (!files.length || mode === "search"));
  const sendLabel = mode === "search" ? "搜索" : "发送";
  button("send").setAttribute("aria-label", sendLabel);
  button("send").title = sendLabel + " (Enter)";
  input.placeholder = studying ? (complete ? "本课已完成，可整理学习笔记" : lesson ? "写下你的答案和推理" : "输入笔记标题或想学懂的问题") : mode === "search" ? "输入检索词" : "输入问题或整理要求";
  if (!settings.vault) input.placeholder = "选择本地笔记库后开始";
  if (proposal) input.placeholder = "输入修改意见，按回车修订";
  input.disabled = !enabled;
  for (const control of modes) {
    control.disabled = !enabled;
    control.setAttribute("aria-pressed", String(control.dataset.mode === mode));
  }
  for (const control of document.querySelectorAll<HTMLButtonElement>(
    "#proposal button, #session-form button",
  ))
    control.disabled = !enabled;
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
function renderSessions() {
  get("sessions").replaceChildren(
    ...[...new Set([...sessions, session])].sort().map((name) => {
      const control = document.createElement("button");
      control.textContent = name;
      control.setAttribute("aria-pressed", String(!panelMode && name === session));
      control.onclick = () =>
        void work(async () => {
          closePanel();
          session = name;
          await restore();
        });
      return control;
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
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = "范例：" + notePath + " ×";
      chip.setAttribute("aria-label", "移除范例 " + notePath);
      chip.onclick = () => {
        if (!busy) {
          exampleNotes.splice(index, 1);
          renderExamplePicker();
          renderExamples();
          paint();
        }
      };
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
  desc.textContent = "保存在 .note-agent/proposals/ 中，可随时回看差异、修订或写入。";
  head.append(h2, desc);

  if (!items.length) {
    const empty = document.createElement("p");
    empty.className = "panel-empty";
    empty.textContent = "暂无历史提案。在「对话」「学习」或「整理素材」中生成的修改提案会保留在这里。";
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
      ? (item.destination === "desktop" ? "系统桌面 · " : "导出 · ") + item.target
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
    empty.textContent = "尚未设置风格指南。你可以从下方的亲写笔记中提炼，也可以直接手写。";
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
    void work(async () => {
      const chosen = [...styleSelected];
      const res = await json<{ style: string }>("learn-style", ...chosen);
      styleText = res.style;
      styleEditing = false;
      renderSettingsPanel();
    });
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
    empty.textContent = "暂无长期记忆。你可以在上方手动添加，或在对话中直接说明偏好。";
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
      if (type !== "password") void api.save(settings);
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

  form.append(endpointField.wrap, modelField.wrap, keyField.wrap, hint);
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
    "模型服务配置随应用保存；风格指南与长期记忆保存在当前笔记库的 .note-agent/ 中。";
  head.append(h2, desc);

  const tabs = document.createElement("div");
  tabs.className = "settings-tabs";
  tabs.setAttribute("role", "tablist");
  const tabSpecs: Array<{ id: SettingsTab; label: string }> = [
    { id: "model", label: "模型服务" },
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
        await refreshTree();
        const res = await json<{ style: string }>("style");
        styleText = res.style;
        styleEditing = false;
        styleFilter = "";
        styleSelected.clear();
      } else if (next === "memory") {
        await refreshTree();
        memoryItems = await json<MemoryEntry[]>("memory");
      }
    }
    renderSettingsPanel();
  });
}
async function openPanel(
  next: Exclude<PanelMode, null>,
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
        await refreshTree();
        const res = await json<{ style: string }>("style");
        styleText = res.style;
        styleEditing = false;
        styleFilter = "";
        styleSelected.clear();
      } else if (settings.vault && tab === "memory") {
        await refreshTree();
        memoryItems = await json<MemoryEntry[]>("memory");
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
        if (!busy) {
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
  const headerEnd = rows.findIndex(row => row.startsWith("@@ "));
  for (const row of rows.slice(Math.max(0, headerEnd))) {
    const span = document.createElement("span");
    span.className = row.startsWith("+") ? "addition" : row.startsWith("-") ? "deletion" : "";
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
  article.scrollIntoView({ block: article.offsetHeight > feed.clientHeight ? "start" : "nearest" });
}
async function runWith(
  command: string,
  extra: RunOptions | undefined,
  ...args: string[]
) {
  await api.save(settings);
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
async function work(action: () => Promise<void>) {
  if (busy) return;
  busy = true;
  get("error").hidden = true;
  paint();
  try {
    await action();
  } catch (error) {
    get("error").textContent =
      error instanceof Error
        ? error.message.replace(
            /^Error invoking remote method '[^']+': Error: /,
            "",
          )
        : String(error);
    get("error").hidden = false;
  } finally {
    busy = false;
    paint();
    if (document.activeElement === document.body) input.focus();
  }
}
function drawLesson() {
  feed.replaceChildren();
  if (!lesson) return;
  line("学习目标", lesson.goal + "\n依据：" + lesson.sources.map(s => s.path).join("、"));
  const step = (s: LessonStep) => line("老师", [s.explanation, s.question].filter(Boolean).join("\n\n"));
  step(lesson.step);
  for (const exchange of lesson.exchanges) { line("我", exchange.answer); step(exchange.step); }
}
async function restore(autoStudy = true) {
  input.value = "";
  files = [];
  filePages = {};
  renderFiles();
  showProposal();
  feed.replaceChildren();
  if (settings.vault) {
    await refreshTree();
    sessions = await json<string[]>("sessions");
    lesson = await json<Lesson | null>("lesson");
    if (autoStudy && lesson) mode = "study";
    if (mode === "study") drawLesson();
    else for (const turn of await json<Turn[]>("history")) {
      line("我", turn.question);
      line(
        "笔记助手",
        [
          turn.answer,
          ...turn.citations.map(
            ({ path, quote }) => path + " 「" + quote + "」",
          ),
          ...(turn.sources ?? []),
        ].join("\n"),
      );
    }
  } else {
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
      closePanel();
      await restore();
    }
  });
button("attach").onclick = () =>
  void work(async () => {
    files = [...new Set([...files, ...(await api.pick(false))])];
    renderFiles();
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
get<HTMLFormElement>("session-form").onsubmit = (event) => {
  event.preventDefault();
  const name = field("session-name").value.trim();
  if (name && settings.vault)
    void work(async () => {
      closePanel();
      session = name;
      field("session-name").value = "";
      await restore();
    });
};
for (const control of modes)
  control.onclick = () => {
    const next = control.dataset.mode!;
    if ((mode === "study") !== (next === "study")) {
      void work(async () => { mode = next; await restore(false); });
    } else { mode = next; paint(); }
  };
input.oninput = paint;
input.onkeydown = (event) => {
  if (event.key === "Enter" && !event.isComposing && !event.shiftKey) {
    event.preventDefault();
    get<HTMLFormElement>("compose").requestSubmit();
  }
};
get<HTMLFormElement>("compose").onsubmit = (event) => {
  event.preventDefault();
  if (proposal) {
    button("revise").click();
    return;
  }
  if (button("send").disabled) return;
  void work(async () => {
    const text = input.value.trim();
    const pages: Record<number, string> = {};
    files.forEach((f, idx) => {
      const spec = filePages[f]?.trim();
      if (spec) pages[idx] = spec;
    });
    if (mode === "study") {
      lesson = await json<Lesson>("study", String(lesson ? lesson.exchanges.length + 1 : 0), text);
      drawLesson();
      sessions.push(session);
      renderSessions();
    } else if (mode === "search") {
      const hits = await jsonWith<Hit[]>(
        "search",
        selectedScope ? { scope: selectedScope } : undefined,
        text,
      );
      line(
        "检索 · " + text + (selectedScope ? "（" + selectedScope + "）" : ""),
        hits.map((hit) => hit.path + "\n" + hit.excerpt).join("\n\n") ||
          "没有匹配的笔记",
      );
    } else if (mode === "draft") {
      if (!files.length) throw Error("请先添加素材");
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
          ...files,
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
      const result = await jsonWith<Reply>(
        "ask",
        askExtra,
        question,
        ...files,
      );
      line(
        "我",
        [
          question,
          ...files.map(
            (f) =>
              basename(f) +
              (filePages[f]?.trim() ? `（第 ${filePages[f].trim()} 页）` : ""),
          ),
        ].join("\n"),
      );
      if (result.reply) line("笔记助手", result.reply);
      if (result.proposal) showProposal(result.proposal);
      sessions.push(session);
      renderSessions();
    }
    input.value = "";
    files = [];
    filePages = {};
    renderFiles();
  });
};
button("distill").onclick = () =>
  void work(async () => showProposal(await json<Proposal>(mode === "study" ? "study-note" : "distill")));
button("revise").onclick = () =>
  void work(async () => {
    if (proposal) {
      showProposal(
        await json<Proposal>("revise", proposal.id, input.value.trim()),
      );
      input.value = "";
    }
  });
button("dismiss").onclick = () => { showProposal(); paint(); };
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
void work(async () => {
  settings = await api.load();
  await restore();
});
