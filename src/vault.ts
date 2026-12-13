import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createHash, randomUUID } from "node:crypto";

export const hash = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");
export function inside(root: string, rel: string) {
  if (
    !rel ||
    path.isAbsolute(rel) ||
    rel.includes("\\") ||
    (process.platform === "win32" && rel.includes(":")) ||
    rel.split(/[\\/]/).some((s) => !s || s === ".." || s === ".")
  )
    throw Error("非法相对路径 " + rel);
  let full = root;
  for (const part of rel.split("/")) {
    full = path.join(full, part);
    if (fs.lstatSync(full, { throwIfNoEntry: false })?.isSymbolicLink())
      throw Error("路径含符号链接 " + rel);
  }
  return full;
}
export function note(root: string, rel: string) {
  if (
    !rel.endsWith(".md") ||
    rel.split("/").some((p) => p.startsWith(".")) ||
    rel.startsWith("note-sources/")
  )
    throw Error("需要库内 Markdown 路径");
  return inside(root, rel);
}
export function atomic(file: string, data: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, data, {
      flag: "wx",
      mode: fs.statSync(file, { throwIfNoEntry: false })?.mode ?? 0o600,
    });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}
export function state(root: string, rel: string) {
  return inside(root, ".note-agent/" + rel);
}
export function terms(s: string) {
  const tokens = s.toLowerCase().match(/[a-z0-9_]+|\p{Script=Han}+/gu) ?? [];
  return new Set(
    tokens.flatMap((t) =>
      /\p{Script=Han}/u.test(t)
        ? [
            ...t,
            ...Array.from({ length: t.length - 1 }, (_, i) =>
              t.slice(i, i + 2),
            ),
          ]
        : [t],
    ),
  );
}
export function search(root: string, query: string, scope?: string) {
  const needles = terms(query);
  const score = (s: string) =>
    [...terms(s)].reduce(
      (n, t) => n + (needles.has(t) ? (t.length > 1 ? 3 : 1) : 0),
      0,
    );
  const hits: { path: string; score: number; excerpt: string }[] = [];
  function visit(dir: string) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        e.name.startsWith(".") ||
        e.isSymbolicLink() ||
        e.name === "note-sources"
      )
        continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        visit(full);
        continue;
      }
      if (!e.isFile() || !e.name.endsWith(".md")) continue;
      if (!query.trim()) {
        hits.push({
          path: path.relative(root, full).split(path.sep).join("/"),
          score: fs.statSync(full).mtimeMs,
          excerpt: "",
        });
        continue;
      }
      let best = 0,
        excerpt = "";
      for (const line of fs.readFileSync(full, "utf8").split(/\r?\n/)) {
        const n = score(line);
        if (n > best) {
          best = n;
          excerpt = line.slice(0, 240);
        }
      }
      const rel = path.relative(root, full).split(path.sep).join("/"),
        rank = 2 * score(rel) + best;
      if (rank) hits.push({ path: rel, score: rank, excerpt });
    }
  }
  const dir = scope ? inside(root, scope) : root;
  if (
    scope
      ?.split("/")
      .some((part) => part.startsWith(".") || part === "note-sources")
  )
    throw Error("请选择笔记子目录");
  visit(dir);
  return hits
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path))
    .slice(0, 12);
}
export function listVault(root: string): { dirs: string[]; notes: string[] } {
  const dirs: string[] = [];
  const notes: string[] = [];
  function visit(dir: string) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (
        e.name.startsWith(".") ||
        e.isSymbolicLink() ||
        e.name === "note-sources"
      )
        continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(root, full).split(path.sep).join("/");
      if (e.isDirectory()) {
        dirs.push(rel);
        visit(full);
      } else if (e.isFile() && e.name.endsWith(".md")) {
        notes.push(rel);
      }
    }
  }
  visit(root);
  dirs.sort((a, b) => a.localeCompare(b, "zh-CN"));
  notes.sort((a, b) => a.localeCompare(b, "zh-CN"));
  return { dirs, notes };
}
export function records(root: string, group: string) {
  const dir = state(root, group);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
    .map((n) =>
      JSON.parse(fs.readFileSync(state(root, group + "/" + n), "utf8")),
    );
}
export function save(root: string, group: string, value: object) {
  const id = randomUUID();
  atomic(
    state(root, group + "/" + id + ".json"),
    JSON.stringify({ id, ...value }, null, 2),
  );
  return id;
}
export function byId(root: string, group: string, id: string) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("无效 ID");
  return state(root, group + "/" + id + ".json");
}
export function readNote(root: string, rel: string) {
  const file = note(root, rel);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}
export function apply(root: string, id: string) {
  const p = JSON.parse(fs.readFileSync(byId(root, "proposals", id), "utf8"));
  if (p.exportOnly) throw Error("这个提案需使用导出保存");
  const lock = state(root, "write.lock");
  const fd = fs.openSync(lock, "wx");
  try {
    const before = readNote(root, p.target);
    if (before === p.after) return "已写入 " + p.target;
    if (before !== p.before) throw Error("原页已变化，请重新生成提案");
    atomic(note(root, p.target), p.after);
    return "已写入 " + p.target;
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

export function exportProposal(root: string, id: string, destination: string) {
  if (
    !path.isAbsolute(destination) ||
    path.extname(destination).toLowerCase() !== ".md"
  )
    throw Error("请选择 Markdown 文件的保存位置");
  const p = JSON.parse(fs.readFileSync(byId(root, "proposals", id), "utf8"));
  const targetDirectory = p.exportOnly
    ? root
    : path.dirname(note(root, p.target));
  let body: string = p.after;
  for (const source of p.sources ?? []) {
    const original = inside(root, source);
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
    fs.writeFileSync(destination, body, { flag: "wx", mode: 0o600 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw Error("文件已存在，请选择其他文件名");
    throw error;
  }
  return "已导出 " + destination;
}

export function encodeLinkSegment(segment: string) {
  return encodeURIComponent(segment)
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
}
