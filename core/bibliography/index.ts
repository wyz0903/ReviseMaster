import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Ref } from "../../contracts/workspace.ts";

// Delimiters inside quoted strings and nested brace groups belong to the field.
function split(source: string, start: number, sep: string, end?: string) {
  const parts: string[] = [];
  let depth = 0,
    quoted = false;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "{") {
      depth++;
      continue;
    }
    if (ch === "}" && depth) {
      depth--;
      continue;
    }
    if (depth) continue;
    if (ch === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (ch === end || ch === sep) {
      parts.push(source.slice(start, i).trim());
      if (ch === end) return { parts, next: i + 1 };
      start = i + 1;
    }
  }
  parts.push(source.slice(start).trim());
  return { parts, next: 0 };
}

function fieldValue(value: string, macros: Map<string, string>) {
  return split(value, 0, "#")
    .parts.map((term) => {
      if (
        (term.startsWith("{") && term.endsWith("}")) ||
        (term.startsWith('"') && term.endsWith('"'))
      )
        return term.slice(1, -1);
      return macros.get(term.toLowerCase()) ?? term;
    })
    .join("")
    .replace(/\\([{}%&#_$])|[{}]/g, (_m, literal) => literal ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function references(file: string, source: string): Ref[] {
  const refs: Ref[] = [],
    macros = new Map<string, string>();
  const header = /@([a-z][\w:-]*)\s*([({])/gi;
  let line = 1,
    pos = 0,
    m: RegExpExecArray | null;
  while ((m = header.exec(source))) {
    if (
      source
        .slice(source.lastIndexOf("\n", m.index) + 1, m.index)
        .trimStart()
        .startsWith("%")
    )
      continue;
    while (pos < m.index) if (source[pos++] === "\n") line++;
    const type = m[1].toLowerCase();
    const { parts, next } = split(
      source,
      header.lastIndex,
      ",",
      m[2] === "{" ? "}" : ")",
    );
    if (!next) continue;
    header.lastIndex = next;
    if (type === "comment" || type === "preamble") continue;
    const isMacro = type === "string";
    if (!isMacro && parts.length < 2) continue;
    const key = isMacro ? "" : parts.shift()!;
    if (!isMacro && (!key || /\s/.test(key))) continue;
    const ref = {
      file,
      line,
      key,
      quote: source.slice(m.index, next),
      title: "",
      doi: "",
    };
    for (const part of parts) {
      const field = part
        .replace(/^(?:%\s*[^\n]*\n\s*)+/, "")
        .match(/^([\w:-]+)\s*=\s*([\s\S]+)$/);
      if (!field) continue;
      const name = field[1].toLowerCase();
      if (isMacro) macros.set(name, fieldValue(field[2], macros));
      else if (name === "title" || name === "doi")
        ref[name] = fieldValue(field[2], macros);
    }
    if (!isMacro) refs.push(ref);
  }
  return refs;
}

const titleKey = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const doiKey = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/^(?:doi:\s*|https?:\/\/(?:dx\.)?doi\.org\/)/, "");
export function duplicate(refs: Ref[], r: Ref) {
  const doi = doiKey(r.doi),
    title = titleKey(r.title);
  return refs.find(
    (v) =>
      v.key === r.key ||
      (doi && doiKey(v.doi) === doi) ||
      (title && titleKey(v.title) === title),
  );
}

export async function paperMaster(exe: string, query: string, id?: string) {
  if (id !== undefined && !/^\d+$/.test(id)) throw Error("文献编号无效");
  if (!exe) throw Error("请选择 PaperMaster 命令行程序");
  const args = id ? ["export", id] : ["search", "--limit", "30", "--", query];
  const { stdout } = await promisify(execFile)(exe, args, {
    windowsHide: true,
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1" },
    maxBuffer: 8 * 1024 * 1024,
    timeout: 30000,
  });
  if (!id) {
    const { results } = JSON.parse(stdout);
    if (!Array.isArray(results)) throw Error("无法读取 PaperMaster 检索结果");
    return results;
  }
  const r = references("", stdout)[0];
  if (!r) throw Error("没有找到可用的文献条目");
  return r;
}
