import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as inspectRetrievalDecay } from "../src/tools/plugins/inspect-retrieval-decay.ts";
import { createToolRegistry } from "../src/tools/registry.ts";
import { save } from "../src/vault.ts";

test("inspect_retrieval_decay 按 Bjork 双强度模型区分未练习、必要难度黄金区、长草与近期鲜活笔记", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-decay-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, "未练习.md"), "# 未练习概念\n刚记下还没提取过。");
  fs.writeFileSync(path.join(root, "近期复习.md"), "# 近期复习\n刚刚做完练习。");
  fs.writeFileSync(path.join(root, "黄金区.md"), "# 黄金区算法\n正好快忘了，适合此刻提取。");
  fs.writeFileSync(path.join(root, "长草旧路.md"), "# 长草旧路\n几个月没复习过。");

  const now = Date.now();
  const isoDaysAgo = (days: number) =>
    new Date(now - days * 86_400_000).toISOString();

  fs.mkdirSync(path.join(root, ".note-agent"), { recursive: true });
  fs.writeFileSync(
    path.join(root, ".note-agent", "mastery.json"),
    JSON.stringify({
      "近期复习.md": {
        storageStrength: 2.0,
        lastRetrievedAt: isoDaysAgo(0.2),
        activeRetrievals: 3,
      },
      "黄金区.md": {
        storageStrength: 1.5,
        lastRetrievedAt: isoDaysAgo(3.5),
        activeRetrievals: 2,
      },
      "长草旧路.md": {
        storageStrength: 1.0,
        lastRetrievedAt: isoDaysAgo(25),
        activeRetrievals: 1,
      },
    }),
  );

  save(root, "memory", {
    category: "mistake",
    scope: "黄金区算法",
    rule: "黄金区算法容易写错循环边界",
  });

  const registry = createToolRegistry([], [inspectRetrievalDecay]);
  const used = new Set<string>();
  const candidates: string[] = [];

  const pri = await registry.executeCall(
    { action: "inspect_retrieval_decay", filter: "priority" },
    { root, registerCandidate: (h) => candidates.push(h.path) },
    used,
    "chat",
  );
  assert.equal(pri.handled, true);
  if (!pri.handled) return;
  const out = pri.outcome as {
    summary: Record<string, number>;
    notes: {
      path: string;
      status: string;
      relatedMistakes: string[];
      retrievalStrength: number;
    }[];
  };

  assert.deepEqual(out.summary, {
    unpracticed: 1,
    fresh: 1,
    desirable_difficulty: 1,
    overgrown: 1,
  });
  assert.equal(out.notes.length, 3);
  assert.equal(out.notes[0].path, "黄金区.md");
  assert.equal(out.notes[0].status, "desirable_difficulty");
  assert.equal(out.notes[0].relatedMistakes.length, 1);
  assert.equal(
    out.notes.some((n) => n.path === "近期复习.md"),
    false,
  );
  assert.ok(candidates.includes("黄金区.md"));

  const all = await registry.executeCall(
    { action: "inspect_retrieval_decay", filter: "all" },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (all.handled) {
    const allOut = all.outcome as typeof out;
    assert.equal(allOut.notes.length, 4);
    const fresh = allOut.notes.find((n) => n.path === "近期复习.md")!;
    assert.equal(fresh.status, "fresh");
    assert.ok(fresh.retrievalStrength > 0.7);
  }
});
