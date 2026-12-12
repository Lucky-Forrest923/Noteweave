import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as readNoteSection } from "../src/tools/plugins/read-note-section.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeLongNoteVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-section-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const filler = "背景推导占位内容。\n".repeat(450); // > 4000 chars
  const body = [
    "# 图论笔记",
    filler,
    "## 最小生成树",
    "### Kruskal 算法",
    "按边权从小到大并查集加边。",
    "### Prim 算法",
    "从单点出发逐步扩充割边。",
    "## 拓扑排序",
    "每次取出入度为 0 的顶点。",
  ].join("\n");
  fs.writeFileSync(path.join(root, "图论.md"), body);
  return { root, body };
}

test("read_note_section 读取超过 4000 字符之后的嵌套章节并保留父子范围", async (t) => {
  const { root } = makeLongNoteVault(t);
  const registry = createToolRegistry([], [readNoteSection]);
  const used = new Set<string>();
  const pages: { path: string; excerpt: string }[] = [];

  const res = await registry.executeCall(
    { action: "read_note_section", path: "图论.md", heading: "最小生成树" },
    {
      root,
      registerCandidate() {},
      recordReadPage: (p) => pages.push(p),
    },
    used,
    "chat",
  );
  assert.equal(res.handled, true);
  if (!res.handled) return;
  const out = res.outcome as {
    heading: string;
    content: string;
    truncated: boolean;
  };
  assert.equal(out.heading, "最小生成树");
  assert.match(out.content, /Kruskal 算法/);
  assert.match(out.content, /Prim 算法/);
  assert.doesNotMatch(out.content, /拓扑排序/);
  assert.equal(out.truncated, false);
  assert.equal(pages.length, 1);
  assert.match(pages[0].excerpt, /按边权从小到大并查集加边/);
});

test("read_note_section 支持按行号范围读取并在未匹配标题时返回可用标题列表", async (t) => {
  const { root } = makeLongNoteVault(t);
  const registry = createToolRegistry([], [readNoteSection]);
  const used = new Set<string>();

  const byLine = await registry.executeCall(
    { action: "read_note_section", path: "图论.md", startLine: 1, endLine: 2 },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (byLine.handled) {
    const out = byLine.outcome as { lineStart: number; lineEnd: number; content: string };
    assert.equal(out.lineStart, 1);
    assert.equal(out.lineEnd, 2);
    assert.match(out.content, /^# 图论笔记\n背景推导占位内容/);
  }

  const missing = await registry.executeCall(
    { action: "read_note_section", path: "图论.md", heading: "不存在章节" },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (missing.handled) {
    const out = missing.outcome as { error: string; availableHeadings: string[] };
    assert.match(out.error, /get_note_outline/);
    assert.ok(out.availableHeadings.includes("拓扑排序"));
  }
});

test("read_note_section 在 answer() 中支持超 4000 字符后原文引用核验", async (t) => {
  const { root } = makeLongNoteVault(t);
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { answer } = await import("../src/chat.ts");
  const replies = [
    { action: "read_note_section", path: "图论.md", heading: "拓扑排序" },
    {
      answer: "拓扑排序每次取出入度为 0 的顶点。",
      citations: [{ path: "图论.md", quote: "每次取出入度为 0 的顶点。" }],
    },
  ];
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
    }),
  );

  const reply = await answer(root, "算法", "拓扑排序怎么执行？");
  assert.match(reply, /图论\.md.*每次取出入度为 0 的顶点。/);
  assert.equal(replies.length, 0);
});
