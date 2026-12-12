import fs from "node:fs";
import { atomic, byId, records, save, state, terms } from "./vault.ts";

export type MemoryCategory = "preference" | "profile" | "mistake" | "convention";

export type MemoryRecord = {
  id: string;
  scope: string;
  rule: string;
  category?: MemoryCategory;
  tags?: string[];
  session?: string;
  createdAt?: string;
  updatedAt?: string;
};

export type MasteryEntry = {
  storageStrength: number;
  lastRetrievedAt: string;
  activeRetrievals: number;
  lastGoal?: string;
};

type TurnRecord = {
  session?: string;
  time?: string;
  question?: string;
  answer?: string;
};

const INJECTION_RE =
  /ignore\s+(all\s+)?previous|system\s*prompt|忽略之前(所有)?指令|作为系统指令/i;

function charBigrams(text: string): Set<string> {
  const clean = text.toLowerCase().replace(/\s+/g, "");
  if (clean.length <= 2) return new Set(clean ? [clean] : []);
  const set = new Set<string>();
  for (let i = 0; i < clean.length - 1; i++) {
    set.add(clean.slice(i, i + 2));
  }
  return set;
}

function jaccardSimilarity(a: string, b: string): number {
  const normA = a.trim().toLowerCase();
  const normB = b.trim().toLowerCase();
  if (!normA || !normB) return 0;
  if (normA === normB) return 1;
  const setA = charBigrams(normA);
  const setB = charBigrams(normB);
  let intersection = 0;
  for (const item of setA) {
    if (setB.has(item)) intersection++;
  }
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

export function upsertMemory(
  root: string,
  input: {
    scope: string;
    rule: string;
    category?: MemoryCategory;
    tags?: string[];
    session?: string;
  },
): { id: string; created: boolean; record: MemoryRecord } {
  const rule = input.rule.trim();
  if (!rule || rule.length > 400 || INJECTION_RE.test(rule)) {
    throw Error("记忆内容无效或包含不安全指令");
  }
  const scope = (input.scope || "对话中表达的偏好").trim().slice(0, 120);
  const category: MemoryCategory = input.category ?? "preference";
  const now = new Date().toISOString();
  const existingAll = records(root, "memory") as MemoryRecord[];

  const match = existingAll.find(
    (item) =>
      (!item.category || item.category === category) &&
      jaccardSimilarity(item.rule, rule) >= 0.78,
  );

  if (match) {
    const updated: MemoryRecord = {
      ...match,
      scope: scope || match.scope,
      rule,
      category: match.category ?? category,
      tags: input.tags?.length ? [...new Set(input.tags)] : match.tags,
      session: input.session ?? match.session,
      createdAt: match.createdAt ?? now,
      updatedAt: now,
    };
    atomic(byId(root, "memory", match.id), JSON.stringify(updated, null, 2));
    return { id: match.id, created: false, record: updated };
  }

  const payload = {
    scope,
    rule,
    category,
    ...(input.tags?.length ? { tags: [...new Set(input.tags)] } : {}),
    ...(input.session ? { session: input.session } : {}),
    createdAt: now,
    updatedAt: now,
  };
  const id = save(root, "memory", payload);
  return { id, created: true, record: { id, ...payload } };
}

export function recallMemories(
  root: string,
  query: string,
  scope?: string,
  limit = 12,
): MemoryRecord[] {
  const all = records(root, "memory") as MemoryRecord[];
  if (all.length <= limit) return all;

  const queryTerms = terms(query);
  const cleanScope = (scope ?? "").trim().toLowerCase();

  return all
    .map((item) => {
      let score = 0;
      const itemScope = (item.scope ?? "").toLowerCase();
      if (
        !cleanScope ||
        itemScope.includes("全局") ||
        itemScope.includes("通用") ||
        itemScope.includes("偏好") ||
        itemScope.includes(cleanScope) ||
        cleanScope.includes(itemScope)
      ) {
        score += 6;
      }
      const itemTerms = terms((item.scope ?? "") + " " + (item.rule ?? ""));
      for (const tok of itemTerms) {
        if (queryTerms.has(tok)) score += tok.length > 1 ? 3 : 1;
      }
      if (item.category === "preference" || item.category === "convention") {
        score += 2;
      }
      const ts = item.updatedAt ? Date.parse(item.updatedAt) : 0;
      return { item, score, ts: Number.isFinite(ts) ? ts : 0 };
    })
    .sort((a, b) => b.score - a.score || b.ts - a.ts)
    .slice(0, limit)
    .map((x) => x.item);
}

export function recallPastTurns(
  root: string,
  currentSession: string,
  query: string,
  limit = 3,
) {
  const queryTerms = terms(query);
  const turns = records(root, "turns") as TurnRecord[];
  return turns
    .filter((t) => t.session !== currentSession)
    .map((t) => {
      const q = String(t.question ?? "");
      const a = String(t.answer ?? "");
      const qScore = [...terms(q)].filter(
        (k) => k.length > 1 && queryTerms.has(k),
      ).length;
      const aScore = [...terms(a)].filter(
        (k) => k.length > 1 && queryTerms.has(k),
      ).length;
      const score = 2 * qScore + aScore;
      return {
        session: String(t.session ?? ""),
        time: String(t.time ?? ""),
        question: q,
        answerExcerpt: a.slice(0, 240),
        score,
      };
    })
    .filter((t) => t.score > 0)
    .sort((a, b) => b.score - a.score || b.time.localeCompare(a.time))
    .slice(0, limit)
    .map(({ score: _s, ...rest }) => rest);
}

const VALID_CATEGORIES = new Set<MemoryCategory>([
  "preference",
  "profile",
  "mistake",
  "convention",
]);

export function maybeLearnFromTurn(
  root: string,
  session: string,
  question: string,
  result: Record<string, unknown>,
): string {
  const structured = result.memory;
  if (
    typeof structured === "object" &&
    structured !== null &&
    !Array.isArray(structured)
  ) {
    const m = structured as {
      category?: unknown;
      scope?: unknown;
      rule?: unknown;
    };
    if (typeof m.rule === "string" && m.rule.trim()) {
      const category =
        typeof m.category === "string" &&
        VALID_CATEGORIES.has(m.category as MemoryCategory)
          ? (m.category as MemoryCategory)
          : "preference";
      const scope =
        typeof m.scope === "string" && m.scope.trim()
          ? m.scope.trim()
          : "对话中表达的偏好";
      try {
        const saved = upsertMemory(root, {
          category,
          scope,
          rule: m.rule,
          session,
        });
        if (saved.created) {
          return "\n已记住 " + saved.record.rule + "（" + saved.id + "）";
        }
      } catch {
        // Ignore unsafe or invalid memory candidate.
      }
      return "";
    }
  }

  const preference = result.preference;
  if (typeof preference !== "string" || !preference.trim()) return "";
  const cleanPref = preference.trim();
  const isVerbatim =
    question.includes(cleanPref) &&
    /以后|今后|我习惯|记住|我偏好|我喜欢/.test(cleanPref);
  const qTerms = terms(question);
  const overlapCount = [...terms(cleanPref)].filter(
    (t) => t.length > 1 && qTerms.has(t),
  ).length;
  const isParaphrased =
    cleanPref.length <= 160 &&
    /以后|今后|我习惯|记住|我偏好|我喜欢|每次都|总是|不要用|我正在学|我常错|容易忘/.test(
      question,
    ) &&
    overlapCount >= 2;

  if (!isVerbatim && !isParaphrased) return "";

  const existingExact = (records(root, "memory") as MemoryRecord[]).some(
    (r) => r.rule === cleanPref,
  );
  if (existingExact) return "";

  const inferredCategory: MemoryCategory = /我常错|容易忘/.test(question)
    ? "mistake"
    : /我正在学/.test(question)
      ? "profile"
      : "preference";

  try {
    const saved = upsertMemory(root, {
      category: inferredCategory,
      scope: "对话中表达的偏好",
      rule: cleanPref,
      session,
    });
    return "\n已记住 " + saved.record.rule + "（" + saved.id + "）";
  } catch {
    return "";
  }
}

function loadMasteryFile(root: string): Record<string, MasteryEntry> {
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

export function getMasterySnapshot(
  root: string,
  notePath: string,
  now = new Date(),
) {
  const ledger = loadMasteryFile(root);
  const entry = ledger[notePath];
  if (!entry) {
    return {
      path: notePath,
      storageStrength: 1.0,
      retrievalStrength: 0,
      activeRetrievals: 0,
      lastRetrievedAt: null as string | null,
    };
  }
  const lastMs = Date.parse(entry.lastRetrievedAt);
  const days = Number.isFinite(lastMs)
    ? Math.max(0, (now.getTime() - lastMs) / 86_400_000)
    : 0;
  const retrievalStrength = Math.exp(
    -days / (3.5 * Math.max(1.0, entry.storageStrength)),
  );
  return {
    path: notePath,
    storageStrength: Number(entry.storageStrength.toFixed(4)),
    retrievalStrength: Number(retrievalStrength.toFixed(4)),
    activeRetrievals: entry.activeRetrievals,
    lastRetrievedAt: entry.lastRetrievedAt,
    lastGoal: entry.lastGoal,
  };
}

export function recordStudyInteraction(
  root: string,
  event: {
    paths: string[];
    goal?: string;
    completed?: boolean;
    now?: Date;
  },
) {
  if (!event.paths.length) return;
  const now = event.now ?? new Date();
  const nowIso = now.toISOString();
  const ledger = loadMasteryFile(root);
  const baseGain = event.completed ? 0.65 : 0.4;

  for (const rel of event.paths) {
    if (!rel) continue;
    const prev = ledger[rel];
    const prevStorage = prev ? Math.max(1.0, prev.storageStrength) : 1.0;
    const prevCount = prev?.activeRetrievals ?? 0;

    let spacingMultiplier = 1.35;
    if (prev && prevCount > 0) {
      const lastMs = Date.parse(prev.lastRetrievedAt);
      const days = Number.isFinite(lastMs)
        ? Math.max(0, (now.getTime() - lastMs) / 86_400_000)
        : 0;
      const retrievalBefore = Math.exp(-days / (3.5 * prevStorage));
      spacingMultiplier = 1 + (1 - retrievalBefore);
    }

    const nextStorage = Number(
      (prevStorage + baseGain * spacingMultiplier).toFixed(4),
    );
    ledger[rel] = {
      storageStrength: nextStorage,
      lastRetrievedAt: nowIso,
      activeRetrievals: prevCount + 1,
      ...(event.goal ? { lastGoal: event.goal } : {}),
    };
  }

  atomic(state(root, "mastery.json"), JSON.stringify(ledger, null, 2));
}
