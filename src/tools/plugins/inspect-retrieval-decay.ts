import fs from "node:fs";
import path from "node:path";
import { inside, records, state, terms } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type DecayStatus = "unpracticed" | "desirable_difficulty" | "overgrown" | "fresh";

type MasteryEntry = {
  storageStrength?: number;
  lastRetrievedAt?: string;
  activeRetrievals?: number;
};

type TurnRecord = {
  time?: string;
  citations?: { path?: string }[];
};

type MemoryRecord = {
  category?: string;
  scope?: string;
  rule?: string;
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

function loadMasteryLedger(root: string): Record<string, MasteryEntry> {
  const file = state(root, "mastery.json");
  if (!fs.existsSync(file)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, MasteryEntry>)
      : {};
  } catch {
    return {};
  }
}

export const tool = defineTool({
  name: "inspect_retrieval_decay",
  summary: "基于 Bjork 双强度模型扫描笔记提取强度衰减与必要难度黄金复习区间",
  scopes: ["chat"],
  example: { filter: "priority", limit: 10 },
  parameters: {
    filter: {
      type: "string",
      description:
        "筛选视图：priority | desirable_difficulty | unpracticed | overgrown | all，默认 priority",
      required: false,
      enum: ["priority", "desirable_difficulty", "unpracticed", "overgrown", "all"],
    },
    limit: {
      type: "number",
      description: "最多返回条数（1–30），默认 10",
      required: false,
      min: 1,
      max: 30,
    },
  },
  execute(args, ctx) {
    const filter = typeof args.filter === "string" ? args.filter : "priority";
    const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 10;

    let files: string[];
    try {
      files = collectVaultNotes(ctx.root, ctx.scope);
    } catch {
      return { error: "请选择有效的库内笔记子目录" };
    }
    if (!files.length) return { filter, summary: {}, notes: [] };

    const mastery = loadMasteryLedger(ctx.root);
    const turns = records(ctx.root, "turns") as TurnRecord[];
    const mistakes = (records(ctx.root, "memory") as MemoryRecord[]).filter(
      (m) => m.category === "mistake" && typeof m.rule === "string",
    );

    const chatCitations = new Map<string, { count: number; lastMs: number }>();
    for (const turn of turns) {
      const ts = turn.time ? Date.parse(turn.time) : Number.NaN;
      for (const c of turn.citations ?? []) {
        if (!c.path) continue;
        const prev = chatCitations.get(c.path) ?? { count: 0, lastMs: 0 };
        prev.count++;
        if (Number.isFinite(ts) && ts > prev.lastMs) prev.lastMs = ts;
        chatCitations.set(c.path, prev);
      }
    }

    const lessonStats = new Map<string, { count: number; lastMs: number }>();
    const lessonsRoot = state(ctx.root, "lessons");
    if (fs.existsSync(lessonsRoot) && fs.statSync(lessonsRoot).isDirectory()) {
      for (const dirName of fs.readdirSync(lessonsRoot)) {
        if (!/^[a-f0-9]{64}$/.test(dirName)) continue;
        const dir = path.join(lessonsRoot, dirName);
        const openingPath = path.join(dir, "0.json");
        if (!fs.existsSync(openingPath)) continue;
        const opening = JSON.parse(fs.readFileSync(openingPath, "utf8")) as {
          sources?: { path?: string }[];
        };
        let exchanges = 0;
        let lastMs = fs.statSync(openingPath).mtimeMs;
        while (fs.existsSync(path.join(dir, exchanges + 1 + ".json"))) {
          exchanges++;
          const mtime = fs.statSync(path.join(dir, exchanges + ".json")).mtimeMs;
          if (mtime > lastMs) lastMs = mtime;
        }
        const activeCount = Math.max(1, exchanges);
        for (const src of opening.sources ?? []) {
          if (!src.path) continue;
          const prev = lessonStats.get(src.path) ?? { count: 0, lastMs: 0 };
          prev.count += activeCount;
          if (lastMs > prev.lastMs) prev.lastMs = lastMs;
          lessonStats.set(src.path, prev);
        }
      }
    }

    const nowMs = Date.now();
    const counts: Record<DecayStatus, number> = {
      unpracticed: 0,
      desirable_difficulty: 0,
      overgrown: 0,
      fresh: 0,
    };

    const evaluated = files.map((rel) => {
      const full = path.join(ctx.root, rel);
      const stat = fs.statSync(full);
      const raw = fs.readFileSync(full, "utf8");
      const firstLine =
        raw
          .split(/\r?\n/)
          .find((l) => l.trim().length > 0 && l.trim() !== "---")
          ?.slice(0, 160) ?? "";
      const stem = path.posix.basename(rel, ".md");
      const heading = raw.match(/^#\s+(.+)$/m)?.[1]?.trim() ?? stem;

      const mEntry = mastery[rel];
      const chatStat = chatCitations.get(rel) ?? { count: 0, lastMs: 0 };
      const lessonStat = lessonStats.get(rel) ?? { count: 0, lastMs: 0 };

      const activeRetrievals = Math.max(
        mEntry?.activeRetrievals ?? 0,
        chatStat.count + lessonStat.count,
      );
      const storageStrength =
        typeof mEntry?.storageStrength === "number"
          ? Math.max(1.0, mEntry.storageStrength)
          : Number(
              (1.0 + 0.55 * lessonStat.count + 0.25 * chatStat.count).toFixed(2),
            );

      const masteryMs = mEntry?.lastRetrievedAt
        ? Date.parse(mEntry.lastRetrievedAt)
        : Number.NaN;
      const lastActiveMs = Math.max(
        Number.isFinite(masteryMs) ? masteryMs : 0,
        chatStat.lastMs,
        lessonStat.lastMs,
      );
      const referenceMs = lastActiveMs > 0 ? lastActiveMs : stat.mtimeMs;
      const daysSinceLastActive = Math.max(0, (nowMs - referenceMs) / 86_400_000);
      const retrievalStrength = Math.exp(
        -daysSinceLastActive / (3.5 * storageStrength),
      );

      let status: DecayStatus;
      if (activeRetrievals === 0) status = "unpracticed";
      else if (retrievalStrength > 0.7) status = "fresh";
      else if (retrievalStrength >= 0.25) status = "desirable_difficulty";
      else status = "overgrown";

      counts[status]++;

      const noteTerms = terms(rel + " " + heading);
      const relatedMistakes = mistakes
        .filter((m) => {
          const text = (m.scope ?? "") + " " + (m.rule ?? "");
          if (text.toLowerCase().includes(stem.toLowerCase())) return true;
          return [...terms(text)].filter((t) => t.length > 1 && noteTerms.has(t)).length >= 2;
        })
        .map((m) => m.rule!)
        .slice(0, 3);

      const mistakeBonus = relatedMistakes.length * 25;
      let priorityScore: number;
      if (status === "desirable_difficulty") {
        priorityScore = 100 + (0.7 - retrievalStrength) * 40 + mistakeBonus;
      } else if (status === "overgrown") {
        priorityScore = 85 + (0.25 - retrievalStrength) * 30 + mistakeBonus;
      } else if (status === "unpracticed") {
        priorityScore = 70 + Math.min(30, daysSinceLastActive * 2) + mistakeBonus;
      } else {
        priorityScore = 10 + mistakeBonus;
      }

      return {
        path: rel,
        title: heading,
        status,
        storageStrength: Number(storageStrength.toFixed(2)),
        retrievalStrength: Number(retrievalStrength.toFixed(3)),
        daysSinceLastActive: Number(daysSinceLastActive.toFixed(1)),
        activeRetrievals,
        relatedMistakes,
        priorityScore: Number(priorityScore.toFixed(2)),
        excerpt: firstLine,
      };
    });

    const filtered = evaluated.filter((item) => {
      if (filter === "all") return true;
      if (filter === "priority") {
        return item.status !== "fresh" || item.relatedMistakes.length > 0;
      }
      return item.status === filter;
    });

    filtered.sort(
      (a, b) =>
        b.priorityScore - a.priorityScore || a.path.localeCompare(b.path, "en"),
    );

    const selected = filtered.slice(0, limit);
    for (const item of selected) {
      ctx.registerCandidate({ path: item.path, excerpt: item.excerpt });
    }

    return {
      filter,
      summary: counts,
      notes: selected.map(({ excerpt: _e, ...rest }) => rest),
    };
  },
});
