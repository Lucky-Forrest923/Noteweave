import fs from "node:fs";
import { atomic, readNote, state } from "./vault.ts";
import { model } from "./model.ts";

export function profile(root: string) {
  const file = state(root, "style.md");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}
export function saveProfile(root: string, text: string): string {
  const file = state(root, "style.md");
  if (!text.trim()) {
    fs.rmSync(file, { force: true });
    return "";
  }
  const body = text.trim() + "\n";
  atomic(file, body);
  return body;
}
export async function learn(root: string, examples: string[]) {
  const samples = [...new Set(examples)].map((path) => {
    const body = readNote(root, path);
    if (!body?.trim()) throw Error("找不到有效范例 " + path);
    return { path, excerpt: body.slice(0, 5000) };
  });
  if (!samples.length || samples.length > 8)
    throw Error("请选择 1–8 篇亲写笔记");
  const r = await model(
    '根据范例归纳用户写笔记的习惯，输出 {"style":"Markdown 风格指南"}。聚焦内容取舍、标题与结构、长短句、标签、引文和不确定性的表达。每项用样例支持。样本不足时标出局限，仅归纳写作习惯。',
    [{ type: "text", text: JSON.stringify(samples) }],
    "归纳风格指南",
  );
  if (typeof r.style !== "string" || !r.style.trim())
    throw Error("风格画像为空");
  const body =
    r.style.trim() +
    "\n\n范例来源\n" +
    samples.map((s) => "- " + s.path).join("\n") +
    "\n";
  atomic(state(root, "style.md"), body);
  return body;
}
