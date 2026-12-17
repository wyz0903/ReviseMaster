import test from "node:test";
import assert from "node:assert/strict";
import { reviewQuote } from "../src/review/quote.ts";

const pdf = (quote: string) => reviewQuote({ kind: "text", page: 1, quote });

test("PDF excerpts reflow visual lines without modifying the selected text or coordinates", () => {
  const quote =
    "S. Smith  \r\n et al. [9] tested a model\non a held-out sample.";
  const anchor = Object.freeze({ kind: "text", page: 2, x: 11, y: 54, quote });
  assert.equal(
    reviewQuote(anchor),
    "S. Smith et al. [9] tested a model on a held-out sample.",
  );
  assert.equal(anchor.quote, quote);
});

test("PDF excerpts preserve compound words and join discretionary hyphenation", () => {
  assert.equal(
    pdf("an encoder–\ndecoder and a state-\nof-the-art measure\u00ad\nment"),
    "an encoder–decoder and a state-of-the-art measurement",
  );
  assert.equal(
    pdf("models (\nFig. 2\n) and results\n."),
    "models (Fig. 2) and results.",
  );
});

test("Printed hyphens are removed only for source-confirmed words", () => {
  const anchor = {
    kind: "text",
    page: 1,
    quote: "each se-\nquence and the encoder-\ndecoder. Re-\ncover.",
    candidates: [
      {
        file: "main.tex",
        line: 1,
        quote: "each sequence and the encoder-decoder. Recover.",
      },
      { file: "main.tex", line: 8, quote: "Re-cover." },
    ],
  };
  assert.equal(
    reviewQuote(anchor),
    "each sequence and the encoder-decoder. Re-cover.",
  );
  assert.equal(pdf("each se-\nquence"), "each se-quence");
});

test("Chinese PDF text reflows without inserting spaces around characters or punctuation", () => {
  assert.equal(
    pdf("分析模\n型，\r\n并在第 2 页给出\u2028结果\n。"),
    "分析模型，并在第 2 页给出结果。",
  );
});

test("Source excerpts, outline entries and box selections keep their contents", () => {
  const quote = "\\begin{align}\n  a &= b \\\\\n  c &= d\n\\end{align}";
  assert.equal(reviewQuote({ kind: "source", file: "main.tex", quote }), quote);
  assert.equal(reviewQuote({ file: "main.tex", line: 1, quote }), quote);
  assert.equal(reviewQuote({ page: 3, kind: "box", quote: "" }), "");
});
