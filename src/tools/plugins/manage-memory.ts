import fs from "node:fs";
import { atomic, byId, records, save, terms } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type MemoryCategory = "preference" | "profile" | "mistake" | "convention";

type MemoryRecord = {
  id: string;
  category?: MemoryCategory;
  scope?: string;
  rule: string;
  session?: string;
  updatedAt?: string;
};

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

export const tool = defineTool({
  name: "manage_memory",
  summary: "查询、新增、更新或删除长期学习记忆（写作偏好、背景、易错点、目录约定）",
  scopes: ["chat", "agent"],
  dedupe: false,
  example: {
    operation: "remember",
    category: "mistake",
    scope: "图论",
    rule: "写 Dijkstra 时容易漏掉非负边权前提",
  },
  parameters: {
    operation: {
      type: "string",
      description: "操作类型：list | remember | update | forget",
      required: true,
      enum: ["list", "remember", "update", "forget"],
    },
    category: {
      type: "string",
      description: "记忆类别：preference | profile | mistake | convention",
      required: false,
      enum: ["preference", "profile", "mistake", "convention"],
    },
    scope: {
      type: "string",
      description: "适用专题或范围，如 算法笔记、全局",
      required: false,
      maxLength: 120,
    },
    rule: {
      type: "string",
      description: "记忆正文内容（remember / update 时必填）",
      required: false,
      maxLength: 400,
    },
    id: {
      type: "string",
      description: "记忆记录 UUID（update / forget 时必填）",
      required: false,
      maxLength: 60,
    },
    query: {
      type: "string",
      description: "可选，list 操作时的检索词",
      required: false,
      maxLength: 200,
    },
  },
  execute(args, ctx) {
    const operation = String(args.operation);
    const category = args.category as MemoryCategory | undefined;
    const scope = typeof args.scope === "string" ? args.scope : undefined;
    const rule = typeof args.rule === "string" ? args.rule : undefined;
    const id = typeof args.id === "string" ? args.id : undefined;
    const query = typeof args.query === "string" ? args.query : undefined;

    if (operation === "list") {
      const all = records(ctx.root, "memory") as MemoryRecord[];
      const needles = query ? terms(query) : new Set<string>();
      const filtered = all.filter((item) => {
        if (category && (item.category ?? "preference") !== category) return false;
        if (
          scope &&
          !(item.scope ?? "").toLowerCase().includes(scope.toLowerCase())
        ) {
          return false;
        }
        if (query) {
          const hay = (item.scope ?? "") + " " + (item.rule ?? "");
          if (hay.toLowerCase().includes(query.toLowerCase())) return true;
          return [...terms(hay)].some((t) => needles.has(t));
        }
        return true;
      });
      return { total: filtered.length, items: filtered };
    }

    if (operation === "remember") {
      if (!rule) return { error: "remember 操作需要提供 rule 内容" };
      const all = records(ctx.root, "memory") as MemoryRecord[];
      const now = new Date().toISOString();
      const duplicate = all.find((item) => jaccardSimilarity(item.rule, rule) >= 0.8);
      if (duplicate) {
        const updated: MemoryRecord = {
          ...duplicate,
          category: category ?? duplicate.category ?? "preference",
          scope: scope ?? duplicate.scope ?? "对话中表达的偏好",
          rule,
          session: ctx.session ?? duplicate.session,
          updatedAt: now,
        };
        atomic(
          byId(ctx.root, "memory", duplicate.id),
          JSON.stringify(updated, null, 2),
        );
        return { status: "updated_duplicate", item: updated };
      }
      const payload = {
        category: category ?? "preference",
        scope: scope ?? "对话中表达的偏好",
        rule,
        ...(ctx.session ? { session: ctx.session } : {}),
        updatedAt: now,
      };
      const newId = save(ctx.root, "memory", payload);
      return { status: "created", item: { id: newId, ...payload } };
    }

    if (operation === "update") {
      if (!id || !rule) return { error: "update 操作需要提供 id 和 rule" };
      let file: string;
      try {
        file = byId(ctx.root, "memory", id);
      } catch {
        return { error: "无效的记忆 ID：" + id };
      }
      if (!fs.existsSync(file)) return { error: "未找到对应记忆 ID：" + id };
      const current = JSON.parse(fs.readFileSync(file, "utf8")) as MemoryRecord;
      const updated: MemoryRecord = {
        ...current,
        category: category ?? current.category ?? "preference",
        scope: scope ?? current.scope ?? "对话中表达的偏好",
        rule,
        updatedAt: new Date().toISOString(),
      };
      atomic(file, JSON.stringify(updated, null, 2));
      return { status: "updated", item: updated };
    }

    if (operation === "forget") {
      if (!id) return { error: "forget 操作需要提供 id" };
      let file: string;
      try {
        file = byId(ctx.root, "memory", id);
      } catch {
        return { error: "无效的记忆 ID：" + id };
      }
      if (!fs.existsSync(file)) return { error: "未找到对应记忆 ID：" + id };
      fs.unlinkSync(file);
      return { status: "deleted", id };
    }

    return { error: "不支持的记忆操作：" + operation };
  },
});
