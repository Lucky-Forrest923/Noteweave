import fs from "node:fs";
import path from "node:path";
import { inside, note } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type ParsedLink = {
  raw: string;
  target: string;
  kind: "wikilink" | "markdown";
  line: number;
  context: string;
};

function isInScope(rel: string, scope?: string) {
  if (!scope) return true;
  const clean = scope.replace(/^\/+|\/+$/g, "");
  return !clean || rel === clean || rel.startsWith(clean + "/");
}

function collectVaultNotes(root: string, scope?: string): string[] {
  const cleanScope = scope ? scope.replace(/^\/+|\/+$/g, "") : "";
  const startDir = cleanScope ? inside(root, cleanScope) : root;
  if (!fs.existsSync(startDir) || !fs.statSync(startDir).isDirectory()) return [];

  const results: string[] = [];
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
        results.push(path.relative(root, full).split(path.sep).join("/"));
      }
    }
  }
  walk(startDir);
  return results.sort((a, b) => a.localeCompare(b, "en"));
}

function stripCodeFencesAndFrontmatter(raw: string): {
  frontmatterTags: string[];
  bodyLines: { lineNo: number; text: string }[];
} {
  const frontmatterTags: string[] = [];
  let startLine = 0;
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    startLine = fmMatch[0].split(/\r?\n/).length - 1;
    let inTags = false;
    for (const line of fmMatch[1].split(/\r?\n/)) {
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
            .forEach((t) => frontmatterTags.push(t));
          inTags = false;
        } else if (val) {
          val
            .split(/[,\s]+/)
            .map((s) => s.trim().replace(/^['"#]+|['"]$/g, ""))
            .filter(Boolean)
            .forEach((t) => frontmatterTags.push(t));
          inTags = false;
        }
        continue;
      }
      if (inTags) {
        const item = line.match(/^\s*-\s+(.+)$/);
        if (item) {
          const clean = item[1].trim().replace(/^['"#]+|['"]$/g, "");
          if (clean) frontmatterTags.push(clean);
        } else if (line.trim()) {
          inTags = false;
        }
      }
    }
  }

  const lines = raw.split(/\r?\n/);
  const bodyLines: { lineNo: number; text: string }[] = [];
  let fence: string | null = null;
  for (let i = startLine; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (!fence) bodyLines.push({ lineNo: i + 1, text: line });
  }
  return { frontmatterTags, bodyLines };
}

function parseTagsAndLinks(raw: string): {
  tags: string[];
  links: ParsedLink[];
} {
  const { frontmatterTags, bodyLines } = stripCodeFencesAndFrontmatter(raw);
  const tagSet = new Set(frontmatterTags);
  const links: ParsedLink[] = [];

  for (const { lineNo, text } of bodyLines) {
    const scrubbed = text.replace(/`[^`]*`/g, "");
    for (const m of scrubbed.matchAll(
      /(?:^|[\s(（])#([\p{Script=Han}A-Za-z_][\p{Script=Han}A-Za-z0-9_/-]*)/gu,
    )) {
      const tag = m[1];
      if (!/^[0-9a-f]{3,8}$/i.test(tag)) tagSet.add(tag);
    }

    for (const m of scrubbed.matchAll(
      /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g,
    )) {
      const target = m[1].trim();
      if (target) {
        links.push({
          raw: m[0],
          target,
          kind: "wikilink",
          line: lineNo,
          context: text.trim().slice(0, 160),
        });
      }
    }

    for (const m of scrubbed.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
      const rawHref = m[1].trim();
      const href = rawHref.split("#")[0].split("?")[0].trim();
      if (
        !href ||
        /^(?:https?|mailto|file|data):/i.test(href) ||
        href.includes("note-sources/")
      ) {
        continue;
      }
      let decoded = href;
      try {
        decoded = decodeURIComponent(href);
      } catch {
        // Keep raw href when percent-encoding is malformed.
      }
      if (decoded.endsWith(".md")) {
        links.push({
          raw: m[0],
          target: decoded,
          kind: "markdown",
          line: lineNo,
          context: text.trim().slice(0, 160),
        });
      }
    }
  }

  return { tags: [...tagSet], links };
}

export const tool = defineTool({
  name: "find_note_links",
  summary: "查询单篇笔记的出链、反向引用（Backlinks）与共享标签邻居",
  scopes: ["chat", "agent"],
  example: { path: "笔记路径.md" },
  parameters: {
    path: {
      type: "string",
      description: "库内 Markdown 笔记相对路径",
      required: true,
      maxLength: 300,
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

    const notePaths = collectVaultNotes(ctx.root, ctx.scope);
    const noteSet = new Set(notePaths);
    const stemMap = new Map<string, string[]>();
    for (const p of notePaths) {
      const stem = path.posix.basename(p, ".md").toLowerCase();
      const arr = stemMap.get(stem) ?? [];
      arr.push(p);
      stemMap.set(stem, arr);
    }

    function resolveLink(fromPath: string, link: ParsedLink): string | null {
      const normalized = link.target.replaceAll("\\", "/").replace(/^\/+/, "");
      if (link.kind === "markdown") {
        const joined = path.posix.normalize(
          path.posix.join(path.posix.dirname(fromPath), normalized),
        );
        if (noteSet.has(joined)) return joined;
        if (noteSet.has(normalized)) return normalized;
        return null;
      }
      const withExt = normalized.endsWith(".md") ? normalized : normalized + ".md";
      if (noteSet.has(withExt)) return withExt;
      const fromDir = path.posix.normalize(
        path.posix.join(path.posix.dirname(fromPath), withExt),
      );
      if (noteSet.has(fromDir)) return fromDir;
      const stem = path.posix.basename(withExt, ".md").toLowerCase();
      const byStem = stemMap.get(stem);
      if (byStem?.length === 1) return byStem[0];
      return byStem?.[0] ?? null;
    }

    const parsedByPath = new Map<
      string,
      { tags: string[]; links: ParsedLink[]; firstLine: string }
    >();
    for (const p of notePaths) {
      const raw = fs.readFileSync(path.join(ctx.root, p), "utf8");
      const firstLine =
        raw
          .split(/\r?\n/)
          .find((l) => l.trim().length > 0 && l.trim() !== "---")
          ?.slice(0, 180) ?? "";
      parsedByPath.set(p, { ...parseTagsAndLinks(raw), firstLine });
    }

    const selfData = parsedByPath.get(rel)!;
    const outgoingLinks: { target: string; raw: string; kind: string }[] = [];
    const outgoingSeen = new Set<string>();
    const unresolvedLinks: { raw: string; kind: string }[] = [];

    for (const link of selfData.links) {
      const resolved = resolveLink(rel, link);
      if (resolved) {
        if (resolved !== rel && !outgoingSeen.has(resolved)) {
          outgoingSeen.add(resolved);
          outgoingLinks.push({ target: resolved, raw: link.raw, kind: link.kind });
        }
      } else {
        unresolvedLinks.push({ raw: link.raw, kind: link.kind });
      }
    }

    const backlinks: { source: string; line: number; context: string }[] = [];
    const backlinkSources = new Set<string>();
    const selfTags = new Set(selfData.tags);
    const sharedTagNotes: { path: string; sharedTags: string[] }[] = [];

    for (const other of notePaths) {
      if (other === rel) continue;
      const data = parsedByPath.get(other)!;
      for (const link of data.links) {
        if (resolveLink(other, link) === rel) {
          backlinks.push({ source: other, line: link.line, context: link.context });
          backlinkSources.add(other);
          break;
        }
      }
      const overlap = data.tags.filter((t) => selfTags.has(t));
      if (overlap.length) {
        sharedTagNotes.push({ path: other, sharedTags: overlap });
      }
    }

    sharedTagNotes.sort(
      (a, b) =>
        b.sharedTags.length - a.sharedTags.length ||
        a.path.localeCompare(b.path, "en"),
    );

    const discovered = new Set<string>([
      rel,
      ...outgoingSeen,
      ...backlinkSources,
      ...sharedTagNotes.map((item) => item.path),
    ]);
    for (const p of discovered) {
      const info = parsedByPath.get(p);
      if (info) ctx.registerCandidate({ path: p, excerpt: info.firstLine });
    }

    return {
      path: rel,
      tags: selfData.tags,
      outgoingLinks,
      backlinks,
      sharedTagNotes: sharedTagNotes.slice(0, 12),
      unresolvedLinks,
    };
  },
});
