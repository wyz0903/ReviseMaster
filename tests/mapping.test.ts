import test from "node:test";
import { strict as assert } from "node:assert";
import { locate } from "../core/mapping/locate.ts";

import { index, search } from "../core/indexer.ts";

test("Search pages keep line numbers and show matches beyond a long prefix", () => {
  const body = Array.from(
    { length: 702 },
    (_, i) => "样本".repeat(800) + "target " + i,
  ).join("\r\n");
  const result = search(["x.tex"], () => body, "target", 600);
  assert.equal(result.total, 702);
  assert.equal(result.hits.length, 100);
  assert.equal(result.hits[0].line, 601);
  assert.match(result.hits[0].quote, /target 600/);
  assert.ok(result.hits[0].quote.length < 250);
  assert.equal(search(["x.tex"], () => body, "target", 700).hits.length, 2);
});
test("Indexing skips unrelated data and finds nested graphics and bibliography", () => {
  const sources: Record<string, string> = {
    "paper/main.tex":
      "\\documentclass{article}\n\\input{intro}\n\\includegraphics{img/plot}\n\\bibliography{refs}",
    "paper/intro.tex": "\\section{Introduction}\\cite{mykey}",
    "paper/refs.BIB": "@article{mykey,title={Example}}",
  };
  const reads: string[] = [];
  const ix = index(
    [...Object.keys(sources), "paper/img/plot.png", "huge.csv"],
    (file) => {
      reads.push(file);
      return sources[file];
    },
  );
  assert.ok(!reads.includes("huge.csv"));
  assert.equal(ix.refs[0].key, "mykey");
  assert.equal(ix.outline[0].quote, "Introduction");
  assert.deepEqual(ix.unused, []);
  assert.deepEqual(ix.missing, []);
});

const project: Record<string, string> = {
  "macros.sty": "\\newcommand{\\method}{\\textbf{Ours}}",
  "first.tex":
    "% Repeated.\nRepeated.\n\\method{} is accurate.\nA robust \\emph{measurement}\nmethod.",
  "second.tex":
    "Repeated.\n\\method{} is stable.\nAs shown by \\cite{sample}, Fig. \\ref{fig:a}.",
  "paper.bib": "@article{sample,\n  title={Testing},\n  year={2025}\n}",
  "objects.tex":
    "\\begin{figure}\n\\includegraphics{data.pdf}\n\\caption{Data}\\label{fig:a}\n\\end{figure}\n\\[\nx=y+1\n\\]",
};
const hits = (quote: string, file: string, line: number) =>
  locate(
    quote,
    [{ file, line }],
    Object.keys(project),
    (name) => project[name],
  );
test("Repeated text prioritizes the nearby occurrence and retains other candidates", () => {
  assert.deepEqual(
    hits("Repeated.", "second.tex", 1).map((v) => [v.file, v.line]),
    [
      ["second.tex", 1],
      ["first.tex", 2],
    ],
  );
});
test("Macro expansion suggests call sites and the project definition", () => {
  assert.deepEqual(
    hits("Ours", "first.tex", 3).map((v) => [v.file, v.line]),
    [
      ["first.tex", 3],
      ["second.tex", 2],
      ["macros.sty", 1],
    ],
  );
});
test("PDF line-end hyphen and TeX styling preserve multi-line source range", () => {
  const result = hits("measure-\nment method.", "first.tex", 5);
  assert.equal(result[0].line, 4);
  assert.equal(result[0].quote, "A robust \\emph{measurement}\nmethod.");
});
test("A citation or cross-reference can lead to the source entry", () => {
  const result = hits("[1]", "second.tex", 3);
  assert.ok(result.some((x) => x.file === "paper.bib" && x.line === 1));
  assert.ok(result.some((x) => x.file === "objects.tex" && x.line === 3));
});
test("Box selection can locate a figure or display math block", () => {
  const fig = hits("", "objects.tex", 2)[0];
  assert.equal(fig.line, 1);
  assert.match(fig.quote, /\\end\{figure\}/);
  assert.equal(hits("", "objects.tex", 6)[0].quote, "\\[\nx=y+1\n\\]");
});
