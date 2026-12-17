import path from "node:path";
import fs from "node:fs";
import type { Diagnostic, Engine } from "../../contracts/workspace.ts";
import { run, texInfo } from "./environment.ts";
export { envAction, texInfo } from "./environment.ts";
export { inverse, forward } from "../mapping/index.ts";
export type { Diagnostic, Engine } from "../../contracts/workspace.ts";

const switches: Record<Engine, string> = {
  pdflatex: "-pdf",
  xelatex: "-xelatex",
  lualatex: "-lualatex",
};
export type CompileOptions = {
  root: string;
  entry: string;
  dataDir: string;
  engine?: Engine;
  trustRc?: boolean;
  shellEscape?: boolean;
  signal?: AbortSignal;
  clean?: boolean;
  strictWarnings?: boolean;
  bibliography?: string;
};

export function diagnosticsFor(log: string, root: string, entry: string) {
  const messages: Diagnostic[] = [];
  const seen = new Set<string>();
  const cwd = path.dirname(path.join(root, entry));
  const lines = log.split(/\r?\n/);
  const stack: (string | undefined)[] = [];
  for (const s of lines) {
    const line = s.trim();
    for (const token of s.matchAll(/\((?:"([^"]+)"|([^()\s]+))?|\)/g)) {
      if (token[0] === ")") stack.pop();
      else {
        const file = token[1] ?? token[2] ?? "";
        stack.push(/\.(?:tex|sty|cls|bib)$/i.test(file) ? file : undefined);
      }
    }
    const err = line.match(
      /^(.+?\.(?:tex|sty|cls|bib|bbl|aux|ltx|cfg|def)):(\d+):\s*(.+)$/i,
    );
    const warn =
      /^(?:(?:LaTeX|Class|Package).*(?:Warning:|Error:)|(?:Over|Under)full \\[hv]box|Missing character:|Warning--|WARN\s+-|ERROR\s+-|! |.*? error \d+:)/i.test(
        line,
      );
    if (!err && !warn) continue;
    const message = err?.[3] || line;
    const type =
      err || /^! |error\s*(?:[:-]|\d+:)/i.test(line) ? "error" : "warning";
    const name = err?.[1] ?? stack.findLast(Boolean);
    const rel = name
      ? path.relative(root, path.resolve(cwd, name)).replaceAll("\\", "/")
      : entry;
    const file =
      rel.startsWith("../") || path.isAbsolute(rel) ? undefined : rel;
    const number =
      Number(err?.[2] ?? line.match(/(?:input )?lines? (\d+)/i)?.[1]) ||
      undefined;
    const key = [file, number, message].join(":");
    if (!seen.has(key)) {
      seen.add(key);
      messages.push({ type, message, file, line: number });
    }
  }
  return messages.sort(
    (a, b) => Number(a.type === "warning") - Number(b.type === "warning"),
  );
}
export async function compile(o: CompileOptions) {
  const root = fs.realpathSync(o.root);
  const entry = path.resolve(root, o.entry);
  const file = path.basename(entry);
  const cwd = path.dirname(entry);
  const engine = o.engine ?? "xelatex";
  if (!Object.hasOwn(switches, engine)) throw new Error("不支持此编译引擎。");
  if (
    !entry.startsWith(root + path.sep) ||
    !fs.realpathSync(entry).startsWith(root + path.sep) ||
    !/\.(?:tex|ltx)$/i.test(file) ||
    /[<>:"|?*&^%!$\x60\r\n]/.test(file)
  )
    throw new Error("主文件路径无效，或文件名含有编译器不支持的字符。");
  const output = entry.slice(0, -4);
  const pdf = output + ".pdf";
  const environment = texInfo(o.dataDir);
  if (!environment.bin) throw new Error("未找到 TeX Live，请打开环境管理器。");
  o.signal?.throwIfAborted();
  const args = ["-norc"];
  if (o.trustRc) {
    const rc = [cwd, root]
      .flatMap((d) => [".latexmkrc", "latexmkrc"].map((rc) => path.join(d, rc)))
      .find((f) => fs.existsSync(f));
    if (rc && fs.realpathSync(rc).startsWith(root + path.sep))
      args.push("-r", rc);
  }
  args.push(
    switches[engine],
    "-interaction=nonstopmode",
    "-file-line-error",
    "-halt-on-error",
    "-synctex=1",
    "-recorder",
    o.shellEscape ? "-shell-escape" : "-no-shell-escape",
  );
  if (o.clean) args.push("-gg");
  if (o.strictWarnings) args.push("-Werror");
  if (o.bibliography === "off") args.push("-bibtex-");
  if (o.bibliography === "conditional") args.push("-bibtex-cond");
  args.push("./" + file);
  const { log, code } = await run(environment.bin, "latexmk", args, cwd, {
    signal: o.signal,
  });
  const ok =
    code === 0 &&
    fs.existsSync(pdf) &&
    fs.statSync(pdf).size > 0 &&
    fs.realpathSync(pdf).startsWith(root + path.sep);
  // Inspect the final log only, since latexmk resolves many warnings in later passes.
  const finalLog = output + ".log";
  const finalText = fs.existsSync(finalLog)
    ? fs.readFileSync(finalLog, "utf8")
    : log;
  const extra = ok
    ? log
        .split(/\r?\n/)
        .filter((l) => /^Warning--|^(?:WARN|ERROR)\s+-/.test(l))
        .join("\n")
    : log;
  const diagnostics = diagnosticsFor(finalText + "\n" + extra, root, o.entry);
  if (!ok && !diagnostics.some((d) => d.type === "error")) {
    const msg = log
      .split(/\r?\n/)
      .find((s) =>
        /^(?:Latexmk: .*?(?:error|failure|not found)|! |Error:)/i.test(s),
      );
    diagnostics.unshift({
      type: "error",
      file: o.entry,
      message: msg ?? "未生成有效的 PDF，请检查完整编译日志。",
    });
  }
  return { ok, engine, pdf, log, diagnostics, environment };
}
