import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
test("普通对话自动调用 brainstorming、搜索并保留出处；历史分批压缩可重用", async (t) => {
  process.env.NOTE_API_BASE =
    "https://dashscope.aliyuncs.com/compatible-mode/v1";
  process.env.NOTE_API_KEY = "fixture-key";
  const { answer, history } = await import("../src/chat.ts");
  const { conversationContext } = await import("../src/context.ts");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-routing-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls: string[] = [];
  const replies = [
    { action: "brainstorming" },
    { answer: "你想解决什么问题？" },
    { action: "web_search", query: "公开资料" },
    { answer: "该项目已公开。[1]" },
    { summary: "目标是比较公开设计，预算为五千元。" },
  ];
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string | URL, req: RequestInit) => {
      const payload = JSON.parse(String(req.body));
      calls.push(String(req.body));
      assert.equal(payload.model, "qwen3.8-max");
      if (String(url).includes("multimodal-generation")) {
        assert.equal(payload.parameters.search_options.forced_search, true);
        return new Response(
          "data:" +
            JSON.stringify({
              output: {
                search_info: {
                  search_results: [
                    { title: "发布说明", url: "https://example.org/news" },
                  ],
                },
                choices: [{ message: { content: [{ text: "已公开" }] } }],
              },
            }) +
            "\n\n",
        );
      }
      return Response.json({
        choices: [{ message: { content: JSON.stringify(replies.shift()) } }],
      });
    },
  );
  assert.match(await answer(root, "想法", "我想做社区图书馆"), /解决什么问题/);
  assert.equal(history(root, "想法")[0].tool, "brainstorming");
  assert.match(calls[1], /First Message/);
  assert.match(
    await answer(root, "想法", "看看外面有什么类似设计"),
    /https:\/\/example.org\/news/,
  );
  const h = Array.from({ length: 10 }, (_, i) => ({
    question: String(i),
    answer: "原文" + i,
  }));
  const c = await conversationContext(root, "长会话", h);
  assert.deepEqual(c.past, h.slice(-3));
  assert.match(c.summary, /预算/);
  assert.deepEqual(await conversationContext(root, "长会话", h), c);
  assert.equal(calls.length, 6);
});
