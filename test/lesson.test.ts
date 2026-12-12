import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { apply } from "../src/vault.ts";

test("诊断、答错修补、重开恢复、结课与提案审阅", async t => {
  process.env.NOTE_API_BASE = "http://localhost:11434/v1";
  const { advanceLesson, lesson, lessonSessions, lessonProposal } = await import("../src/lesson.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-lesson-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "Dijkstra.md");
  const original = "# Dijkstra\n非负边权保证已定稿的距离不会缩短。\n";
  fs.writeFileSync(file, original);
  const replies = [
    { explanation: "先检查定稿条件。", question: "为什么取出最小值就能定稿？" },
    { explanation: "堆只能保证当前最小。", question: "一条负边可能怎样改变距离？" },
    { explanation: "你已经解释了非负条件。", complete: true },
    { body: "负边可能缩短已经定稿的距离。" },
  ];
  const prompts: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    prompts.push(String(init.body));
    return Response.json({ choices: [{ message: { content: JSON.stringify(replies.shift()) } }] });
  });
  await assert.rejects(advanceLesson(root, "课程", 0, "Zzz"), /没有找到/);
  await advanceLesson(root, "课程", 0, "Dijkstra");
  assert.match(prompts[0], /非负边权保证/);
  assert.deepEqual(lessonSessions(root), ["课程"]);
  await advanceLesson(root, "课程", 1, "因为堆顶最小");
  assert.match(prompts[1], /因为堆顶最小/);
  assert.equal(lesson(root, "课程")?.exchanges[0].step.question, "一条负边可能怎样改变距离？");
  await assert.rejects(advanceLesson(root, "课程", 1, "旧答案"));
  await advanceLesson(root, "课程", 2, "负边会让前面的路径比整条路径还长");
  await assert.rejects(advanceLesson(root, "课程", 3, "重复提交"), /已完成/);
  const p = await lessonProposal(root, "课程");
  assert.equal(fs.readFileSync(file, "utf8"), original);
  apply(root, p.id);
  const written = fs.readFileSync(file, "utf8");
  assert.match(written, /## 学习小结/);
  assert.match(written, /> 负边会让前面的路径比整条路径还长/);
});
