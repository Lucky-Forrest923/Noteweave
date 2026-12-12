import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as listVaultTree } from "../src/tools/plugins/list-vault-tree.ts";
import { createToolRegistry } from "../src/tools/registry.ts";

function makeVault(t: test.TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-tree-"));
  const root = path.join(tmp, "vault");
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(root);
  fs.mkdirSync(outside);
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  fs.mkdirSync(path.join(root, ".note-agent"));
  fs.mkdirSync(path.join(root, ".obsidian"));
  fs.mkdirSync(path.join(root, "note-sources"));
  fs.mkdirSync(path.join(root, "算法", "图论"), { recursive: true });
  fs.mkdirSync(path.join(root, "系统"));

  fs.writeFileSync(path.join(root, ".note-agent", "secret.md"), "# hidden");
  fs.writeFileSync(path.join(root, ".obsidian", "config.md"), "# hidden");
  fs.writeFileSync(path.join(root, "note-sources", "raw.md"), "# source");
  fs.writeFileSync(path.join(root, "索引.md"), "# 知识库总览\n欢迎。");
  fs.writeFileSync(
    path.join(root, "算法", "动态规划.md"),
    "# 动态规划入门\n最优子结构。",
  );
  fs.writeFileSync(
    path.join(root, "算法", "图论", "最短路径.md"),
    "## Dijkstra 算法\n非负边权保证贪心正确性。",
  );
  fs.writeFileSync(path.join(root, "系统", "并发.md"), "无标题正文第一行");
  fs.writeFileSync(path.join(outside, "leak.md"), "# 外部文件");

  let symlinkCreated = false;
  try {
    fs.symlinkSync(outside, path.join(root, "link-outside"));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow directory symlinks.
  }

  return { root, symlinkCreated };
}

test("list_vault_tree 浏览目录结构、过滤内部目录、支持深度与条目限制", async (t) => {
  const { root } = makeVault(t);
  const candidates: string[] = [];
  const registry = createToolRegistry([], [listVaultTree]);
  const used = new Set<string>();

  const res = await registry.executeCall(
    { action: "list_vault_tree" },
    {
      root,
      registerCandidate: (hit) => candidates.push(hit.path),
    },
    used,
    "chat",
  );
  assert.equal(res.handled, true);
  if (!res.handled) return;
  const out = res.outcome as {
    baseDirectory: string;
    totalDirectories: number;
    totalNotes: number;
    truncated: boolean;
    entries: { kind: string; path: string; title?: string; noteCount?: number }[];
  };
  assert.equal(out.baseDirectory, ".");
  assert.equal(out.totalDirectories, 3);
  assert.equal(out.totalNotes, 4);
  assert.equal(out.truncated, false);
  assert.ok(out.entries.some((e) => e.path === "算法" && e.noteCount === 2));
  assert.ok(
    out.entries.some(
      (e) => e.path === "算法/图论/最短路径.md" && e.title === "Dijkstra 算法",
    ),
  );
  assert.ok(
    out.entries.some((e) => e.path === "系统/并发.md" && e.title === "并发"),
  );
  assert.equal(
    out.entries.some((e) => e.path.includes(".note-agent") || e.path.includes("note-sources") || e.path.includes("link-outside")),
    false,
  );
  assert.ok(candidates.includes("算法/图论/最短路径.md"));

  const shallow = await registry.executeCall(
    { action: "list_vault_tree", maxDepth: 1, includeFiles: false, limit: 1 },
    { root, registerCandidate() {} },
    used,
    "chat",
  );
  assert.equal(shallow.handled, true);
  if (shallow.handled) {
    const shallowOut = shallow.outcome as typeof out;
    assert.equal(shallowOut.truncated, true);
    assert.equal(shallowOut.entries.length, 1);
    assert.equal(shallowOut.entries[0].kind, "dir");
  }
});

test("list_vault_tree 拒绝越界路径并遵守 scope 约束", async (t) => {
  const { root, symlinkCreated } = makeVault(t);
  const registry = createToolRegistry([], [listVaultTree]);
  const used = new Set<string>();

  for (const badDir of ["../outside", ".note-agent", "note-sources", "不存在目录"]) {
    const res = await registry.executeCall(
      { action: "list_vault_tree", directory: badDir },
      { root, registerCandidate() {} },
      used,
      "chat",
    );
    assert.equal(res.handled, true);
    if (res.handled) {
      assert.match(String((res.outcome as { error: string }).error), /有效/);
    }
  }

  if (symlinkCreated) {
    const sym = await registry.executeCall(
      { action: "list_vault_tree", directory: "link-outside" },
      { root, registerCandidate() {} },
      used,
      "chat",
    );
    if (sym.handled) {
      assert.match(String((sym.outcome as { error: string }).error), /有效/);
    }
  }

  const scoped = await registry.executeCall(
    { action: "list_vault_tree" },
    { root, scope: "算法", registerCandidate() {} },
    used,
    "chat",
  );
  if (scoped.handled) {
    const out = scoped.outcome as { baseDirectory: string; totalNotes: number; entries: { path: string }[] };
    assert.equal(out.baseDirectory, "算法");
    assert.equal(out.totalNotes, 2);
    assert.equal(out.entries.every((e) => e.path.startsWith("算法/")), true);
  }
});

test("list_vault_tree 与 answer() 和 draft() 端到端集成", async (t) => {
  const { root } = makeVault(t);
  const sourceFile = path.join(os.tmpdir(), `tree-draft-${Date.now()}.txt`);
  fs.writeFileSync(sourceFile, "负权边会破坏已定稿性质。");
  t.after(() => fs.rmSync(sourceFile, { force: true }));

  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { answer } = await import("../src/chat.ts");
  const { draft } = await import("../src/agent.ts");

  const chatReplies = [
    { action: "list_vault_tree", directory: "算法" },
    { action: "read_note", path: "算法/图论/最短路径.md" },
    {
      answer: "Dijkstra 需要非负边权。",
      citations: [
        { path: "算法/图论/最短路径.md", quote: "非负边权保证贪心正确性。" },
      ],
    },
  ];
  const agentReplies = [
    { action: "list_vault_tree", directory: "算法" },
    { action: "read", paths: ["算法/图论/最短路径.md"] },
    {
      action: "patch",
      target: "算法/图论/最短路径.md",
      reason: "补充负权边说明",
      edits: [
        {
          old: "非负边权保证贪心正确性。",
          new: "非负边权保证贪心正确性。\n负权边会破坏已定稿性质。",
        },
      ],
    },
  ];
  const activeReplies = [...chatReplies, ...agentReplies];
  const bodies: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    bodies.push(String(init.body));
    return Response.json({
      choices: [{ message: { content: JSON.stringify(activeReplies.shift()) } }],
    });
  });

  const reply = await answer(root, "图论", "看看算法目录并读最短路径笔记");
  assert.match(reply, /算法\/图论\/最短路径\.md.*非负边权保证贪心正确性。/);
  assert.match(bodies[0], /list_vault_tree/);

  const proposal = await draft(root, [sourceFile], "整理课程补充内容", []);
  assert.equal(proposal.target, "算法/图论/最短路径.md");
  assert.match(bodies[3], /list_vault_tree/);
  assert.equal(activeReplies.length, 0);
});
