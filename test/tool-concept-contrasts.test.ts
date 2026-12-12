import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as findConceptContrasts } from "../src/tools/plugins/find-concept-contrasts.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeContrastVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-contrasts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(root, "Prim.md"),
    "# Prim 算法\n从单个顶点出发通过最小堆维护割边扩展最小生成树，参考 [[Kruskal]]。",
  );
  fs.writeFileSync(
    path.join(root, "Kruskal.md"),
    "# Kruskal 算法\n## 核心思路\n按边权升序排列，用并查集判环构造最小生成树，适合稀疏图。",
  );
  fs.writeFileSync(
    path.join(root, "Dijkstra.md"),
    "# Dijkstra 算法\n## 核心思路\n用最小堆维护单源最短路径，同样贪心取当前最小代价点。",
  );
  fs.writeFileSync(
    path.join(root, "线性代数.md"),
    "# 特征值分解\n对称矩阵可正交对角化。",
  );

  return root;
}

test("find_concept_contrasts 召回易混旧概念、排除自身并注册原文摘要", async (t) => {
  const root = makeContrastVault(t);
  const registry = createToolRegistry([], [findConceptContrasts]);
  const used = new Set<string>();
  const pages: { path: string; excerpt: string }[] = [];
  const candidates: string[] = [];

  const res = await registry.executeCall(
    {
      action: "find_concept_contrasts",
      concept: "Prim 算法",
      summary: "最小生成树 最小堆 贪心",
      excludePath: "Prim.md",
      limit: 2,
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
    contrasts: {
      path: string;
      alreadyLinked: boolean;
      coreExcerpt: string;
      contrastQuestions: string[];
    }[];
  };

  assert.equal(out.contrasts.length, 2);
  assert.equal(
    out.contrasts.some((c) => c.path === "Prim.md"),
    false,
  );
  const paths = out.contrasts.map((c) => c.path);
  assert.ok(paths.includes("Kruskal.md"));
  assert.ok(paths.includes("Dijkstra.md"));

  const kruskal = out.contrasts.find((c) => c.path === "Kruskal.md")!;
  assert.equal(kruskal.alreadyLinked, true);
  assert.match(kruskal.coreExcerpt, /并查集判环/);
  assert.ok(kruskal.contrastQuestions.length >= 2);
  assert.ok(candidates.includes("Kruskal.md"));
  assert.ok(pages.some((p) => p.path === "Kruskal.md" && p.excerpt.includes("最小生成树")));
});
