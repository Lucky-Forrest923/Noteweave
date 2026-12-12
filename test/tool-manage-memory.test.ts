import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tool as manageMemory } from "../src/tools/plugins/manage-memory.ts";
import { createToolRegistry } from "../src/tools/registry.ts";
import { records } from "../src/vault.ts";

test("manage_memory 支持增删改查、近似去重合并与 vault records 兼容", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-manage-mem-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const registry = createToolRegistry([], [manageMemory]);
  const used = new Set<string>();
  const ctx = { root, session: "图论", registerCandidate() {} };

  const created = await registry.executeCall(
    {
      action: "manage_memory",
      operation: "remember",
      category: "mistake",
      scope: "图论",
      rule: "写 Dijkstra 时容易忘记检查非负边权前提条件",
    },
    ctx,
    used,
    "chat",
  );
  assert.equal(created.handled, true);
  if (!created.handled) return;
  const createdOut = created.outcome as { status: string; item: { id: string } };
  assert.equal(createdOut.status, "created");
  const memId = createdOut.item.id;
  assert.equal(records(root, "memory").length, 1);

  // Near-duplicate rule should merge onto existing id instead of creating a duplicate
  const dup = await registry.executeCall(
    {
      action: "manage_memory",
      operation: "remember",
      category: "mistake",
      scope: "图论",
      rule: "写 Dijkstra 时容易忘记检查非负边权前提条件。",
    },
    ctx,
    used,
    "chat",
  );
  if (dup.handled) {
    const dupOut = dup.outcome as { status: string; item: { id: string } };
    assert.equal(dupOut.status, "updated_duplicate");
    assert.equal(dupOut.item.id, memId);
  }
  assert.equal(records(root, "memory").length, 1);

  const listed = await registry.executeCall(
    {
      action: "manage_memory",
      operation: "list",
      category: "mistake",
      query: "Dijkstra",
    },
    ctx,
    used,
    "chat",
  );
  if (listed.handled) {
    const listOut = listed.outcome as { total: number; items: { id: string }[] };
    assert.equal(listOut.total, 1);
    assert.equal(listOut.items[0].id, memId);
  }

  const updated = await registry.executeCall(
    {
      action: "manage_memory",
      operation: "update",
      id: memId,
      rule: "每次使用 Dijkstra 前必须核对所有边权非负",
    },
    ctx,
    used,
    "chat",
  );
  if (updated.handled) {
    assert.equal((updated.outcome as { status: string }).status, "updated");
  }
  assert.match(records(root, "memory")[0].rule, /必须核对/);

  const badForget = await registry.executeCall(
    { action: "manage_memory", operation: "forget", id: "not-a-uuid" },
    ctx,
    used,
    "chat",
  );
  if (badForget.handled) {
    assert.match(String((badForget.outcome as { error: string }).error), /无效/);
  }

  const deleted = await registry.executeCall(
    { action: "manage_memory", operation: "forget", id: memId },
    ctx,
    used,
    "chat",
  );
  if (deleted.handled) {
    assert.equal((deleted.outcome as { status: string }).status, "deleted");
  }
  assert.equal(records(root, "memory").length, 0);
});
