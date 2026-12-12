import fs from "node:fs";
import { note } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type LineSpan = {
  text: string;
  startOffset: number;
  endOffset: number;
};

type HeadingItem = {
  level: number;
  title: string;
  lineIndex: number;
};

function splitLineSpans(body: string): LineSpan[] {
  const spans: LineSpan[] = [];
  const newline = /\r?\n/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = newline.exec(body)) !== null) {
    spans.push({
      text: body.slice(last, match.index),
      startOffset: last,
      endOffset: match.index,
    });
    last = match.index + match[0].length;
  }
  if (last <= body.length) {
    spans.push({
      text: body.slice(last),
      startOffset: last,
      endOffset: body.length,
    });
  }
  return spans;
}

function parseHeadings(lines: LineSpan[]): HeadingItem[] {
  const items: HeadingItem[] = [];
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i].text;
    const fenceMatch = text.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;
    const heading = text.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (heading) {
      items.push({
        level: heading[1].length,
        title: heading[2].trim(),
        lineIndex: i,
      });
    }
  }
  return items;
}

function isInScope(rel: string, scope?: string) {
  if (!scope) return true;
  const clean = scope.replace(/^\/+|\/+$/g, "");
  return !clean || rel === clean || rel.startsWith(clean + "/");
}

const MAX_CHARS = 12000;
const MAX_LINE_RANGE = 200;

export const tool = defineTool({
  name: "read_note_section",
  summary: "按章节标题或行号范围精准读取长笔记的指定部分",
  scopes: ["chat", "agent"],
  example: { path: "笔记路径.md", heading: "章节名称" },
  parameters: {
    path: {
      type: "string",
      description: "库内 Markdown 笔记相对路径",
      required: true,
      maxLength: 300,
    },
    heading: {
      type: "string",
      description: "可选，目标小节标题（支持精确或子串匹配）",
      required: false,
      maxLength: 200,
    },
    startLine: {
      type: "number",
      description: "可选，起始行号（从 1 开始）",
      required: false,
      min: 1,
      max: 100000,
    },
    endLine: {
      type: "number",
      description: "可选，结束行号（含该行）",
      required: false,
      min: 1,
      max: 100000,
    },
  },
  execute(args, ctx) {
    const rel = String(args.path).replace(/^\/+/, "");
    let fullPath: string;
    try {
      if (!isInScope(rel, ctx.scope)) {
        return { error: "未找到当前范围内有效的 Markdown 笔记" };
      }
      fullPath = note(ctx.root, rel);
      if (!fs.existsSync(fullPath) || !fs.statSync(fullPath).isFile()) {
        return { error: "笔记文件不存在：" + rel };
      }
    } catch {
      return { error: "请选择有效的库内 Markdown 笔记路径" };
    }

    const body = fs.readFileSync(fullPath, "utf8");
    const spans = splitLineSpans(body);
    const headings = parseHeadings(spans);

    let startIdx = 0;
    let endIdx = spans.length - 1;
    let matchedHeading: string | undefined;

    if (typeof args.heading === "string") {
      const target = args.heading.trim().replace(/^#{1,6}\s+/, "");
      const lower = target.toLowerCase();
      const idx =
        headings.findIndex((h) => h.title.toLowerCase() === lower) !== -1
          ? headings.findIndex((h) => h.title.toLowerCase() === lower)
          : headings.findIndex((h) => h.title.toLowerCase().includes(lower));
      if (idx < 0) {
        return {
          error: "未找到匹配的小节标题，可先用 get_note_outline 查看大纲",
          availableHeadings: headings.map((h) => h.title).slice(0, 30),
        };
      }
      const chosen = headings[idx];
      matchedHeading = chosen.title;
      startIdx = chosen.lineIndex;
      endIdx = spans.length - 1;
      for (let j = idx + 1; j < headings.length; j++) {
        if (headings[j].level <= chosen.level) {
          endIdx = headings[j].lineIndex - 1;
          break;
        }
      }
    } else if (
      typeof args.startLine === "number" ||
      typeof args.endLine === "number"
    ) {
      const s =
        typeof args.startLine === "number" ? Math.floor(args.startLine) : 1;
      const e =
        typeof args.endLine === "number"
          ? Math.floor(args.endLine)
          : Math.min(spans.length, s + MAX_LINE_RANGE - 1);
      if (e < s) {
        return { error: "结束行号不能小于起始行号" };
      }
      startIdx = Math.min(Math.max(0, s - 1), Math.max(0, spans.length - 1));
      endIdx = Math.min(
        spans.length - 1,
        Math.min(e - 1, startIdx + MAX_LINE_RANGE - 1),
      );
    }

    const rawSlice = body.slice(
      spans[startIdx].startOffset,
      spans[endIdx].endOffset,
    );
    const maxLen =
      typeof args.heading === "string" ||
      typeof args.startLine === "number" ||
      typeof args.endLine === "number"
        ? MAX_CHARS
        : 6000;
    const truncated = rawSlice.length > maxLen;
    const content = truncated ? rawSlice.slice(0, maxLen) : rawSlice;

    ctx.registerCandidate({ path: rel, excerpt: content.slice(0, 240) });
    ctx.recordReadPage?.({ path: rel, excerpt: content });

    return {
      path: rel,
      heading: matchedHeading,
      lineStart: startIdx + 1,
      lineEnd: endIdx + 1,
      truncated,
      content,
    };
  },
});
