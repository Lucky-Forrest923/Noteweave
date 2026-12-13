import fs from "node:fs";
import { atomic, hash, state } from "./vault.ts";
import { model } from "./model.ts";

// Checkpoint only completed turns. A changed prefix invalidates its summary.
export async function conversationContext<T>(
  root: string,
  session: string,
  turns: T[],
) {
  const file = state(root, "summaries/" + hash(session) + ".json");
  let count = 0,
    summary = "";
  if (fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (
      saved.count <= turns.length &&
      saved.prefix === hash(JSON.stringify(turns.slice(0, saved.count)))
    ) {
      count = saved.count;
      summary = saved.summary;
    }
  }
  const remaining = turns.slice(count);
  if (remaining.length <= 8 && JSON.stringify(remaining).length <= 16000)
    return { summary, past: remaining };
  let keep = Math.min(3, remaining.length);
  while (
    keep > 0 &&
    JSON.stringify(remaining.slice(remaining.length - keep)).length > 10000
  )
    keep--;
  const end = turns.length - keep;
  let chunk = "";
  async function flush() {
    if (!chunk) return;
    const r = await model(
      '你是会话记忆整理器。把旧摘要与记录合并为不超过1800字的续聊摘要。保留用户意图、约束、纠正、已决定与未决事项、来源路径、头脑风暴的进度和最后的问题。区分用户观点与助手推测。输出 JSON {"summary":"..."}。',
      [{ type: "text", text: JSON.stringify({ summary, records: chunk }) }],
      "整理会话摘要",
    );
    if (
      typeof r.summary !== "string" ||
      !r.summary.trim() ||
      r.summary.length > 5000
    )
      throw Error("历史摘要格式错误，原会话仍保存在库内");
    summary = r.summary;
    chunk = "";
  }
  for (const turn of turns.slice(count, end)) {
    let item = JSON.stringify(turn) + "\n";
    while (item.length) {
      const n = Math.min(item.length, 10000 - chunk.length);
      chunk += item.slice(0, n);
      item = item.slice(n);
      if (chunk.length === 10000) await flush();
    }
  }
  if (end > count) {
    await flush();
    atomic(
      file,
      JSON.stringify({
        count: end,
        prefix: hash(JSON.stringify(turns.slice(0, end))),
        summary,
      }),
    );
  }
  return { summary, past: turns.slice(end) };
}
