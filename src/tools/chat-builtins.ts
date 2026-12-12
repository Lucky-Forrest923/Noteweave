import { ingest } from "../model.ts";
import { inside, search } from "../vault.ts";
import { webSearch } from "../web.ts";
import { defineTool } from "./registry.ts";
import type { NoteHit, NotePage, ToolDefinition } from "./registry.ts";

type BuiltinChatDeps = {
  candidates: Map<string, NoteHit>;
  readExcerpt: (hit: { path: string; excerpt: string }) => NotePage;
  onAttachment: (source: Awaited<ReturnType<typeof ingest>>) => void;
};

const INVALID_CHAT_TOOL_MSG = "需要有效检索词，或选择本轮返回的笔记及本会话附件";

export function createBuiltinChatTools(deps: BuiltinChatDeps): ToolDefinition[] {
  return [
    defineTool({
      name: "search_notes",
      summary: "按主题关键词检索本地笔记",
      scopes: ["chat"],
      invalidMessage: INVALID_CHAT_TOOL_MSG,
      parameters: {
        query: {
          type: "string",
          description: "主题关键词",
          required: true,
          maxLength: 500,
        },
      },
      execute(args, ctx) {
        const query = String(args.query);
        const found = search(ctx.root, query, ctx.scope);
        found.forEach((hit) => ctx.registerCandidate(hit));
        return { hits: found };
      },
    }),
    defineTool({
      name: "read_note",
      summary: "读取候选笔记的相关片段",
      scopes: ["chat"],
      invalidMessage: INVALID_CHAT_TOOL_MSG,
      parameters: {
        path: {
          type: "string",
          description: "检索返回或候选中的笔记路径",
          required: true,
          maxLength: 500,
        },
        query: {
          type: "string",
          description: "可选，要定位的小节或概念",
          required: false,
          maxLength: 500,
        },
      },
      execute(args, ctx) {
        const rel = String(args.path);
        if (!deps.candidates.has(rel)) {
          return { error: INVALID_CHAT_TOOL_MSG };
        }
        const query = typeof args.query === "string" ? args.query : "";
        const hit = query
          ? search(ctx.root, query, ctx.scope).find((h) => h.path === rel)
          : undefined;
        const page = deps.readExcerpt(hit ?? deps.candidates.get(rel)!);
        ctx.recordReadPage?.(page);
        return page;
      },
    }),
    defineTool({
      name: "read_document",
      summary: "重读当前会话之前归档的附件",
      scopes: ["chat"],
      invalidMessage: INVALID_CHAT_TOOL_MSG,
      parameters: {
        path: {
          type: "string",
          description: "archived 中的确切路径",
          required: true,
          maxLength: 500,
        },
      },
      async execute(args, ctx) {
        const rel = String(args.path);
        if (!ctx.archived?.includes(rel)) {
          return { error: INVALID_CHAT_TOOL_MSG };
        }
        const source = await ingest(
          ctx.root,
          inside(ctx.root, rel),
          undefined,
          ctx.question ?? "",
        );
        deps.onAttachment(source);
        return {
          source: source.rel,
          instruction: "保留适用的页码、幻灯片序号或单元格",
        };
      },
    }),
    defineTool({
      name: "web_search",
      summary: "联网检索公开信息",
      scopes: ["chat"],
      trackAsPrimaryTool: "always",
      invalidMessage: INVALID_CHAT_TOOL_MSG,
      parameters: {
        query: {
          type: "string",
          description: "可独立检索的公开查询词",
          required: true,
          maxLength: 500,
        },
      },
      async execute(args, ctx) {
        const query = String(args.query);
        const found = await webSearch(query);
        ctx.addWebSources?.(found.sources.map((s) => s.title + " — " + s.url));
        return found;
      },
    }),
  ];
}
