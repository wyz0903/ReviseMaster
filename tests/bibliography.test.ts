import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  references,
  duplicate,
  paperMaster,
} from "../core/bibliography/index.ts";

test("BibTeX indexes preserve exact source spans, escapes, nested fields and hash concatenation", () => {
  const entry = String.raw`@Article{key,
   title = {An {AI} study: {A, B} \& C,
            \{control\} \% #1} # " (final)",
   author = {Doe, Jane}, doi={10.1234/study_v2}}`.replaceAll("\n", "\r\n");
  const header =
    '% @article{ignore, title={ignored}}\r\n@string{lab="实验室"}\r\n';
  const body =
    header +
    entry +
    "\r\n@comment{other @book{skip,title={hidden}}}\r\n" +
    '@book(second, title=lab # {，报告}, year=2026) @book{third, title="Partial"}';
  const refs = references("papers.bib", body);
  assert.deepEqual(
    refs.map((r) => r.key),
    ["key", "second", "third"],
  );
  assert.equal(refs[0].quote, entry);
  assert.equal(refs[0].line, 3);
  assert.equal(refs[0].title, "An AI study: A, B & C, {control} % #1 (final)");
  assert.equal(refs[0].doi, "10.1234/study_v2");
  assert.equal(refs[1].line, 8);
  assert.equal(refs[1].title, "实验室，报告");
  assert.equal(refs[2].title, "Partial");
  assert.equal(refs[2].doi, "");
});

test("key, DOI URL and normalized title matching do not conflate incomplete references", () => {
  const [a, b] = references(
    "a.bib",
    "@article{Lee2025, title={{Some} Title}, doi={10.3333/A-1}}\n@misc{Anonymous,year=2010}",
  );
  const find = (line: string) =>
    duplicate([a, b], references("b.bib", line)[0]);
  assert.equal(find("@article{Lee2025,year=2020}"), a);
  assert.equal(find('@misc{other,doi="https://doi.org/10.3333/a-1"}'), a);
  assert.equal(find("@misc{other,title={SOME TITLE.}}"), a);
  assert.equal(find("@misc{other,doi={10.3333/a1}}"), undefined);
  assert.equal(find("@misc{other,year=2010}"), undefined);
});

test("PaperMaster rejects malformed identifiers before invoking a subprocess", async () => {
  await assert.rejects(paperMaster("unreachable", "", "--help"), /编号/);
  await assert.rejects(paperMaster("", "paper"), /程序/);
});

const exe = process.env.REVISEMASTER_TEST_PAPERMASTER;
test(
  "PaperMaster CLI imports a synthetic PDF into an isolated library and exports an editable project citation",
  { skip: !exe },
  async (t) => {
    const testRoot = path.resolve(".ui-test");
    const pdf = fs
      .readdirSync(testRoot)
      .filter((name) => /^desktop-[\w-]+$/.test(name))
      .map((name) => path.join(testRoot, name, "submission.pdf"))
      .find((file) => fs.existsSync(file));
    assert.ok(
      pdf,
      "Run node scripts/check-desktop.cjs first to generate a synthetic submission.pdf",
    );
    const dir = fs.mkdtempSync(path.join(testRoot, "pm-"));
    const library = path.join(dir, "library");
    const previous = process.env.PAPERMASTER_LIBRARY;
    process.env.PAPERMASTER_LIBRARY = library;
    t.after(() => {
      if (previous === undefined) delete process.env.PAPERMASTER_LIBRARY;
      else process.env.PAPERMASTER_LIBRARY = previous;
    });
    const cli = (...args: string[]) =>
      JSON.parse(
        execFileSync(exe!, ["--library", library, ...args], {
          cwd: dir,
          env: { ...process.env, PYTHONUTF8: "1" },
          encoding: "utf8",
          timeout: 30000,
          windowsHide: true,
        }),
      );
    const title = "ReviseMaster Integration 研究报告 % {Sample} #123";
    const doi = "10.9999/example.2026";
    const metadata = path.join(dir, "metadata.json");
    fs.writeFileSync(
      metadata,
      JSON.stringify({ title, doi, year: 2026, authors: ["Research Writer"] }),
    );
    const sha = (file: string) =>
      createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    const hash = sha(pdf);
    const { id, created } = cli("import", pdf, "--metadata", metadata);
    assert.ok(created);
    const detail = cli("show", id);
    assert.equal(detail.file_sha256, hash);
    assert.equal(sha(path.join(library, "papers", id + ".pdf")), hash);
    const found = await paperMaster(exe!, "ReviseMaster Integration");
    assert.ok(Array.isArray(found));
    assert.equal(found.length, 1);
    assert.equal(found[0].id, id);
    assert.equal(found[0].title, title);
    const r = await paperMaster(exe!, "", id);
    assert.ok(!Array.isArray(r));
    assert.equal(r.title, title);
    assert.equal(r.doi, doi);
    assert.equal(r.key, id);
    const local = references("references.bib", r.quote);
    assert.equal(duplicate(local, { ...r, key: "different" }), local[0]);
    assert.equal(cli("show", id).revision, detail.revision);
    assert.equal(sha(pdf), hash);
  },
);
