import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { selectPassages } from "../src/documents.ts";
import { search } from "../src/vault.ts";

test("认知检索引擎：BM25 IDF 排序、ACT-R 触发提权、激活扩散与逐字 excerpt 不变量", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-retrieval-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(root, "噪声笔记.md"),
    "# 常见笔记\n" + "算法 问题 算法 方法 ".repeat(30) + "图论。",
  );
  fs.writeFileSync(
    path.join(root, "BellmanFord.md"),
    [
      "---",
      "tags: [图论]",
      "triggers: [图中存在负权边但无负环]",
      "---",
      "# Bellman-Ford 算法",
      "## 适用条件",
      "当图中存在负权边时需要做 V-1 轮松弛。",
      "前置知识见 [[松弛不等式]]。",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(root, "松弛不等式.md"),
    "# 三角不等式引理\n任意路径上的每条边都满足 d[v] <= d[u] + w(u, v)。",
  );
  fs.writeFileSync(
    path.join(root, "无关笔记.md"),
    "# 操作系统\n进程调度与时间片轮转。",
  );

  const hits = search(root, "存在负权边 算法");
  assert.ok(hits.length >= 2);
  assert.equal(hits[0].path, "BellmanFord.md");
  // Spreading activation should surface [[松弛不等式]] via 1-hop link
  assert.ok(hits.some((h) => h.path === "松弛不等式.md"));
  assert.equal(
    hits.some((h) => h.path === "无关笔记.md"),
    false,
  );

  // Critical invariant: hit.excerpt MUST be a verbatim substring of raw file content
  for (const hit of hits) {
    const raw = fs.readFileSync(path.join(root, hit.path), "utf8");
    assert.equal(raw.includes(hit.excerpt), true);
  }
});

test("增量索引缓存 .note-agent/index.json 更新与删除清理、空查询与 scope 校验", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-index-cache-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.mkdirSync(path.join(root, "数学"));
  fs.writeFileSync(path.join(root, "数学", "线性代数.md"), "# 线性代数\n特征值。");
  fs.writeFileSync(path.join(root, "旧文件.md"), "# 旧文件\n待删除。");

  const first = search(root, "特征值");
  assert.equal(first[0].path, "数学/线性代数.md");
  const indexFile = path.join(root, ".note-agent", "index.json");
  assert.equal(fs.existsSync(indexFile), true);

  fs.unlinkSync(path.join(root, "旧文件.md"));
  fs.writeFileSync(
    path.join(root, "数学", "线性代数.md"),
    "# 线性代数\n特征值与奇异值分解 SVD。",
  );

  const second = search(root, "奇异值分解");
  assert.equal(second[0].path, "数学/线性代数.md");
  const cached = JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
    docs: Record<string, unknown>;
  };
  assert.equal("旧文件.md" in cached.docs, false);
  assert.equal("数学/线性代数.md" in cached.docs, true);

  const empty = search(root, "   ", "数学");
  assert.equal(empty.length, 1);
  assert.equal(empty[0].path, "数学/线性代数.md");
  assert.equal(empty[0].excerpt, "");

  assert.throws(() => search(root, "特征值", ".note-agent"), /子目录/);
});

test("selectPassages 使用 BM25 精准召回超长文档中的稀疏关键段落", () => {
  const filler = "这是用于拉长篇幅的通用导论文字与常规背景说明。\n".repeat(1600);
  const target = "\n核心结论：克鲁斯卡尔算法通过并查集避免环路形成。\n";
  const longText = filler + target + filler;
  assert.ok(longText.length > 65000);

  const selected = selectPassages(longText, "并查集避免环路");
  assert.match(selected, /^长文节选；共 \d+ 段，本次读取 \d+ 段。/);
  assert.match(selected, /克鲁斯卡尔算法通过并查集避免环路形成/);
});
