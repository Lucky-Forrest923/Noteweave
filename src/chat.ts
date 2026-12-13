import { conversationContext } from "./context.ts";
import { webSearch } from "./web.ts";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { model, ingest, summarizeVisualAttachment } from "./model.ts";
import { draft, exportTitle, type NoteDestination } from "./agent.ts";
import { profile } from "./profile.ts";
import {
  inside,
  apply,
  byId,
  readNote,
  records,
  save,
  search,
  terms,
} from "./vault.ts";

type Citation = { path: string; quote: string };
type Turn = {
  session: string;
  time: string;
  question: string;
  answer: string;
  citations: Citation[];
  sources?: string[];
  tool?: string;
};
export function history(root: string, session: string): Turn[] {
  return records(root, "turns")
    .filter((t) => t.session === session)
    .sort((a, b) => a.time.localeCompare(b.time));
}
export function sessions(root: string) {
  return [...new Set(records(root, "turns").map((t) => t.session))];
}
const modes: Record<string, string> = {
  "/回顾": "结合笔记梳理变化和未决问题。",
  "/追问": "用笔记中的具体证据检查假设，提出一个能推动思考的问题。",
  "/延伸": "连接不同记录，区分有来源的观察与新设想。",
  "/润色": "保持内容与不确定性，依用户风格润色。",
};
export async function answer(...args: Parameters<typeof respond>) {
  const result = await respond(...args);
  if ("proposal" in result)
    return (
      result.proposal.reason +
      "\n提案 " +
      result.proposal.id +
      (result.proposal.exportOnly
        ? "\n使用 export ID ABSOLUTE_PATH 导出。"
        : "\n使用 show ID 查看提案。")
    );
  return result.reply;
}

type ChatResult =
  | { reply: string }
  | { proposal: Awaited<ReturnType<typeof draft>> };

export async function respond(
  root: string,
  session: string,
  question: string,
  scope?: string,
  files: string[] = [],
  pageSpecs?: Record<string, string>,
): Promise<ChatResult> {
  const attachments = await Promise.all(
    files.map(async (f) => {
      const source = await ingest(
        root,
        f,
        files.find(
          (s) =>
            path.resolve(s) ===
            path.resolve(f).slice(0, -path.extname(f).length) + ".srt",
        ),
        question,
        pageSpecs?.[f] ?? pageSpecs?.[path.resolve(f)],
      );
      if (source.parts.filter((p) => p.type === "image_url").length > 4) {
        return {
          rel: source.rel,
          parts: await summarizeVisualAttachment(
            source,
            path.basename(f),
            question,
          ),
        };
      }
      return source;
    }),
  );
  const { past, summary } = await conversationContext(
    root,
    session,
    history(root, session),
  );
  const previous = past.at(-1);
  const hits = search(
    root,
    question.trim() === "/回顾"
      ? ""
      : question + " " + (previous?.question ?? ""),
    scope,
  ).slice(0, 5);
  function readExcerpt(h: { path: string; excerpt: string }) {
    const body = readNote(root, h.path) ?? "";
    const start = Math.max(0, body.indexOf(h.excerpt) - 900);
    return { path: h.path, excerpt: body.slice(start, start + 4000) };
  }
  const pages = hits.map(readExcerpt);
  const candidates = new Map(hits.map((hit) => [hit.path, hit]));
  const queryTerms = terms(question);
  const recalled = records(root, "turns")
    .filter((t) => t.session !== session)
    .map((t) => ({
      time: t.time,
      question: t.question,
      score: [...terms(t.question)].filter(
        (k) => k.length > 1 && queryTerms.has(k),
      ).length,
    }))
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score || b.time.localeCompare(a.time))
    .slice(0, 3);
  const mode =
    modes[question.split(/\s/u)[0]] ??
    "直接回答，也可以根据线索提出一个有意义的追问。";
  const archived = Array.from(
    new Set(
      history(root, session)
        .flatMap((t) => t.sources ?? [])
        .filter((s) => /^note-sources\/[0-9a-f]{64}\/[^/]+$/.test(s)),
    ),
  ).slice(-24);
  const context = [
    {
      type: "text" as const,
      text: JSON.stringify({
        question,
        archived,
        summary,
        past,
        earlierUserMessages: recalled,
        notes: pages,
        preferences: records(root, "memory"),
        style: profile(root),
      }),
    },
    ...attachments.flatMap((a) => a.parts),
  ];
  const answerFormat =
    '返回 JSON {"answer":"自然中文回答","citations":[{"path":"候选路径","quote":"逐字原文"}],"preference":"本轮明确表达的长期偏好原句或空串"}。区分笔记事实、网络来源和推断。';
  const routing =
    '自动选择动作。若用户提出尚未成形的创意、产品构想、设计取舍，或正在回答上轮 brainstorming 的问题，返回 {"action":"brainstorming"}；若用户需要查新、调研、验证公开信息，返回 {"action":"web_search","query":"可独立检索的公开查询词"}。不要把私人笔记、路径或个人信息放进查询。用户切换为普通笔记问答或要求直接结束提问时，按其最新意图处理。如果需要重读之前的附件，返回 {"action":"read_document","path":"archived 中的确切路径"}。其他问题直接回答。';
  const noteRouting =
    '用户明确要求制作、补写笔记或把已有内容保存为文件时，返回 {"action":"prepare_note","source":"attachments|archived|discussion|last_answer","destination":"vault|desktop|export","title":"建议文件名","task":"保留用户原始约束的整理要求","paths":["archived 中使用的路径"]}。新附件用于 attachments，明确指以前的附件用 archived，整理讨论用 discussion，原样保存上一条回答用 last_answer。通过对话理解指代、异议和变更，目标不明时只问一个具体问题。预览和保存由应用处理，不声称已经写入。';
  const localTools =
    '需要更准确的笔记依据时可以连续调用 {"action":"search_notes","query":"主题关键词"} 和 {"action":"read_note","path":"检索返回的路径","query":"要定位的小节或概念"}。看完结果再决定继续查、给出答案或准备提案。引用只能使用已读原文。每轮最多请求一个动作。';
  const instructions = mode + routing + noteRouting + localTools + answerFormat;
  let result = await model(instructions, context);
  let tool: string | undefined;
  const webSources: string[] = [];
  const used = new Set<string>();
  for (let step = 0; step < 6 && typeof result?.action === "string"; step++) {
    if (result.action === "prepare_note") {
      const { source, destination, task, title, paths } = result;
      if (
        !["vault", "desktop", "export"].includes(destination) ||
        typeof task !== "string" ||
        typeof title !== "string"
      )
        throw Error("无法确定笔记任务，请补充要保存的内容和位置");
      const instruction = question + "\n任务范围：" + task;
      if (source === "attachments" && files.length)
        return {
          proposal: await draft(
            root,
            files,
            instruction,
            [],
            undefined,
            destination,
            pageSpecs,
          ),
        };
      if (
        source === "archived" &&
        Array.isArray(paths) &&
        paths.length &&
        paths.every(
          (p: unknown) => typeof p === "string" && archived.includes(p),
        )
      )
        return {
          proposal: await draft(
            root,
            paths.map((p: string) => inside(root, p)),
            instruction,
            [],
            undefined,
            destination,
          ),
        };
      if (source === "discussion")
        return {
          proposal: await fromChat(
            root,
            session,
            undefined,
            instruction,
            destination,
          ),
        };
      if (source === "last_answer" && previous) {
        const target = exportTitle(title);
        if (destination === "vault" && readNote(root, target) !== null)
          return {
            reply: "笔记库里已有同名笔记。你想用什么文件名保存这份内容？",
          };
        const proposal = {
          target,
          before: null,
          after: previous.answer,
          sources: [],
          exportOnly: destination !== "vault",
          destination: destination as NoteDestination,
          reason: "原样保存上一条回答",
        };
        return {
          proposal: {
            id: save(root, "proposals", proposal),
            target,
            reason: proposal.reason,
            destination: proposal.destination,
            exportOnly: proposal.exportOnly,
          },
        };
      }
      result = {
        answer:
          "你想整理哪份素材？可以添加文件，或指定当前会话里之前发过的附件。",
      };
    }
    const action = result.action;
    if (
      action === "search_notes" ||
      action === "read_note" ||
      action === "read_document" ||
      action === "web_search"
    ) {
      const query =
        typeof result.query === "string"
          ? result.query.trim().slice(0, 500)
          : "";
      const rel = typeof result.path === "string" ? result.path : "";
      const key = JSON.stringify([action, rel, query]);
      let outcome: unknown;
      if (used.has(key)) {
        outcome = { error: "相同操作已执行，请换关键词或使用已有资料" };
      } else if (action === "search_notes" && query) {
        const found = search(root, query, scope);
        found.forEach((hit) => candidates.set(hit.path, hit));
        outcome = { hits: found };
      } else if (action === "read_note" && candidates.has(rel)) {
        const hit = query
          ? search(root, query, scope).find((h) => h.path === rel)
          : undefined;
        const page = readExcerpt(hit ?? candidates.get(rel)!);
        pages.push(page);
        outcome = page;
      } else if (action === "read_document" && archived.includes(rel)) {
        const source = await ingest(
          root,
          inside(root, rel),
          undefined,
          question,
        );
        const prepared =
          source.parts.filter((p) => p.type === "image_url").length > 4
            ? {
                rel: source.rel,
                parts: await summarizeVisualAttachment(
                  source,
                  path.basename(rel),
                  question,
                ),
              }
            : source;
        attachments.push(prepared);
        context.push(...prepared.parts);
        outcome = {
          source: prepared.rel,
          instruction: "保留适用的页码、幻灯片序号或单元格",
        };
      } else if (action === "web_search" && query) {
        const found = await webSearch(query);
        webSources.push(...found.sources.map((s) => s.title + " — " + s.url));
        outcome = found;
      } else {
        outcome = { error: "需要有效检索词，或选择本轮返回的笔记及本会话附件" };
      }
      used.add(key);
      if (action === "web_search" || !tool) tool = action;
      context.push({
        type: "text",
        text: JSON.stringify({ action, query, path: rel, result: outcome }),
      });
      result = await model(
        step === 5
          ? "请基于已取得的材料回答并说明未能核实的内容。不要调用更多工具。" +
              answerFormat
          : instructions,
        context,
      );
      continue;
    } else if (result.action === "brainstorming") {
      tool = "brainstorming";
      const skill = fs.readFileSync(
        new URL("./prompts/SKILL.md", import.meta.url),
        "utf8",
      );
      result = await model(
        skill +
          "\n运行环境是桌面笔记助手，使用用户语言。第一次启动遵循 First Message，每轮最多一个问题，接续已有回答。设计稿可以在聊天中呈现，由现有写回流程存入笔记库。仅能使用已接入的能力，不声称已运行构建、子代理、Git 或浏览器。用户同意调研或提出需要实时资料时可交给联网检索。将对话正文放入 answer 字段。" +
          answerFormat,
        context,
      );
    }
    break;
  }
  if (
    tool === "brainstorming" &&
    typeof result.answer === "string" &&
    result.answer.length < 600 &&
    (result.answer.match(/[？?]/g) ?? []).length > 1
  ) {
    result.answer = result.answer.slice(0, result.answer.search(/[？?]/) + 1);
  }
  if (typeof result?.answer !== "string" || !result.answer.trim())
    throw Error("模型返回空回答");
  const citations: Citation[] = (
    Array.isArray(result.citations) ? result.citations : []
  ).filter(
    (c: Citation) =>
      typeof c?.quote === "string" &&
      c.quote.trim() &&
      pages.some((p) => p.path === c.path && p.excerpt.includes(c.quote)),
  );
  const turn = {
    session,
    time: new Date().toISOString(),
    question,
    answer: result.answer,
    sources: [...attachments.map((a) => a.rel), ...webSources],
    tool,
    citations,
  };
  save(root, "turns", turn);
  const preference = result.preference;
  let learned = "";
  if (
    typeof preference === "string" &&
    preference.trim() &&
    question.includes(preference) &&
    /以后|今后|我习惯|记住|我偏好|我喜欢/.test(preference) &&
    !records(root, "memory").some((r) => r.rule === preference)
  ) {
    const id = save(root, "memory", {
      scope: "对话中表达的偏好",
      rule: preference,
      session,
    });
    learned = "\n已记住 " + preference + "（" + id + "）";
  }
  return {
    reply:
      (tool === "brainstorming"
        ? "头脑风暴\n"
        : tool === "web_search"
          ? "联网检索\n"
          : "") +
      turn.answer +
      (citations.length
        ? "\n\n" +
          citations.map((c) => c.path + "  「" + c.quote + "」").join("\n")
        : "") +
      (turn.sources.length ? "\n素材：" + turn.sources.join("、") : "") +
      learned,
  };
}

export async function fromChat(
  root: string,
  session: string,
  target?: string,
  task?: string,
  destination?: NoteDestination,
) {
  const turns = history(root, session);
  if (!turns.length) throw Error("当前会话尚无可整理内容");
  const { past, summary } = await conversationContext(root, session, turns);
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "notes-chat-"));
  try {
    const file = path.join(temp, "对话记录.txt");
    fs.writeFileSync(
      file,
      (summary ? "早期会话摘要：" + summary + "\n" : "") +
        past
          .map(
            (t) =>
              "用户：" +
              t.question +
              "\n助手：" +
              t.answer +
              "\n依据：" +
              JSON.stringify({ notes: t.citations, files: t.sources ?? [] }),
          )
          .join("\n\n"),
    );
    return await draft(
      root,
      [file],
      "将最近讨论整理成个人笔记。沿用用户的语气和标签，把用户原话、笔记依据和助手推断区分开。" +
        (task ? "\n用户要求：" + task : ""),
      [],
      target,
      destination,
    );
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export async function revise(root: string, id: string, feedback: string) {
  const prior = JSON.parse(
    fs.readFileSync(byId(root, "proposals", id), "utf8"),
  );
  if (!prior.exportOnly && readNote(root, prior.target) !== prior.before)
    throw Error("原页已变化，请重新起草");
  const response = await model(
    '根据用户反馈修订待审稿，返回 {"body":"完整 Markdown","reason":"改了什么"}。保持已有事实、来源链接和原页中无关段落，应用写作画像。',
    [
      {
        type: "text",
        text: JSON.stringify({
          feedback,
          before: prior.before,
          draft: prior.after,
          style: profile(root),
          preferences: records(root, "memory"),
        }),
      },
    ],
  );
  if (
    typeof response.body !== "string" ||
    !response.body.trim() ||
    typeof response.reason !== "string"
  )
    throw Error("修订稿不完整");
  let after = response.body.trimEnd() + "\n";
  for (const match of prior.after.matchAll(/\[素材 \d+\]\([^)]+\)/g)) {
    if (!after.includes(match[0])) after += "\n" + match[0] + "\n";
  }
  return {
    id: save(root, "proposals", {
      target: prior.target,
      sources: prior.sources,
      before: prior.before,
      after,
      reason: response.reason,
      parent: id,
      exportOnly: prior.exportOnly,
      destination: prior.destination,
    }),
    reason: response.reason,
    target: prior.target,
    exportOnly: prior.exportOnly,
    destination: prior.destination,
  };
}

export async function chat(
  root: string,
  session: string,
  scope: string | undefined,
  show: (root: string, id: string) => string,
) {
  let pending = "";
  const terminal = !!process.stdin.isTTY;
  const rl = createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal,
  });
  console.log(
    "会话 " +
      session +
      "  ·  /回顾  /追问  /延伸  /润色 话题  ·  /素材 文件路径  /保存 [库内路径]  /修改 意见  /确认  /退出",
  );
  rl.setPrompt("你 › ");
  if (terminal) rl.prompt();
  try {
    for await (const line of rl) {
      const q = line.trim();
      if (q === "/退出") break;
      try {
        if (
          /^\/保存(?:\s|$)/.test(q) ||
          /^(把|将)?(刚才的|这段|这次)?(讨论|对话)(存成|整理成|写成)(一条|一篇)?笔记[。！!]?$/.test(
            q,
          )
        ) {
          const p = await fromChat(
            root,
            session,
            q.startsWith("/保存") ? q.slice(3).trim() || undefined : undefined,
          );
          pending = p.id;
          console.log(p.reason + "\n" + show(root, p.id) + "\n/确认 " + p.id);
        } else if (q.startsWith("/修改 ")) {
          if (!pending) throw Error("当前没有待修改稿，请先 /保存");
          const next = await revise(root, pending, q.slice(4).trim());
          pending = next.id;
          console.log(
            next.reason + "\n" + show(root, pending) + "\n/确认 " + pending,
          );
        } else if (q === "/确认" || q.startsWith("/确认 ")) {
          const id = q.slice(3).trim() || pending;
          if (!id) throw Error("请给出提案 ID");
          console.log(apply(root, id));
          if (id === pending) pending = "";
        } else if (q.startsWith("/素材 "))
          console.log(
            await answer(
              root,
              session,
              "整理这份素材，结合本次对话指出值得写入笔记的内容。",
              scope,
              [q.slice(4).trim()],
            ),
          );
        else if (q) console.log(await answer(root, session, q, scope));
      } catch (e) {
        console.error(e instanceof Error ? e.message : e);
      }
      if (terminal) rl.prompt();
    }
  } finally {
    rl.close();
  }
}
