import type { Project, Change } from "../project/index.ts";
import type { Anchor as Selection } from "../../contracts/workspace.ts";

export type Edit = {
  path: string;
  before: string | null;
  after: string;
  line?: number;
  renameTo?: string;
};
export type Variant = { title: string; reason: string; edits: Edit[] };
export type Anchor = Selection;
export type Note = {
  id: string;
  text: string;
  anchors: Anchor[];
  status:
    | "draft"
    | "queued"
    | "processing"
    | "ready"
    | "accepted"
    | "rejected"
    | "failed"
    | "undone";
  job?: string;
  variants?: Variant[];
  choice?: Variant;
  undo?: { pre: string; post: string; files: string[] };
  location?: number[];
  error?: string;
  followUp?: Variant;
};
export type JobProgress = {
  id: string;
  files?: number;
  read: number;
  latest?: string;
  stage?: "drafting" | "checking";
};
export type Job = {
  id: string;
  snapshot: string;
  kind: "revision" | "decisions";
  notes: Note[];
  status: "queued" | "processing" | "completed" | "failed";
  queuedAt?: number;
  claimedAt?: number;
  owner?: string;
  received?: string;
  error?: string;
  summary?: string;
  previous?: string;
  project?: unknown;
  changed?: string[];
};
export type Queue = {
  notes: Note[];
  jobs: Job[];
  decisions: Note[];
  baseline?: string;
};

const editable =
  /\.(tex|ltx|sty|cls|bib|bst|bbx|cbx|def|clo|tikz|pgf|dtx|ist|cfg|csv|dat|txt|md)$/i;
export const textPath = (file: string) => editable.test(file);
export const allowed = (file: string) =>
  typeof file === "string" &&
  file.length > 0 &&
  !/[:\\\x00-\x1f<>?"*|]/.test(file) &&
  file
    .split("/")
    .every(
      (segment) =>
        segment &&
        !segment.startsWith(".") &&
        !/[. ]$/.test(segment) &&
        !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(segment),
    ) &&
  (textPath(file) || /\.(pdf|png|jpg|jpeg|bmp|eps|svg|webp|gif)$/i.test(file));
export const decode = (data: Buffer) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
const lines = (text: string) => text.replace(/\r\n?/g, "\n");
// Index line boundaries once per file, even for a large linked change.
function matcher(source: string) {
  const starts = [0];
  for (let i = source.indexOf("\n"); i >= 0; i = source.indexOf("\n", i + 1))
    starts.push(i + 1);
  return (before: string, line?: number) => {
    if (!before) throw Error("请提供非空的原文作为替换依据。");
    const start = line ? starts[line - 1] : 0;
    const end = line ? (starts[line] ?? Infinity) : Infinity;
    const at = start === undefined ? -1 : source.indexOf(before, start);
    if (at < 0 || at >= end)
      throw Error("原文已变化或行号不匹配，请重新提交。");
    const next = source.indexOf(before, at + 1);
    if (next >= 0 && next < end)
      throw Error("原文在文件中重复出现，请指出行号或扩大上下文。");
    let lo = 0,
      hi = starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (starts[mid] <= at) lo = mid + 1;
      else hi = mid;
    }
    return { at, line: lo };
  };
}
export function matchesLocation(edit: Edit, location: Anchor) {
  if (
    location.file !== edit.path ||
    !location.line ||
    !edit.line ||
    edit.before === null
  )
    return false;
  const end = location.line + lines(location.quote).split("\n").length - 1;
  return (
    edit.line <= end &&
    edit.line + lines(edit.before).split("\n").length - 1 >= location.line
  );
}
export function locationChoices(anchor: Anchor, variant: Variant) {
  if (
    anchor.candidates?.some((c) =>
      variant.edits.some((e) => matchesLocation(e, c)),
    )
  )
    return anchor.candidates;
  const targets = variant.edits.filter((e) => e.before && e.line);
  return targets.map((e) => ({
    file: e.path,
    line: e.line!,
    quote: e.before!,
  }));
}
export function changes(
  project: Project,
  snapshot: string,
  variant: Variant,
  live: boolean,
): Change[] {
  if (
    !variant ||
    typeof variant.title !== "string" ||
    !variant.title.trim() ||
    typeof variant.reason !== "string" ||
    !variant.reason.trim() ||
    !Array.isArray(variant.edits) ||
    !variant.edits.length ||
    variant.edits.length > 200
  )
    throw Error("方案需包含标题、理由及具体修改。");
  const readOriginal = project.snapshotReader(snapshot);
  const base = new Set(project.paths(snapshot)),
    current = live ? new Set(project.files()) : base;
  const reserved = new Set(
    [...base, ...current].map((file) => file.toLowerCase()),
  );
  const output: Change[] = [],
    groups = new Map<string, Edit[]>();
  for (const edit of variant.edits) {
    if (
      !edit ||
      !allowed(edit.path) ||
      !textPath(edit.path) ||
      typeof edit.after !== "string" ||
      edit.after.includes("\0") ||
      !(edit.before === null || typeof edit.before === "string") ||
      (edit.line !== undefined &&
        (!Number.isSafeInteger(edit.line) || edit.line <= 0))
    )
      throw Error("提案仅允许修改项目内的文本源文件。");
    if (
      edit.renameTo !== undefined &&
      (!allowed(edit.renameTo) ||
        !textPath(edit.renameTo) ||
        edit.before === null)
    )
      throw Error("无效的重命名。");
    if (!groups.has(edit.path)) groups.set(edit.path, []);
    groups.get(edit.path)!.push(edit);
  }
  function claim(path: string) {
    if (reserved.has(path.toLowerCase()))
      throw Error("目标文件已存在：" + path);
    reserved.add(path.toLowerCase());
  }
  for (const [path, parts] of groups) {
    if (parts.some((e) => e.before === null)) {
      if (parts.length !== 1) throw Error("同一新文件只能创建一次。");
      claim(path);
      output.push({ path, before: null, after: Buffer.from(parts[0].after) });
      continue;
    }
    if (!base.has(path) || !current.has(path))
      throw Error("目标文件不存在：" + path);
    const original = readOriginal(path),
      before = live ? project.read(path) : original;
    const text = decode(before),
      now = lines(text);
    const baseText = original === before ? now : lines(decode(original));
    const locateBase = matcher(baseText);
    const relocate = baseText !== now ? matcher(now) : null;
    const renames = parts.filter((e) => e.renameTo !== undefined);
    if (renames.length > 1) throw Error("同一文件不能多次重命名。");
    const rename = renames[0]?.renameTo;
    if (rename && baseText !== now) throw Error("重命名的文件已被修改。");
    const patches = parts
      .map((e) => {
        const old = lines(e.before!);
        const match = locateBase(old, e.line);
        if (!live) e.line = match.line;
        let at = match.at;
        if (relocate) {
          // Relocate only a span that is unique in both versions.
          if (e.line) locateBase(old);
          at = relocate(old).at;
        }
        return { at, end: at + old.length, insert: lines(e.after) };
      })
      .sort((a, b) => a.at - b.at);
    let cursor = 0;
    const chunks: string[] = [];
    for (const { at, end, insert } of patches) {
      if (at < cursor) throw Error("关联修改范围重叠。");
      chunks.push(now.slice(cursor, at), insert);
      cursor = end;
    }
    chunks.push(now.slice(cursor));
    const body = chunks.join("");
    const after = Buffer.from(
      text.includes("\r\n") ? body.replace(/\n/g, "\r\n") : body,
    );
    if (rename) {
      claim(rename);
      output.push(
        { path, before, after: null },
        { path: rename, before: null, after },
      );
    } else output.push({ path, before, after });
  }
  return output;
}
export function reverse(p: Project, note: Note): Change[] {
  if (!note.undo) throw Error("此决定无法撤销。");
  const { pre, post, files } = note.undo;
  const readOld = p.snapshotReader(pre),
    readPost = p.snapshotReader(post);
  const old = new Set(p.paths(pre)),
    recent = new Set(p.paths(post)),
    live = new Set(p.files());
  return files.map((path) => {
    const expected = recent.has(path) ? readPost(path) : null;
    if (
      live.has(path) !== Boolean(expected) ||
      (expected && !p.read(path).equals(expected))
    )
      throw Error("文件已有后续修改，请在版本中比较后恢复。");
    return {
      path,
      before: expected,
      after: old.has(path) ? readOld(path) : null,
    };
  });
}
