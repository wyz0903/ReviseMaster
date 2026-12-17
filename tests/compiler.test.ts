import test from "node:test";
import { strict as assert } from "node:assert";
import fs from "node:fs";
import path from "node:path";
import {
  compile,
  forward,
  inverse,
  envAction,
  texInfo,
  diagnosticsFor,
} from "../core/compiler/index.ts";

const testDir = path.resolve(".ui-test");
fs.mkdirSync(testDir, { recursive: true });
const dataDir = fs.mkdtempSync(path.join(testDir, "tex-env-"));
const noTeX = !texInfo(dataDir).bin;
const fixture = () => fs.mkdtempSync(path.join(testDir, "paper 中文 "));
const article = String.raw;
function put(root: string, file: string, data: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), data);
}
const bib = article`@book{sample, title={Paper Example}, author={Sample, Jane}, year={2026}, publisher={Example Press}}`;

test("Diagnostics resolve nested source paths and box warnings", () => {
  const errors = diagnosticsFor(
    "(./sections/part.tex\nOverfull \\hbox (3.2pt too wide) at lines 3--5\n./sections/part.tex:12: Undefined control sequence.\n)",
    testDir,
    "a/main.tex",
  );
  assert.equal(errors[0].type, "error");
  assert.equal(errors[0].line, 12);
  assert.equal(errors[1].line, 3);
  assert.equal(errors[1].file, "a/sections/part.tex");
});
test("TeX Live environment rejects invalid roots and preserves selection", async () => {
  await assert.rejects(envAction(dataDir, "env:use", { path: testDir }));
  const env = await envAction(dataDir, "env:status");
  assert.equal(env.automatic, true);
  if (!noTeX) {
    assert.ok(env.tools.find((t) => t.name === "latexmk")?.installed);
  }
});
test(
  "pdfLaTeX two columns, vector graphics, macros, BibTeX and SyncTeX round trip in mixed paths",
  { skip: noTeX },
  async () => {
    const root = fixture();
    put(
      root,
      "paper/main paper.tex",
      article`\documentclass[twocolumn]{article}
\usepackage{graphicx,hyperref,tikz,amsmath}
\newcommand{\method}{Ours}
\begin{document}
\input{body}
\bibliographystyle{plain}
\bibliography{references}
\end{document}`,
    );
    put(root, "paper/references.bib", bib);
    put(
      root,
      "paper/body.tex",
      article`\section{Research}
Accuracy improves with more data.
\method{} and \method{} are identical. \cite{sample}
\begin{align} \theta^* &= \arg\min_\theta\sum_{i=0}^{N-1}\| x_i-\hat x_i\|^2 \end{align}
\begin{tikzpicture}\draw (0,0) rectangle (1,1);\end{tikzpicture}`.replace(
        /\n/g,
        "\r\n",
      ),
    );
    put(root, "paper/.latexmkrc", article`die "project config executed";`);
    const entry = "paper/main paper.tex";
    const result = await compile({ root, entry, dataDir, engine: "pdflatex" });
    assert.ok(result.ok, result.log.slice(-2600));
    assert.ok(
      fs.readFileSync(result.pdf).subarray(0, 4).equals(Buffer.from("%PDF")),
    );
    assert.match(
      fs.readFileSync(path.join(root, "paper/main paper.bbl"), "utf8"),
      /Jane/,
    );
    const ctx = { root, dataDir, pdf: result.pdf };
    const target = await forward({ ...ctx, file: "paper/body.tex", line: 2 });
    assert.ok(target);
    const source = await inverse({ ...ctx, ...target });
    assert.ok(
      source.some((x) => x.file === "paper/body.tex" && x.line === 2),
      JSON.stringify(source),
    );
    const failed = await compile({
      root,
      entry,
      dataDir,
      engine: "pdflatex",
      trustRc: true,
    });
    assert.equal(failed.ok, false);
    assert.match(failed.log, /project config executed/);
  },
);
test("XeLaTeX CJK, multi-page tables and Biber", { skip: noTeX }, async () => {
  const root = fixture();
  put(root, "references.bib", bib);
  put(
    root,
    "main.tex",
    article`\documentclass[fontset=fandol]{ctexart}
\usepackage{longtable}
\usepackage[backend=biber]{biblatex}
\addbibresource{references.bib}
\begin{document}
\section{实验结果}
文献引用测试。\cite{sample}
\begin{longtable}{lr}
标题 & 数值 \\
` +
      Array.from(
        { length: 115 },
        (_, i) => "第 " + i + " 行 & " + i + " \\\\",
      ).join("\n") +
      article`
\end{longtable}
\printbibliography
\end{document}`,
  );
  const result = await compile({
    root,
    entry: "main.tex",
    dataDir,
    engine: "xelatex",
  });
  assert.ok(result.ok, result.log.slice(-2600));
  assert.match(fs.readFileSync(path.join(root, "main.bbl"), "utf8"), /sample/);
  assert.ok(!result.diagnostics.some((d) => d.message.includes("undefined")));
});
test(
  "LuaLaTeX supplement, failure diagnostics and cancellation",
  { skip: noTeX },
  async () => {
    const root = fixture();
    const opts = {
      root,
      entry: "supplement.tex",
      dataDir,
      engine: "lualatex" as const,
    };
    put(
      root,
      opts.entry,
      article`\documentclass{article}
\begin{document}
Supplement.
\end{document}`,
    );
    const result = await compile(opts);
    assert.ok(result.ok, result.log.slice(-2200));
    put(
      root,
      opts.entry,
      article`\documentclass{article}
\begin{document}
\BogusCommand
\end{document}`,
    );
    const failed = await compile(opts);
    assert.equal(failed.ok, false);
    assert.ok(
      failed.diagnostics.some((d) => d.type === "error" && d.line === 3),
      JSON.stringify(failed.diagnostics),
    );
    const controller = new AbortController();
    const cancelled = compile({
      ...opts,
      signal: controller.signal,
      clean: true,
    });
    controller.abort();
    await assert.rejects(cancelled, { name: "AbortError" });
    await assert.rejects(compile({ ...opts, entry: "../paper.tex" }));
  },
);
