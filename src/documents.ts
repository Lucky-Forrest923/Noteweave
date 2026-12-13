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
  maxBuffer: 64_000_000,
  timeout: 180000,
  stdio: "pipe" as const,
};
const PPT_IMAGE_BUDGET = 32;
const PDF_SCAN_BUDGET = 16;

function termCounts(s: string): Map<string, number> {
  const counts = new Map<string, number>();
  const tokens = s.toLowerCase().match(/[a-z0-9_]+|\p{Script=Han}+/gu) ?? [];
  for (const t of tokens) {
    if (/\p{Script=Han}/u.test(t)) {
      for (let i = 0; i < t.length; i++) {
        const uni = t[i];
        counts.set(uni, (counts.get(uni) ?? 0) + 1);
        if (i + 1 < t.length) {
          const bi = t.slice(i, i + 2);
          counts.set(bi, (counts.get(bi) ?? 0) + 1);
        }
      }
    } else {
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  return counts;
}

function scoreTextsBm25(docs: string[], query: string): number[] {
  const needles = terms(query);
  if (!needles.size || !docs.length) return docs.map(() => 0);
  const tfList = docs.map((d) => termCounts(d));
  const df = new Map<string, number>();
  for (const tf of tfList) {
    for (const term of needles) {
      if (tf.has(term)) df.set(term, (df.get(term) ?? 0) + 1);
    }
  }
  const N = docs.length;
  const avgLen = Math.max(
    1,
    docs.reduce((sum, d) => sum + d.length, 0) / N,
  );
  const idf = new Map<string, number>();
  for (const term of needles) {
    const docFreq = df.get(term) ?? 0;
    idf.set(term, Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5)));
  }
  const k1 = 1.2;
  const b = 0.75;
  return docs.map((doc, idx) => {
    const tfMap = tfList[idx];
    const len = doc.length;
    let score = 0;
    for (const term of needles) {
      const tf = tfMap.get(term) ?? 0;
      if (!tf) continue;
      const w = idf.get(term) ?? 0;
      score +=
        w * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (len / avgLen))));
    }
    return score;
  });
}

function formatPages(nums: number[]): string {
  const sorted = [...new Set(nums)].sort((a, b) => a - b);
  if (!sorted.length) return "";
  const ranges: string[] = [];
  let start = sorted[0];
  let end = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    if (sorted[i] === end + 1) {
      end = sorted[i];
    } else {
      ranges.push(start === end ? String(start) : `${start}–${end}`);
      start = sorted[i];
      end = sorted[i];
    }
  }
  ranges.push(start === end ? String(start) : `${start}–${end}`);
  return ranges.length > 10
    ? ranges.slice(0, 10).join(", ") + "…"
    : ranges.join(", ");
}

export function parsePageSpec(
  spec?: string,
  totalPages?: number,
): Set<number> | null {
  if (!spec || !spec.trim()) return null;
  const compact = spec.replace(/\s+/g, "").toLowerCase();
  if (compact === "全部" || compact === "all") return null;

  const cleaned = spec
    .replace(/[第页]/g, "")
    .replace(/\bp\.\s*/gi, "")
    .replace(/\s*(?:\.\.|[~—–-])\s*/g, "-");
  const tokens = cleaned.split(/[,，、;\s]+/).filter(Boolean);
  if (!tokens.length) {
    throw Error("页码格式无效（示例：1-15 或 3, 8-12）");
  }

  const maxCap = totalPages && totalPages > 0 ? totalPages : 10000;
  const pages = new Set<number>();
  for (const raw of tokens) {
    const tok = raw.replace(/^p\.?/i, "");
    if (/^\d+$/.test(tok)) {
      const page = Number(tok);
      if (page < 1) throw Error("页码格式无效（示例：1-15 或 3, 8-12）");
      if (!totalPages || totalPages <= 0 || page <= totalPages) {
        pages.add(page);
      }
      continue;
    }
    const range = tok.match(/^(\d*)-(\d*)$/);
    if (!range || (!range[1] && !range[2])) {
      throw Error("页码格式无效（示例：1-15 或 3, 8-12）");
    }
    const start = range[1] ? Number(range[1]) : 1;
    const explicitEnd = range[2] ? Number(range[2]) : maxCap;
    if (start < 1 || explicitEnd < 1 || (range[2] && start > explicitEnd)) {
      throw Error("页码格式无效（示例：1-15 或 3, 8-12）");
    }
    const end = Math.min(explicitEnd, maxCap);
    for (let p = start; p <= end; p++) {
      pages.add(p);
    }
  }
  if (totalPages && totalPages > 0 && !pages.size) {
    throw Error(`所选页码超出文档总页数（共 ${totalPages} 页）`);
  }
  return pages;
}

export function readPdf(file: string, query = "", pageSpec?: string) {
  const pages = execFileSync(
    "pdftotext",
    ["-layout", path.resolve(file), "-"],
    options,
  ).split("\f");
  if (!pages.at(-1)?.trim()) pages.pop();
  const totalPages = pages.length;
  const allowed = parsePageSpec(pageSpec, totalPages);
  const targetIndices = pages
    .map((_, i) => i)
    .filter((i) => !allowed || allowed.has(i + 1));
  const scanIndices = targetIndices.filter((i) => !pages[i].trim());

  const renderSet = new Set<number>();
  if (scanIndices.length <= PDF_SCAN_BUDGET) {
    for (const idx of scanIndices) renderSet.add(idx);
  } else {
    const baseScores = scoreTextsBm25(pages, query);
    const ranked = scanIndices.map((idx) => {
      let neighborScore = 0;
      for (let j = idx - 2; j <= idx + 2; j++) {
        neighborScore += baseScores[j] ?? 0;
      }
      return { idx, score: neighborScore };
    });
    const maxScore = Math.max(0, ...ranked.map((r) => r.score));
    const chosen =
      maxScore > 0
        ? ranked
            .slice()
            .sort((a, b) => b.score - a.score || a.idx - b.idx)
            .slice(0, PDF_SCAN_BUDGET)
        : ranked.slice(0, PDF_SCAN_BUDGET);
    for (const item of chosen) renderSet.add(item.idx);
  }

  const images: { page: number; url: string }[] = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-pages-"));
  let skippedScanCount = 0;
  try {
    const bodyText = targetIndices
      .map((idx) => {
        const s = pages[idx];
        const pageNum = idx + 1;
        if (s.trim()) return "【PDF 第 " + pageNum + " 页】\n" + s;
        if (!renderSet.has(idx)) {
          skippedScanCount++;
          return (
            "【PDF 第 " +
            pageNum +
            " 页：扫描页未渲染，可在附件旁填写页码范围分段精读】"
          );
        }
        const n = String(pageNum),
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
          page: pageNum,
          url:
            "data:image/jpeg;base64," +
            fs.readFileSync(prefix + ".jpg").toString("base64"),
        });
        return "【PDF 第 " + n + " 页：见附图】";
      })
      .join("\n");
    const notice =
      allowed || skippedScanCount > 0
        ? `【PDF 处理说明：共 ${totalPages} 页，${allowed ? `本次读取第 ${formatPages(targetIndices.map((i) => i + 1))} 页，` : ""}已渲染其中 ${images.length} 个扫描页${images.length ? `（第 ${formatPages(images.map((im) => im.page))} 页）` : ""}；${skippedScanCount ? `另有 ${skippedScanCount} 个扫描页未渲染，可在附件旁指定页码区间继续导入` : "已包含所选范围全部内容"}】\n`
        : "";
    return { text: notice + bodyText, images };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

type SlideImageMeta = {
  number: number;
  name: string;
  hash: string;
  size: number;
  ext: string;
};
type SlideMeta = {
  slide: number;
  text: string;
  notes: string;
  images: SlideImageMeta[];
};
type ExtractedOffice =
  | { kind: "pptx"; totalSlides: number; slides: SlideMeta[] }
  | { kind: "other"; text: string; images: [] };

export function documentText(
  file: string,
  query = "",
  pageSpec?: string,
) {
  const ext = path.extname(file).toLowerCase();
  const convert: Record<string, string> = {
    ".doc": "docx",
    ".ppt": "pptx",
    ".xls": "xlsx",
  };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "note-office-"));
  try {
    if (convert[ext]) file = convertOffice(file, tmp, convert[ext]);
    const extracted = JSON.parse(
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
    ) as ExtractedOffice;

    if (extracted.kind !== "pptx") {
      return { text: extracted.text, images: [] as { slide: number; number: number; url: string }[] };
    }

    const allowed = parsePageSpec(pageSpec, extracted.totalSlides);
    const targetSlides = allowed
      ? extracted.slides.filter((s) => allowed.has(s.slide))
      : extracted.slides;

    const hashSlides = new Map<string, Set<number>>();
    for (const s of targetSlides) {
      for (const img of s.images) {
        let set = hashSlides.get(img.hash);
        if (!set) {
          set = new Set<number>();
          hashSlides.set(img.hash, set);
        }
        set.add(s.slide);
      }
    }

    const seenTemplateHashes = new Set<string>();
    let dedupedCount = 0;
    let candidates: Array<SlideImageMeta & { slide: number }> = [];
    for (const s of targetSlides) {
      for (const img of s.images) {
        if ((hashSlides.get(img.hash)?.size ?? 0) >= 3) {
          if (seenTemplateHashes.has(img.hash)) {
            dedupedCount++;
            continue;
          }
          seenTemplateHashes.add(img.hash);
        }
        candidates.push({ slide: s.slide, ...img });
      }
    }

    if (candidates.length > PPT_IMAGE_BUDGET) {
      const seenAnyHash = new Set<string>();
      const next: typeof candidates = [];
      for (const c of candidates) {
        if (seenAnyHash.has(c.hash)) {
          dedupedCount++;
          continue;
        }
        seenAnyHash.add(c.hash);
        next.push(c);
      }
      candidates = next;
    }

    let selectedCandidates = candidates;
    let omittedImageCount = 0;
    if (candidates.length > PPT_IMAGE_BUDGET) {
      const baseScores = scoreTextsBm25(
        targetSlides.map((s) => [s.text, s.notes].filter(Boolean).join("\n")),
        query,
      );
      const slideScoreByNum = new Map<number, number>();
      for (let idx = 0; idx < targetSlides.length; idx++) {
        const combined =
          baseScores[idx] +
          0.25 * (baseScores[idx - 1] ?? 0) +
          0.25 * (baseScores[idx + 1] ?? 0);
        slideScoreByNum.set(targetSlides[idx].slide, combined);
      }
      const maxBaseScore = Math.max(0, ...baseScores);
      if (maxBaseScore > 0) {
        selectedCandidates = candidates
          .map((c) => ({
            c,
            score:
              (slideScoreByNum.get(c.slide) ?? 0) -
              (c.size < 1200 ? 0.5 : 0),
          }))
          .sort(
            (a, b) =>
              b.score - a.score ||
              a.c.slide - b.c.slide ||
              a.c.number - b.c.number,
          )
          .slice(0, PPT_IMAGE_BUDGET)
          .map((x) => x.c);
      } else {
        selectedCandidates = Array.from(
          { length: PPT_IMAGE_BUDGET },
          (_, k) =>
            candidates[Math.floor((k * candidates.length) / PPT_IMAGE_BUDGET)],
        );
      }
      omittedImageCount = candidates.length - selectedCandidates.length;
      selectedCandidates.sort(
        (a, b) => a.slide - b.slide || a.number - b.number,
      );
    }

    const decodedCache = new Map<string, string>();
    const decodedImages: { slide: number; number: number; url: string }[] = [];
    const failedBySlide = new Map<
      number,
      Array<{ number: number; ext: string }>
    >();
    let firstDecodeError: Error | undefined;
    let failedCount = 0;

    for (const img of selectedCandidates) {
      try {
        let url = decodedCache.get(img.name);
        if (!url) {
          const decoded = imageUrl(
            img.name,
            fs.readFileSync(path.join(tmp, img.name)),
            true,
          );
          if (!decoded) throw Error("图片解码器没有返回预览");
          url = decoded;
          decodedCache.set(img.name, url);
        }
        decodedImages.push({ slide: img.slide, number: img.number, url });
      } catch (error) {
        failedCount++;
        const wrapped = Error(
          `幻灯片 ${img.slide} 的第 ${img.number} 张图片（${img.ext || "未知格式"}）读取失败：${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
        firstDecodeError ??= wrapped;
        const arr = failedBySlide.get(img.slide) ?? [];
        arr.push({ number: img.number, ext: img.ext });
        failedBySlide.set(img.slide, arr);
      }
    }

    const allTextEmpty = targetSlides.every(
      (s) => !s.text.trim() && !s.notes.trim(),
    );
    if (allTextEmpty && decodedImages.length === 0 && firstDecodeError) {
      throw firstDecodeError;
    }

    const slideBlocks = targetSlides.map((s) => {
      const parts = [`【幻灯片 ${s.slide}】`];
      if (s.text.trim()) parts.push(s.text.trim());
      if (s.notes.trim()) parts.push("【讲者备注】\n" + s.notes.trim());
      for (const fail of failedBySlide.get(s.slide) ?? []) {
        parts.push(
          `【幻灯片 ${s.slide} 图片 ${fail.number}（${fail.ext || "未知格式"}）未能解码，请核对原课件】`,
        );
      }
      return parts.join("\n");
    });

    const noticeParts: string[] = [];
    if (
      allowed ||
      dedupedCount > 0 ||
      omittedImageCount > 0 ||
      failedCount > 0
    ) {
      noticeParts.push(`共 ${extracted.totalSlides} 页`);
      if (allowed) {
        noticeParts.push(
          `本次读取第 ${formatPages(targetSlides.map((s) => s.slide))} 页`,
        );
      }
      if (dedupedCount > 0) {
        noticeParts.push(`自动去重跨页重复图 ${dedupedCount} 张`);
      }
      if (omittedImageCount > 0) {
        const readSlides = formatPages(decodedImages.map((i) => i.slide));
        noticeParts.push(
          `按任务相关性精读 ${decodedImages.length} 张配图${readSlides ? `（涉及第 ${readSlides} 页）` : ""}，其余 ${omittedImageCount} 张配图仅保留所在页文字`,
        );
      }
      if (failedCount > 0) {
        noticeParts.push(`另有 ${failedCount} 张特殊格式图片未能解码并已标注占位`);
      }
    }
    const header = noticeParts.length
      ? `【课件处理说明：${noticeParts.join("；")}】\n`
      : "";
    return {
      text: header + slideBlocks.join("\n"),
      images: decodedImages,
    };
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
