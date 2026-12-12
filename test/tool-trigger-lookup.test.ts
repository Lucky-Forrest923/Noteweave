import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as matchProblemTriggers } from "../src/tools/plugins/match-problem-triggers.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeTriggerVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-triggers-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(root, "Bellman-Ford.md"),
    [
      "---",
      "triggers: [有向图存在负权边, 需要检测负环, 单源最短路径]",
      "---",
      "# Bellman-Ford 算法",
      "## 适用条件",
      "当图中有负权边但无负环时求单源最短路，可通过 V-1 轮松弛得到正确结果。",
      "## 边界条件",
      "时间复杂度较高 O(VE)，正权图优先用 Dijkstra。",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(root, "Dijkstra.md"),
    [
      "# Dijkstra 算法",
      "## 适用条件",
      "所有边权必须非负时的单源最短路径。",
      "## 易错与反例",
      "存在负权边时会提前定稿导致结果错误。",
    ].join("\n"),
  );

  fs.writeFileSync(
    path.join(root, "并查集.md"),
    [
      "# 并查集",
      "## 使用场景",
      "动态维护无向图连通性与最小生成树 Kruskal 判环。",
    ].join("\n"),
  );

  return root;
}

test("match_problem_triggers 按问题症状与约束条件优先匹配触发条件与边界反例", async (t) => {
  const root = makeTriggerVault(t);
  const registry = createToolRegistry([], [matchProblemTriggers]);
  const used = new Set<string>();
  const pages: { path: string; excerpt: string }[] = [];
  const candidates: string[] = [];

  const res = await registry.executeCall(
    {
      action: "match_problem_triggers",
      problem: "图中有负权边但无负环求单源最短路",
    },
    {
      root,
      registerCandidate: (h) => candidates.push(h.path),
      recordReadPage: (p) => pages.push(p),
    },
    used,
    "chat",
  );
  assert.equal(res.handled, true);
  if (!res.handled) return;
  const out = res.outcome as {
    matches: {
      path: string;
      hasExplicitTriggers: boolean;
      triggers: string[];
      boundaries: string[];
    }[];
  };
  assert.ok(out.matches.length >= 2);
  assert.equal(out.matches[0].path, "Bellman-Ford.md");
  assert.equal(out.matches[0].hasExplicitTriggers, true);
  assert.ok(out.matches[0].triggers.some((t) => t.includes("负权边")));
  assert.equal(out.matches[1].path, "Dijkstra.md");
  assert.ok(out.matches[1].boundaries.some((b) => b.includes("提前定稿")));
  assert.ok(candidates.includes("Bellman-Ford.md"));
  assert.ok(pages.some((p) => p.path === "Bellman-Ford.md"));
});
