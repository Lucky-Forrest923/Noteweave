import fs from "node:fs";
import path from "node:path";
import { atomic, inside, state, terms } from "./vault.ts";

export type SearchHit = { path: string; score: number; excerpt: string };

type SectionChunk = {
  heading: string;
  text: string;
  isTrigger: boolean;
  charStart: number;
  charEnd: number;
};

type IndexedDoc = {
  path: string;
  mtimeMs: number;
  size: number;
  title: string;
  aliases: string[];
  tags: string[];
  triggers: string[];
  links: string[];
  sections: SectionChunk[];
};

type IndexFile = {
  version: number;
  docs: Record<string, IndexedDoc>;
};

const INDEX_VERSION = 1;
const TRIGGER_RE =
  /适用条件|何时使用|触发条件|使用场景|题型特征|症状|常见报错|约束条件|前提条件|when to use/i;

const memoryIndexCache = new Map<string, Map<string, IndexedDoc>>();

function parseListField(val: string): string[] {
  const clean = val.trim();
  if (!clean) return [];
  if (clean.startsWith("[") && clean.endsWith("]")) {
    return clean
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim().replace(/^['"#]+|['"]$/g, ""))
      .filter(Boolean);
  }
  return [clean.replace(/^['"#]+|['"]$/g, "")].filter(Boolean);
}

function indexMarkdown(rel: string, raw: string, mtimeMs: number, size: number): IndexedDoc {
  let title = "";
  const aliases: string[] = [];
  const tags = new Set<string>();
  const triggers: string[] = [];
  const links = new Set<string>();
  let bodyStartLine = 0;
  let bodyStartOffset = 0;

  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    bodyStartOffset = fmMatch[0].length;
    bodyStartLine = fmMatch[0].split(/\r?\n/).length - 1;
    let activeList: "tags" | "aliases" | "triggers" | null = null;
    for (const line of fmMatch[1].split(/\r?\n/)) {
      const titleMatch = line.match(/^title\s*:\s*(.+)$/i);
      if (titleMatch) {
        title = titleMatch[1].trim().replace(/^['"]|['"]$/g, "");
        activeList = null;
        continue;
      }
      const listHeader = line.match(
        /^(tags|aliases|triggers|when_to_use|symptoms|适用场景)\s*:\s*(.*)$/i,
      );
      if (listHeader) {
        const key = listHeader[1].toLowerCase();
        const kind =
          key === "tags"
            ? "tags"
            : key === "aliases"
              ? "aliases"
              : "triggers";
        const val = listHeader[2].trim();
        if (!val) {
          activeList = kind;
        } else {
          activeList = null;
          for (const item of parseListField(val)) {
            if (kind === "tags") tags.add(item);
            else if (kind === "aliases") aliases.push(item);
            else triggers.push(item);
          }
        }
        continue;
      }
      if (activeList) {
        const item = line.match(/^\s*-\s+(.+)$/);
        if (item) {
          const clean = item[1].trim().replace(/^['"#]+|['"]$/g, "");
          if (clean) {
            if (activeList === "tags") tags.add(clean);
            else if (activeList === "aliases") aliases.push(clean);
            else triggers.push(clean);
          }
          continue;
        }
        if (line.trim()) activeList = null;
      }
    }
  }

  const lineSpans: { text: string; start: number; end: number }[] = [];
  const nlRe = /\r?\n/g;
  let pos = 0;
  let m: RegExpExecArray | null;
  while ((m = nlRe.exec(raw)) !== null) {
    lineSpans.push({ text: raw.slice(pos, m.index), start: pos, end: m.index });
    pos = m.index + m[0].length;
  }
  if (pos <= raw.length) {
    lineSpans.push({ text: raw.slice(pos), start: pos, end: raw.length });
  }

  const sections: SectionChunk[] = [];
  let fence: string | null = null;
  let curHeading = "";
  let curStart = bodyStartOffset;
  let curTrigger = false;

  for (let i = bodyStartLine; i < lineSpans.length; i++) {
    const { text, start } = lineSpans[i];
    const fenceMatch = text.match(/^\s*(```+|~~~+)/);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!fence) fence = marker;
      else if (fence === marker) fence = null;
      continue;
    }
    if (!fence) {
      const h = text.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (h) {
        if (start > curStart) {
          const chunkText = raw.slice(curStart, start).trim();
          if (chunkText) {
            sections.push({
              heading: curHeading,
              text: chunkText,
              isTrigger: curTrigger,
              charStart: curStart,
              charEnd: start,
            });
          }
        }
        const hTitle = h[2].trim();
        if (!title) title = hTitle;
        curHeading = hTitle;
        curStart = start;
        curTrigger = TRIGGER_RE.test(hTitle);
      }

      const scrubbed = text.replace(/`[^`]*`/g, "");
      for (const tm of scrubbed.matchAll(
        /(?:^|[\s(（])#([\p{Script=Han}A-Za-z_][\p{Script=Han}A-Za-z0-9_/-]*)/gu,
      )) {
        if (!/^[0-9a-f]{3,8}$/i.test(tm[1])) tags.add(tm[1]);
      }
      for (const wm of scrubbed.matchAll(
        /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g,
      )) {
        const target = wm[1].trim();
        if (target) links.add(target);
      }
      for (const mm of scrubbed.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const href = mm[1].trim().split("#")[0].split("?")[0];
        if (
          href &&
          !/^(?:https?|mailto|file|data):/i.test(href) &&
          !href.includes("note-sources/")
        ) {
          let decoded = href;
          try {
            decoded = decodeURIComponent(href);
          } catch {
            // Keep raw href when percent-encoding is malformed.
          }
          if (decoded.endsWith(".md")) links.add(decoded);
        }
      }
      if (!curTrigger && TRIGGER_RE.test(text)) {
        triggers.push(text.trim().slice(0, 200));
      }
    }
  }

  if (raw.length > curStart) {
    const tailText = raw.slice(curStart).trim();
    if (tailText) {
      sections.push({
        heading: curHeading,
        text: tailText,
        isTrigger: curTrigger,
        charStart: curStart,
        charEnd: raw.length,
      });
    }
  }
  if (!sections.length && raw.trim()) {
    sections.push({
      heading: title,
      text: raw,
      isTrigger: false,
      charStart: 0,
      charEnd: raw.length,
    });
  }

  return {
    path: rel,
    mtimeMs,
    size,
    title: title || path.posix.basename(rel, ".md"),
    aliases,
    tags: [...tags],
    triggers,
    links: [...links],
    sections,
  };
}

function walkVaultMarkdown(root: string, dir: string): { rel: string; full: string; mtimeMs: number; size: number }[] {
  const out: { rel: string; full: string; mtimeMs: number; size: number }[] = [];
  function visit(current: string) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (
        entry.name.startsWith(".") ||
        entry.isSymbolicLink() ||
        entry.name === "note-sources"
      ) {
        continue;
      }
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
      const stat = fs.statSync(full);
      out.push({
        rel: path.relative(root, full).split(path.sep).join("/"),
        full,
        mtimeMs: stat.mtimeMs,
        size: stat.size,
      });
    }
  }
  visit(dir);
  return out;
}

function loadAndRefreshIndex(
  root: string,
  allFiles: { rel: string; full: string; mtimeMs: number; size: number }[],
): Map<string, IndexedDoc> {
  let cache = memoryIndexCache.get(root);
  const indexPath = state(root, "index.json");
  if (!cache) {
    cache = new Map<string, IndexedDoc>();
    if (fs.existsSync(indexPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(indexPath, "utf8")) as IndexFile;
        if (parsed.version === INDEX_VERSION && parsed.docs) {
          for (const [k, v] of Object.entries(parsed.docs)) {
            cache.set(k, v);
          }
        }
      } catch {
        // Rebuild corrupted index cleanly.
      }
    }
    memoryIndexCache.set(root, cache);
  }

  let dirty = false;
  const activeSet = new Set<string>();
  for (const file of allFiles) {
    activeSet.add(file.rel);
    const existing = cache.get(file.rel);
    if (
      !existing ||
      existing.mtimeMs !== file.mtimeMs ||
      existing.size !== file.size
    ) {
      const raw = fs.readFileSync(file.full, "utf8");
      cache.set(file.rel, indexMarkdown(file.rel, raw, file.mtimeMs, file.size));
      dirty = true;
    }
  }
  for (const cachedPath of [...cache.keys()]) {
    if (!activeSet.has(cachedPath)) {
      cache.delete(cachedPath);
      dirty = true;
    }
  }

  if (dirty && allFiles.length > 0) {
    try {
      const docs: Record<string, IndexedDoc> = {};
      for (const [k, v] of cache.entries()) docs[k] = v;
      atomic(
        indexPath,
        JSON.stringify({ version: INDEX_VERSION, docs }),
      );
    } catch {
      // Non-fatal if index cache cannot be persisted.
    }
  }
  return cache;
}

function termCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const tokens = text.toLowerCase().match(/[a-z0-9_]+|\p{Script=Han}+/gu) ?? [];
  for (const tok of tokens) {
    if (/\p{Script=Han}/u.test(tok)) {
      for (const ch of tok) counts.set(ch, (counts.get(ch) ?? 0) + 1);
      for (let i = 0; i < tok.length - 1; i++) {
        const bg = tok.slice(i, i + 2);
        counts.set(bg, (counts.get(bg) ?? 0) + 1);
      }
    } else {
      counts.set(tok, (counts.get(tok) ?? 0) + 1);
    }
  }
  return counts;
}

function bm25(
  needles: Set<string>,
  tfMap: Map<string, number>,
  docLen: number,
  avgLen: number,
  idf: Map<string, number>,
): number {
  if (!docLen || !needles.size) return 0;
  const k1 = 1.2;
  const b = 0.75;
  let score = 0;
  for (const term of needles) {
    const tf = tfMap.get(term) ?? 0;
    if (!tf) continue;
    const weight = term.length > 1 ? 1.5 : 0.4;
    const denom = tf + k1 * (1 - b + (b * docLen) / Math.max(1, avgLen));
    score += (idf.get(term) ?? 1) * weight * ((tf * (k1 + 1)) / denom);
  }
  return score;
}

function pickVerbatimExcerpt(
  raw: string,
  section: SectionChunk | undefined,
  needles: Set<string>,
): string {
  const region = section
    ? raw.slice(section.charStart, section.charEnd)
    : raw;
  let bestScore = -1;
  let bestLine = "";
  for (const line of region.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "---") continue;
    let score = 0;
    for (const tok of terms(line)) {
      if (needles.has(tok)) score += tok.length > 1 ? 3 : 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = line.slice(0, 240);
    }
  }
  if (bestLine) return bestLine;
  const fallback = raw
    .split(/\r?\n/)
    .find((l) => l.trim().length > 0 && l.trim() !== "---");
  return fallback ? fallback.slice(0, 240) : "";
}

export function searchVault(
  root: string,
  query: string,
  scope?: string,
): SearchHit[] {
  if (
    scope
      ?.split("/")
      .some((part) => part.startsWith(".") || part === "note-sources")
  ) {
    throw Error("请选择笔记子目录");
  }
  const dir = scope ? inside(root, scope) : root;
  const scopedFiles = walkVaultMarkdown(root, dir);

  if (!query.trim()) {
    return scopedFiles
      .map((f) => ({ path: f.rel, score: f.mtimeMs, excerpt: "" }))
      .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
      .slice(0, 12);
  }

  const allVaultFiles = scope ? walkVaultMarkdown(root, root) : scopedFiles;
  const index = loadAndRefreshIndex(root, allVaultFiles);
  const docs = scopedFiles
    .map((f) => index.get(f.rel))
    .filter((d): d is IndexedDoc => Boolean(d));

  if (!docs.length) return [];

  const needles = terms(query);
  const phrases =
    query.toLowerCase().match(/[a-z0-9_]{2,}|\p{Script=Han}{2,}/gu) ?? [];

  const docFreq = new Map<string, number>();
  const fullMaps = docs.map((doc) => {
    const allText = [
      doc.path,
      doc.title,
      doc.aliases.join(" "),
      doc.tags.join(" "),
      doc.triggers.join(" "),
      ...doc.sections.map((s) => s.text),
    ].join("\n");
    const m = termCounts(allText);
    for (const term of needles) {
      if (m.has(term)) docFreq.set(term, (docFreq.get(term) ?? 0) + 1);
    }
    return { doc, m, len: allText.length };
  });

  const N = docs.length;
  const idf = new Map<string, number>();
  for (const term of needles) {
    const df = docFreq.get(term) ?? 0;
    idf.set(term, Math.log(1 + (N - df + 0.5) / (df + 0.5)));
  }

  const avgSectionLen = Math.max(
    40,
    docs.reduce(
      (acc, d) =>
        acc + d.sections.reduce((sAcc, s) => sAcc + s.text.length, 0) / Math.max(1, d.sections.length),
      0,
    ) / N,
  );
  const avgTriggerLen = Math.max(
    20,
    docs.reduce((acc, d) => acc + d.triggers.join(" ").length, 0) / N,
  );

  const directScores = new Map<string, { score: number; bestSection?: SectionChunk }>();
  for (const { doc } of fullMaps) {
    const headerBlob = [doc.path, doc.title, ...doc.aliases].join(" ");
    const pathTitleScore = bm25(needles, termCounts(headerBlob), headerBlob.length, 48, idf);

    const tagBlob = doc.tags.join(" ");
    const tagScore = bm25(needles, termCounts(tagBlob), tagBlob.length, 24, idf);

    const triggerBlob = [
      ...doc.triggers,
      ...doc.sections.filter((s) => s.isTrigger).map((s) => s.text),
    ].join("\n");
    const triggerScore = bm25(
      needles,
      termCounts(triggerBlob),
      triggerBlob.length,
      avgTriggerLen,
      idf,
    );

    let bestSection: SectionChunk | undefined;
    let bestSecScore = 0;
    for (const sec of doc.sections) {
      let sScore = bm25(
        needles,
        termCounts(sec.text),
        sec.text.length,
        avgSectionLen,
        idf,
      );
      const lowerSec = sec.text.toLowerCase();
      for (const phrase of phrases) {
        if (lowerSec.includes(phrase)) sScore += 4;
      }
      if (sScore > bestSecScore) {
        bestSecScore = sScore;
        bestSection = sec;
      }
    }

    let phraseBonus = 0;
    const lowerHeader = headerBlob.toLowerCase();
    for (const phrase of phrases) {
      if (lowerHeader.includes(phrase)) phraseBonus += 6;
    }

    const totalDirect =
      2.5 * pathTitleScore +
      2.0 * tagScore +
      2.8 * triggerScore +
      bestSecScore +
      phraseBonus;

    directScores.set(doc.path, { score: totalDirect, bestSection });
  }

  // Build 1-hop spreading activation graph inside scoped docs
  const scopedSet = new Set(docs.map((d) => d.path));
  const stemToPaths = new Map<string, string[]>();
  const tagToPaths = new Map<string, string[]>();
  for (const doc of docs) {
    const stem = path.posix.basename(doc.path, ".md").toLowerCase();
    const list = stemToPaths.get(stem) ?? [];
    list.push(doc.path);
    stemToPaths.set(stem, list);
    for (const tag of doc.tags) {
      const key = tag.toLowerCase();
      const tList = tagToPaths.get(key) ?? [];
      tList.push(doc.path);
      tagToPaths.set(key, tList);
    }
  }

  const outgoing = new Map<string, Set<string>>();
  const backlinks = new Map<string, Set<string>>();
  for (const doc of docs) {
    const outSet = new Set<string>();
    for (const rawTarget of doc.links) {
      const clean = rawTarget.replaceAll("\\", "/").replace(/^\/+/, "");
      let resolved: string | undefined;
      if (clean.endsWith(".md")) {
        const joined = path.posix.normalize(
          path.posix.join(path.posix.dirname(doc.path), clean),
        );
        if (scopedSet.has(joined)) resolved = joined;
        else if (scopedSet.has(clean)) resolved = clean;
      } else {
        const withExt = clean + ".md";
        if (scopedSet.has(withExt)) resolved = withExt;
        else {
          const fromDir = path.posix.normalize(
            path.posix.join(path.posix.dirname(doc.path), withExt),
          );
          if (scopedSet.has(fromDir)) resolved = fromDir;
          else {
            const stem = path.posix.basename(clean).toLowerCase();
            resolved = stemToPaths.get(stem)?.[0];
          }
        }
      }
      if (resolved && resolved !== doc.path) {
        outSet.add(resolved);
        const rev = backlinks.get(resolved) ?? new Set<string>();
        rev.add(doc.path);
        backlinks.set(resolved, rev);
      }
    }
    outgoing.set(doc.path, outSet);
  }

  const seeds = [...directScores.entries()]
    .filter(([, v]) => v.score > 0)
    .sort((a, b) => b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, 5);

  const activationBoost = new Map<string, number>();
  for (const [seedPath, seedInfo] of seeds) {
    const seedDoc = index.get(seedPath);
    for (const target of outgoing.get(seedPath) ?? []) {
      activationBoost.set(
        target,
        (activationBoost.get(target) ?? 0) + 0.32 * seedInfo.score,
      );
    }
    for (const source of backlinks.get(seedPath) ?? []) {
      activationBoost.set(
        source,
        (activationBoost.get(source) ?? 0) + 0.24 * seedInfo.score,
      );
    }
    for (const tag of seedDoc?.tags ?? []) {
      const peers = tagToPaths.get(tag.toLowerCase()) ?? [];
      if (peers.length > 1 && peers.length <= 5) {
        for (const peer of peers) {
          if (peer !== seedPath) {
            activationBoost.set(
              peer,
              (activationBoost.get(peer) ?? 0) + 0.15 * seedInfo.score,
            );
          }
        }
      }
    }
  }

  const hits: { path: string; score: number; bestSection?: SectionChunk }[] = [];
  for (const doc of docs) {
    const direct = directScores.get(doc.path)!;
    const boost = activationBoost.get(doc.path) ?? 0;
    const total = direct.score + boost;
    if (total > 0) {
      hits.push({
        path: doc.path,
        score: Number(total.toFixed(4)),
        bestSection: direct.bestSection,
      });
    }
  }

  const top = hits
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 12);

  return top.map((item) => {
    const raw = fs.readFileSync(path.join(root, item.path), "utf8");
    return {
      path: item.path,
      score: item.score,
      excerpt: pickVerbatimExcerpt(raw, item.bestSection, needles),
    };
  });
}

export function selectPassagesBm25(text: string, query: string): string {
  if (text.length <= 65000) return text;
  const needles = terms(query);
  const phrases =
    query.toLowerCase().match(/[a-z0-9_]{2,}|\p{Script=Han}{2,}/gu) ?? [];
  const pieces: { i: number; body: string; tf: Map<string, number>; score: number }[] = [];
  const df = new Map<string, number>();

  for (let i = 0; i < text.length; i += 2200) {
    const body = text.slice(i, i + 2400);
    const tf = termCounts(body);
    for (const term of needles) {
      if (tf.has(term)) df.set(term, (df.get(term) ?? 0) + 1);
    }
    pieces.push({ i, body, tf, score: 0 });
  }

  const N = pieces.length;
  const idf = new Map<string, number>();
  for (const term of needles) {
    const docFreq = df.get(term) ?? 0;
    idf.set(term, Math.log(1 + (N - docFreq + 0.5) / (docFreq + 0.5)));
  }
  const avgLen =
    pieces.reduce((acc, p) => acc + p.body.length, 0) / Math.max(1, N);

  for (const piece of pieces) {
    let score = bm25(needles, piece.tf, piece.body.length, avgLen, idf);
    const lower = piece.body.toLowerCase();
    for (const phrase of phrases) {
      if (lower.includes(phrase)) score += 4;
    }
    piece.score = score;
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
