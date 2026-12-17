import { diffLines } from "diff";
import { isUtf8 } from "node:buffer";
import type { Project, Change } from "./project.ts";
import { hash } from "./project.ts";
import { localGit } from "../git/local.ts";

const text = (b: Buffer | null) => b === null || (!b.includes(0) && isUtf8(b));
function getPair(p: Project, id: string, right: string, file: string) {
  const read = (key: string) =>
    Object.hasOwn(p.get(key).manifest, file) ? p.blob(key, file) : null;
  const first = read(id),
    second = read(right);
  const binary = !text(first) || !text(second);
  const a = binary ? "" : (first?.toString() ?? ""),
    b = binary ? "" : (second?.toString() ?? "");
  const changes = binary ? [] : diffLines(a, b, { timeout: 1200 });
  if (!changes) throw Error("差异过多，无法预览。可以恢复整个文件。");
  let pos = 0;
  const fragments: { before: string; after: string; start: number }[] = [];
  let hunk: (typeof fragments)[number] | undefined;
  for (const segment of changes) {
    if (segment.added || segment.removed) {
      if (!hunk) {
        hunk = { before: "", after: "", start: pos };
        fragments.push(hunk);
      }
      if (segment.added) hunk.after += segment.value;
      else hunk.before += segment.value;
    } else hunk = undefined;
    if (!segment.removed) pos += segment.value.length;
  }
  return {
    binary,
    oldSize: first?.length,
    newSize: second?.length,
    changes,
    fragments,
  };
}

export async function historyAction(
  p: Project,
  action: string,
  data: any,
  gitExe: string,
  trusted: boolean,
  meta: any,
): Promise<any> {
  const op = action.slice("history:".length);
  if (op.startsWith("git:"))
    return localGit(p.root, gitExe, trusted, op.slice(4), data);
  if (op === "list" || op === "name" || op === "days") {
    if (op === "days") p.setDays(Number(data.days));
    if (op === "name" && !data.label?.trim()) throw Error("请填写版本名");
    p.snapshot(
      op === "name" ? data.label.trim() : "当前项目",
      op === "name",
      meta,
    );
    return { days: p.days(), rows: p.summaries() };
  }
  if (op === "pdf") return p.attachment(data.id, "pdf");
  const left = p.get(data.id);
  const right = p.get(data.right);
  if (op === "compare") {
    const files = Array.from(
      new Set([...Object.keys(left.manifest), ...Object.keys(right.manifest)]),
    )
      .sort()
      .map((file) => ({
        file,
        kind:
          left.manifest[file] === right.manifest[file]
            ? "same"
            : !Object.hasOwn(left.manifest, file)
              ? "added"
              : !Object.hasOwn(right.manifest, file)
                ? "removed"
                : "changed",
      }));
    return { files, meta: left.meta };
  }
  if (op === "diff") return getPair(p, left.id, right.id, data.file);
  if (op === "restore" || op === "fragment") {
    const files: string[] = data.files ?? [data.file];
    if (!files.length) throw Error("请选择需要恢复的文件");
    const changes: Change[] = files.map((file) => {
      const before = p.current(file);
      if (
        (before ? hash(before) : null) !==
        (Object.hasOwn(right.manifest, file) ? right.manifest[file] : null)
      )
        throw Error("当前文件与右侧比较版本不同，请重新比较");
      if (op === "fragment") {
        if (!before || !Object.hasOwn(left.manifest, file))
          throw Error("文件已移除");
        const hunk = getPair(p, left.id, right.id, file).fragments[data.index];
        if (!hunk) throw Error("片段不存在");
        const source = before.toString();
        const after = Buffer.from(
          source.slice(0, hunk.start) +
            hunk.before +
            source.slice(hunk.start + hunk.after.length),
        );
        return { path: file, before, after };
      }
      const after = Object.hasOwn(left.manifest, file)
        ? p.blob(left.id, file)
        : null;
      return { path: file, before, after };
    });
    return p.apply(changes, "恢复 · " + left.label);
  }
  throw Error("未知版本操作");
}
