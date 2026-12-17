import path from "node:path";
import type { Index, Location, Engine } from "../contracts/workspace.ts";
import { references } from "./bibliography/index.ts";
import { tex, editable, asset } from "../contracts/files.ts";
export * from "../contracts/files.ts";
export function decode(buf: Buffer) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf);
}
export function eol(src: string, text: string) {
  return text.replace(/\r?\n/g, src.includes("\r\n") ? "\r\n" : "\n");
}
export function guess(source: string): Engine {
  const magic = source.match(
    /!\s*tex\s+program\s*=\s*(xelatex|lualatex|pdflatex)/i,
  );
  return magic
    ? (magic[1].toLowerCase() as Engine)
    : /ctex|fontspec|xeCJK|\p{Script=Han}/u.test(source)
      ? "xelatex"
      : "pdflatex";
}
export function index(
  files: string[],
  read: (f: string) => string,
  entry = "",
): Index {
  const r: Index = {
    entries: [],
    outline: [],
    refs: [],
    labels: [],
    macros: [],
    missing: [],
    unused: [],
    duplicates: [],
    textFiles: files.filter(editable),
  };
  const sources = new Map<string, string>(),
    used = new Set<string>(),
    seen = new Set<string>();
  for (const file of r.textFiles) {
    let s: string;
    try {
      s = read(file);
    } catch {
      continue;
    }
    if (file.endsWith(".bib")) r.refs.push(...references(file, s));
    if (tex(file) && /^[^%\n]*\\documentclass\b/m.test(s)) r.entries.push(file);
    sources.set(file, s);
  }
  const root =
    entry ||
    r.entries.find((v) => v === "main.tex") ||
    r.entries[0] ||
    files.find(tex) ||
    "";
  const dirname = path.posix.dirname(root);
  const walk = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const s = sources.get(file) || "";
    const rows = s.split(/\r?\n/);
    for (const [offset, raw] of rows.entries()) {
      const line = offset + 1,
        str = raw.split(/(?<!\\)%/)[0];
      for (const m of str.matchAll(
        /\\(title|chapter|part|(?:sub){0,3}section|label|input|include|includegraphics|bibliography|addbibresource|begin|printbibliography|newcommand|renewcommand)\*?\s*(?:\[[^\]]*\])?\s*(?:\{((?:[^{}]|\{[^{}]*\})*)\}|(?<=printbibliography))/g,
      )) {
        const k = m[1],
          v = m[2]?.trim() || "";
        const add = (quote: string, level = 1) =>
          r.outline.push({ file, line, quote, level });
        if (k === "title") add("标题");
        else if (k === "begin" && v === "abstract") add("摘要");
        else if (k.endsWith("section") || k === "chapter" || k === "part")
          add(v, 1 + (k.match(/sub/g) || []).length);
        else if (k === "label") r.labels.push({ file, line, quote: v });
        else if (k.endsWith("command")) r.macros.push({ file, line, quote: v });
        else if (k === "printbibliography") add("参考文献");
        else if (
          [
            "input",
            "include",
            "includegraphics",
            "bibliography",
            "addbibresource",
          ].includes(k)
        ) {
          if (k === "bibliography") add("参考文献");
          for (const name of v.split(",").map((a) => a.trim())) {
            if (!name || name.includes("\\")) continue;
            const suffix =
              k === "includegraphics"
                ? ["", ".pdf", ".png", ".jpg", ".eps", ".jpeg"]
                : k === "input" || k === "include"
                  ? ["", ".tex"]
                  : ["", ".bib"];
            const found =
              [dirname, path.posix.dirname(file), ""]
                .flatMap((base) =>
                  suffix.map((ext) => path.posix.join(base, name + ext)),
                )
                .find((f) => files.includes(f)) ||
              files.find((f) =>
                suffix.some((ext) => f.endsWith("/" + name + ext)),
              );
            if (!found) r.missing.push(file + ":" + line + " · " + name);
            else {
              used.add(found);
              if (tex(found)) walk(found);
            }
          }
        }
      }
    }
  };
  if (root) walk(root);
  r.unused = files.filter((f) => asset(f) && !used.has(f));
  const keys = new Set<string>();
  for (const v of r.refs) {
    if (keys.has(v.key)) r.duplicates.push(v.key);
    keys.add(v.key);
  }
  for (const f of seen) {
    for (const m of (sources.get(f) || "").matchAll(
      /\\(?:[a-zA-Z]*cite[a-zA-Z]*)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g,
    )) {
      for (const key of m[1].split(",").map((v) => v.trim()))
        if (key !== "*" && !keys.has(key)) r.missing.push(f + " · 引用 " + key);
    }
  }
  return r;
}
export function search(
  files: string[],
  read: (f: string) => string,
  q: string,
): Location[] {
  if (!q) return [];
  const hits: Location[] = [];
  for (const file of files.filter(editable)) {
    let lines: string[];
    try {
      lines = read(file).split(/\r?\n/);
    } catch {
      continue;
    }
    for (const [i, quote] of lines.entries())
      if (quote.includes(q)) hits.push({ file, line: i + 1, quote });
  }
  return hits;
}
export { locate } from "./mapping/locate.ts";
