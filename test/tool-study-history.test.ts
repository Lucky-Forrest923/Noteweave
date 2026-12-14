import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as searchStudyHistory } from "../src/tools/plugins/search-study-history.ts";
import { createToolRegistry } from "../src/tools/registry.ts";
import { hash, save } from "../src/vault.ts";

function makeStudyVault(t: test.TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-study-hist-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(root, "Dijkstra.md"),
    "# Dijkstra\n非负边权保证贪心定稿。",
  );

  save(root, "turns", {
    session: "图论",
    time: "2026-12-01T10:00:00.000Z",
    question: "为什么不能直接用普通队列？",
    answer: "因为需要每次取出当前距离最小顶点，使用优先队列维护松弛。",
    citations: [{ path: "Dijkstra.md", quote: "非负边权保证贪心定稿。" }],
  });

  save(root, "turns", {
    session: "物理",
    time: "2026-12-02T10:00:00.000Z",
    question: "热力学第二定律表述？",
    answer: "孤立系统熵增。",
    citations: [],
  });

  const lessonDir = path.join(root, ".note-agent", "lessons", hash("算法复习"));
  fs.mkdirSync(lessonDir, { recursive: true });
  fs.writeFileSync(
    path.join(lessonDir, "0.json"),
    JSON.stringify({
      session: "算法复习",
      goal: "理解 Dijkstra 非负边权条件",
      sources: [{ path: "Dijkstra.md", text: "非负边权保证贪心定稿。" }],
      step: {
        explanation: "先回忆出堆时的条件。",
        question: "为什么负边权会破坏已定稿顶点？",
      },
    }),
  );
  fs.writeFileSync(
    path.join(lessonDir, "1.json"),
    JSON.stringify({
      answer: "因为我以为堆顶最小就是全局最短",
      step: {
        explanation: "负边会让后面绕路的累计代价更小。",
        question: "请构造一个三顶点反例验证。",
      },
    }),
  );

  return root;
}

test("search_study_history 联合检索跨会话回答结论与逐轮学习记录", async (t) => {
  const root = makeStudyVault(t);
  const registry = createToolRegistry([], [searchStudyHistory]);
  const used = new Set<string>();
  const candidates: string[] = [];

  const chatRes = await registry.executeCall(
    { action: "search_study_history", query: "优先队列", kind: "chat" },
    { root, registerCandidate: (h) => candidates.push(h.path) },
    used,
    "chat",
  );
  if (chatRes.handled) {
    const out = chatRes.outcome as {
      matches: { kind: string; session: string; detail: string; referencedNotes: string[] }[];
    };
    assert.equal(out.matches.length, 1);
    assert.equal(out.matches[0].kind, "chat");
    assert.equal(out.matches[0].session, "图论");
    assert.match(out.matches[0].detail, /优先队列维护松弛/);
    assert.deepEqual(out.matches[0].referencedNotes, ["Dijkstra.md"]);
    assert.ok(candidates.includes("Dijkstra.md"));
  }

  const lessonRes = await registry.executeCall(
    { action: "search_study_history", query: "三顶点反例", kind: "lesson" },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  if (lessonRes.handled) {
    const out = lessonRes.outcome as {
      matches: { kind: string; completed: boolean; detail: string }[];
    };
    assert.equal(out.matches.length, 1);
    assert.equal(out.matches[0].kind, "lesson");
    assert.equal(out.matches[0].completed, false);
    assert.match(out.matches[0].detail, /全局最短/);
    assert.match(out.matches[0].detail, /待回答：请构造一个三顶点反例验证/);
  }
});
