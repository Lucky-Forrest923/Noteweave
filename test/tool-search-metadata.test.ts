import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as searchByMetadata } from "../src/tools/plugins/search-by-metadata.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeMetaVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-meta-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const recentFile = path.join(root, "今日复盘.md");
  fs.writeFileSync(
    recentFile,
    [
      "---",
      "tags: [图论, 复习]",
      "---",
      "# 今日图论复盘",
      "- [ ] 补写负权边反例",
      "推导过程待核对。",
    ].join("\n"),
  );

  const oldFile = path.join(root, "旧笔记.md");
  fs.writeFileSync(
    oldFile,
    "# 旧图论笔记\n这是很久以前的内容。\n" + "扩展说明\n".repeat(40) + "#图论",
  );
  const twentyDaysAgo = new Date(Date.now() - 20 * 86_400_000);
  fs.utimesSync(oldFile, twentyDaysAgo, twentyDaysAgo);

  const otherFile = path.join(root, "杂记.md");
  fs.writeFileSync(otherFile, "# 随想\n- [x] 已完成事项\n#生活");

  return root;
}

test("search_by_metadata 按标签、时间窗口、待办项过滤并支持排序", async (t) => {
  const root = makeMetaVault(t);
  const registry = createToolRegistry([], [searchByMetadata]);
  const used = new Set<string>();
  const candidates: string[] = [];

  const recentTagged = await registry.executeCall(
    { action: "search_by_metadata", tag: "#图论", updatedWithinDays: 7 },
    { root, registerCandidate: (h) => candidates.push(h.path) },
    used,
    "chat",
  );
  if (recentTagged.handled) {
    const out = recentTagged.outcome as {
      totalMatched: number;
      results: { path: string; openTaskCount: number; pendingVerifications: string[] }[];
    };
    assert.equal(out.totalMatched, 1);
    assert.equal(out.results[0].path, "今日复盘.md");
    assert.equal(out.results[0].openTaskCount, 1);
    assert.equal(out.results[0].pendingVerifications.length, 1);
    assert.ok(candidates.includes("今日复盘.md"));
  }

  const tasks = await registry.executeCall(
    { action: "search_by_metadata", hasOpenTasks: true },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (tasks.handled) {
    const out = tasks.outcome as { results: { path: string }[] };
    assert.deepEqual(
      out.results.map((r) => r.path),
      ["今日复盘.md"],
    );
  }

  const longest = await registry.executeCall(
    { action: "search_by_metadata", tag: "图论", sortBy: "longest" },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (longest.handled) {
    const out = longest.outcome as { results: { path: string }[] };
    assert.deepEqual(
      out.results.map((r) => r.path),
      ["旧笔记.md", "今日复盘.md"],
    );
  }
});
