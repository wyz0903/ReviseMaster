import path from "node:path";
import fs from "node:fs";
import { run, texInfo } from "../compiler/environment.ts";

type Context = { dataDir: string; root: string; pdf: string };
function valid(c: Context) {
  return (
    fs.existsSync(c.pdf) &&
    fs.realpathSync(c.pdf).startsWith(fs.realpathSync(c.root) + path.sep) &&
    [".synctex", ".synctex.gz"].some((ext) =>
      fs.existsSync(c.pdf.replace(/\.pdf$/i, ext)),
    )
  );
}
export async function inverse(
  c: Context & { page: number; x: number; y: number },
) {
  const candidates: { file: string; line: number; column: number }[] = [];
  if (!valid(c) || ![c.page, c.x, c.y].every(Number.isFinite) || c.page < 1)
    return candidates;
  const cwd = path.dirname(c.pdf);
  const result = await run(
    texInfo(c.dataDir).bin,
    "synctex",
    ["edit", "-o", [c.page, c.x, c.y, path.basename(c.pdf)].join(":")],
    cwd,
    { timeout: 12000 },
  );
  for (const match of result.log.matchAll(
    /^Input:(.+)\r?\nLine:(\d+)\r?\nColumn:(-?\d+)/gm,
  )) {
    const resolved = path.resolve(cwd, match[1].trim());
    if (
      !fs.existsSync(resolved) ||
      !fs.realpathSync(resolved).startsWith(fs.realpathSync(c.root) + path.sep)
    )
      continue;
    const file = path.relative(c.root, resolved).replaceAll("\\", "/");
    const line = Number(match[2]);
    if (!candidates.some((x) => x.file === file && x.line === line))
      candidates.push({ file, line, column: Number(match[3]) });
  }
  return candidates;
}
export async function forward(
  c: Context & { file: string; line: number; column?: number },
) {
  if (!valid(c) || !Number.isFinite(c.line) || c.line < 1) return null;
  const cwd = path.dirname(c.pdf),
    file = path.resolve(c.root, c.file);
  if (
    !fs.existsSync(file) ||
    !fs.realpathSync(file).startsWith(fs.realpathSync(c.root) + path.sep)
  )
    return null;
  const paths = [path.relative(cwd, file), file];
  for (const name of paths) {
    const res = await run(
      texInfo(c.dataDir).bin,
      "synctex",
      [
        "view",
        "-i",
        [c.line, c.column ?? 1, name.replaceAll("\\", "/")].join(":"),
        "-o",
        path.basename(c.pdf),
      ],
      cwd,
      { timeout: 12000 },
    );
    const m = res.log.match(/^Page:(\d+)\r?\nx:([.\d-]+)\r?\ny:([.\d-]+)/m);
    if (m) return { page: Number(m[1]), x: Number(m[2]), y: Number(m[3]) };
  }
  return null;
}
