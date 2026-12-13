import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { apply, listVault, save } from "../src/vault.ts";
import { profile, saveProfile } from "../src/profile.ts";

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const execFileAsync = promisify(execFile);

async function runCli(
  root: string,
  args: string[],
  envExtra: Record<string, string> = {},
) {
  const { stdout } = await execFileAsync(
    process.execPath,
    [cli, "--vault", root, ...args],
    {
      encoding: "utf8",
      env: { ...process.env, ...envExtra },
    },
  );
  return stdout;
}

async function withMockModelServer(
  handler: (body: Record<string, unknown>) => unknown,
  fn: (baseUrl: string) => Promise<void> | void,
) {
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += String(chunk);
    });
    req.on("end", () => {
      const payload = JSON.parse(raw || "{}") as Record<string, unknown>;
      const reply = handler(payload);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(reply) } }],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    await fn(`http://127.0.0.1:${address.port}/v1`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

test("listVault 与 cli tree 正确返回排序目录与笔记并跳过隐藏目录、note-sources 和符号链接", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-tree-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "vault");
  const outside = path.join(tmp, "outside");
  fs.mkdirSync(path.join(root, "图论"), { recursive: true });
  fs.mkdirSync(path.join(root, "线性代数/矩阵"), { recursive: true });
  fs.mkdirSync(path.join(root, ".note-agent/proposals"), { recursive: true });
  fs.mkdirSync(path.join(root, ".obsidian"), { recursive: true });
  fs.mkdirSync(path.join(root, "note-sources/abc"), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });

  fs.writeFileSync(path.join(root, "总览.md"), "# 总览\n");
  fs.writeFileSync(path.join(root, "图论/最短路.md"), "# 最短路\n");
  fs.writeFileSync(path.join(root, "线性代数/矩阵/特征值.md"), "# 特征值\n");
  fs.writeFileSync(path.join(root, "图论/非笔记.txt"), "ignored");
  fs.writeFileSync(path.join(root, ".hidden.md"), "ignored");
  fs.writeFileSync(path.join(root, ".note-agent/内部.md"), "ignored");
  fs.writeFileSync(path.join(root, "note-sources/abc/素材.md"), "ignored");
  fs.writeFileSync(path.join(outside, "外部.md"), "ignored");

  try {
    fs.symlinkSync(outside, path.join(root, "link-dir"));
  } catch {
    // Skip symlink check on Windows hosts without Developer Mode.
  }

  const direct = listVault(root);
  assert.deepEqual(direct.dirs, ["图论", "线性代数", "线性代数/矩阵"]);
  assert.deepEqual(direct.notes, [
    "图论/最短路.md",
    "线性代数/矩阵/特征值.md",
    "总览.md",
  ]);

  const cliTree = JSON.parse(await runCli(root, ["tree"])) as {
    dirs: string[];
    notes: string[];
  };
  assert.deepEqual(cliTree, direct);
});

test("style、learn-style 与 save-style 兼容普通输出与 --json 模式", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-style-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "算法"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "算法/模板.md"),
    "# 最小生成树\n\n## 适用条件\n无向连通图。\n",
  );

  assert.match(await runCli(root, ["style"]), /learn-style/);
  assert.deepEqual(JSON.parse(await runCli(root, ["style", "--json"])), {
    style: "",
  });

  await withMockModelServer(
    () => ({ style: "先写适用条件，再给出反例与复杂度。" }),
    async (baseUrl) => {
      const learned = JSON.parse(
        await runCli(root, ["learn-style", "--json", "--", "算法/模板.md"], {
          NOTE_API_BASE: baseUrl,
          NOTE_API_KEY: "test-key",
        }),
      ) as { style: string };
      assert.match(learned.style, /先写适用条件/);
      assert.match(learned.style, /算法\/模板\.md/);
      assert.equal(profile(root), learned.style);
    },
  );

  const edited = JSON.parse(
    await runCli(root, ["save-style", "--json", "--", "## 个人约定\n保留证明步骤"]),
  ) as { style: string };
  assert.equal(edited.style, "## 个人约定\n保留证明步骤\n");
  assert.equal(profile(root), "## 个人约定\n保留证明步骤\n");

  const cleared = JSON.parse(
    await runCli(root, ["save-style", "--json", "--", "   "]),
  ) as { style: string };
  assert.deepEqual(cleared, { style: "" });
  assert.equal(profile(root), "");
  assert.equal(saveProfile(root, "单行规范"), "单行规范\n");
});

test("memory、remember 与 forget 支持排序列表与 --json 输出", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-memory-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const firstId = (
    await runCli(root, ["remember", "图论", "写清负权边限制"])
  ).trim();
  assert.match(firstId, /^[a-f0-9-]{36}$/);

  const secondRes = JSON.parse(
    await runCli(root, ["remember", "--json", "--", "全局", "先写结论再写推导"]),
  ) as { id: string };
  assert.match(secondRes.id, /^[a-f0-9-]{36}$/);

  const olderFile = path.join(root, ".note-agent/memory", `${firstId}.json`);
  const olderDate = new Date("2026-01-01T00:00:00Z");
  fs.utimesSync(olderFile, olderDate, olderDate);

  const list = JSON.parse(await runCli(root, ["memory"])) as Array<{
    id: string;
    scope: string;
    rule: string;
  }>;
  assert.equal(list.length, 2);
  assert.equal(list[0].id, secondRes.id);
  assert.equal(list[1].id, firstId);

  const removedJson = JSON.parse(
    await runCli(root, ["forget", "--json", "--", firstId]),
  ) as { removed: string };
  assert.deepEqual(removedJson, { removed: firstId });

  assert.equal(
    (await runCli(root, ["forget", secondRes.id])).trim(),
    "已移除偏好",
  );
  assert.deepEqual(JSON.parse(await runCli(root, ["memory"])), []);
});

test("proposals 与 show --json 准确标记状态并按更新时间倒序返回", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-proposals-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.writeFileSync(path.join(root, "A.md"), "旧内容A\n");
  fs.writeFileSync(path.join(root, "B.md"), "旧内容B\n");

  const readyId = save(root, "proposals", {
    target: "A.md",
    before: "旧内容A\n",
    after: "新内容A\n",
    reason: "更新 A",
  });
  const appliedId = save(root, "proposals", {
    target: "B.md",
    before: "旧内容B\n",
    after: "新内容B\n",
    reason: "更新 B",
  });
  apply(root, appliedId);

  fs.writeFileSync(path.join(root, "C.md"), "旧内容C\n");
  const staleId = save(root, "proposals", {
    target: "C.md",
    before: "旧内容C\n",
    after: "新内容C\n",
    reason: "更新 C",
  });
  fs.writeFileSync(path.join(root, "C.md"), "外部已经改过 C\n");

  const exportId = save(root, "proposals", {
    target: "独立讲义.md",
    before: null,
    after: "# 讲义\n",
    reason: "导出到桌面",
    exportOnly: true,
    destination: "desktop",
  });

  const times = [
    [readyId, "2026-01-01T10:00:00Z"],
    [appliedId, "2026-01-02T10:00:00Z"],
    [staleId, "2026-01-03T10:00:00Z"],
    [exportId, "2026-01-04T10:00:00Z"],
  ] as const;
  for (const [id, iso] of times) {
    const d = new Date(iso);
    fs.utimesSync(path.join(root, ".note-agent/proposals", `${id}.json`), d, d);
  }

  const list = JSON.parse(await runCli(root, ["proposals"])) as Array<{
    id: string;
    status: string;
    exportOnly: boolean;
    destination?: string;
  }>;
  assert.deepEqual(
    list.map((x) => [x.id, x.status]),
    [
      [exportId, "export"],
      [staleId, "stale"],
      [appliedId, "applied"],
      [readyId, "ready"],
    ],
  );
  assert.equal(list[0].exportOnly, true);
  assert.equal(list[0].destination, "desktop");

  const detail = JSON.parse(
    await runCli(root, ["show", "--json", "--", readyId]),
  ) as {
    id: string;
    target: string;
    reason: string;
    diff: string;
  };
  assert.equal(detail.id, readyId);
  assert.equal(detail.target, "A.md");
  assert.equal(detail.reason, "更新 A");
  assert.match(detail.diff, /\+新内容A/);
  assert.match(await runCli(root, ["show", readyId]), /\+新内容A/);
});

test("桌面端同构 CLI 参数转发支持 search --scope 与 draft --target --example", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-desktop-args-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "vault");
  fs.mkdirSync(path.join(root, "图论"), { recursive: true });
  fs.mkdirSync(path.join(root, "数论"), { recursive: true });
  fs.writeFileSync(path.join(root, "图论/最短路.md"), "# 最短路\n\nDijkstra 算法内容。\n");
  fs.writeFileSync(path.join(root, "数论/同余.md"), "# 同余\n\nDijkstra 算法误写在这里。\n");
  fs.writeFileSync(path.join(root, "图论/风格范例.md"), "# 范例\n\n## 定理\n内容。\n");

  const sourceFile = path.join(tmp, "课件摘录.txt");
  fs.writeFileSync(sourceFile, "Bellman-Ford 算法允许负权边。");

  const searchOut = JSON.parse(
    await runCli(root, ["--session", "日常", "search", "--scope", "图论", "--", "Dijkstra"]),
  ) as Array<{ path: string }>;
  assert.deepEqual(
    searchOut.map((h) => h.path),
    ["图论/最短路.md"],
  );

  const requests: string[] = [];
  await withMockModelServer(
    (payload) => {
      const text = JSON.stringify(payload);
      requests.push(text);
      if (requests.length === 1) {
        return {
          action: "draft",
          destination: "vault",
          target: "图论/新笔记.md",
          body: "# 新笔记\n\n## 定理\nBellman-Ford 算法允许负权边。",
          reason: "参考指定范例整理",
        };
      }
      return {
        body: "# 新笔记\n\n## 定理\nBellman-Ford 算法允许负权边。",
      };
    },
    async (baseUrl) => {
      const proposal = JSON.parse(
        await runCli(
          root,
          [
            "--session",
            "日常",
            "draft",
            "--task",
            "补充负权边算法",
            "--target",
            "图论/新笔记.md",
            "--example",
            "图论/风格范例.md",
            "--json",
            "--",
            sourceFile,
          ],
          { NOTE_API_BASE: baseUrl, NOTE_API_KEY: "test-key" },
        ),
      ) as { target: string; diff: string };
      assert.equal(proposal.target, "图论/新笔记.md");
      assert.match(proposal.diff, /Bellman-Ford/);
      assert.match(requests[0], /图论\/风格范例\.md/);
    },
  );
});

test("桌面端 --pages 索引映射参数可正确限定多文件场景下的页码范围", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-desktop-pages-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "vault");
  fs.mkdirSync(root, { recursive: true });
  const pptxFile = path.join(tmp, "deck.pptx");
  execFileSync(
    process.env.NOTE_PYTHON ||
      (process.platform === "win32" ? "python" : "python3"),
    [
      "-I",
      "-c",
      `
import zipfile, sys
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('ppt/presentation.xml', '<p xmlns:r="urn:r"><sldId r:id="a"/><sldId r:id="b"/><sldId r:id="c"/></p>')
    z.writestr('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/><Relationship Id="b" Target="slides/slide2.xml"/><Relationship Id="c" Target="slides/slide3.xml"/></Relationships>')
    z.writestr('ppt/slides/slide1.xml', '<s><p><t>第一页无关引言</t></p></s>')
    z.writestr('ppt/slides/slide2.xml', '<s><p><t>第二页目标定理</t></p></s>')
    z.writestr('ppt/slides/slide3.xml', '<s><p><t>第三页目标推论</t></p></s>')
`,
      pptxFile,
    ],
  );

  const seenBodies: string[] = [];
  await withMockModelServer(
    (payload) => {
      seenBodies.push(JSON.stringify(payload));
      return { answer: "已按第 2-3 页整理。", citations: [] };
    },
    async (baseUrl) => {
      const reply = JSON.parse(
        await runCli(
          root,
          [
            "--session",
            "日常",
            "ask",
            "--file",
            pptxFile,
            "--pages",
            "0=2-3",
            "--json",
            "--",
            "整理课件",
          ],
          { NOTE_API_BASE: baseUrl, NOTE_API_KEY: "test-key" },
        ),
      ) as { reply: string };
      assert.match(reply.reply, /已按第 2-3 页整理/);
      assert.match(seenBodies[0], /第二页目标定理/);
      assert.match(seenBodies[0], /第三页目标推论/);
      assert.doesNotMatch(seenBodies[0], /第一页无关引言/);
    },
  );
});
