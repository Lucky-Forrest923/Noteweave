#!/usr/bin/env node
import {
  answer,
  chat,
  fromChat,
  history,
  respond,
  revise,
  sessions,
} from "./chat.ts";
import { advanceLesson, lesson, lessonSessions, lessonProposal } from "./lesson.ts";
import { profile, learn, saveProfile } from "./profile.ts";
import { reportStage, setFallbackStage } from "./model.ts";
import fs from "node:fs";
import { createTwoFilesPatch } from "diff";
import { parseArgs } from "node:util";
import {
  apply,
  byId,
  exportProposal,
  listVault,
  readNote,
  records,
  save,
  search,
} from "./vault.ts";
import { draft } from "./agent.ts";

const usage = `note-agent --vault DIR COMMAND
  draft FILE [FILE ...] [--task TEXT] [--example REL.md ...] [--target REL.md]
  chat | ask QUESTION | sessions | distill [--target REL.md]
  --session NAME  --scope SUBDIRECTORY  ask 可加 --file FILE
  learn-style EXAMPLE.md ... | style
  search QUERY
  show ID | revise ID FEEDBACK | apply ID | export ID ABSOLUTE_PATH | proposals
  remember SCOPE RULE | memory | forget ID
环境：OPENAI_API_KEY，或 NOTE_API_BASE / NOTE_API_KEY / NOTE_MODEL`;
function show(root: string, id: string) {
  const p = JSON.parse(fs.readFileSync(byId(root, "proposals", id), "utf8"));
  return createTwoFilesPatch(
    p.before === null ? "/dev/null" : p.target,
    p.target,
    p.before ?? "",
    p.after,
  );
}
function resolvePageSpecs(
  files: string[] | undefined,
  rawPages: string[] | undefined,
): Record<string, string> | undefined {
  if (!files?.length || !rawPages?.length) return undefined;
  const specs: Record<string, string> = {};
  for (const entry of rawPages) {
    const match = entry.match(/^(\d+)=(.+)$/);
    if (match) {
      const target = files[Number(match[1])];
      if (target && match[2].trim()) specs[target] = match[2].trim();
    } else if (entry.trim()) {
      const paged = files.filter((f) => /\.(pdf|pptx|ppt)$/i.test(f));
      for (const target of paged.length ? paged : [files[0]]) {
        specs[target] = entry.trim();
      }
    }
  }
  return Object.keys(specs).length ? specs : undefined;
}
async function main() {
  const {
    positionals: [cmd, ...args],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      file: { type: "string", multiple: true },
      session: { type: "string", default: "日常" },
      scope: { type: "string" },
      vault: { type: "string" },
      task: { type: "string" },
      example: { type: "string", multiple: true },
      target: { type: "string" },
      pages: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
  });
  if (v.help || !cmd) return usage;
  if (!v.vault) throw Error("需要 --vault DIR");
  const root = fs.realpathSync(v.vault);
  if (!fs.statSync(root).isDirectory()) throw Error("笔记库必须为目录");
  switch (cmd) {
    case "chat":
      await chat(root, v.session, v.scope, show);
      return "";
    case "history":
      return history(root, v.session);
    case "sessions":
      return [...new Set([...sessions(root), ...lessonSessions(root)])];
    case "lesson": return lesson(root, v.session);
    case "study":
      reportStage("准备学习指导");
      return advanceLesson(root, v.session, Number(args[0]), args.slice(1).join(" "));
    case "study-note": {
      reportStage("整理学习小结");
      const p = await lessonProposal(root, v.session);
      return { ...p, diff: show(root, p.id) };
    }
    case "ask": {
      reportStage("检索相关笔记");
      const pageSpecs = resolvePageSpecs(v.file, v.pages);
      if (args.length && v.json) {
        const result = await respond(
          root,
          v.session,
          args.join(" "),
          v.scope,
          v.file,
          pageSpecs,
        );
        return "proposal" in result
          ? {
              proposal: {
                ...result.proposal,
                diff: show(root, result.proposal.id),
              },
            }
          : result;
      }
      if (args.length)
        return answer(root, v.session, args.join(" "), v.scope, v.file, pageSpecs);
      break;
    }
    case "tree":
      return listVault(root);
    case "style":
      return v.json
        ? { style: profile(root) }
        : profile(root) || "可用 learn-style 从亲写笔记生成风格画像";
    case "learn-style": {
      reportStage("读取范例笔记");
      const s = await learn(root, args);
      return v.json ? { style: s } : s;
    }
    case "save-style": {
      const s = saveProfile(root, args.join(" "));
      return v.json ? { style: s } : s;
    }
    case "distill": {
      reportStage("整理对话记录");
      const p = await fromChat(root, v.session, v.target, v.task);
      return v.json
        ? { ...p, diff: show(root, p.id) }
        : [p.reason, "提案 " + p.id, show(root, p.id)].join("\n");
    }
    case "draft": {
      if (!args.length) throw Error("需要至少一个素材文件");
      reportStage("准备整理素材");
      const p = await draft(
        root,
        args,
        v.task ?? "按我的笔记风格整理素材",
        v.example ?? [],
        v.target,
        undefined,
        resolvePageSpecs(args, v.pages),
      );
      return v.json
        ? { ...p, diff: show(root, p.id) }
        : [p.reason, "提案 " + p.id, show(root, p.id)].join("\n");
    }
    case "search":
      if (args.length) {
        reportStage("检索笔记");
        return search(root, args.join(" "), v.scope);
      }
      break;
    case "remember":
      if (args.length >= 2) {
        const id = save(root, "memory", {
          scope: args[0],
          rule: args.slice(1).join(" "),
        });
        return v.json ? { id } : id;
      }
      break;
    case "memory":
      return records(root, "memory")
        .map((item) => {
          const parsed =
            typeof item.updatedAt === "string"
              ? Date.parse(item.updatedAt)
              : NaN;
          const ts = Number.isFinite(parsed)
            ? parsed
            : fs.statSync(byId(root, "memory", item.id)).mtimeMs;
          return { item, ts };
        })
        .sort((a, b) => b.ts - a.ts)
        .map((x) => x.item);
    case "forget":
      fs.unlinkSync(byId(root, "memory", args[0]));
      return v.json ? { removed: args[0] } : "已移除偏好";
    case "proposals":
      return records(root, "proposals")
        .map((p) => {
          const updatedAt = fs.statSync(byId(root, "proposals", p.id)).mtimeMs;
          const exportOnly = Boolean(p.exportOnly);
          let status: "export" | "applied" | "ready" | "stale" = "export";
          if (!exportOnly) {
            try {
              const cur = readNote(root, p.target);
              if (cur === p.after) status = "applied";
              else if (cur === p.before) status = "ready";
              else status = "stale";
            } catch {
              status = "stale";
            }
          }
          return {
            id: p.id,
            target: p.target,
            reason: p.reason,
            exportOnly,
            destination: p.destination,
            status,
            updatedAt,
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
    case "revise": {
      if (args.length < 2) throw Error("需要提案 ID 和修改意见");
      setFallbackStage("修订待审提案");
      reportStage("修订待审提案");
      const p = await revise(root, args[0], args.slice(1).join(" "));
      return v.json
        ? { ...p, diff: show(root, p.id) }
        : [p.reason, "提案 " + p.id, show(root, p.id)].join("\n");
    }
    case "show":
      if (v.json) {
        const p = JSON.parse(
          fs.readFileSync(byId(root, "proposals", args[0]), "utf8"),
        );
        return {
          id: p.id ?? args[0],
          target: p.target,
          reason: p.reason,
          exportOnly: p.exportOnly,
          destination: p.destination,
          diff: show(root, args[0]),
        };
      }
      return show(root, args[0]);
    case "apply":
      return apply(root, args[0]);
    case "export":
      if (args.length !== 2) throw Error("需要提案 ID 和保存位置");
      return exportProposal(root, args[0], args[1]);
  }
  throw Error(usage);
}
main()
  .then((x) =>
    console.log(typeof x === "string" ? x : JSON.stringify(x, null, 2)),
  )
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
