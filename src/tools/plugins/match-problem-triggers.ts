import fs from "node:fs";
import path from "node:path";
import { inside, terms } from "../../vault.ts";
import { defineTool } from "../registry.ts";

const TRIGGER_RE =
  /适用条件|何时使用|触发条件|使用场景|题型特征|症状|常见报错|约束条件|前提条件|when to use/i;
const BOUNDARY_RE =
  /反例|易错|注意|局限|失效|不能用|边界条件|陷阱|counterexample|pitfall/i;

type ParsedCueNote = {
  path: string;
  raw: string;
  title: string;
  headingsText: string;
  triggerText: string;
  boundaryText: string;
  triggerCues: string[];
  boundaryCues: string[];
};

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

function parseNoteCues(rel: string, raw: string): ParsedCueNote {
  const triggerCues: string[] = [];
  const boundaryCues: string[] = [];
  const headings: string[] = [];
  let title = "";
  let bodyStartLine = 0;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    bodyStartLine = fmMatch[0].split(/\r?\n/).length - 1;
    let inTriggerKey = false;
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const tMatch = line.match(/^title\s*:\s*(.+)$/i);
      if (tMatch) {
        title = tMatch[1].trim().replace(/^['"]|['"]$/g, "");
        inTriggerKey = false;
        continue;
      }
      const trigKey = line.match(
        /^(?:triggers|when_to_use|symptoms|适用场景)\s*:\s*(.*)$/i,
      );
      if (trigKey) {
        inTriggerKey = true;
        const val = trigKey[1].trim();
        if (val.startsWith("[") && val.endsWith("]")) {
          val
            .slice(1, -1)
            .split(",")
            .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
            .filter(Boolean)
            .forEach((v) => triggerCues.push(v));
          inTriggerKey = false;
        } else if (val) {
          triggerCues.push(val.replace(/^['"]|['"]$/g, ""));
          inTriggerKey = false;
        }
        continue;
      }
      if (inTriggerKey) {
        const item = line.match(/^\s*-\s+(.+)$/);
        if (item) {
          triggerCues.push(item[1].trim().replace(/^['"]|['"]$/g, ""));
        } else if (line.trim()) {
          inTriggerKey = false;
        }
      }
    }
  }

  const lines = raw.split(/\r?\n/);
  let fence: string | null = null;
  let sectionMode: "normal" | "trigger" | "boundary" = "normal";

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

    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      const hTitle = heading[1].trim();
      if (!title) title = hTitle;
      headings.push(hTitle);
      if (TRIGGER_RE.test(hTitle)) sectionMode = "trigger";
      else if (BOUNDARY_RE.test(hTitle)) sectionMode = "boundary";
      else sectionMode = "normal";
      continue;
    }

    const trimmed = line.trim();
    if (!trimmed) continue;
    if (sectionMode === "trigger" || TRIGGER_RE.test(trimmed)) {
      triggerCues.push(trimmed.slice(0, 220));
    }
    if (sectionMode === "boundary" || BOUNDARY_RE.test(trimmed)) {
      boundaryCues.push(trimmed.slice(0, 220));
    }
  }

  return {
    path: rel,
    raw,
    title: title || path.posix.basename(rel, ".md"),
    headingsText: headings.join("\n"),
    triggerText: triggerCues.join("\n"),
    boundaryText: boundaryCues.join("\n"),
    triggerCues,
    boundaryCues,
  };
}

function termCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const tokens = text.toLowerCase().match(/[a-z0-9_]+|\p{Script=Han}+/gu) ?? [];
  for (const tok of tokens) {
    if (/\p{Script=Han}/u.test(tok)) {
      for (const ch of tok) {
        counts.set(ch, (counts.get(ch) ?? 0) + 1);
      }
      for (let i = 0; i < tok.length - 1; i++) {
        const bg = tok.slice(i, i + 2);
        counts.set(bg, (counts.get(bg) ?? 0) + 1);
      }
    } else {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }
  return counts;
}

function bm25FieldScore(
  needles: Set<string>,
  tfMap: Map<string, number>,
  docLen: number,
  avgLen: number,
  idf: Map<string, number>,
): number {
  if (!docLen || !needles.size) return 0;
  const k1 = 1.2;
  const b = 0.75;
  let score = 0;
  for (const term of needles) {
    const tf = tfMap.get(term) ?? 0;
    if (!tf) continue;
    const termWeight = term.length > 1 ? 1.5 : 0.4;
    const denom = tf + k1 * (1 - b + (b * docLen) / Math.max(1, avgLen));
    score +=
      (idf.get(term) ?? 1) * termWeight * ((tf * (k1 + 1)) / denom);
  }
  return score;
}

export const tool = defineTool({
  name: "match_problem_triggers",
  summary: "按题目症状、报错现象或约束条件（ACT-R 反向触发边）定位适用方法与边界",
  scopes: ["chat", "agent"],
  example: { problem: "图中有负权边但无负环，求单源最短路径" },
  parameters: {
    problem: {
      type: "string",
      description: "问题症状、题目约束条件或报错特征",
      required: true,
      maxLength: 500,
    },
    limit: {
      type: "number",
      description: "最多返回条数（1–12），默认 6",
      required: false,
      min: 1,
      max: 12,
    },
  },
  execute(args, ctx) {
    const problem = String(args.problem);
    const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 6;
    const needles = terms(problem);
    if (!needles.size) return { error: "请提供有效的问题描述或约束条件" };

    let files: string[];
    try {
      files = collectVaultNotes(ctx.root, ctx.scope);
    } catch {
      return { error: "请选择有效的库内笔记子目录" };
    }
    if (!files.length) return { problem, matches: [] };

    const docs = files.map((rel) =>
      parseNoteCues(rel, fs.readFileSync(path.join(ctx.root, rel), "utf8")),
    );

    const docFreq = new Map<string, number>();
    const rawMaps = docs.map((doc) => {
      const m = termCounts(doc.raw);
      for (const term of needles) {
        if (m.has(term)) docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
      }
      return m;
    });
    const idf = new Map<string, number>();
    const N = docs.length;
    for (const term of needles) {
      const df = docFreq.get(term) ?? 0;
      idf.set(term, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
    }

    const avgBodyLen =
      docs.reduce((acc, d) => acc + Math.max(1, d.raw.length), 0) / N;
    const avgTrigLen =
      docs.reduce((acc, d) => acc + Math.max(20, d.triggerText.length), 0) / N;
    const avgBoundLen =
      docs.reduce((acc, d) => acc + Math.max(20, d.boundaryText.length), 0) / N;

    const ranked = docs
      .map((doc, idx) => {
        const trigScore = bm25FieldScore(
          needles,
          termCounts(doc.triggerText),
          doc.triggerText.length,
          avgTrigLen,
          idf,
        );
        const boundScore = bm25FieldScore(
          needles,
          termCounts(doc.boundaryText),
          doc.boundaryText.length,
          avgBoundLen,
          idf,
        );
        const titleScore = bm25FieldScore(
          needles,
          termCounts(doc.title + "\n" + doc.headingsText),
          (doc.title + "\n" + doc.headingsText).length,
          60,
          idf,
        );
        const bodyScore = bm25FieldScore(
          needles,
          rawMaps[idx],
          doc.raw.length,
          avgBodyLen,
          idf,
        );
        const total =
          3.5 * trigScore +
          2.2 * boundScore +
          2.0 * titleScore +
          1.0 * bodyScore;

        const bestVerbatimCue =
          doc.triggerCues.find((c) => doc.raw.includes(c)) ??
          doc.boundaryCues.find((c) => doc.raw.includes(c)) ??
          doc.raw
            .split(/\r?\n/)
            .find((l) => l.trim().length > 0 && l.trim() !== "---")
            ?.slice(0, 200) ??
          "";

        return {
          doc,
          score: Number(total.toFixed(3)),
          hasExplicitTriggers: doc.triggerCues.length > 0,
          bestVerbatimCue,
        };
      })
      .filter((item) => item.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score || a.doc.path.localeCompare(b.doc.path, "en"),
      )
      .slice(0, limit);

    for (const item of ranked) {
      ctx.registerCandidate({
        path: item.doc.path,
        excerpt: item.bestVerbatimCue,
        score: item.score,
      });
      ctx.recordReadPage?.({
        path: item.doc.path,
        excerpt: item.doc.raw.slice(0, 4000),
      });
    }

    return {
      problem,
      matches: ranked.map(({ doc, score, hasExplicitTriggers }) => ({
        path: doc.path,
        title: doc.title,
        score,
        hasExplicitTriggers,
        triggers: doc.triggerCues.slice(0, 4),
        boundaries: doc.boundaryCues.slice(0, 4),
      })),
    };
  },
});
