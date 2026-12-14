import fs from "node:fs";
import path from "node:path";
import { inside } from "../../vault.ts";
import { defineTool } from "../registry.ts";

function extractMetadata(raw: string, relPath: string) {
  const tags = new Set<string>();
  let fmTitle = "";
  let bodyStart = 0;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    bodyStart = fmMatch[0].length;
    let inTags = false;
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const titleMatch = line.match(/^title\s*:\s*(.+)$/i);
      if (titleMatch) {
        fmTitle = titleMatch[1].trim().replace(/^['"]|['"]$/g, "");
        inTags = false;
        continue;
      }
      const tagLine = line.match(/^tags\s*:\s*(.*)$/i);
      if (tagLine) {
        inTags = true;
        const val = tagLine[1].trim();
        if (val.startsWith("[") && val.endsWith("]")) {
          val
            .slice(1, -1)
            .split(",")
            .map((s) => s.trim().replace(/^['"#]+|['"]$/g, ""))
            .filter(Boolean)
            .forEach((t) => tags.add(t));
          inTags = false;
        } else if (val) {
          val
            .split(/[,\s]+/)
            .map((s) => s.trim().replace(/^['"#]+|['"]$/g, ""))
            .filter(Boolean)
            .forEach((t) => tags.add(t));
          inTags = false;
        }
        continue;
      }
      if (inTags) {
        const item = line.match(/^\s*-\s+(.+)$/);
        if (item) {
          const clean = item[1].trim().replace(/^['"#]+|['"]$/g, "");
          if (clean) tags.add(clean);
        } else if (line.trim()) {
          inTags = false;
        }
      }
    }
  }

  const body = raw.slice(bodyStart);
  const lines = body.split(/\r?\n/);
  let fence: string | null = null;
  let headingTitle = "";
  const openTasks: string[] = [];
  const pendingVerifications: string[] = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;

    if (!headingTitle) {
      const h = line.match(/^#{1,3}\s+(.+)$/);
      if (h) headingTitle = h[1].trim();
    }
    const scrubbed = line.replace(/`[^`]*`/g, "");
    for (const m of scrubbed.matchAll(
      /(?:^|[\s(（])#([\p{Script=Han}A-Za-z_][\p{Script=Han}A-Za-z0-9_/-]*)/gu,
    )) {
      if (!/^[0-9a-f]{3,8}$/i.test(m[1])) tags.add(m[1]);
    }
    if (/^[ \t]*[-*]\s+\[\s\]\s+.+/.test(line)) {
      openTasks.push(line.trim().slice(0, 140));
    }
    if (line.includes("待核对")) {
      pendingVerifications.push(line.trim().slice(0, 140));
    }
  }

  const title = fmTitle || headingTitle || path.posix.basename(relPath, ".md");
  const excerpt =
    openTasks[0] ??
    lines.find((l) => l.trim().length > 0)?.slice(0, 160) ??
    "";

  return {
    title,
    tags: [...tags],
    openTasks,
    pendingVerifications,
    excerpt,
  };
}

function collectMarkdownFiles(root: string, scope?: string): string[] {
  const cleanScope = scope ? scope.replace(/^\/+|\/+$/g, "") : "";
  const startDir = cleanScope ? inside(root, cleanScope) : root;
  if (!fs.existsSync(startDir) || !fs.statSync(startDir).isDirectory()) return [];
  const files: string[] = [];
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        entry.name.startsWith(".") ||
        entry.name === "note-sources" ||
        entry.isSymbolicLink()
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith(".md")) {
        files.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  walk(startDir);
  return files;
}

export const tool = defineTool({
  name: "search_by_metadata",
  summary: "按标签、修改时间、待办事项或标题筛选并排序笔记",
  scopes: ["chat", "agent"],
  example: { hasOpenTasks: true, sortBy: "recent" },
  parameters: {
    tag: {
      type: "string",
      description: "可选，按标签过滤（可带或不带 #）",
      required: false,
      maxLength: 100,
    },
    updatedWithinDays: {
      type: "number",
      description: "可选，仅返回最近 N 天内修改过的笔记",
      required: false,
      min: 1,
      max: 3650,
    },
    hasOpenTasks: {
      type: "boolean",
      description: "可选，为 true 时仅返回含未完成待办或待核对标记的笔记",
      required: false,
    },
    titleContains: {
      type: "string",
      description: "可选，标题或路径包含的关键词",
      required: false,
      maxLength: 120,
    },
    sortBy: {
      type: "string",
      description: "排序方式：recent | oldest | longest | shortest",
      required: false,
      enum: ["recent", "oldest", "longest", "shortest"],
    },
    limit: {
      type: "number",
      description: "最多返回条数（1–50），默认 15",
      required: false,
      min: 1,
      max: 50,
    },
  },
  execute(args, ctx) {
    const tagNeedle =
      typeof args.tag === "string"
        ? args.tag.replace(/^#+/, "").trim().toLowerCase()
        : "";
    const cutoffMs =
      typeof args.updatedWithinDays === "number"
        ? Date.now() - args.updatedWithinDays * 86_400_000
        : undefined;
    const hasOpenTasks = args.hasOpenTasks;
    const titleNeedle =
      typeof args.titleContains === "string"
        ? args.titleContains.trim().toLowerCase()
        : "";
    const sortBy = typeof args.sortBy === "string" ? args.sortBy : "recent";
    const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 15;

    let files: string[];
    try {
      files = collectMarkdownFiles(ctx.root, ctx.scope);
    } catch {
      return { error: "请选择有效的库内笔记子目录" };
    }

    const matched: {
      path: string;
      title: string;
      tags: string[];
      chars: number;
      mtimeMs: number;
      updatedAt: string;
      openTaskCount: number;
      openTasks: string[];
      pendingVerifications: string[];
      excerpt: string;
    }[] = [];

    for (const rel of files) {
      const full = path.join(ctx.root, rel);
      const stat = fs.statSync(full);
      if (cutoffMs !== undefined && stat.mtimeMs < cutoffMs) continue;

      const raw = fs.readFileSync(full, "utf8");
      const meta = extractMetadata(raw, rel);

      if (
        tagNeedle &&
        !meta.tags.some((t) => t.toLowerCase() === tagNeedle)
      ) {
        continue;
      }
      if (titleNeedle) {
        const hay = (meta.title + "\n" + rel).toLowerCase();
        if (!hay.includes(titleNeedle)) continue;
      }
      const totalOpen = meta.openTasks.length + meta.pendingVerifications.length;
      if (hasOpenTasks === true && totalOpen === 0) continue;
      if (hasOpenTasks === false && totalOpen > 0) continue;

      matched.push({
        path: rel,
        title: meta.title,
        tags: meta.tags,
        chars: raw.length,
        mtimeMs: stat.mtimeMs,
        updatedAt: stat.mtime.toISOString().slice(0, 10),
        openTaskCount: meta.openTasks.length,
        openTasks: meta.openTasks.slice(0, 5),
        pendingVerifications: meta.pendingVerifications.slice(0, 5),
        excerpt: meta.excerpt,
      });
    }

    matched.sort((a, b) => {
      if (sortBy === "oldest") return a.mtimeMs - b.mtimeMs || a.path.localeCompare(b.path, "en");
      if (sortBy === "longest") return b.chars - a.chars || a.path.localeCompare(b.path, "en");
      if (sortBy === "shortest") return a.chars - b.chars || a.path.localeCompare(b.path, "en");
      return b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path, "en");
    });

    const selected = matched.slice(0, limit);
    for (const item of selected) {
      ctx.registerCandidate({ path: item.path, excerpt: item.excerpt });
    }

    return {
      totalMatched: matched.length,
      results: selected.map(({ mtimeMs: _m, excerpt: _e, ...rest }) => rest),
    };
  },
});
