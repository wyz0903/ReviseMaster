import type { Location } from "../../contracts/workspace.ts";
import { references } from "../bibliography/index.ts";

type Hit = Pick<Location, "file" | "line">;
type Source = { file: string; lines: string[]; code: string[]; hits: number[] };
type Definition = Location & { name: string; expansion: string };

function compact(value: string) {
  return value
    .normalize("NFKC")
    .replace(/\u00ad|[\u200b\u2060]/gu, "")
    .replace(/[-\u2010][ \t]*\r?\n/g, "")
    .replace(/\s+/gu, "");
}
function visible(text: string) {
  return compact(
    text
      .replace(
        /\\(?:textbf|emph|textit|textsc|textrm|texttt|underline|mbox|mathrm|mathbf)\s*\{/g,
        "{",
      )
      .replace(/\\([%_#$&])/g, "$1")
      .replace(/[{}~]/g, ""),
  );
}
function lineAt(starts: number[], offset: number) {
  let lo = 0,
    hi = starts.length;
  while (lo + 1 < hi) {
    const middle = (lo + hi) >> 1;
    if (starts[middle] <= offset) lo = middle;
    else hi = middle;
  }
  return lo;
}

const declaration =
  /\\(?:(?:newcommand|renewcommand|providecommand|DeclareRobustCommand)\*?\s*\{?\s*|(?:g|e|x)?def\s*)(\\[a-zA-Z@]+)\s*\}?(?:\s*\[\d+\])?\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g;
const environments =
  /\\(begin|end)\s*\{((?:figure|table|tabular|equation|align|alignat|gather|multline|longtable|tikzpicture|algorithm|lstlisting|subfigure)\*?)\}|\\(\[|\])/g;

function enclosure(s: Source, hit: number) {
  const stack: { kind: string; line: number }[] = [];
  const matches: Location[] = [];
  for (const [line, code] of s.code.entries()) {
    for (const m of code.matchAll(environments)) {
      const kind = m[2] || "display";
      if (m[1] === "begin" || m[3] === "[") stack.push({ kind, line });
      else {
        const start = stack.findLastIndex((v) => v.kind === kind);
        if (start < 0) continue;
        const open = stack.splice(start, 1)[0];
        if (open.line <= hit && line >= hit)
          matches.push({
            file: s.file,
            line: open.line + 1,
            quote: s.lines.slice(open.line, line + 1).join("\n"),
          });
      }
    }
    if (line >= hit && !stack.length) break;
  }
  return matches.reverse();
}

// SyncTeX gives plausible source lines. Printed text and source context refine
// the ranking, but alternatives must survive for the author's confirmation.
export function locate(
  quote: string,
  near: Hit[],
  files: string[],
  read: (file: string) => string,
): Location[] {
  const query = compact(quote);
  const sources: Source[] = [],
    definitions: Definition[] = [];
  const ranked = new Map<string, { value: Location; rank: number }>();
  const citeKeys = new Set<string>(),
    labelKeys = new Set<string>();
  const add = (value: Location, rank: number) => {
    const key = value.file + ":" + value.line;
    const prev = ranked.get(key);
    if (
      !prev ||
      prev.rank > rank ||
      (prev.rank === rank && prev.value.quote.length < value.quote.length)
    )
      ranked.set(key, { value, rank });
  };
  for (const file of files.filter((f) =>
    /\.(tex|ltx|sty|cls|tikz|pgf)$/i.test(f),
  )) {
    let lines: string[];
    try {
      lines = read(file).split(/\r?\n/);
    } catch {
      continue;
    }
    const code = lines.map((line) => line.replace(/(?<!\\)%.*/, ""));
    const hits = near
      .filter((h) => h.file === file && h.line >= 1 && h.line <= lines.length)
      .map((h) => h.line - 1);
    const isText = /\.(tex|ltx)$/i.test(file);
    if (isText || hits.length) sources.push({ file, lines, code, hits });
    for (const [i, line] of code.entries()) {
      for (const m of line.matchAll(declaration))
        definitions.push({
          file,
          line: i + 1,
          quote: lines[i],
          name: m[1],
          expansion: visible(m[2]),
        });
    }
  }
  const relevant = definitions.filter(
    (d) =>
      (query &&
        d.expansion &&
        (d.expansion.includes(query) || query.includes(d.expansion))) ||
      sources.some((s) =>
        s.hits.some((i) => s.code[i].match(/\\[a-zA-Z@]+/g)?.includes(d.name)),
      ),
  );
  const macros = new Map(relevant.map((d) => [d.name, d.expansion]));
  for (const s of sources) {
    for (const hit of s.hits) {
      const text = s.code[hit];
      if (!text.trim()) continue;
      const exact = !!query && visible(text).includes(query);
      if (!exact) for (const area of enclosure(s, hit)) add(area, 0);
      add({ file: s.file, line: hit + 1, quote: s.lines[hit] }, exact ? 0 : 3);
      if (!exact) {
        for (const m of text.matchAll(
          /\\[A-Za-z]*(?:cite|ref)[A-Za-z]*\*?(?:\s*\[[^\]]*\])*\s*\{([^}]+)\}/gi,
        )) {
          const keys = /cite/i.test(m[0].split("{")[0]) ? citeKeys : labelKeys;
          for (const key of m[1].split(",")) keys.add(key.trim());
        }
      }
    }
    if (!query) continue;
    const starts: number[] = [];
    let body = "";
    for (const line of s.code) {
      starts.push(body.length);
      body += visible(
        line.replace(/\\[a-zA-Z@]+/g, (name) => macros.get(name) || name),
      );
    }
    for (
      let at = body.indexOf(query);
      at >= 0;
      at = body.indexOf(query, at + query.length)
    ) {
      const start = lineAt(starts, at);
      const end = lineAt(starts, at + query.length - 1);
      const close = s.hits.some((h) => h >= start && h <= end);
      const def = definitions.some(
        (d) => d.file === s.file && d.line === start + 1,
      );
      add(
        {
          file: s.file,
          line: start + 1,
          quote: s.lines.slice(start, end + 1).join("\n"),
        },
        def ? 5 : close ? 0 : 1,
      );
    }
  }
  for (const { file, line, quote } of relevant) add({ file, line, quote }, 4);
  if (citeKeys.size || labelKeys.size) {
    for (const s of sources)
      for (const [i, text] of s.code.entries()) {
        for (const m of text.matchAll(
          /\\(label|bibitem)(?:\[[^\]]*\])?\s*\{([^}]+)\}/g,
        )) {
          if ((m[1] === "label" ? labelKeys : citeKeys).has(m[2]))
            add({ file: s.file, line: i + 1, quote: s.lines[i] }, 4);
        }
      }
    if (citeKeys.size)
      for (const file of files.filter((f) => /\.bib$/i.test(f))) {
        let raw: string;
        try {
          raw = read(file);
        } catch {
          continue;
        }
        for (const entry of references(file, raw))
          if (citeKeys.has(entry.key)) add(entry, 4);
      }
  }
  return [...ranked.values()]
    .sort((a, b) => a.rank - b.rank)
    .slice(0, 100)
    .map((r) => r.value);
}
