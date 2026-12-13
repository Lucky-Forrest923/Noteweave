import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  applyProposalLocal,
  cleanTempFiles,
  deleteSessionLocal,
  exportProposalLocal,
  forgetLocal,
  hashText,
  historyLocal,
  lessonLocal,
  memoryLocal,
  proposalsLocal,
  readVaultNoteLocal,
  rememberLocal,
  renameSessionLocal,
  resolveVaultRoot,
  saveStyleLocal,
  sessionsLocal,
  sessionsMetaLocal,
  showProposalLocal,
  stageClipboardPng,
  styleLocal,
  treeLocal,
} from "../desktop/vault-local.ts";
import { save } from "../src/vault.ts";

const repoDir = fileURLToPath(new URL("..", import.meta.url));
const cliPath = path.join(repoDir, "src", "cli.ts");

function runCliRaw(
  root: string,
  args: string[],
  envExtra: Record<string, string | undefined> = {},
) {
  return new Promise<{
    code: number | null;
    stdout: string;
    stderr: string;
  }>((resolve) => {
    const child = spawn(process.execPath, [cliPath, "--vault", root, ...args], {
      env: { ...process.env, ...envExtra },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("vault-local 0 子进程异步接口覆盖 tree、style、memory、proposals、apply 与 export", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nw-local-ops-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const vault = path.join(tmp, "vault");
  const exportDir = path.join(tmp, "exports");
  fs.mkdirSync(path.join(vault, "图论"), { recursive: true });
  fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
  fs.mkdirSync(path.join(vault, "note-sources/abc"), { recursive: true });
  fs.mkdirSync(exportDir, { recursive: true });

  fs.writeFileSync(path.join(vault, "图论/最短路.md"), "# 最短路\n\nDijkstra\n");
  fs.writeFileSync(path.join(vault, "概览.md"), "# 概览\n");
  fs.writeFileSync(path.join(vault, ".obsidian/hidden.md"), "ignore");
  fs.writeFileSync(path.join(vault, "note-sources/abc/raw.md"), "ignore");

  const root = await resolveVaultRoot(vault);
  const tree = await treeLocal(root);
  assert.deepEqual(tree.dirs, ["图论"]);
  assert.deepEqual(tree.notes, ["概览.md", "图论/最短路.md"]);

  assert.deepEqual(await styleLocal(root), { style: "" });
  const savedStyle = await saveStyleLocal(root, "## 风格\n简洁直接");
  assert.equal(savedStyle.style, "## 风格\n简洁直接\n");
  assert.deepEqual(await styleLocal(root), { style: "## 风格\n简洁直接\n" });
  assert.deepEqual(await saveStyleLocal(root, "   "), { style: "" });

  const mem1 = await rememberLocal(root, "图论", "先写状态转移方程");
  const mem2 = await rememberLocal(root, "", "默认用中文推导");
  const list = await memoryLocal(root);
  assert.equal(list.length, 2);
  assert.ok(list.some((m) => m.id === mem1.id && m.scope === "图论"));
  assert.ok(list.some((m) => m.id === mem2.id && m.scope === "全局"));
  await forgetLocal(root, mem1.id);
  assert.equal((await memoryLocal(root)).length, 1);

  const pid = save(root, "proposals", {
    target: "图论/最短路.md",
    before: "# 最短路\n\nDijkstra\n",
    after: "# 最短路\n\nDijkstra\n\nBellman-Ford\n",
    reason: "补充负权边算法",
  });
  const props = await proposalsLocal(root);
  assert.equal(props.length, 1);
  assert.equal(props[0].status, "ready");

  const detail = await showProposalLocal(root, pid);
  assert.match(detail.diff, /\+Bellman-Ford/);

  const applyMsg = await applyProposalLocal(root, pid);
  assert.equal(applyMsg, "已写入 图论/最短路.md");
  const afterProps = await proposalsLocal(root);
  assert.equal(afterProps[0].status, "applied");

  const exportDest = path.join(exportDir, "最短路导出.md");
  const exportMsg = await exportProposalLocal(root, pid, exportDest);
  assert.equal(exportMsg, "已导出 " + exportDest);
  assert.match(fs.readFileSync(exportDest, "utf8"), /Bellman-Ford/);
});

test("会话全生命周期：sessions-meta 区分学习微标，rename 与 delete 同步清理状态且不触碰笔记正文", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nw-session-life-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const vault = path.join(tmp, "vault");
  fs.mkdirSync(vault, { recursive: true });
  const noteFile = path.join(vault, "动态规划.md");
  const originalNote = "# 动态规划\n\n状态定义与转移方程。\n";
  fs.writeFileSync(noteFile, originalNote);

  const root = await resolveVaultRoot(vault);
  const turn1 = {
    session: "图论课",
    time: "2026-12-10T10:00:00.000Z",
    question: "什么是状态压缩？",
    answer: "用二进制位表示集合状态。",
    citations: [{ path: "动态规划.md", quote: "状态定义与转移方程。" }],
  };
  save(root, "turns", turn1);
  save(root, "turns", {
    session: "算法复习",
    time: "2026-12-10T11:00:00.000Z",
    question: "DP 怎么找边界？",
    answer: "从最小规模子问题出发。",
    citations: [],
  });

  // 进行中学习课程（question 非空）
  const activeLessonDir = path.join(
    root,
    ".note-agent/lessons",
    hashText("图论课"),
  );
  fs.mkdirSync(activeLessonDir, { recursive: true });
  fs.writeFileSync(
    path.join(activeLessonDir, "0.json"),
    JSON.stringify({
      session: "图论课",
      goal: "掌握状压",
      sources: [{ path: "动态规划.md" }],
      step: { explanation: "先看集合表示", question: "n=10 有多少状态？" },
    }),
  );

  // 已完成学习课程（最后一轮 question === ""）
  const doneLessonDir = path.join(
    root,
    ".note-agent/lessons",
    hashText("已完成专题"),
  );
  fs.mkdirSync(doneLessonDir, { recursive: true });
  fs.writeFileSync(
    path.join(doneLessonDir, "0.json"),
    JSON.stringify({
      session: "已完成专题",
      goal: "复习背包",
      sources: [{ path: "动态规划.md" }],
      step: { explanation: "开篇", question: "题1" },
    }),
  );
  fs.writeFileSync(
    path.join(doneLessonDir, "1.json"),
    JSON.stringify({
      answer: "答1",
      step: { explanation: "完全掌握", question: "" },
    }),
  );

  // 写入旧会话摘要，验证 rename 后 prefix 自动保持一致
  const oldSummaryPath = path.join(
    root,
    ".note-agent/summaries",
    hashText("图论课") + ".json",
  );
  fs.mkdirSync(path.dirname(oldSummaryPath), { recursive: true });
  const initialTurns = await historyLocal(root, "图论课");
  fs.writeFileSync(
    oldSummaryPath,
    JSON.stringify({
      count: 1,
      prefix: hashText(JSON.stringify(initialTurns.slice(0, 1))),
      summary: "已讨论状压定义",
    }),
  );

  const metasBefore = await sessionsMetaLocal(root);
  const activeMeta = metasBefore.find((m) => m.name === "图论课");
  const doneMeta = metasBefore.find((m) => m.name === "已完成专题");
  const plainMeta = metasBefore.find((m) => m.name === "算法复习");
  assert.equal(activeMeta?.hasLesson, true);
  assert.equal(activeMeta?.lessonCompleted, false);
  assert.equal(doneMeta?.hasLesson, true);
  assert.equal(doneMeta?.lessonCompleted, true);
  assert.equal(plainMeta?.hasLesson, false);

  // 重命名拒绝重名
  await assert.rejects(
    () => renameSessionLocal(root, "图论课", "算法复习"),
    /已存在同名会话/,
  );

  // 正常重命名
  await renameSessionLocal(root, "图论课", "状压专题");
  const namesAfterRename = await sessionsLocal(root);
  assert.ok(!namesAfterRename.includes("图论课"));
  assert.ok(namesAfterRename.includes("状压专题"));
  const renamedTurns = await historyLocal(root, "状压专题");
  assert.equal(renamedTurns.length, 1);
  assert.equal(renamedTurns[0].session, "状压专题");
  const renamedLesson = await lessonLocal(root, "状压专题");
  assert.equal(renamedLesson?.session, "状压专题");
  assert.equal(await lessonLocal(root, "图论课"), null);

  // 摘要迁移且 prefix 与新 turn 列表匹配
  assert.equal(fs.existsSync(oldSummaryPath), false);
  const newSummaryPath = path.join(
    root,
    ".note-agent/summaries",
    hashText("状压专题") + ".json",
  );
  const migratedSummary = JSON.parse(fs.readFileSync(newSummaryPath, "utf8"));
  assert.equal(
    migratedSummary.prefix,
    hashText(JSON.stringify(renamedTurns.slice(0, 1))),
  );

  // 删除会话：清理 turns、summaries、lessons，绝不删其他会话或用户 .md 正文
  await deleteSessionLocal(root, "状压专题");
  assert.deepEqual(await historyLocal(root, "状压专题"), []);
  assert.equal(await lessonLocal(root, "状压专题"), null);
  assert.equal(fs.existsSync(newSummaryPath), false);
  assert.equal((await historyLocal(root, "算法复习")).length, 1);
  assert.equal(fs.readFileSync(noteFile, "utf8"), originalNote);
});

test("readVaultNoteLocal 与 stageClipboardPng 严格拦截非法路径与无效图片数据", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nw-note-read-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const vault = path.join(tmp, "vault");
  const outside = path.join(tmp, "outside.md");
  fs.mkdirSync(path.join(vault, "课程/.hidden"), { recursive: true });
  fs.mkdirSync(path.join(vault, ".note-agent"), { recursive: true });
  fs.mkdirSync(path.join(vault, "note-sources/x"), { recursive: true });
  fs.writeFileSync(path.join(vault, "课程/导论.md"), "# 导论\n\n核心定理。\n");
  fs.writeFileSync(path.join(vault, "课程/readme.txt"), "txt");
  fs.writeFileSync(path.join(vault, ".note-agent/secret.md"), "internal");
  fs.writeFileSync(path.join(vault, "note-sources/x/doc.md"), "raw");
  fs.writeFileSync(outside, "outside");

  try {
    fs.symlinkSync(outside, path.join(vault, "link.md"));
  } catch {
    // Windows hosts without Developer Mode may forbid symlinks.
  }

  const root = await resolveVaultRoot(vault);
  const ok = await readVaultNoteLocal(root, "课程/导论.md");
  assert.equal(ok.path, "课程/导论.md");
  assert.match(ok.body, /核心定理/);

  await assert.rejects(() => readVaultNoteLocal(root, "../outside.md"), /需要库内 Markdown 路径|非法相对路径/);
  await assert.rejects(() => readVaultNoteLocal(root, "sub/../../outside.md"), /需要库内 Markdown 路径|非法相对路径/);
  await assert.rejects(() => readVaultNoteLocal(root, "课程\\导论.md"), /非法相对路径/);
  await assert.rejects(() => readVaultNoteLocal(root, ".note-agent/secret.md"), /需要库内 Markdown 路径/);
  await assert.rejects(() => readVaultNoteLocal(root, "note-sources/x/doc.md"), /需要库内 Markdown 路径/);
  await assert.rejects(() => readVaultNoteLocal(root, "课程/readme.txt"), /需要库内 Markdown 路径/);
  await assert.rejects(() => readVaultNoteLocal(root, "不存在.md"), /找不到笔记/);

  const pasteDir = path.join(tmp, "paste");
  const validPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  const staged = await stageClipboardPng(
    pasteDir,
    validPng,
    new Date(2026, 11, 13, 12, 30, 45),
  );
  assert.match(path.basename(staged), /^截图-20261213-123045-[a-f0-9-]+\.png$/);
  assert.deepEqual(fs.readFileSync(staged), validPng);

  await assert.rejects(
    () => stageClipboardPng(pasteDir, Buffer.from("not-a-png")),
    /无效的 PNG 图片数据/,
  );
});

test("NOTE_PROGRESS=1 实时流式推送阶段至 stderr 而不污染 stdout，支持中途中止与 .tmp 清理", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nw-progress-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const vault = path.join(tmp, "vault");
  fs.mkdirSync(vault, { recursive: true });
  fs.writeFileSync(path.join(vault, "笔记.md"), "# 笔记\n\n测试内容。\n");

  let mode: "fast" | "slow" = "fast";
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      if (mode === "slow") {
        // 保持悬挂等待子进程被终止
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  answer: "已完成回答。",
                  citations: [],
                }),
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const baseUrl = `http://127.0.0.1:${addr.port}/v1`;
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  );

  // 1) 未开启 NOTE_PROGRESS 时，stderr 必须保持干净
  const quietRes = await runCliRaw(
    vault,
    ["--session", "测试", "ask", "--json", "--", "你好"],
    {
      NOTE_API_BASE: baseUrl,
      NOTE_API_KEY: "test",
      NOTE_PROGRESS: undefined,
    },
  );
  assert.equal(quietRes.code, 0);
  assert.equal(quietRes.stderr, "");
  assert.equal(JSON.parse(quietRes.stdout).reply, "已完成回答。");

  // 2) 开启 NOTE_PROGRESS=1 时，stderr 推送阶段且 stdout 保持合法 JSON
  const progRes = await runCliRaw(
    vault,
    ["--session", "测试", "ask", "--json", "--", "你好"],
    {
      NOTE_API_BASE: baseUrl,
      NOTE_API_KEY: "test",
      NOTE_PROGRESS: "1",
    },
  );
  assert.equal(progRes.code, 0);
  const stages = progRes.stderr
    .split(/\r?\n/)
    .filter((l) => l.startsWith("@@NOTEWEAVE_STAGE@@"))
    .map((l) => JSON.parse(l.slice("@@NOTEWEAVE_STAGE@@".length)).stage);
  assert.ok(stages.includes("检索相关笔记"));
  assert.ok(stages.includes("生成回答"));
  assert.equal(JSON.parse(progRes.stdout).reply, "已完成回答。");

  // 3) 模拟中途点击停止：强行终止慢子进程并清理遗留 .tmp，不污染已有轮次
  mode = "slow";
  const orphanTmp = path.join(vault, ".note-agent/turns/orphan.json.1234.tmp");
  fs.mkdirSync(path.dirname(orphanTmp), { recursive: true });
  fs.writeFileSync(orphanTmp, "partial");

  const child = spawn(
    process.execPath,
    [cliPath, "--vault", vault, "--session", "测试2", "ask", "--json", "--", "慢请求"],
    {
      env: {
        ...process.env,
        NOTE_API_BASE: baseUrl,
        NOTE_API_KEY: "test",
        NOTE_PROGRESS: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  await new Promise<void>((resolve, reject) => {
    let seenStage = false;
    const timer = setTimeout(() => reject(Error("未收到阶段通知")), 5000);
    child.stderr.on("data", (d) => {
      if (!seenStage && String(d).includes("@@NOTEWEAVE_STAGE@@")) {
        seenStage = true;
        clearTimeout(timer);
        child.kill();
        resolve();
      }
    });
  });
  await new Promise<void>((resolve) => child.on("close", () => resolve()));
  const cleaned = await cleanTempFiles(await resolveVaultRoot(vault));
  assert.equal(cleaned, 1);
  assert.equal(fs.existsSync(orphanTmp), false);
  assert.deepEqual(await historyLocal(await resolveVaultRoot(vault), "测试2"), []);
});

test("静态资产与安全契约检查：grain 无实时滤镜、HTML 置顶无 required、CSP 零内联脚本/样式", async () => {
  const grain = await fsp.readFile(path.join(repoDir, "desktop/grain.svg"), "utf8");
  assert.doesNotMatch(grain, /feTurbulence|<filter/i);
  assert.match(grain, /data:image\/png;base64,/);

  const html = await fsp.readFile(path.join(repoDir, "desktop/index.html"), "utf8");
  assert.match(
    html,
    /http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:"/,
  );
  assert.doesNotMatch(html, /\sstyle\s*=|\sonclick\s*=/i);
  const newBtnIdx = html.indexOf('id="new-session-btn"');
  const formIdx = html.indexOf('id="session-form"');
  const listIdx = html.indexOf('id="sessions"');
  assert.ok(newBtnIdx > 0 && formIdx > newBtnIdx && listIdx > formIdx, "新建会话按钮与表单必须置于会话列表上方");
  const formTag = html.slice(formIdx, html.indexOf("</form>", formIdx));
  assert.doesNotMatch(formTag, /\brequired\b/);
  const aboveIdx = html.indexOf('id="compose-above"');
  const toolbarIdx = html.indexOf('class="toolbar"');
  assert.ok(aboveIdx > 0 && toolbarIdx > aboveIdx, "整理素材与附件浮层必须位于聊天栏工具横线上方");
  assert.match(html, /id="aside-resizer"/);
  assert.match(html, /id="compose-resizer"/);

  const renderer = await fsp.readFile(path.join(repoDir, "desktop/renderer.ts"), "utf8");
  assert.doesNotMatch(renderer, /\.style\./);
  assert.doesNotMatch(renderer, /Ctrl\+V/);
  assert.match(renderer, /adoptedStyleSheets/);

  const css = await fsp.readFile(path.join(repoDir, "desktop/style.css"), "utf8");
  assert.match(css, /html\[data-theme="dark"\]/);
  assert.match(css, /#1c1a17/i);
  assert.match(css, /#161412/i);
  assert.match(css, /#e6dfd3/i);
  assert.match(css, /#cf6f53/i);
  assert.match(css, /--muted:\s*#c4baa9/i);
  assert.match(css, /--placeholder:\s*#afa494/i);
  assert.match(css, /#compose-above[\s\S]*bottom:\s*calc\(100% \+ 10px\)/);
  assert.match(css, /Palatino Linotype/);
  assert.match(css, /html\[data-font="sans"\]/);
  assert.match(css, /textarea::placeholder\s*\{[^}]*font-family:\s*var\(--ui\)/);
  assert.match(css, /--aside-w/);
  assert.match(css, /--input-h/);
});
