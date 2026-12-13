import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { createTwoFilesPatch } from "diff";

export type SessionMeta = {
  name: string;
  turnCount: number;
  hasLesson: boolean;
  lessonCompleted: boolean;
  updatedAt: number;
};

export type ProposalSummary = {
  id: string;
  target: string;
  reason: string;
  exportOnly: boolean;
  destination?: string;
  status: "ready" | "applied" | "stale" | "export";
  updatedAt: number;
};

export type MemoryEntry = {
  id: string;
  scope: string;
  rule: string;
  category?: string;
  updatedAt?: string;
};

export type VaultTree = { dirs: string[]; notes: string[] };

export type LessonStep = { explanation: string; question: string };
export type LessonRecord = {
  session: string;
  goal: string;
  sources: { path: string; text?: string }[];
  step: LessonStep;
  exchanges: { answer: string; step: LessonStep }[];
};

export type TurnRecord = {
  id?: string;
  session: string;
  time: string;
  question: string;
  answer: string;
  citations: { path: string; quote: string }[];
  sources?: string[];
  tool?: string;
};

const UUID_RE = /^[a-f0-9-]{36}$/;
const UUID_JSON_RE = /^[a-f0-9-]{36}\.json$/;
const HASH64_RE = /^[a-f0-9]{64}$/;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PASTE_BYTES = 32 * 1024 * 1024;

export const hashText = (data: string | Buffer): string =>
  createHash("sha256").update(data).digest("hex");

function encodeLinkSegment(segment: string): string {
  return encodeURIComponent(segment)
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as NodeJS.ErrnoException).code === "ENOENT"
  );
}

export async function resolveVaultRoot(vaultPath: string): Promise<string> {
  if (!vaultPath || !vaultPath.trim()) throw Error("请先选择笔记库");
  const root = await fs.realpath(vaultPath);
  const st = await fs.stat(root);
  if (!st.isDirectory()) throw Error("笔记库必须为目录");
  return root;
}

export async function insideLocal(root: string, rel: string): Promise<string> {
  if (
    !rel ||
    path.isAbsolute(rel) ||
    rel.includes("\\") ||
    (process.platform === "win32" && rel.includes(":")) ||
    rel.split(/[\\/]/).some((s) => !s || s === ".." || s === ".")
  ) {
    throw Error("非法相对路径 " + rel);
  }
  let full = root;
  for (const part of rel.split("/")) {
    full = path.join(full, part);
    try {
      const st = await fs.lstat(full);
      if (st.isSymbolicLink()) throw Error("路径含符号链接 " + rel);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  return full;
}

export async function noteLocal(root: string, rel: string): Promise<string> {
  if (
    !rel.endsWith(".md") ||
    rel.split("/").some((p) => p.startsWith(".")) ||
    rel.startsWith("note-sources/")
  ) {
    throw Error("需要库内 Markdown 路径");
  }
  return insideLocal(root, rel);
}

export async function stateLocal(root: string, rel: string): Promise<string> {
  return insideLocal(root, ".note-agent/" + rel);
}

export async function byIdLocal(
  root: string,
  group: string,
  id: string,
): Promise<string> {
  if (!UUID_RE.test(id)) throw Error("无效 ID");
  return stateLocal(root, group + "/" + id + ".json");
}

export async function atomicWrite(
  file: string,
  data: string | Buffer,
): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  let mode = 0o600;
  try {
    mode = (await fs.stat(file)).mode;
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  try {
    await fs.writeFile(tmp, data, { flag: "wx", mode });
    await fs.rename(tmp, file);
  } finally {
    await fs.rm(tmp, { force: true });
  }
}

async function readNoteOrNull(
  root: string,
  rel: string,
): Promise<string | null> {
  const file = await noteLocal(root, rel);
  try {
    return await fs.readFile(file, "utf8");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function readJsonFile<T>(file: string): Promise<T> {
  return JSON.parse(await fs.readFile(file, "utf8")) as T;
}

async function readRecordsWithMeta<T extends { id?: string }>(
  root: string,
  group: string,
): Promise<Array<{ id: string; file: string; mtimeMs: number; data: T }>> {
  const dir = await stateLocal(root, group);
  let names: string[];
  try {
    names = await fs.readdir(dir);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  const matched = names.filter((n) => UUID_JSON_RE.test(n));
  const items = await Promise.all(
    matched.map(async (n) => {
      const file = path.join(dir, n);
      try {
        const [raw, st] = await Promise.all([
          fs.readFile(file, "utf8"),
          fs.stat(file),
        ]);
        const data = JSON.parse(raw) as T;
        const id = typeof data.id === "string" ? data.id : n.slice(0, -5);
        return { id, file, mtimeMs: st.mtimeMs, data };
      } catch {
        return null;
      }
    }),
  );
  return items.filter(
    (item): item is NonNullable<typeof item> => item !== null,
  );
}

async function saveRecord(
  root: string,
  group: string,
  value: object,
): Promise<string> {
  const id = randomUUID();
  const file = await stateLocal(root, group + "/" + id + ".json");
  await atomicWrite(file, JSON.stringify({ id, ...value }, null, 2));
  return id;
}

export async function treeLocal(root: string): Promise<VaultTree> {
  const dirs: string[] = [];
  const notes: string[] = [];

  async function visit(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const subdirs: string[] = [];
    for (const e of entries) {
      if (
        e.name.startsWith(".") ||
        e.isSymbolicLink() ||
        e.name === "note-sources"
      ) {
        continue;
      }
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (e.isDirectory()) {
        dirs.push(rel);
        subdirs.push(full);
      } else if (e.isFile() && e.name.endsWith(".md")) {
        notes.push(rel);
      }
    }
    if (subdirs.length) {
      await Promise.all(subdirs.map((sub) => visit(sub)));
    }
  }

  await visit(root);
  dirs.sort((a, b) => a.localeCompare(b, "zh-CN"));
  notes.sort((a, b) => a.localeCompare(b, "zh-CN"));
  return { dirs, notes };
}

export async function historyLocal(
  root: string,
  session: string,
): Promise<TurnRecord[]> {
  const rows = await readRecordsWithMeta<TurnRecord>(root, "turns");
  return rows
    .map((r) => r.data)
    .filter((t) => t.session === session)
    .sort((a, b) => a.time.localeCompare(b.time));
}

export async function lessonLocal(
  root: string,
  session: string,
): Promise<LessonRecord | null> {
  const dir = await stateLocal(root, "lessons/" + hashText(session));
  const first = path.join(dir, "0.json");
  let start: Omit<LessonRecord, "exchanges">;
  try {
    start = await readJsonFile<Omit<LessonRecord, "exchanges">>(first);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  const exchanges: { answer: string; step: LessonStep }[] = [];
  while (true) {
    const nextFile = path.join(dir, `${exchanges.length + 1}.json`);
    try {
      exchanges.push(
        await readJsonFile<{ answer: string; step: LessonStep }>(nextFile),
      );
    } catch (error) {
      if (isNotFound(error)) break;
      throw error;
    }
  }
  return { ...start, exchanges };
}

async function scanLessonsMeta(root: string): Promise<
  Array<{
    name: string;
    dir: string;
    completed: boolean;
    updatedAt: number;
  }>
> {
  const parent = await stateLocal(root, "lessons");
  let names: string[];
  try {
    names = await fs.readdir(parent);
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  const hashed = names.filter((n) => HASH64_RE.test(n));
  const results = await Promise.all(
    hashed.map(async (name) => {
      const dir = path.join(parent, name);
      const first = path.join(dir, "0.json");
      try {
        const [opening, files] = await Promise.all([
          readJsonFile<{ session: string; step: LessonStep }>(first),
          fs.readdir(dir),
        ]);
        const stepIndices = files
          .map((f) => f.match(/^(\d+)\.json$/))
          .filter((m): m is RegExpMatchArray => m !== null)
          .map((m) => Number(m[1]))
          .sort((a, b) => a - b);
        const lastIdx = stepIndices.at(-1) ?? 0;
        const lastFile = path.join(dir, `${lastIdx}.json`);
        const [lastData, st] = await Promise.all([
          lastIdx === 0
            ? Promise.resolve(opening)
            : readJsonFile<{ step: LessonStep }>(lastFile),
          fs.stat(lastFile),
        ]);
        return {
          name: opening.session,
          dir,
          completed: lastData.step?.question === "",
          updatedAt: st.mtimeMs,
        };
      } catch {
        return null;
      }
    }),
  );
  return results.filter(
    (item): item is NonNullable<typeof item> => item !== null,
  );
}

export async function sessionsMetaLocal(root: string): Promise<SessionMeta[]> {
  const [turnRows, lessonRows] = await Promise.all([
    readRecordsWithMeta<TurnRecord>(root, "turns"),
    scanLessonsMeta(root),
  ]);
  const map = new Map<string, SessionMeta>();
  const ensure = (name: string): SessionMeta => {
    let entry = map.get(name);
    if (!entry) {
      entry = {
        name,
        turnCount: 0,
        hasLesson: false,
        lessonCompleted: false,
        updatedAt: 0,
      };
      map.set(name, entry);
    }
    return entry;
  };
  for (const row of turnRows) {
    if (!row.data.session) continue;
    const entry = ensure(row.data.session);
    entry.turnCount += 1;
    const ts = Date.parse(row.data.time);
    const updated = Number.isFinite(ts) ? ts : row.mtimeMs;
    if (updated > entry.updatedAt) entry.updatedAt = updated;
  }
  for (const l of lessonRows) {
    if (!l.name) continue;
    const entry = ensure(l.name);
    entry.hasLesson = true;
    entry.lessonCompleted = l.completed;
    if (l.updatedAt > entry.updatedAt) entry.updatedAt = l.updatedAt;
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
}

export async function sessionsLocal(root: string): Promise<string[]> {
  const metas = await sessionsMetaLocal(root);
  return metas.map((m) => m.name);
}

export async function styleLocal(root: string): Promise<{ style: string }> {
  const file = await stateLocal(root, "style.md");
  try {
    return { style: await fs.readFile(file, "utf8") };
  } catch (error) {
    if (isNotFound(error)) return { style: "" };
    throw error;
  }
}

export async function saveStyleLocal(
  root: string,
  text: string,
): Promise<{ style: string }> {
  const file = await stateLocal(root, "style.md");
  if (!text.trim()) {
    await fs.rm(file, { force: true });
    return { style: "" };
  }
  const body = text.trim() + "\n";
  await atomicWrite(file, body);
  return { style: body };
}

export async function memoryLocal(root: string): Promise<MemoryEntry[]> {
  const rows = await readRecordsWithMeta<MemoryEntry>(root, "memory");
  return rows
    .map((r) => {
      const parsed =
        typeof r.data.updatedAt === "string"
          ? Date.parse(r.data.updatedAt)
          : NaN;
      const ts = Number.isFinite(parsed) ? parsed : r.mtimeMs;
      return { item: r.data, ts };
    })
    .sort((a, b) => b.ts - a.ts)
    .map((x) => x.item);
}

export async function rememberLocal(
  root: string,
  scope: string,
  rule: string,
): Promise<{ id: string }> {
  if (!rule.trim()) throw Error("请填写记忆内容");
  const id = await saveRecord(root, "memory", {
    scope: scope.trim() || "全局",
    rule,
  });
  return { id };
}

export async function forgetLocal(
  root: string,
  id: string,
): Promise<{ removed: string }> {
  const file = await byIdLocal(root, "memory", id);
  await fs.unlink(file);
  return { removed: id };
}

type StoredProposal = {
  id?: string;
  target: string;
  before: string | null;
  after: string;
  reason: string;
  sources?: string[];
  exportOnly?: boolean;
  destination?: string;
};

function formatProposalPatch(p: StoredProposal): string {
  return createTwoFilesPatch(
    p.before === null ? "/dev/null" : p.target,
    p.target,
    p.before ?? "",
    p.after,
  );
}

export async function proposalsLocal(
  root: string,
): Promise<ProposalSummary[]> {
  const rows = await readRecordsWithMeta<StoredProposal>(root, "proposals");
  const list = await Promise.all(
    rows.map(async (row) => {
      const p = row.data;
      const exportOnly = Boolean(p.exportOnly);
      let status: ProposalSummary["status"] = "export";
      if (!exportOnly) {
        try {
          const cur = await readNoteOrNull(root, p.target);
          if (cur === p.after) status = "applied";
          else if (cur === p.before) status = "ready";
          else status = "stale";
        } catch {
          status = "stale";
        }
      }
      return {
        id: row.id,
        target: p.target,
        reason: p.reason,
        exportOnly,
        destination: p.destination,
        status,
        updatedAt: row.mtimeMs,
      };
    }),
  );
  return list.sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function showProposalLocal(root: string, id: string) {
  const file = await byIdLocal(root, "proposals", id);
  const p = await readJsonFile<StoredProposal>(file);
  return {
    id: p.id ?? id,
    target: p.target,
    reason: p.reason,
    exportOnly: p.exportOnly,
    destination: p.destination,
    diff: formatProposalPatch(p),
  };
}

export async function applyProposalLocal(
  root: string,
  id: string,
): Promise<string> {
  const file = await byIdLocal(root, "proposals", id);
  const p = await readJsonFile<StoredProposal>(file);
  if (p.exportOnly) throw Error("这个提案需使用导出保存");
  const lock = await stateLocal(root, "write.lock");
  await fs.mkdir(path.dirname(lock), { recursive: true });
  const handle = await fs.open(lock, "wx");
  try {
    const before = await readNoteOrNull(root, p.target);
    if (before === p.after) return "已写入 " + p.target;
    if (before !== p.before) throw Error("原页已变化，请重新生成提案");
    await atomicWrite(await noteLocal(root, p.target), p.after);
    return "已写入 " + p.target;
  } finally {
    await handle.close();
    await fs.unlink(lock).catch(() => undefined);
  }
}

export async function exportProposalLocal(
  root: string,
  id: string,
  destination: string,
): Promise<string> {
  if (
    !path.isAbsolute(destination) ||
    path.extname(destination).toLowerCase() !== ".md"
  ) {
    throw Error("请选择 Markdown 文件的保存位置");
  }
  const file = await byIdLocal(root, "proposals", id);
  const p = await readJsonFile<StoredProposal>(file);
  const targetDirectory = p.exportOnly
    ? root
    : path.dirname(await noteLocal(root, p.target));
  let body = p.after;
  for (const source of p.sources ?? []) {
    const original = await insideLocal(root, source);
    const link = path
      .relative(targetDirectory, original)
      .split(path.sep)
      .map(encodeLinkSegment)
      .join("/");
    const relative = path.relative(path.dirname(destination), original);
    const exportedLink = path.isAbsolute(relative)
      ? pathToFileURL(original).href
      : relative.split(path.sep).map(encodeLinkSegment).join("/");
    body = body.replaceAll(
      /(\[素材 \d+\]\()([^\n)]+)\)/g,
      (match, prefix, url) =>
        url === link ? prefix + exportedLink + ")" : match,
    );
  }
  try {
    await fs.writeFile(destination, body, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw Error("文件已存在，请选择其他文件名");
    }
    throw error;
  }
  return "已导出 " + destination;
}

export async function readVaultNoteLocal(
  root: string,
  relPath: string,
): Promise<{ path: string; body: string; updatedAt: number }> {
  const full = await noteLocal(root, relPath);
  try {
    const [body, st] = await Promise.all([
      fs.readFile(full, "utf8"),
      fs.stat(full),
    ]);
    if (!st.isFile()) throw Error("找不到笔记 " + relPath);
    return { path: relPath, body, updatedAt: st.mtimeMs };
  } catch (error) {
    if (isNotFound(error)) throw Error("找不到笔记 " + relPath);
    throw error;
  }
}

export async function renameSessionLocal(
  root: string,
  oldName: string,
  newName: string,
): Promise<{ oldName: string; newName: string }> {
  const from = oldName.trim();
  const to = newName.trim();
  if (!from || !to) throw Error("会话名称不能为空");
  if (to.length > 80) throw Error("会话名称过长（限 80 字）");
  if (from === to) return { oldName: from, newName: to };

  const existing = await sessionsLocal(root);
  if (existing.includes(to)) {
    throw Error("已存在同名会话「" + to + "」");
  }

  const turnRows = await readRecordsWithMeta<TurnRecord>(root, "turns");
  const matchedTurns = turnRows.filter((row) => row.data.session === from);
  const updatedTurns: TurnRecord[] = [];
  for (const row of matchedTurns) {
    const nextTurn: TurnRecord = { ...row.data, session: to };
    await atomicWrite(row.file, JSON.stringify(nextTurn, null, 2));
    updatedTurns.push(nextTurn);
  }

  const oldLessonDir = await stateLocal(root, "lessons/" + hashText(from));
  const newLessonDir = await stateLocal(root, "lessons/" + hashText(to));
  const oldOpeningFile = path.join(oldLessonDir, "0.json");
  let hasOldLesson = false;
  try {
    const opening = await readJsonFile<Record<string, unknown>>(oldOpeningFile);
    hasOldLesson = true;
    await atomicWrite(
      oldOpeningFile,
      JSON.stringify({ ...opening, session: to }),
    );
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  if (hasOldLesson) {
    await fs.rm(newLessonDir, { recursive: true, force: true });
    await fs.mkdir(path.dirname(newLessonDir), { recursive: true });
    await fs.rename(oldLessonDir, newLessonDir);
  }

  const oldSummaryFile = await stateLocal(
    root,
    "summaries/" + hashText(from) + ".json",
  );
  const newSummaryFile = await stateLocal(
    root,
    "summaries/" + hashText(to) + ".json",
  );
  try {
    const saved = await readJsonFile<{
      count: number;
      prefix: string;
      summary: string;
    }>(oldSummaryFile);
    const sortedTurns = updatedTurns
      .slice()
      .sort((a, b) => a.time.localeCompare(b.time));
    const nextPrefix =
      saved.count <= sortedTurns.length
        ? hashText(JSON.stringify(sortedTurns.slice(0, saved.count)))
        : saved.prefix;
    await atomicWrite(
      newSummaryFile,
      JSON.stringify({
        count: saved.count,
        prefix: nextPrefix,
        summary: saved.summary,
      }),
    );
    await fs.rm(oldSummaryFile, { force: true });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }

  return { oldName: from, newName: to };
}

export async function deleteSessionLocal(
  root: string,
  targetName: string,
): Promise<{ deleted: string }> {
  const target = targetName.trim();
  if (!target) throw Error("会话名称不能为空");

  const turnRows = await readRecordsWithMeta<TurnRecord>(root, "turns");
  const toRemove = turnRows.filter((row) => row.data.session === target);
  await Promise.all(
    toRemove.map((row) => fs.rm(row.file, { force: true })),
  );

  const summaryFile = await stateLocal(
    root,
    "summaries/" + hashText(target) + ".json",
  );
  await fs.rm(summaryFile, { force: true });

  const lessonDir = await stateLocal(root, "lessons/" + hashText(target));
  await fs.rm(lessonDir, { recursive: true, force: true });

  return { deleted: target };
}

export async function cleanTempFiles(root: string): Promise<number> {
  const dir = path.join(root, ".note-agent");
  try {
    const st = await fs.lstat(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) return 0;
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
  let removed = 0;

  async function walk(current: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch (error) {
      if (isNotFound(error)) return;
      throw error;
    }
    await Promise.all(
      entries.map(async (e) => {
        if (e.isSymbolicLink()) return;
        const full = path.join(current, e.name);
        if (e.isDirectory()) {
          await walk(full);
        } else if (e.isFile() && e.name.endsWith(".tmp")) {
          await fs.rm(full, { force: true });
          removed += 1;
        }
      }),
    );
  }

  await walk(dir);
  return removed;
}

export async function stageClipboardPng(
  tempDir: string,
  pngBytes: Buffer,
  now = new Date(),
): Promise<string> {
  if (!pngBytes.length) throw Error("剪贴板图片为空");
  if (pngBytes.length > MAX_PASTE_BYTES) {
    throw Error("剪贴板图片超过 32 MB 上限");
  }
  if (!pngBytes.subarray(0, 8).equals(PNG_HEADER)) {
    throw Error("无效的 PNG 图片数据");
  }
  await fs.mkdir(tempDir, { recursive: true });
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getFullYear(),
    pad(now.getMonth() + 1),
    pad(now.getDate()),
    "-",
    pad(now.getHours()),
    pad(now.getMinutes()),
    pad(now.getSeconds()),
  ].join("");
  const filename = `截图-${stamp}-${randomUUID().slice(0, 6)}.png`;
  const target = path.join(tempDir, filename);
  await fs.writeFile(target, pngBytes, { flag: "wx", mode: 0o600 });
  return target;
}
