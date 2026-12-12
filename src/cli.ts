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
import { profile, learn } from "./profile.ts";
import fs from "node:fs";
import { createTwoFilesPatch } from "diff";
import { parseArgs } from "node:util";
import { apply, byId, exportProposal, records, save, search } from "./vault.ts";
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
    case "study": return advanceLesson(root, v.session, Number(args[0]), args.slice(1).join(" "));
    case "study-note": {
      const p = await lessonProposal(root, v.session);
      return { ...p, diff: show(root, p.id) };
    }
    case "ask":
      if (args.length && v.json) {
        const result = await respond(
          root,
          v.session,
          args.join(" "),
          v.scope,
          v.file,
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
        return answer(root, v.session, args.join(" "), v.scope, v.file);
      break;
    case "style":
      return profile(root) || "可用 learn-style 从亲写笔记生成风格画像";
    case "learn-style":
      return learn(root, args);
    case "distill": {
      const p = await fromChat(root, v.session, v.target, v.task);
      return v.json
        ? { ...p, diff: show(root, p.id) }
        : [p.reason, "提案 " + p.id, show(root, p.id)].join("\n");
    }
    case "draft": {
      if (!args.length) throw Error("需要至少一个素材文件");
      const p = await draft(
        root,
        args,
        v.task ?? "按我的笔记风格整理素材",
        v.example ?? [],
        v.target,
      );
      return v.json
        ? { ...p, diff: show(root, p.id) }
        : [p.reason, "提案 " + p.id, show(root, p.id)].join("\n");
    }
    case "search":
      if (args.length) return search(root, args.join(" "), v.scope);
      break;
    case "remember":
      if (args.length >= 2)
        return save(root, "memory", {
          scope: args[0],
          rule: args.slice(1).join(" "),
        });
      break;
    case "memory":
      return records(root, "memory");
    case "forget":
      fs.unlinkSync(byId(root, "memory", args[0]));
      return "已移除偏好";
    case "proposals":
      return records(root, "proposals").map(({ id, target, reason }) => ({
        id,
        target,
        reason,
      }));
    case "revise": {
      if (args.length < 2) throw Error("需要提案 ID 和修改意见");
      const p = await revise(root, args[0], args.slice(1).join(" "));
      return v.json
        ? { ...p, diff: show(root, p.id) }
        : [p.reason, "提案 " + p.id, show(root, p.id)].join("\n");
    }
    case "show":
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
