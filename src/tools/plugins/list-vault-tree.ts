import fs from "node:fs";
import path from "node:path";
import { inside } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type DirectoryEntry = {
  kind: "dir";
  path: string;
  depth: number;
  noteCount: number;
  dirCount: number;
};

type NoteEntry = {
  kind: "note";
  path: string;
  depth: number;
  title: string;
  chars: number;
  bytes: number;
  updatedAt: string;
};

type TreeEntry = DirectoryEntry | NoteEntry;

function isForbiddenSegment(rel: string) {
  return rel
    .split("/")
    .some((part) => !part || part.startsWith(".") || part === "note-sources");
}

function summarizeNote(fullPath: string, fallbackName: string) {
  const raw = fs.readFileSync(fullPath, "utf8");
  const headingMatch = raw.match(/^(#{1,3}\s+.+)$/m);
  const firstLine =
    headingMatch?.[1]?.trim() ??
    raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ??
    "";
  const title = headingMatch
    ? headingMatch[1].replace(/^#{1,3}\s+/, "").trim()
    : fallbackName.replace(/\.md$/i, "");
  return {
    title,
    excerpt: firstLine.slice(0, 160),
    chars: raw.length,
  };
}

export const tool = defineTool({
  name: "list_vault_tree",
  summary: "浏览笔记库目录结构与 Markdown 笔记清单",
  scopes: ["chat", "agent"],
  example: { maxDepth: 2 },
  parameters: {
    directory: {
      type: "string",
      description: "可选的子目录相对路径，留空浏览当前范围根目录",
      required: false,
      maxLength: 260,
    },
    maxDepth: {
      type: "number",
      description: "最大目录展开层级，默认 3",
      required: false,
      min: 1,
      max: 6,
    },
    includeFiles: {
      type: "boolean",
      description: "是否列出目录下的 Markdown 笔记文件，默认 true",
      required: false,
    },
    limit: {
      type: "number",
      description: "最多返回的条目数，默认 80",
      required: false,
      min: 1,
      max: 200,
    },
  },
  execute(args, ctx) {
    const scopeRel = ctx.scope ? ctx.scope.replace(/^\/+|\/+$/g, "") : "";
    const dirArg =
      typeof args.directory === "string"
        ? args.directory.replace(/^\/+|\/+$/g, "")
        : "";
    const normalizedDir = dirArg === "." ? "" : dirArg;
    const relBase = [scopeRel, normalizedDir].filter(Boolean).join("/");

    let baseDir: string;
    try {
      if (relBase && isForbiddenSegment(relBase)) {
        return { error: "请选择有效的库内笔记子目录" };
      }
      baseDir = relBase ? inside(ctx.root, relBase) : ctx.root;
      if (!fs.existsSync(baseDir) || !fs.statSync(baseDir).isDirectory()) {
        return { error: "请选择有效的库内笔记子目录" };
      }
    } catch {
      return { error: "请选择有效的库内笔记子目录" };
    }

    const maxDepth =
      typeof args.maxDepth === "number" ? Math.floor(args.maxDepth) : 3;
    const includeFiles = args.includeFiles !== false;
    const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 80;

    const entries: TreeEntry[] = [];
    let totalDirectories = 0;
    let totalNotes = 0;
    let truncated = false;

    function walk(dir: string, depth: number): { notes: number; dirs: number } {
      const dirents = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter(
          (entry) =>
            !entry.name.startsWith(".") &&
            entry.name !== "note-sources" &&
            !entry.isSymbolicLink(),
        )
        .sort((a, b) => {
          if (a.isDirectory() !== b.isDirectory()) {
            return a.isDirectory() ? -1 : 1;
          }
          return a.name.localeCompare(b.name, "en");
        });

      let localNotes = 0;
      let localDirs = 0;

      for (const entry of dirents) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(ctx.root, full).split(path.sep).join("/");

        if (entry.isDirectory()) {
          localDirs++;
          totalDirectories++;
          let dirSummary: DirectoryEntry | undefined;
          if (depth <= maxDepth) {
            if (entries.length < limit) {
              dirSummary = {
                kind: "dir",
                path: rel,
                depth,
                noteCount: 0,
                dirCount: 0,
              };
              entries.push(dirSummary);
            } else {
              truncated = true;
            }
          } else {
            truncated = true;
          }
          const sub = walk(full, depth + 1);
          localNotes += sub.notes;
          localDirs += sub.dirs;
          if (dirSummary) {
            dirSummary.noteCount = sub.notes;
            dirSummary.dirCount = sub.dirs;
          }
          continue;
        }

        if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
        localNotes++;
        totalNotes++;
        if (includeFiles && depth <= maxDepth) {
          if (entries.length < limit) {
            const stat = fs.statSync(full);
            const { title, excerpt, chars } = summarizeNote(full, entry.name);
            ctx.registerCandidate({ path: rel, excerpt });
            entries.push({
              kind: "note",
              path: rel,
              depth,
              title,
              chars,
              bytes: stat.size,
              updatedAt: stat.mtime.toISOString().slice(0, 10),
            });
          } else {
            truncated = true;
          }
        } else if (includeFiles && depth > maxDepth) {
          truncated = true;
        }
      }

      return { notes: localNotes, dirs: localDirs };
    }

    walk(baseDir, 1);

    return {
      baseDirectory: relBase || ".",
      totalDirectories,
      totalNotes,
      truncated,
      entries,
    };
  },
});
