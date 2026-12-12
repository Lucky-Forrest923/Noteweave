import fs from "node:fs";
import { note } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type OutlineSection = {
  level: number;
  title: string;
  lineStart: number;
  lineEnd: number;
  chars: number;
  preview: string;
};

function parseFrontmatter(raw: string): {
  frontmatter: Record<string, string | string[]>;
  bodyStartLine: number;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) return { frontmatter: {}, bodyStartLine: 1 };
  const fmLines = match[1].split(/\r?\n/);
  const frontmatter: Record<string, string | string[]> = {};
  let currentKey: string | undefined;

  for (const line of fmLines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const listItem = line.match(/^\s*-\s+(.+)$/);
    if (listItem && currentKey) {
      const existing = frontmatter[currentKey];
      const item = listItem[1].trim().replace(/^['"]|['"]$/g, "");
      if (Array.isArray(existing)) existing.push(item);
      else frontmatter[currentKey] = existing ? [String(existing), item] : [item];
      continue;
    }
    const kv = line.match(/^([A-Za-z0-9_\-\u4e00-\u9fa5]+)\s*:\s*(.*)$/);
    if (!kv) {
      currentKey = undefined;
      continue;
    }
    const key = kv[1].trim();
    const val = kv[2].trim();
    currentKey = key;
    if (!val) {
      frontmatter[key] = [];
    } else if (val.startsWith("[") && val.endsWith("]")) {
      frontmatter[key] = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
        .filter(Boolean);
    } else {
      frontmatter[key] = val.replace(/^['"]|['"]$/g, "");
    }
  }
  const bodyStartLine = match[0].split(/\r?\n/).length;
  return { frontmatter, bodyStartLine };
}

function isInScope(rel: string, scope?: string) {
  if (!scope) return true;
  const clean = scope.replace(/^\/+|\/+$/g, "");
  return !clean || rel === clean || rel.startsWith(clean + "/");
}

export const tool = defineTool({
  name: "get_note_outline",
  summary: "读取单篇笔记的 Frontmatter 元数据、章节骨架大纲与链接统计",
  scopes: ["chat", "agent"],
  example: { path: "笔记路径.md", maxLevel: 4 },
  parameters: {
    path: {
      type: "string",
      description: "库内 Markdown 笔记相对路径",
      required: true,
      maxLength: 300,
    },
    maxLevel: {
      type: "number",
      description: "最大标题层级（1–6），默认 4",
      required: false,
      min: 1,
      max: 6,
    },
  },
  execute(args, ctx) {
    const rel = String(args.path).replace(/^\/+/, "");
    const maxLevel =
      typeof args.maxLevel === "number" ? Math.floor(args.maxLevel) : 4;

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

    const raw = fs.readFileSync(fullPath, "utf8");
    const lines = raw.split(/\r?\n/);
    const { frontmatter, bodyStartLine } = parseFrontmatter(raw);

    type RawHeading = { level: number; title: string; lineIndex: number };
    const allHeadings: RawHeading[] = [];
    let fence: string | null = null;

    for (let i = bodyStartLine - 1; i < lines.length; i++) {
      const line = lines[i];
      const fenceMatch = line.match(/^\s*(```+|~~~+)/);
      if (fenceMatch) {
        const marker = fenceMatch[1][0];
        if (!fence) fence = marker;
        else if (fence === marker) fence = null;
        continue;
      }
      if (fence) continue;
      const heading = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (heading) {
        allHeadings.push({
          level: heading[1].length,
          title: heading[2].trim(),
          lineIndex: i,
        });
      }
    }

    const outline: OutlineSection[] = [];
    for (let idx = 0; idx < allHeadings.length; idx++) {
      const h = allHeadings[idx];
      if (h.level > maxLevel) continue;
      let endIdx = lines.length - 1;
      for (let j = idx + 1; j < allHeadings.length; j++) {
        if (allHeadings[j].level <= h.level) {
          endIdx = allHeadings[j].lineIndex - 1;
          break;
        }
      }
      const nextAnyHeadingIdx =
        idx + 1 < allHeadings.length
          ? allHeadings[idx + 1].lineIndex - 1
          : lines.length - 1;
      const preview =
        lines
          .slice(h.lineIndex + 1, nextAnyHeadingIdx + 1)
          .map((l) => l.trim())
          .find((l) => l && !l.startsWith("```") && !l.startsWith("~~~")) ?? "";
      const sectionText = lines.slice(h.lineIndex, endIdx + 1).join("\n");
      outline.push({
        level: h.level,
        title: h.title,
        lineStart: h.lineIndex + 1,
        lineEnd: endIdx + 1,
        chars: sectionText.length,
        preview: preview.slice(0, 100),
      });
    }

    const wikiLinks = new Set<string>();
    for (const m of raw.matchAll(/\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g)) {
      const target = m[1].trim();
      if (target) wikiLinks.add(target);
    }
    const mdLinks = new Set<string>();
    for (const m of raw.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const href = m[1].trim().split("#")[0];
      if (
        href &&
        !/^(?:https?|mailto|file):/i.test(href) &&
        !href.includes("note-sources/") &&
        href.endsWith(".md")
      ) {
        mdLinks.add(href);
      }
    }
    const openTaskCount = (raw.match(/^[ \t]*[-*]\s+\[\s\]\s+.+/gm) ?? []).length;

    const firstVerbatim =
      lines
        .slice(bodyStartLine - 1)
        .find((l) => l.trim().length > 0)
        ?.slice(0, 200) ?? "";
    ctx.registerCandidate({ path: rel, excerpt: firstVerbatim });

    return {
      path: rel,
      totalLines: lines.length,
      totalChars: raw.length,
      frontmatter,
      outline,
      linkCount: wikiLinks.size + mdLinks.size,
      openTaskCount,
    };
  },
});
