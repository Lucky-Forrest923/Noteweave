import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createToolRegistry,
  defineTool,
  loadPluginTools,
  normalizeActionPayload,
  stableToolKey,
  toJsonSchema,
  validateToolArgs,
} from "../src/tools/registry.ts";

test("normalizeActionPayload 支持平铺与嵌套参数格式", () => {
  assert.deepEqual(
    normalizeActionPayload({ action: "search_notes", query: "图论" }),
    { action: "search_notes", args: { query: "图论" } },
  );
  assert.deepEqual(
    normalizeActionPayload({
      action: "read_note",
      args: { path: "A.md", query: "定义" },
    }),
    { action: "read_note", args: { path: "A.md", query: "定义" } },
  );
  assert.deepEqual(
    normalizeActionPayload({
      tool: "list_vault_tree",
      arguments: '{"maxDepth":2}',
    }),
    { action: "list_vault_tree", args: { maxDepth: 2 } },
  );
  assert.equal(normalizeActionPayload(null), null);
  assert.equal(normalizeActionPayload(["search_notes"]), null);
  assert.equal(normalizeActionPayload({ action: "   " }), null);
});

test("validateToolArgs 校验必填、截断长度、数值范围、枚举与字符串数组", () => {
  const schema = {
    query: { type: "string" as const, description: "关键词", required: true, maxLength: 6 },
    limit: { type: "number" as const, description: "数量", min: 1, max: 10 },
    mode: { type: "string" as const, description: "模式", enum: ["fast", "deep"] as const },
    include: { type: "boolean" as const, description: "包含" },
    tags: { type: "string[]" as const, description: "标签", required: true },
  };
  const ok = validateToolArgs(schema, {
    query: "  123456789 ",
    limit: "5",
    mode: "deep",
    include: false,
    tags: [" 图论 ", "DP"],
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.value, {
      query: "123456",
      limit: 5,
      mode: "deep",
      include: false,
      tags: ["图论", "DP"],
    });
  }

  assert.equal(validateToolArgs(schema, { query: "", tags: ["a"] }).ok, false);
  assert.equal(
    validateToolArgs(schema, { query: "ok", limit: 99, tags: ["a"] }).ok,
    false,
  );
  assert.equal(
    validateToolArgs(schema, { query: "ok", mode: "other", tags: ["a"] }).ok,
    false,
  );
  assert.equal(
    validateToolArgs(schema, { query: "ok", include: "yes", tags: ["a"] }).ok,
    false,
  );
  assert.equal(
    validateToolArgs(schema, { query: "ok", tags: [] }, "自定义错误").ok,
    false,
  );
});

test("createToolRegistry 去重、JSON Schema 导出及重名校验", async () => {
  let runs = 0;
  const demo = defineTool({
    name: "demo_lookup",
    summary: "示例查询",
    scopes: ["chat"],
    parameters: {
      topic: { type: "string", description: "主题", required: true },
      depth: { type: "number", description: "深度", min: 1, max: 3 },
    },
    execute(args) {
      runs++;
      return { topic: args.topic, depth: args.depth ?? 1 };
    },
  });

  const schema = toJsonSchema(demo);
  assert.equal(schema.name, "demo_lookup");
  assert.deepEqual(schema.parameters.required, ["topic"]);
  assert.equal(schema.parameters.properties.depth.minimum, 1);

  assert.throws(() => createToolRegistry([demo, demo]), /重复的工具名称/);

  const registry = createToolRegistry([demo]);
  const used = new Set<string>();
  const ctx = {
    root: ".",
    registerCandidate() {},
  };
  const first = await registry.executeCall(
    { action: "demo_lookup", topic: "Dijkstra", depth: 2 },
    ctx,
    used,
    "chat",
  );
  assert.equal(first.handled, true);
  if (first.handled) {
    assert.equal(first.duplicate, false);
    assert.deepEqual(first.outcome, { topic: "Dijkstra", depth: 2 });
  }

  const repeat = await registry.executeCall(
    { action: "demo_lookup", args: { depth: 2, topic: "Dijkstra" } },
    ctx,
    used,
    "chat",
  );
  assert.equal(repeat.handled, true);
  if (repeat.handled) {
    assert.equal(repeat.duplicate, true);
    assert.match(String((repeat.outcome as { error: string }).error), /相同操作已执行/);
  }
  assert.equal(runs, 1);
  assert.equal(
    stableToolKey("demo_lookup", { b: 2, a: 1 }),
    stableToolKey("demo_lookup", { a: 1, b: 2 }),
  );
});

test("loadPluginTools 按字母顺序发现插件并在 respond 中完成引用核验", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "note-plugins-"));
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "note-vault-plugin-"));
  const prevPluginDir = process.env.NOTE_PLUGIN_DIR;
  t.after(() => {
    if (prevPluginDir === undefined) delete process.env.NOTE_PLUGIN_DIR;
    else process.env.NOTE_PLUGIN_DIR = prevPluginDir;
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(vault, { recursive: true, force: true });
  });

  fs.writeFileSync(path.join(dir, "_ignored.ts"), "export const x = 1;\n");
  fs.writeFileSync(
    path.join(dir, "b-second.ts"),
    `import { defineTool } from ${JSON.stringify(new URL("../src/tools/registry.ts", import.meta.url).href)};
export const tool = defineTool({
  name: "z_second",
  summary: "第二个工具",
  parameters: {},
  execute() { return { ok: true }; },
});
`,
  );
  fs.writeFileSync(
    path.join(dir, "a-peek.ts"),
    `import fs from "node:fs";
import path from "node:path";
import { defineTool } from ${JSON.stringify(new URL("../src/tools/registry.ts", import.meta.url).href)};
export const tool = defineTool({
  name: "peek_heading",
  summary: "读取指定笔记并登记引用上下文",
  scopes: ["chat"],
  parameters: {
    path: { type: "string", description: "笔记路径", required: true },
  },
  execute(args, ctx) {
    const rel = String(args.path);
    const text = fs.readFileSync(path.join(ctx.root, rel), "utf8");
    ctx.registerCandidate({ path: rel, excerpt: text.slice(0, 80) });
    ctx.recordReadPage?.({ path: rel, excerpt: text });
    return { path: rel, excerpt: text };
  },
});
`,
  );

  const loaded = await loadPluginTools({ dir });
  assert.deepEqual(
    loaded.map((item) => item.name),
    ["peek_heading", "z_second"],
  );

  fs.writeFileSync(
    path.join(vault, "动态规划.md"),
    "# 动态规划\n核心条件：最优子结构与无后效性。",
  );
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  process.env.NOTE_PLUGIN_DIR = dir;
  const { respond } = await import("../src/chat.ts");

  const prompts: string[] = [];
  const replies = [
    { action: "peek_heading", path: "动态规划.md" },
    {
      answer: "动态规划需要满足最优子结构与无后效性。",
      citations: [
        { path: "动态规划.md", quote: "最优子结构与无后效性。" },
        { path: "动态规划.md", quote: "不存在的句子。" },
      ],
    },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, opts: RequestInit) => {
      prompts.push(String(opts.body));
      return Response.json({
        choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
      });
    },
  );

  const res = await respond(vault, "算法", "请核对动态规划的两个条件");
  assert.equal("reply" in res, true);
  if ("reply" in res) {
    assert.match(res.reply, /动态规划\.md.*最优子结构与无后效性。/);
    assert.doesNotMatch(res.reply, /不存在的句子/);
  }
  assert.match(prompts[0], /peek_heading/);
  assert.match(prompts[1], /最优子结构与无后效性/);
  assert.equal(replies.length, 0);
});
