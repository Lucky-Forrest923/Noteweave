import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parsePageSpec } from "../src/documents.ts";

process.env.NOTE_API_BASE = "http://localhost:9999/v1";
process.env.NOTE_API_KEY = "test-key";
const { ingest } = await import("../src/model.ts");

const py =
  process.env.NOTE_PYTHON ||
  (process.platform === "win32" ? "python" : "python3");

function buildPptx(
  outFile: string,
  slides: Array<{
    text: string;
    notes?: string;
    images: Array<{ mediaName: string; colorSeed: number; invalidEmf?: boolean }>;
  }>,
) {
  const payload = JSON.stringify({ outFile, slides });
  execFileSync(py, [
    "-I",
    "-c",
    `
import json, struct, sys, zipfile, zlib
from pathlib import Path

def make_png(seed):
    r = (seed * 53 + 17) % 256
    g = (seed * 97 + 41) % 256
    b = (seed * 193 + 83) % 256
    raw = b'\\x00' + bytes([r, g, b])
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    return (
        b'\\x89PNG\\r\\n\\x1a\\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', 1, 1, 8, 2, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(raw))
        + chunk(b'IEND', b'')
    )

spec = json.loads(sys.argv[1])
slides = spec['slides']
with zipfile.ZipFile(spec['outFile'], 'w') as z:
    pres_rels = []
    sld_ids = []
    media_written = set()
    for idx, s in enumerate(slides, 1):
        rid = f'rId{idx}'
        sld_ids.append(f'<sldId id="{255 + idx}" r:id="{rid}"/>')
        pres_rels.append(f'<Relationship Id="{rid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{idx}.xml"/>')
        blips = []
        s_rels = []
        for j, img in enumerate(s['images'], 1):
            irid = f'rImg{j}'
            mname = img['mediaName']
            blips.append(f'<blip r:embed="{irid}"/>')
            s_rels.append(f'<Relationship Id="{irid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/{mname}"/>')
            if mname not in media_written:
                media_written.add(mname)
                if img.get('invalidEmf'):
                    z.writestr(f'ppt/media/{mname}', b'NOT_A_VALID_EMF')
                else:
                    z.writestr(f'ppt/media/{mname}', make_png(img['colorSeed']))
        if s.get('notes'):
            nrid = 'rNote1'
            s_rels.append(f'<Relationship Id="{nrid}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide{idx}.xml"/>')
            z.writestr(f'ppt/notesSlides/notesSlide{idx}.xml', f'<notes><p><t>{s["notes"]}</t></p></notes>')
        z.writestr(f'ppt/slides/slide{idx}.xml', f'<s xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p><t>{s["text"]}</t></p>{"".join(blips)}</s>')
        if s_rels:
            z.writestr(f'ppt/slides/_rels/slide{idx}.xml.rels', f'<Relationships>{"".join(s_rels)}</Relationships>')
    z.writestr('ppt/presentation.xml', f'<p xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sldIdLst>{"".join(sld_ids)}</sldIdLst></p>')
    z.writestr('ppt/_rels/presentation.xml.rels', f'<Relationships>{"".join(pres_rels)}</Relationships>')
`,
    payload,
  ]);
}

test("parsePageSpec 支持多样页码语法并校验边界与非法输入", () => {
  assert.equal(parsePageSpec(undefined, 50), null);
  assert.equal(parsePageSpec("   ", 50), null);
  assert.equal(parsePageSpec("全部", 50), null);
  assert.equal(parsePageSpec("ALL", 50), null);

  assert.deepEqual(
    [...(parsePageSpec("1-3, 8, 10~12", 50) ?? [])],
    [1, 2, 3, 8, 10, 11, 12],
  );
  assert.deepEqual(
    [...(parsePageSpec("第 2、5-6 页", 50) ?? [])],
    [2, 5, 6],
  );
  assert.deepEqual(
    [...(parsePageSpec("p.4-", 7) ?? [])],
    [4, 5, 6, 7],
  );
  assert.deepEqual(
    [...(parsePageSpec("-3", 10) ?? [])],
    [1, 2, 3],
  );

  assert.throws(() => parsePageSpec("0", 10), /页码格式无效/);
  assert.throws(() => parsePageSpec("abc", 10), /页码格式无效/);
  assert.throws(() => parsePageSpec("5-2", 10), /页码格式无效/);
  assert.throws(() => parsePageSpec("10-12", 8), /超出文档总页数/);
});

test("60 页含重复校徽的 PPTX 自动跨页去重并保留全部正文与独特配图", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-pptx-dedup-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "lecture60.pptx");

  const slides = Array.from({ length: 60 }, (_, idx) => {
    const page = idx + 1;
    const images = [{ mediaName: "logo.png", colorSeed: 1 }];
    if (page === 12) images.push({ mediaName: "fig12.png", colorSeed: 12 });
    if (page === 35) images.push({ mediaName: "fig35.png", colorSeed: 35 });
    if (page === 58) images.push({ mediaName: "fig58.png", colorSeed: 58 });
    return {
      text: `第 ${page} 页课程要点`,
      notes: page === 35 ? "讲者重点强调此图" : undefined,
      images,
    };
  });
  buildPptx(file, slides);

  const { parts } = await ingest(root, file, undefined, "整理第35页重点");
  const textPayload = JSON.parse((parts[0] as { type: "text"; text: string }).text) as {
    text: string;
  };
  const imageParts = parts.filter((p) => p.type === "image_url");

  assert.equal(imageParts.length, 4);
  assert.match(textPayload.text, /自动去重跨页重复图 59 张/);
  assert.match(textPayload.text, /第 1 页课程要点/);
  assert.match(textPayload.text, /第 60 页课程要点/);
  assert.match(textPayload.text, /讲者重点强调此图/);
});

test("45 张独特配图 PPTX 超出预算时按 BM25 选图且召回相邻图示页", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-pptx-bm25-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "lecture45.pptx");

  const slides = Array.from({ length: 45 }, (_, idx) => {
    const page = idx + 1;
    let text = `第 ${page} 页绪论与背景回顾`;
    if (page === 39) text = "红黑树删除双黑节点旋转修复推导";
    if (page === 40) text = "情况二图示";
    return {
      text,
      images: [{ mediaName: `unique_${page}.png`, colorSeed: page + 10 }],
    };
  });
  buildPptx(file, slides);

  const { parts } = await ingest(
    root,
    file,
    undefined,
    "整理红黑树双黑节点旋转修复",
  );
  const textPayload = JSON.parse((parts[0] as { type: "text"; text: string }).text) as {
    text: string;
  };
  const imageParts = parts.filter((p) => p.type === "image_url");
  const labels = parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .slice(1)
    .map((p) => p.text);

  assert.equal(imageParts.length, 32);
  assert.ok(labels.some((l) => l.startsWith("幻灯片 39 图片")));
  assert.ok(labels.some((l) => l.startsWith("幻灯片 40 图片")));
  assert.match(textPayload.text, /按任务相关性精读 32 张配图/);
  assert.match(textPayload.text, /其余 13 张配图仅保留所在页文字/);
  assert.match(textPayload.text, /第 1 页绪论与背景回顾/);
  assert.match(textPayload.text, /第 45 页绪论与背景回顾/);

  const partial = await ingest(root, file, undefined, "整理课件", "10-12");
  const partialText = JSON.parse(
    (partial.parts[0] as { type: "text"; text: string }).text,
  ) as { text: string };
  assert.equal(partial.parts.filter((p) => p.type === "image_url").length, 3);
  assert.match(partialText.text, /本次读取第 10–12 页/);
  assert.match(partialText.text, /第 10 页绪论与背景回顾/);
  assert.doesNotMatch(partialText.text, /红黑树删除双黑节点旋转修复推导/);
});

test("单张无法解码的 EMF 图片降级为文本占位而不中断整份 PPTX", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-pptx-emf-fallback-"));
  const prevSoffice = process.env.NOTE_SOFFICE;
  process.env.NOTE_SOFFICE = path.join(root, "nonexistent-soffice.exe");
  t.after(() => {
    if (prevSoffice === undefined) delete process.env.NOTE_SOFFICE;
    else process.env.NOTE_SOFFICE = prevSoffice;
    fs.rmSync(root, { recursive: true, force: true });
  });

  const file = path.join(root, "mixed.pptx");
  buildPptx(file, [
    {
      text: "包含清晰位图和坏矢量图的幻灯片",
      images: [
        { mediaName: "good.png", colorSeed: 7 },
        { mediaName: "broken.emf", colorSeed: 8, invalidEmf: true },
      ],
    },
  ]);

  const { parts } = await ingest(root, file, undefined, "整理公式");
  const textPayload = JSON.parse((parts[0] as { type: "text"; text: string }).text) as {
    text: string;
  };
  assert.equal(parts.filter((p) => p.type === "image_url").length, 1);
  assert.match(textPayload.text, /未能解码，请核对原课件/);
  assert.match(textPayload.text, /另有 1 张特殊格式图片未能解码/);
});

test("对话模式传入多图 PPTX 时自动按批视觉摘要，并支持 pageSpecs", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-chat-pptx-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "slides6.pptx");
  buildPptx(
    file,
    Array.from({ length: 8 }, (_, idx) => ({
      text: `第 ${idx + 1} 页内容`,
      images: [{ mediaName: `p${idx + 1}.png`, colorSeed: idx + 20 }],
    })),
  );

  const { answer } = await import("../src/chat.ts");
  const imageCounts: number[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, options: RequestInit) => {
      const payload = JSON.parse(String(options.body)) as {
        messages: Array<{ content: unknown }>;
      };
      const content = payload.messages[1].content;
      const count = Array.isArray(content)
        ? content.filter((p: { type?: string }) => p.type === "image_url").length
        : 0;
      imageCounts.push(count);
      const reply = count
        ? { observations: `观察到 ${count} 张幻灯片配图` }
        : { answer: "已完成多图课件总结。", citations: [] };
      return Response.json({
        choices: [{ message: { content: JSON.stringify(reply) } }],
      });
    },
  );

  const reply = await answer(
    root,
    "课程",
    "总结这份课件里的公式图",
    undefined,
    [file],
    { [file]: "1-6" },
  );
  assert.match(reply, /已完成多图课件总结/);
  assert.deepEqual(imageCounts, [4, 2, 0]);
});

test("单个素材容量门槛提升至 100 MB", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "note-size-limit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "huge.txt");
  fs.writeFileSync(file, "placeholder");

  const origStatSync = fs.statSync;
  t.mock.method(fs, "statSync", (target: fs.PathLike, opts?: fs.StatSyncOptions) => {
    if (path.resolve(String(target)) === path.resolve(file)) {
      return { size: 105_000_000 } as fs.Stats;
    }
    return origStatSync(target, opts as never);
  });

  await assert.rejects(ingest(root, file), /100 MB/);
});
