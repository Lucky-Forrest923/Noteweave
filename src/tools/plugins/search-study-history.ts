import fs from "node:fs";
import path from "node:path";
import { readNote, records, state, terms } from "../../vault.ts";
import { defineTool } from "../registry.ts";

type TurnRecord = {
  session?: string;
  time?: string;
  question?: string;
  answer?: string;
  citations?: { path: string; quote: string }[];
  sources?: string[];
};

type LessonStep = { explanation?: string; question?: string };
type LessonOpening = {
  session?: string;
  goal?: string;
  sources?: { path: string; text?: string }[];
  step?: LessonStep;
};
type LessonExchange = { answer?: string; step?: LessonStep };

type HistoryMatch = {
  kind: "chat" | "lesson";
  session: string;
  time: string;
  score: number;
  summary: string;
  detail: string;
  completed?: boolean;
  referencedNotes: string[];
};

function isInScope(rel: string, scope?: string) {
  if (!scope) return true;
  const clean = scope.replace(/^\/+|\/+$/g, "");
  return !clean || rel === clean || rel.startsWith(clean + "/");
}

function registerSafeNotes(
  root: string,
  paths: string[],
  scope: string | undefined,
  register: (hit: { path: string; excerpt: string }) => void,
) {
  const valid: string[] = [];
  for (const rel of paths) {
    if (!rel || !rel.endsWith(".md") || !isInScope(rel, scope)) continue;
    try {
      const body = readNote(root, rel);
      if (body !== null) {
        valid.push(rel);
        const firstLine =
          body
            .split(/\r?\n/)
            .find((l) => l.trim().length > 0)
            ?.slice(0, 160) ?? "";
        register({ path: rel, excerpt: firstLine });
      }
    } catch {
      // Skip invalid or external paths.
    }
  }
  return [...new Set(valid)];
}

export const tool = defineTool({
  name: "search_study_history",
  summary: "检索历史对话问答结论与逐轮学习（Lesson）的作答和卡点",
  scopes: ["chat"],
  example: { query: "Dijkstra", kind: "all" },
  parameters: {
    query: {
      type: "string",
      description: "可选，检索词；留空则按最近记录列出",
      required: false,
      maxLength: 300,
    },
    kind: {
      type: "string",
      description: "记录类型：all | chat | lesson，默认 all",
      required: false,
      enum: ["all", "chat", "lesson"],
    },
    limit: {
      type: "number",
      description: "最多返回条数（1–20），默认 8",
      required: false,
      min: 1,
      max: 20,
    },
  },
  execute(args, ctx) {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const kind = typeof args.kind === "string" ? args.kind : "all";
    const limit = typeof args.limit === "number" ? Math.floor(args.limit) : 8;
    const needles = terms(query);

    const scoreText = (text: string) => {
      if (!needles.size) return 1;
      let score = 0;
      for (const token of terms(text)) {
        if (needles.has(token)) score += token.length > 1 ? 3 : 1;
      }
      if (query && text.toLowerCase().includes(query.toLowerCase())) score += 5;
      return score;
    };

    const matches: HistoryMatch[] = [];

    if (kind === "all" || kind === "chat") {
      const turns = records(ctx.root, "turns") as TurnRecord[];
      for (const turn of turns) {
        const q = String(turn.question ?? "");
        const a = String(turn.answer ?? "");
        const combined = q + "\n" + a;
        const score = scoreText(combined);
        if (needles.size && score === 0) continue;

        const refs = registerSafeNotes(
          ctx.root,
          (turn.citations ?? []).map((c) => c.path),
          ctx.scope,
          ctx.registerCandidate,
        );
        matches.push({
          kind: "chat",
          session: String(turn.session ?? "日常"),
          time: String(turn.time ?? ""),
          score,
          summary: q.slice(0, 140),
          detail: a.slice(0, 320),
          referencedNotes: refs,
        });
      }
    }

    if (kind === "all" || kind === "lesson") {
      const lessonsRoot = state(ctx.root, "lessons");
      if (fs.existsSync(lessonsRoot) && fs.statSync(lessonsRoot).isDirectory()) {
        for (const dirName of fs.readdirSync(lessonsRoot)) {
          if (!/^[a-f0-9]{64}$/.test(dirName)) continue;
          const dir = path.join(lessonsRoot, dirName);
          const openingFile = path.join(dir, "0.json");
          if (!fs.existsSync(openingFile)) continue;

          const opening = JSON.parse(
            fs.readFileSync(openingFile, "utf8"),
          ) as LessonOpening;
          const exchanges: LessonExchange[] = [];
          let idx = 1;
          while (fs.existsSync(path.join(dir, idx + ".json"))) {
            const ex = JSON.parse(
              fs.readFileSync(path.join(dir, idx + ".json"), "utf8"),
            ) as LessonExchange;
            exchanges.push(ex);
            idx++;
          }

          const lastFile = path.join(
            dir,
            (exchanges.length > 0 ? exchanges.length : 0) + ".json",
          );
          const mtime = fs.statSync(lastFile).mtime.toISOString();
          const lastStep = exchanges.at(-1)?.step ?? opening.step;
          const completed = lastStep?.question === "";

          const textBlob = [
            opening.session ?? "",
            opening.goal ?? "",
            opening.step?.explanation ?? "",
            opening.step?.question ?? "",
            ...exchanges.flatMap((e) => [
              e.answer ?? "",
              e.step?.explanation ?? "",
              e.step?.question ?? "",
            ]),
          ].join("\n");

          const score = scoreText(textBlob);
          if (needles.size && score === 0) continue;

          const refs = registerSafeNotes(
            ctx.root,
            (opening.sources ?? []).map((s) => s.path),
            ctx.scope,
            ctx.registerCandidate,
          );
          const lastStudentAnswer = exchanges.at(-1)?.answer ?? "";
          const pendingPrompt = lastStep?.question
            ? `待回答：${lastStep.question}`
            : "已结课";
          matches.push({
            kind: "lesson",
            session: String(opening.session ?? "学习"),
            time: mtime,
            score,
            summary: String(opening.goal ?? "").slice(0, 140),
            detail: [
              lastStudentAnswer
                ? `最近作答：${lastStudentAnswer.slice(0, 160)}`
                : "",
              lastStep?.explanation
                ? `反馈：${lastStep.explanation.slice(0, 160)}`
                : "",
              pendingPrompt.slice(0, 140),
            ]
              .filter(Boolean)
              .join(" | "),
            completed,
            referencedNotes: refs,
          });
        }
      }
    }

    matches.sort(
      (a, b) => b.score - a.score || b.time.localeCompare(a.time),
    );

    return {
      query,
      totalMatched: matches.length,
      matches: matches.slice(0, limit),
    };
  },
});
