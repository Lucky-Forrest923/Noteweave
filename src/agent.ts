import { profile } from "./profile.ts";
import path from "node:path";
import { model, ingest } from "./model.ts";
import type { Part } from "./model.ts";
import { createToolRegistry, loadPluginTools } from "./tools/registry.ts";
import { recallMemories } from "./memory.ts";
import {
  encodeLinkSegment,
  note,
  readNote,
  save,
  search,
} from "./vault.ts";

const txt = (data: unknown): Part => ({
  type: "text",
  text: JSON.stringify(data),
});

export type NoteDestination = "vault" | "desktop" | "export";

export function exportTitle(title: string) {
  const stem = path
    .basename(title.replaceAll("\\", "/"))
    .replace(/\.md$/i, "")
    .trim()
    .replace(/^\.+/, "");
  return (
    (stem.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 70) || "笔记") + ".md"
  );
}

function patchNote(body: string, edits: unknown[]) {
  const spans = edits
    .map((edit) => {
      if (
        typeof edit !== "object" ||
        edit === null ||
        !("old" in edit) ||
        !("new" in edit) ||
        typeof edit.old !== "string" ||
        !edit.old ||
        typeof edit.new !== "string" ||
        edit.old === edit.new
      )
        throw Error("每处补写需要提供不同的原文和替换文本");
      const start = body.indexOf(edit.old);
      if (start < 0 || body.indexOf(edit.old, start + 1) >= 0)
        throw Error("补写位置无法唯一匹配，请引用更多原文");
      return { start, end: start + edit.old.length, text: edit.new };
    })
    .sort((a, b) => b.start - a.start);
  let next = body.length;
  for (const span of spans) {
    if (span.end > next) throw Error("补写位置重叠，请合并修改");
    body = body.slice(0, span.start) + span.text + body.slice(span.end);
    next = span.start;
  }
  return body;
}

export async function draft(
  root: string,
  files: string[],
  instruction: string,
  examples: string[],
  forced?: string,
  destination?: NoteDestination,
) {
  const parts: Part[] = [];
  const sources: string[] = [];
  for (const file of files) {
    const stem = path.resolve(file).slice(0, -path.extname(file).length);
    const subtitle = files.find((f) => path.resolve(f) === stem + ".srt");
    const source = await ingest(root, file, subtitle, instruction);
    const isPresentation = [".pptx", ".ppt"].includes(
      path.extname(file).toLowerCase(),
    );
    if (isPresentation && source.parts.length > 1) {
      const [text, ...images] = source.parts;
      parts.push(text);
      for (let offset = 0; offset < images.length; offset += 8) {
        const result = await model(
          '读取幻灯片内嵌图片，返回 {"observations":"按幻灯片和图片编号记录可见原文、图示关系、公式，以及与用户任务相关的细节。辨认不清的部分须注明。"}。',
          [
            txt({ task: instruction, source: source.rel }),
            ...images.slice(offset, offset + 8),
          ],
          `读取 ${path.basename(file)} 图片（第 ${offset / 8 + 1} 批）`,
          300000,
        );
        if (
          typeof result?.observations !== "string" ||
          !result.observations.trim()
        )
          throw Error(`模型未返回 ${path.basename(file)} 的图片读取结果`);
        parts.push(
          txt({ source: source.rel, observations: result.observations }),
        );
      }
    } else {
      parts.push(...source.parts);
    }
    sources.push(source.rel);
  }
  const read = new Map<string, string | null>();
  let total = 0;
  function load(rel: string) {
    const body = readNote(root, rel);
    if (!read.has(rel)) total += body?.length ?? 0;
    if (total > 100000)
      throw Error("候选笔记超过上下文预算，请缩小检索或选择较短的范例");
    read.set(rel, body);
    return { path: rel, body };
  }
  const context: unknown[] = [
    {
      task: instruction,
      style: profile(root),
      target: forced ?? null,
      preferences: recallMemories(root, instruction),
      examples: examples.map(load),
    },
  ];
  if (forced) context.push(load(forced));
  const initialQuery = [
    forced ?? "",
    instruction,
    ...files.map((f) => path.basename(f)),
    ...parts
      .filter((p) => p.type === "text")
      .slice(0, 4)
      .map((p) => p.text.slice(0, 1200)),
  ].join(" ");
  const candidates = search(root, initialQuery);
  context.push({ query: initialQuery, hits: candidates });
  const styleExamples = new Set(examples);
  for (const hit of candidates) {
    if (styleExamples.size >= 3) break;
    if (hit.path === forced || styleExamples.has(hit.path)) continue;
    const body = readNote(root, hit.path);
    if (!body?.trim()) continue;
    styleExamples.add(hit.path);
    const match = hit.excerpt ? body.indexOf(hit.excerpt) : -1;
    context.push({
      styleExample: hit.path,
      opening: body.slice(0, 1800),
      relevantSection:
        match >= 1800 ? body.slice(match - 450, match + 1500) : undefined,
    });
  }
  const allowed = new Set<string>([
    ...examples,
    ...candidates.map((hit) => hit.path),
  ]);
  const pluginTools = (await loadPluginTools()).filter((t) =>
    t.scopes?.includes("agent"),
  );
  const registry = createToolRegistry([], pluginTools);
  const agentCatalog = registry.formatPromptCatalog("agent");
  const usedTools = new Set<string>();
  const system =
    "你是个人笔记编辑。先弄清任务与资料中的主题，必要时 search 查准主题，read 阅读相关笔记理解其结构与深度。每轮选择一个动作：" +
    '{"action":"search","query":"主题或体裁"}，{"action":"read","paths":["候选路径"]}，或 ' +
    '{"action":"draft","destination":"vault|desktop|export","target":"新建.md","body":"完整 Markdown 正文","reason":"说明目标和风格依据"}，或 ' +
    '{"action":"patch","target":"已有.md","edits":[{"old":"原文唯一片段","new":"修改后的片段"}],"reason":"说明目标和风格依据"}。' +
    "现有页须先读全文并用 patch，只修改任务要求的最小范围；old 必须逐字复制原文且只出现一次。用同类型范例学习结构、取舍、语气，适用的明确偏好优先。" +
    "写成适合回看和复习的笔记：保留任务相关的关键术语、定义、推导、步骤、例子和适用条件；用小标题组织概念及其关系，去掉空泛导语和重复总结。优先模仿所附范例的取舍、句式、章节层级和记法。范例只提供写法和背景。保留原资料中的数字、代码和公式，无法确认的地方标为待核对。材料有时间码或页码时在对应事实旁标注。" +
    "根据用户实际提出的保存意图选择 destination：笔记库用 vault，系统桌面用 desktop，其他位置或只要文件用 export。未提出外部位置时默认 vault。外部导出时只给文件名，应用负责打开保存窗口。不得把外部位置写进库内路径。" +
    (destination && destination !== "vault"
      ? "本次只生成待导出的独立文稿，使用 draft，target 只给文件名，保存位置由应用处理。"
      : "") +
    (agentCatalog ? "\n扩展检索工具：\n" + agentCatalog : "");

  for (let i = 0; i < 9; i++) {
    const action = await model(
      system,
      [txt(context), ...parts],
      `整理笔记（第 ${i + 1} 轮）`,
      300000,
    );
    if (action.action === "search" && typeof action.query === "string") {
      const hits = search(root, action.query);
      hits.forEach((h) => allowed.add(h.path));
      context.push({ query: action.query, hits });
    } else if (
      action.action === "read" &&
      Array.isArray(action.paths) &&
      action.paths.length <= 4 &&
      action.paths.every((p: string) => allowed.has(p))
    ) {
      context.push(action.paths.map(load));
    } else if (
      (action.action === "draft" || action.action === "patch") &&
      typeof action.target === "string" &&
      typeof action.reason === "string"
    ) {
      const resolved = forced
        ? "vault"
        : (destination ?? action.destination ?? "vault");
      if (!["vault", "desktop", "export"].includes(resolved)) {
        context.push({ error: "请选择有效的保存位置" });
        continue;
      }
      const exportOnly = resolved !== "vault";
      const target = exportOnly ? exportTitle(action.target) : action.target;
      if (exportOnly && action.action !== "draft") {
        context.push({ error: "导出任务请生成完整的独立文稿" });
        continue;
      }
      if (!exportOnly) {
        try {
          note(root, target);
        } catch {
          context.push({ error: "请选择有效的库内 Markdown 路径" });
          continue;
        }
      }
      if (forced && target !== forced) {
        context.push({ error: "指定目标为 " + forced });
        continue;
      }
      const current = exportOnly ? null : readNote(root, target);
      if (current !== null && !read.has(target)) {
        context.push({ error: "已有笔记需检索并读取全文" });
        continue;
      }
      const before = exportOnly ? null : (read.get(target) ?? null);
      if (before !== current) throw Error("起草期间原笔记发生变化，请重试");
      let after: string;
      if (before !== null) {
        try {
          if (
            action.action !== "patch" ||
            !Array.isArray(action.edits) ||
            !action.edits.length
          )
            throw Error("已有笔记必须使用 patch");
          after = patchNote(before, action.edits);
        } catch (error) {
          context.push({
            error: error instanceof Error ? error.message : String(error),
          });
          continue;
        }
      } else if (
        action.action === "draft" &&
        typeof action.body === "string" &&
        action.body.trim()
      ) {
        const checked = await model(
          '对照原始素材、用户要求和既有笔记范例校订初稿。逐项检查遗漏的关键点、事实错误、无依据的补充、公式和例子。直接给出修订后的完整笔记，删除套话和重复内容，保留准确的页码与出处。初稿已经符合要求时原样返回。输出 {"body":"完整 Markdown"}。',
          [txt(context), txt({ draft: action.body }), ...parts],
          "校订笔记",
          300000,
        );
        if (typeof checked?.body !== "string" || !checked.body.trim())
          throw Error("校订阶段没有返回完整笔记");
        after = checked.body.trimEnd() + "\n";
      } else {
        context.push({ error: "新建笔记请用 draft 并提供正文" });
        continue;
      }
      const links = sources
        .map((s) =>
          path.posix
            .relative(path.posix.dirname(target), s)
            .split("/")
            .map(encodeLinkSegment)
            .join("/"),
        )
        .filter((s) => !after.includes(s));
      if (before === null && links.length)
        after +=
          "\n" +
          links.map((s, i) => "[素材 " + (i + 1) + "](" + s + ")").join(" · ") +
          "\n";
      return {
        id: save(root, "proposals", {
          target,
          before,
          after,
          reason: action.reason,
          sources,
          exportOnly,
          destination: resolved,
        }),
        target,
        reason: action.reason,
        exportOnly,
        destination: resolved,
      };
    } else {
      const agentCall = await registry.executeCall(
        action,
        {
          root,
          question: instruction,
          registerCandidate: (hit) => allowed.add(hit.path),
        },
        usedTools,
        "agent",
      );
      if (agentCall.handled) {
        context.push({
          action: agentCall.action,
          ...agentCall.args,
          result: agentCall.outcome,
        });
        continue;
      }
      context.push({
        error: "请先 search，按命中路径 read，再使用合法的 draft 动作",
      });
    }
  }
  throw Error("达到模型工具调用轮数上限，本轮未生成提案");
}
