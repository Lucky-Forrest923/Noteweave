import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

import { apply, records } from "../src/vault.ts";

test("连续检索、读笔记、核验原文引用", async (t) => {
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { answer } = await import("../src/chat.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-tools-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(root, "GC.md"),
    "# 标记清除\n\n原始定义。\n" + "留白\n".repeat(1600) + "\n示例编号为七。",
  );
  const replies = [
    { action: "search_notes", query: "标记清除" },
    { action: "read_note", path: "GC.md", query: "示例编号" },
    {
      answer: "示例编号为七。",
      citations: [
        { path: "GC.md", quote: "示例编号为七。" },
        { path: "GC.md", quote: "不存在。" },
      ],
    },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, opts: RequestInit) => {
      if (replies.length === 2) assert.match(String(opts.body), /GC\.md/);
      if (replies.length === 1) assert.match(String(opts.body), /示例编号为七/);
      return Response.json({
        choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
      });
    },
  );
  const reply = await answer(root, "课程", "再核对一下例子");
  assert.match(reply, /GC\.md.*示例编号为七/);
  assert.doesNotMatch(reply, /不存在/);
  assert.equal(replies.length, 0);
});

test("模型结合上一轮内容决定把原回答作为独立文件导出", async (t) => {
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { respond } = await import("../src/chat.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-intent-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const original = "# 标记清除\n\n先标记可达对象，再回收未标记对象。";
  const replies = [
    { answer: original },
    {
      action: "prepare_note",
      source: "last_answer",
      destination: "desktop",
      title: "垃圾回收",
      task: "沿用原文",
    },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, opts: RequestInit) => {
      if (replies.length === 1)
        assert.match(String(opts.body), /先标记可达对象/);
      return Response.json({
        choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
      });
    },
  );
  await respond(root, "课程", "解释标记清除");
  const result = await respond(
    root,
    "课程",
    "就按上面这版，我想在桌面上看到它",
  );
  assert.ok("proposal" in result);
  assert.equal(result.proposal.exportOnly, true);
  assert.equal(records(root, "proposals")[0].after, original);
  assert.throws(() => apply(root, result.proposal.id), /导出/);
  assert.equal(replies.length, 0);
});

test("画像、引用核对、会话延续、跨会话记忆和讨论归档", async (t) => {
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { answer, fromChat, revise, sessions } = await import("../src/chat.ts");
  const { learn, profile } = await import("../src/profile.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "复盘"));
  fs.writeFileSync(path.join(root, "复盘/A.md"), "# 复盘\n周一复查进度。");
  const quote = "周一复查进度。";
  const prefs = "以后复盘请保留日期";
  const requests: string[] = [];
  const replies = [
    { style: "使用短标题和具体日期" },
    {
      answer: "周一复查。",
      preference: prefs,
      citations: [
        { path: "复盘/A.md", quote },
        { path: "假.md", quote },
      ],
    },
    { answer: "沿用此前决定。", citations: [] },
    { answer: "过去曾提到日期。", citations: [] },
    {
      action: "draft",
      target: "结论.md",
      body: "# 复盘\n周一复查。",
      reason: "来自讨论",
    },
    { body: "# 复盘\n周一复查。" },
    { body: "# 行动项\n- 周一复查。", reason: "采用短列表" },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, opts: RequestInit) => {
      requests.push(String(opts.body));
      return Response.json({
        choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
      });
    },
  );
  await learn(root, ["复盘/A.md"]);
  assert.match(profile(root), /具体日期/);
  const first = await answer(root, "项目", "复盘是什么？" + prefs, "复盘");
  assert.match(first, /复盘\/A.md/);
  assert.doesNotMatch(first, /假.md/);
  assert.equal(records(root, "memory")[0].rule, prefs);
  await answer(root, "项目", "/追问 这个决定");
  assert.match(requests[2], /周一复查。/);
  await answer(root, "新主题", "复盘日期");
  assert.match(requests[3], /以后复盘请保留日期/);
  assert.equal(sessions(root).length, 2);
  const p = await fromChat(root, "项目", "结论.md");
  assert.equal(fs.existsSync(path.join(root, "结论.md")), false);
  const revised = await revise(root, p.id, "用行动项列表");
  apply(root, revised.id);
  assert.match(fs.readFileSync(path.join(root, "结论.md"), "utf8"), /行动项/);
  assert.match(
    fs.readFileSync(path.join(root, "结论.md"), "utf8"),
    /note-sources/,
  );
  assert.throws(() => apply(root, p.id), /变化/);
  assert.match(fs.readFileSync(path.join(root, "结论.md"), "utf8"), /周一复查/);
  assert.match(requests[4], /使用短标题和具体日期/);
});
