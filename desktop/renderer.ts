type Settings = { vault: string; endpoint: string; model: string };
type Proposal = {
  id: string;
  target: string;
  reason: string;
  diff: string;
  exportOnly?: boolean;
  destination?: string;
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
  ): Promise<string>;
};
const api = (window as Window & { noteweave?: Bridge }).noteweave!;
const get = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const field = (id: string) => get<HTMLInputElement>(id);
const button = (id: string) => get<HTMLButtonElement>(id);
const input = get<HTMLTextAreaElement>("input");
const feed = get("feed");
const modes = [
  ...document.querySelectorAll<HTMLButtonElement>("#modes button"),
];
const basename = (file: string) => file.split(/[\\/]/).at(-1) ?? file;

let settings: Settings = { vault: "", endpoint: "", model: "" };
let session = "日常",
  sessions = [session],
  files: string[] = [];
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
  get("current").textContent = session;
  get("status").textContent = busy ? "处理中…" : "";
  const enabled = !busy && Boolean(settings.vault);
  button("vault").disabled = busy;
  const studying = mode === "study";
  const complete = studying && lesson?.exchanges.at(-1)?.step.question === "";
  button("distill").textContent = studying ? "学习转笔记" : "讨论转笔记";
  button("distill").disabled = !enabled || (studying ? !lesson?.exchanges.length : !feed.hasChildNodes());
  button("attach").disabled = !enabled || studying || mode === "search";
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
  button("revise").disabled = !enabled || !input.value.trim();
}
function renderSessions() {
  get("sessions").replaceChildren(
    ...[...new Set([...sessions, session])].sort().map((name) => {
      const control = document.createElement("button");
      control.textContent = name;
      control.setAttribute("aria-pressed", String(name === session));
      control.onclick = () =>
        void work(async () => {
          session = name;
          await restore();
        });
      return control;
    }),
  );
}
function renderFiles() {
  get("attachments").replaceChildren(
    ...files.map((file, index) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.textContent = basename(file) + " ×";
      chip.setAttribute("aria-label", "移除 " + basename(file));
      chip.onclick = () => {
        if (!busy) {
          files.splice(index, 1);
          renderFiles();
          paint();
        }
      };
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
async function run(command: string, ...args: string[]) {
  await api.save(settings);
  return api.run(command, args, session, field("key").value);
}
async function json<T>(command: string, ...args: string[]): Promise<T> {
  return JSON.parse(await run(command, ...args)) as T;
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
  renderFiles();
  showProposal();
  feed.replaceChildren();
  if (settings.vault) {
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
  }
  renderSessions();
}
button("vault").onclick = () =>
  void work(async () => {
    const [vault] = await api.pick(true);
    if (vault) {
      settings.vault = vault;
      session = "日常";
      await restore();
    }
  });
button("attach").onclick = () =>
  void work(async () => {
    files = [...new Set([...files, ...(await api.pick(false))])];
    renderFiles();
  });
get<HTMLFormElement>("session-form").onsubmit = (event) => {
  event.preventDefault();
  const name = field("session-name").value.trim();
  if (name && settings.vault)
    void work(async () => {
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
for (const key of ["endpoint", "model"] as const)
  field(key).oninput = () => {
    settings[key] = field(key).value.trim();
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
    if (mode === "study") {
      lesson = await json<Lesson>("study", String(lesson ? lesson.exchanges.length + 1 : 0), text);
      drawLesson();
      sessions.push(session);
      renderSessions();
    } else if (mode === "search") {
      const hits = await json<Hit[]>("search", text);
      line(
        "检索 · " + text,
        hits.map((hit) => hit.path + "\n" + hit.excerpt).join("\n\n") ||
          "没有匹配的笔记",
      );
    } else if (mode === "draft") {
      if (!files.length) throw Error("请先添加素材");
      showProposal(
        await json<Proposal>("draft", text || "按个人风格整理素材", ...files),
      );
    } else {
      const question = text || "请结合我的笔记整理这些素材";
      const result = await json<Reply>("ask", question, ...files);
      line("我", [question, ...files.map(basename)].join("\n"));
      if (result.reply) line("笔记助手", result.reply);
      if (result.proposal) showProposal(result.proposal);
      sessions.push(session);
      renderSessions();
    }
    input.value = "";
    files = [];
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
  field("endpoint").value = settings.endpoint;
  field("model").value = settings.model;

  await restore();
});
