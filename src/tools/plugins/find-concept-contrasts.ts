import fs from "node:fs";
import path from "node:path";
import { inside, readNote, terms } from "../../vault.ts";
import { defineTool } from "../registry.ts";

function collectVaultNotes(root: string, scope?: string): string[] {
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

function parseNoteFeatures(rel: string, raw: string) {
  const headings: string[] = [];
  let title = "";
  let fence: string | null = null;
  let bodyStartLine = 0;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    bodyStartLine = fmMatch[0].split(/\r?\n/).length - 1;
    const t = fmMatch[1].match(/^title\s*:\s*(.+)$/im);
    if (t) title = t[1].trim().replace(/^['"]|['"]$/g, "");
  }

  const lines = raw.split(/\r?\n/);
  for (let i = bodyStartLine; i < lines.length; i++) {
    const line = lines[i];
    const fenceMatch = line.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (fence) continue;
    const h = line.match(/^#{1,4}\s+(.+)$/);
    if (h) {
      const hTitle = h[1].trim();
      if (!title) title = hTitle;
      headings.push(hTitle);
    }
  }

  const bodyLines = lines.slice(bodyStartLine);
  const coreStartIdx = bodyLines.findIndex((l) => l.trim().length > 0);
  const coreExcerpt =
    coreStartIdx >= 0
      ? bodyLines.slice(coreStartIdx).join("\n").slice(0, 1400)
      : raw.slice(0, 1400);

  return {
    path: rel,
    raw,
    title: title || path.posix.basename(rel, ".md"),
    headings: headings.slice(0, 8),
    coreExcerpt,
    tokens: terms(rel + "\n" + headings.join("\n") + "\n" + raw),
    headingTokens: terms(title + "\n" + headings.join("\n")),
  };
}

export const tool = defineTool({
  name: "find_concept_contrasts",
  summary: "检索与新概念最易混淆或互补的既有旧笔记，促进对比重构（皮亚杰顺应）",
  scopes: ["chat", "agent"],
  example: { concept: "Prim 算法", summary: "从单点扩展最小生成树" },
  parameters: {
    concept: {
      type: "string",
      description: "新概念或待整理方法名称",
      required: true,
      maxLength: 200,
    },
    summary: {
      type: "string",
      description: "可选，新概念的核心机制、条件或补充背景",
      required: false,
      maxLength: 500,
    },
    excludePath: {
      type: "string",
      description: "可选，需排除的当前笔记相对路径",
      required: false,
      maxLength: 300,
    },
    limit: {
      type: "number",
      description: "最多返回对比候选数（1–5），默认 3",
      required: false,
      min: 1,
      max: 5,
    },
  },
  execute(args, ctx) {
    const concept = String(args.concept);
    const summary = typeof args.summary === "string" ? args.summary : "";
    const excludePath =
      typeof args.excludePath === "string"
        ? args.excludePath.replace(/^\/+/, "")
        : undefined;
    const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 3;

    const queryTokens = terms(concept + " " + summary);
    if (!queryTokens.size) {
      return { error: "请提供有效的概念名称或说明" };
    }

    let files: string[];
    try {
      files = collectVaultNotes(ctx.root, ctx.scope);
    } catch {
      return { error: "请选择有效的库内笔记子目录" };
    }

    const excludeBody = excludePath
      ? (() => {
          try {
            return readNote(ctx.root, excludePath) ?? "";
          } catch {
            return "";
          }
        })()
      : "";

    const docs = files
      .filter((rel) => rel !== excludePath)
      .map((rel) =>
        parseNoteFeatures(rel, fs.readFileSync(path.join(ctx.root, rel), "utf8")),
      );

    if (!docs.length) return { concept, contrasts: [] };

    const df = new Map<string, number>();
    for (const token of queryTokens) {
      let count = 0;
      for (const doc of docs) {
        if (doc.tokens.has(token)) count++;
      }
      df.set(token, count);
    }
    const N = docs.length;

    const scored = docs
      .map((doc) => {
        let score = 0;
        const shared: string[] = [];
        for (const token of queryTokens) {
          if (!doc.tokens.has(token)) continue;
          const docFreq = df.get(token) ?? 0;
          const idf = Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5));
          const lenWeight = token.length > 1 ? 2.0 : 0.4;
          const headingBoost = doc.headingTokens.has(token) ? 1.8 : 1.0;
          score += idf * lenWeight * headingBoost;
          if (token.length > 1) shared.push(token);
        }

        const stem = path.posix.basename(doc.path, ".md");
        const alreadyLinked = Boolean(
          excludeBody &&
            (excludeBody.includes(`[[${stem}`) ||
              excludeBody.includes(`(${doc.path})`) ||
              excludeBody.includes(`(${path.posix.basename(doc.path)})`)),
        );

        return {
          doc,
          score: Number(score.toFixed(3)),
          sharedTerms: [...new Set(shared)].slice(0, 8),
          alreadyLinked,
        };
      })
      .filter((item) => item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || a.doc.path.localeCompare(b.doc.path, "en"),
      )
      .slice(0, limit);

    for (const item of scored) {
      ctx.registerCandidate({
        path: item.doc.path,
        excerpt: item.doc.coreExcerpt.slice(0, 200),
        score: item.score,
      });
      ctx.recordReadPage?.({
        path: item.doc.path,
        excerpt: item.doc.coreExcerpt,
      });
    }

    return {
      concept,
      contrasts: scored.map(({ doc, score, sharedTerms, alreadyLinked }) => ({
        path: doc.path,
        title: doc.title,
        headings: doc.headings,
        score,
        sharedTerms,
        alreadyLinked,
        coreExcerpt: doc.coreExcerpt,
        contrastQuestions: [
          `「${concept}」与既有笔记「${doc.title}」在适用前提或数据结构选择上有何根本差异？`,
          `遇到什么问题约束时应优先选「${concept}」而不是「${doc.title}」？`,
          alreadyLinked
            ? "两篇已有链接，核对边界对比是否已更新。"
            : `建议在笔记中补充到 [[${path.posix.basename(doc.path, ".md")}]] 的边界对比链接。`,
        ],
      })),
    };
  },
});
