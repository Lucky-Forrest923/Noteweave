import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { model } from "./model.ts";
import { hash, state, search, readNote, save } from "./vault.ts";
import { recordStudyInteraction } from "./memory.ts";

type Step = { explanation: string; question: string };
type Source = { path: string; text: string };
type Opening = { session: string; goal: string; sources: Source[]; step: Step };
type Exchange = { answer: string; step: Step };
const directory = (root: string, session: string) => state(root, "lessons/" + hash(session));
function load<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

// Publish only fully written revisions. Two windows answering the same question
// compete for one filename, so only one continuation can become visible.
function commit(dir: string, revision: number, value: Opening | Exchange) {
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, randomUUID() + ".tmp");
  fs.writeFileSync(tmp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  try {
    fs.linkSync(tmp, path.join(dir, revision + ".json"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw Error("学习进度已变化，请重新打开学习记录");
    throw error;
  } finally {
    fs.unlinkSync(tmp);
  }
}
export function lesson(root: string, session: string) {
  const dir = directory(root, session);
  const first = path.join(dir, "0.json");
  if (!fs.existsSync(first)) return null;
  const start = load<Opening>(first);
  const exchanges: Exchange[] = [];
  while (fs.existsSync(path.join(dir, exchanges.length + 1 + ".json")))
    exchanges.push(load<Exchange>(path.join(dir, exchanges.length + 1 + ".json")));
  return { ...start, exchanges };
}
export function lessonSessions(root: string): string[] {
  const parent = state(root, "lessons");
  if (!fs.existsSync(parent)) return [];
  return fs.readdirSync(parent).filter(name => /^[a-f0-9]{64}$/.test(name))
    .flatMap(name => {
      const file = state(root, "lessons/" + name + "/0.json");
      return fs.existsSync(file) ? [load<Opening>(file).session] : [];
    });
}
export async function advanceLesson(root: string, session: string, revision: number, input: string) {
  const prior = lesson(root, session);
  const answer = input.trim();
  if (!answer || revision !== (prior ? prior.exchanges.length + 1 : 0)) throw Error("请输入内容并确认当前题目");
  if (prior && prior.exchanges.at(-1)?.step.question === "") throw Error("本课已完成，请整理学习笔记");
  const sources = prior?.sources ?? search(root, answer).slice(0, 3).map(hit => {
    const body = readNote(root, hit.path) ?? "";
    const offset = Math.max(0, body.indexOf(hit.excerpt) - 1500);
    return { path: hit.path, text: body.slice(offset, offset + 5000) };
  }).filter(s => s.text.trim());
  if (!sources.length) throw Error("没有找到相关笔记，请输入笔记标题或具体知识点");
  const result = await model(
    '你是基于已有笔记的一对一教师。用中文，每次只教一个推理步骤。返回 {"explanation":"给学生的简短反馈或讲解","question":"一道等待学生回答的开放题","complete":false}。' +
    (prior ? '先评价本次回答中的具体推理，指出卡点。有误则用例子修补并追问，掌握则推进到下一步。学生已经通过回答独立展示目标能力时，简短总结并返回 complete:true 和空 question。' :
    '这是首次诊断。结合笔记和目标，先问一道能暴露理解边界的具体问题，不提前透露答案。'),
    [{ type: "text", text: JSON.stringify(prior ? { lesson: prior, answer } : { goal: answer, sources }) }],
    "学习指导", undefined, true,
  );
  const done = !!prior && result?.complete === true;
  if (typeof result?.explanation !== "string" || !result.explanation.trim() ||
      (!done && (typeof result.question !== "string" || !result.question.trim()))) throw Error("教学回复不完整，请重试");
  const step = { explanation: result.explanation.trim(), question: done ? "" : result.question.trim() };
  commit(directory(root, session), revision, prior ? { answer, step } : { session, goal: answer, sources, step });
  if (prior) {
    try {
      recordStudyInteraction(root, {
        paths: prior.sources.map((s) => s.path),
        goal: prior.goal,
        completed: done,
      });
    } catch {
      // Non-fatal mastery ledger update.
    }
  }
  return lesson(root, session);
}
export async function lessonProposal(root: string, session: string) {
  const current = lesson(root, session);
  if (!current?.exchanges.length) throw Error("请先回答诊断题");
  const { goal, sources, step, exchanges } = current;
  const result = await model('根据学习记录整理可追加到原笔记的小节。用中文 Markdown，总结学生已经用回答展示的理解、关键推理和仍需练习的问题。区分学生的原话和教师补充，按最新作答更新早期诊断。先核对证明中每个不等号，严格不等式不可弱化为非严格不等式后仍宣称矛盾。正文直接写知识点，省略会话编号和小节总标题（宿主会添加），必要的小标题用三级。返回 {"body":"小节正文"}。',
    [{ type: "text", text: JSON.stringify({ goal, sources, step, exchanges }) }], "整理学习笔记", undefined, true);
  if (typeof result?.body !== "string" || !result.body.trim()) throw Error("学习笔记为空，请重试");
  const target = current.sources[0].path;
  const before = readNote(root, target);
  if (before === null) throw Error("来源笔记已移除");
  const reason = "根据本次答题记录追加学习小结";
  const after = before.trimEnd() + "\n\n## 学习小结\n\n" + result.body.trim() + "\n\n### 最近一次作答（原文）\n\n" +
    current.exchanges.at(-1)!.answer.split(/\r?\n/).map(line => "> " + line).join("\n") + "\n";
  const id = save(root, "proposals", { target, before, after, reason, sources: current.sources.map(s => s.path) });
  return { id, target, reason };
}
