import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { terms } from "./vault.ts";
import { imageUrl } from "./images.ts";
import { convertOffice } from "./office.ts";
const options = {
  encoding: "utf8" as const,
  maxBuffer: 24_000_000,
  timeout: 120000,
  stdio: "pipe" as const,
};
export function readPdf(file: string) {
  const pages = execFileSync(
    "pdftotext",
    ["-layout", path.resolve(file), "-"],
    options,
  ).split("\f");
  if (!pages.at(-1)?.trim()) pages.pop();
  const images: { page: number; url: string }[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-pages-"));
  try {
    const text = pages
      .map((s, i) => {
        if (s.trim()) return "【PDF 第 " + (i + 1) + " 页】\n" + s;
        if (images.length >= 12)
          throw Error("扫描页超过 12 页，请分段上传 PDF");
        const n = String(i + 1),
          prefix = path.join(tmp, n);
        execFileSync(
          "pdftoppm",
          [
            "-f",
            n,
            "-l",
            n,
            "-scale-to",
            "1500",
            "-jpeg",
            "-singlefile",
            path.resolve(file),
            prefix,
          ],
          options,
        );
        images.push({
          page: i + 1,
          url:
            "data:image/jpeg;base64," +
            fs.readFileSync(prefix + ".jpg").toString("base64"),
        });
        return "【PDF 第 " + n + " 页：见附图】";
      })
      .join("\n");
    return { text, images };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function documentText(file: string) {
  const ext = path.extname(file).toLowerCase();
  const convert: Record<string, string> = {
    ".doc": "docx",
    ".ppt": "pptx",
    ".xls": "xlsx",
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-office-"));
  try {
    if (convert[ext]) file = convertOffice(file, tmp, convert[ext]);
    const extracted: {
      text: string;
      images: { slide: number; number: number; name: string }[];
    } = JSON.parse(
      execFileSync(
        process.env.NOTE_PYTHON ||
          (process.platform === "win32" ? "python" : "python3"),
        [
          "-I",
          fileURLToPath(new URL("./office.py", import.meta.url)),
          file,
          tmp,
        ],
        options,
      ),
    );
    const images = extracted.images.map(({ slide, number, name }) => {
      try {
        const url = imageUrl(name, fs.readFileSync(path.join(tmp, name)), true);
        if (!url) throw Error("图片解码器没有返回预览");
        return { slide, number, url };
      } catch (error) {
        throw Error(
          `幻灯片 ${slide} 的第 ${number} 张图片（${path.extname(name) || "未知格式"}）读取失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
    });
    return { text: extracted.text, images };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
export function selectPassages(text: string, query: string) {
  if (text.length <= 65000) return text;
  const needles = terms(query);
  const pieces = [];
  for (let i = 0; i < text.length; i += 2200) {
    const body = text.slice(i, i + 2400);
    const score = [...terms(body)]
      .filter((t) => needles.has(t))
      .reduce((n, t) => n + t.length, 0);
    pieces.push({ i, body, score });
  }
  const top = pieces
    .slice()
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 20);
  const selected = Array.from(
    new Set([pieces[0], ...top, pieces[pieces.length - 1]]),
  ).sort((a, b) => a.i - b.i);
  return (
    "长文节选；共 " +
    pieces.length +
    " 段，本次读取 " +
    selected.length +
    " 段。\n" +
    selected.map((x) => "【字符偏移 " + x.i + "】\n" + x.body).join("\n")
  );
}
