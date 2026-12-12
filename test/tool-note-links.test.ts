import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as findNoteLinks } from "../src/tools/plugins/find-note-links.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeLinkVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-links-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "图论"));
  fs.mkdirSync(path.join(root, "基础"));

  fs.writeFileSync(
    path.join(root, "图论", "Dijkstra.md"),
    [
      "---",
      "tags: [图论, 最短路]",
      "---",
      "# Dijkstra 算法",
      "基于 [[优先队列|最小堆]] 和 [BFS 笔记](../基础/BFS.md#层序) 扩展。",
      "相关概念：[[尚未创建的笔记]]。",
      "详见外部资料 [Wiki](https://example.com) 与 [附件](../note-sources/abc/slide.pdf)。",
      "#贪心",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "基础", "优先队列.md"),
    "# 优先队列\n常用于 [[Dijkstra]] 优化。\n标签 #图论",
  );
  fs.writeFileSync(
    path.join(root, "基础", "BFS.md"),
    "# BFS\n无权图最短路，见 [Dijkstra](../图论/Dijkstra.md)。",
  );
  fs.writeFileSync(
    path.join(root, "图论", "Bellman-Ford.md"),
    "# Bellman-Ford\n处理负权边。\n#最短路 #图论",
  );
  return root;
}

test("find_note_links 识别 WikiLink、相对 Markdown 链接、Backlinks、共享标签与未解析链接", async (t) => {
  const root = makeLinkVault(t);
  const registry = createToolRegistry([], [findNoteLinks]);
  const used = new Set<string>();
  const candidates: string[] = [];

  const res = await registry.executeCall(
    { action: "find_note_links", path: "图论/Dijkstra.md" },
    { root, registerCandidate: (h) => candidates.push(h.path) },
    used,
    "chat",
  );
  assert.equal(res.handled, true);
  if (!res.handled) return;
  const out = res.outcome as {
    path: string;
    tags: string[];
    outgoingLinks: { target: string; kind: string }[];
    backlinks: { source: string; line: number; context: string }[];
    sharedTagNotes: { path: string; sharedTags: string[] }[];
    unresolvedLinks: { raw: string }[];
  };

  assert.deepEqual(out.tags.sort(), ["图论", "最短路", "贪心"].sort());
  assert.deepEqual(
    out.outgoingLinks.map((l) => l.target).sort(),
    ["基础/BFS.md", "基础/优先队列.md"].sort(),
  );
  assert.deepEqual(
    out.backlinks.map((b) => b.source).sort(),
    ["基础/BFS.md", "基础/优先队列.md"].sort(),
  );
  assert.ok(out.backlinks.some((b) => b.context.includes("[[Dijkstra]]")));
  assert.equal(out.sharedTagNotes[0].path, "图论/Bellman-Ford.md");
  assert.deepEqual(out.sharedTagNotes[0].sharedTags.sort(), ["图论", "最短路"].sort());
  assert.equal(out.unresolvedLinks.length, 1);
  assert.match(out.unresolvedLinks[0].raw, /尚未创建的笔记/);
  assert.ok(candidates.includes("图论/Bellman-Ford.md"));
});
