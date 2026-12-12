import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  apply,
  byId,
  exportProposal,
  records,
  save,
  search,
} from "../src/vault.ts";

test("导出使用显式选择的外部路径，保留库内原文并拒绝覆盖", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-export-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "vault");
  const desktop = path.join(tmp, "Desktop");
  fs.mkdirSync(root);
  fs.mkdirSync(desktop);
  const id = save(root, "proposals", {
    target: "课件.md",
    before: null,
    after: "# 课件\n",
    exportOnly: true,
  });
  const output = path.join(desktop, "课件.md");
  assert.throws(() => apply(root, id), /导出/);
  exportProposal(root, id, output);
  assert.equal(fs.readFileSync(output, "utf8"), "# 课件\n");
  assert.throws(() => exportProposal(root, id, output), /存在/);
  assert.equal(fs.existsSync(path.join(root, "课件.md")), false);
});

test("保存到桌面的请求生成导出提案，校订读取原始素材和风格范例", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-desktop-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "课件.txt");
  fs.writeFileSync(file, "标记清除分两个阶段。");
  fs.writeFileSync(
    path.join(root, "垃圾回收.md"),
    "# 垃圾回收\n## 原理\n## 易错点",
  );
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { draft } = await import("../src/agent.ts");
  let round = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, options: RequestInit) => {
      const request = JSON.parse(String(options.body)).messages;
      const parts = JSON.stringify(request[1].content);
      assert.match(parts, /标记清除分两个阶段/);
      assert.match(parts, /## 易错点/);
      const value =
        round++ === 0
          ? {
              action: "draft",
              destination: "desktop",
              target: "桌面/课件.md",
              body: "初稿",
              reason: "课程素材",
            }
          : { body: "# 垃圾回收\n## 原理\n标记清除分两个阶段。" };
      return Response.json({
        choices: [{ message: { content: JSON.stringify(value) } }],
      });
    },
  );
  const p = await draft(root, [file], "整理垃圾回收课件并保存到桌面上", []);
  assert.equal(p.exportOnly, true);
  assert.equal(p.target, "课件.md");
  assert.equal(round, 2);
  assert.throws(() => apply(root, p.id), /导出/);
  const out = path.join(root, "导出");
  fs.mkdirSync(out);
  exportProposal(root, p.id, path.join(out, p.target));
  const body = fs.readFileSync(path.join(out, p.target), "utf8");
  assert.match(body, /标记清除分两个阶段/);
  assert.match(body, /\.\.\/note-sources\//);
  assert.equal(fs.existsSync(path.join(root, "桌面")), false);
});

test("多模态输入、检索循环、风格范例、跨会话偏好和写入冲突", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-agent-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "vault");
  fs.mkdirSync(root);
  const target = "项目复盘.md",
    before = "# 项目复盘\n\n## 未决\n延期原因待查。\n";
  fs.writeFileSync(path.join(root, target), before);
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const run = (...args: string[]) =>
    execFileSync(process.execPath, [cli, "--vault", root, ...args], {
      encoding: "utf8",
    });
  const rule = run("remember", "复盘", "保留未决问题").trim();
  assert.match(run("memory"), /保留未决问题/);
  assert.equal(search(root, "延期")[0].path, target);
  const files = ["白板.png", "会谈.wav", "摘录.txt"].map((name) =>
    path.join(tmp, name),
  );
  files.forEach((file) => fs.writeFileSync(file, "fixture"));
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { draft } = await import("../src/agent.ts");
  const actions = [
    { action: "search", query: "复盘" },
    { action: "read", paths: [target] },
    {
      action: "patch",
      target,
      reason: "参考既有复盘结构",
      edits: [{ old: "延期原因待查。", new: "延期原因待查。\n\n周五复核。" }],
    },
  ];
  let asr = 0;
  t.mock.method(
    globalThis,
    "fetch",
    async (url: string, options: RequestInit) => {
      if (url.endsWith("/transcriptions")) {
        assert.ok(options.body instanceof FormData);
        assert.ok(options.body.get("file") instanceof Blob);
        asr++;
        return new Response("1\n00:00:00,000 --> 00:00:02,000\n周五复核。");
      }
      const req = JSON.parse(String(options.body));
      assert.ok(
        req.messages[1].content.some(
          (p: { type: string }) => p.type === "image_url",
        ),
      );
      assert.match(options.body as string, /保留未决问题/);
      assert.match(options.body as string, /00:00:02/);
      return Response.json({
        choices: [{ message: { content: JSON.stringify(actions.shift()) } }],
      });
    },
  );
  const p = await draft(root, files, "整理复盘", [target], target);
  assert.equal(asr, 1);
  assert.equal(actions.length, 0);
  assert.equal(fs.readFileSync(path.join(root, target), "utf8"), before);
  assert.match(run("show", p.id), /周五复核/);
  fs.writeFileSync(path.join(root, target), "外部编辑");
  assert.throws(() => apply(root, p.id), /已变化/);
  fs.writeFileSync(path.join(root, target), before);
  run("apply", p.id);
  run("apply", p.id);
  assert.equal(
    fs.readFileSync(path.join(root, target), "utf8"),
    before.replace("延期原因待查。", "延期原因待查。\n\n周五复核。"),
  );
  assert.equal(
    JSON.parse(fs.readFileSync(byId(root, "proposals", p.id), "utf8")).sources
      .length,
    3,
  );
  run("forget", rule);
  assert.deepEqual(records(root, "memory"), []);
  assert.throws(() => byId(root, "proposals", "../../x"));
  const escape = save(root, "proposals", {
    target: "../escape.md",
    before: null,
    after: "x",
  });
  assert.throws(() => apply(root, escape));
  fs.symlinkSync(tmp, path.join(root, "outside"));
  const link = save(root, "proposals", {
    target: "outside/escape.md",
    before: null,
    after: "x",
  });
  assert.throws(() => apply(root, link), /符号链接/);
});

test("整理素材超时应指出模型请求阶段", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-agent-timeout-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "source.txt");
  fs.writeFileSync(file, "source");
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { draft } = await import("../src/agent.ts");
  t.mock.method(globalThis, "fetch", async () => {
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
  });
  await assert.rejects(
    draft(root, [file], "整理素材", []),
    /整理笔记.*模型请求超时/,
  );
  assert.deepEqual(records(root, "proposals"), []);
});

test("整理 PPTX 将内嵌图片按顺序分批读取，再使用文字记录起草", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-agent-pptx-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "source.pptx");
  execFileSync(
    process.env.NOTE_PYTHON ||
      (process.platform === "win32" ? "python" : "python3"),
    [
      "-I",
      "-c",
      `
import zipfile, sys, base64
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('ppt/presentation.xml', '<p xmlns:r="urn:rel"><sldId r:id="a"/></p>')
    z.writestr('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="a" Target="slides/slide1.xml"/></Relationships>')
    z.writestr('ppt/slides/slide1.xml', '<s xmlns:r="urn:rel"><p><t>课程正文</t></p>' + '<blip r:embed="b"/>' * 5 + '</s>')
    z.writestr('ppt/slides/_rels/slide1.xml.rels', '<Relationships><Relationship Id="b" Target="../media/image.png"/></Relationships>')
    z.writestr('ppt/media/image.png', base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/XioAAAAASUVORK5CYII='))
`,
      file,
    ],
  );
  process.env.NOTE_API_BASE = "http://localhost:9999/v1";
  const { draft } = await import("../src/agent.ts");
  const imageCounts: number[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, options: RequestInit) => {
      const body = String(options.body);
      const parts = JSON.parse(body).messages[1].content;
      const imageCount = parts.filter(
        (p: { type: string }) => p.type === "image_url",
      ).length;
      imageCounts.push(imageCount);
      if (imageCount) assert.match(body, /幻灯片 1 图片/);
      else {
        assert.match(body, /课程正文/);
        assert.match(body, /截图里的公式/);
      }
      const content = JSON.stringify(
        imageCount
          ? { observations: "截图里的公式" }
          : imageCounts.length === 4
            ? { body: "# 课程\n截图里的公式" }
            : {
                action: "draft",
                target: "课程.md",
                body: "截图里的公式",
                reason: "课程小结",
              },
      );
      return Response.json({ choices: [{ message: { content } }] });
    },
  );
  const proposal = await draft(root, [file], "整理课程", []);
  assert.equal(proposal.target, "课程.md");
  assert.deepEqual(imageCounts, [4, 1, 0, 0]);
});
