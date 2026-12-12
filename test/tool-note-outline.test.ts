import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as getNoteOutline } from "../src/tools/plugins/get-note-outline.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-outline-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "算法"));
  fs.mkdirSync(path.join(root, "随笔"));

  const noteText = [
    "---",
    "title: 图论最短路",
    "tags: [图论, 最短路]",
    "triggers:",
    "  - 非负权单源最短路",
    "  - 带负权边排查",
    "---",
    "# Dijkstra 算法",
    "核心性质：贪心定稿。",
    "",
    "```python",
    "# 代码里的注释不是标题",
    "def dijkstra():",
    "    pass",
    "```",
    "",
    "## 适用条件",
    "所有边权必须非负。参考 [[Bellman-Ford]] 与 [拓扑排序](./拓扑.md)。",
    "### 常见陷阱",
    "- [ ] 补充三顶点负权反例",
    "",
    "##### 极深小节",
    "默认 maxLevel=4 应跳过这里。",
  ].join("\n");

  fs.writeFileSync(path.join(root, "算法", "最短路.md"), noteText);
  fs.writeFileSync(path.join(root, "随笔", "日记.md"), "# 今日记录\n天气晴。");
  return root;
}

test("get_note_outline 解析 Frontmatter、跳过代码块标题、按 maxLevel 过滤", async (t) => {
  const root = makeVault(t);
  const registry = createToolRegistry([], [getNoteOutline]);
  const used = new Set<string>();
  const candidates: string[] = [];

  const res = await registry.executeCall(
    { action: "get_note_outline", path: "算法/最短路.md" },
    { root, registerCandidate: (h) => candidates.push(h.path) },
    used,
    "chat",
  );
  assert.equal(res.handled, true);
  if (!res.handled) return;
  const out = res.outcome as {
    frontmatter: Record<string, string | string[]>;
    outline: { level: number; title: string; preview: string }[];
    linkCount: number;
    openTaskCount: number;
  };
  assert.equal(out.frontmatter.title, "图论最短路");
  assert.deepEqual(out.frontmatter.tags, ["图论", "最短路"]);
  assert.deepEqual(out.frontmatter.triggers, ["非负权单源最短路", "带负权边排查"]);
  assert.deepEqual(
    out.outline.map((s) => [s.level, s.title]),
    [
      [1, "Dijkstra 算法"],
      [2, "适用条件"],
      [3, "常见陷阱"],
    ],
  );
  assert.equal(out.outline.some((s) => s.title.includes("代码里的注释")), false);
  assert.equal(out.outline[0].preview, "核心性质：贪心定稿。");
  assert.equal(out.linkCount, 2);
  assert.equal(out.openTaskCount, 1);
  assert.ok(candidates.includes("算法/最短路.md"));

  const deep = await registry.executeCall(
    { action: "get_note_outline", path: "算法/最短路.md", maxLevel: 5 },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (deep.handled) {
    const deepOut = deep.outcome as typeof out;
    assert.ok(deepOut.outline.some((s) => s.level === 5 && s.title === "极深小节"));
  }
});

test("get_note_outline 校验缺失文件与 scope 越界", async (t) => {
  const root = makeVault(t);
  const registry = createToolRegistry([], [getNoteOutline]);
  const used = new Set<string>();

  const outOfScope = await registry.executeCall(
    { action: "get_note_outline", path: "随笔/日记.md" },
    { root, scope: "算法", registerCandidate() {} },
    used,
    "chat",
  );
  if (outOfScope.handled) {
    assert.match(String((outOfScope.outcome as { error: string }).error), /有效/);
  }

  const missing = await registry.executeCall(
    { action: "get_note_outline", path: "算法/不存在.md" },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (missing.handled) {
    assert.match(String((missing.outcome as { error: string }).error), /不存在/);
  }
});

test("get_note_outline 与 answer() 端到端集成", async (t) => {
  const root = makeVault(t);
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { answer } = await import("../src/chat.ts");
  const replies = [
    { action: "get_note_outline", path: "算法/最短路.md" },
    { answer: "该笔记包含 Dijkstra 算法及适用条件小节。", citations: [] },
  ];
  t.mock.method(globalThis, "fetch", async (_u: string, init: RequestInit) => {
    if (replies.length === 1) assert.match(String(init.body), /常见陷阱/);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
    });
  });

  const reply = await answer(root, "图论", "最短路笔记的大纲有哪些小节？");
  assert.match(reply, /适用条件/);
  assert.equal(replies.length, 0);
});
