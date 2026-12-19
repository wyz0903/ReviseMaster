const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const AdmZip = require("adm-zip");
const { _electron: electron } = require("playwright");
const base = path.resolve(__dirname, "..");
const testRoot = path.join(base, ".ui-test");
fs.mkdirSync(testRoot, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(testRoot, "desktop-"));
function folder(name) {
  const directory = path.join(sandbox, name);
  fs.mkdirSync(directory);
  return directory;
}
const paper = folder("论文 source");
fs.mkdirSync(path.join(paper, "sections"));
const body = "\\section{Methods}\r\nAccuracy improves with more data.\r\n";
const bib =
  "@book{sample, title={Study}, author={Test, Jane}, publisher={Example}, year={2026}}\n";
const source = String.raw`\documentclass[twocolumn]{article}
\title{Test title}
\begin{document}
\maketitle
\input{sections/body}
We cite \cite{sample}.
\bibliographystyle{plain}
\bibliography{refs}
\end{document}
`;
const file = "sections/body.tex";
const bodyPath = path.join(paper, file);
fs.writeFileSync(bodyPath, body);
fs.writeFileSync(path.join(paper, "main.tex"), source);
fs.writeFileSync(path.join(paper, "refs.bib"), bib);
fs.writeFileSync(
  path.join(paper, "supplement.tex"),
  "\\documentclass{article}\n\\begin{document}Supplement\\end{document}\n",
);
fs.writeFileSync(
  path.join(paper, ".latexmkrc"),
  'die "Unexpected startup file";',
);
const env = {
  ...process.env,
  REVISEMASTER_DATA_DIR: folder("private"),
  REVISEMASTER_TEST: "1",
  REVISEMASTER_TEST_PROJECT: paper,
};
delete env.ELECTRON_RUN_AS_NODE;
const preferences = path.join(env.REVISEMASTER_DATA_DIR, "preferences.json");
fs.writeFileSync(
  preferences,
  JSON.stringify({ theme: "light", retained: "test" }),
);
const exe = process.env.REVISEMASTER_TEST_EXE;
async function check() {
  const app = await electron.launch({
    executablePath: exe || require("electron"),
    args: exe ? [] : [base],
    env,
    cwd: base,
    timeout: 60000,
  });
  let win;
  try {
    win = await app.firstWindow({ timeout: 60000 });
    await win.waitForFunction(() => !!window.reviseMaster);
    const dialogs = (...paths) =>
      app.evaluate(({ dialog }, list) => {
        const next = () => {
          const value = list.shift();
          if (!value) throw Error("Unexpected dialog");
          return value;
        };
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [next()],
        });
        dialog.showSaveDialog = async () => ({
          canceled: false,
          filePath: next(),
        });
        dialog.showMessageBox = async () => ({
          response: 0,
          checkboxChecked: false,
        });
      }, paths);
    await dialogs();
    const invoke = (action, data = {}) =>
      win.evaluate(
        async ([action, data]) => {
          const res = await window.reviseMaster.invoke(action, data);
          if (!res.ok) throw Error(action + " · " + res.error);
          if (res.value instanceof Uint8Array)
            return {
              header: new TextDecoder().decode(res.value.slice(0, 4)),
              size: res.value.length,
            };
          return res.value;
        },
        [action, data],
      );
    const status = async () => (await invoke("state")).project;
    const ready = async () => {
      const timeout = Date.now() + 60000;
      while (Date.now() < timeout) {
        const state = await status();
        if (!state.compiling && state.buildId && !state.stale) return state;
        if (!state.compiling && state.stale && state.log)
          throw Error(state.log.slice(-2000));
        await new Promise((r) => setTimeout(r, 120));
      }
      throw Error("Initial compilation timed out");
    };
    const initial = await ready();
    assert.equal(initial.root, paper);
    assert.equal((await invoke("theme:get")).preference, "light");
    assert.equal(JSON.parse(fs.readFileSync(preferences)).theme, "light");
    await invoke("theme:set", { preference: "dark" });
    assert.equal(initial.index.outline[0].quote, "标题");
    assert.ok(initial.index.entries.includes("supplement.tex"));
    assert.ok(initial.trusted);
    assert.deepEqual(fs.readdirSync(paper).sort(), [
      ".latexmkrc",
      "main.tex",
      "refs.bib",
      "sections",
      "supplement.tex",
    ]);
    const id = initial.buildId;
    assert.equal((await invoke("pdf", { id })).header, "%PDF");
    const point = await invoke("forward", { file, line: 2 });
    assert.ok(point);
    const result = await invoke("inverse", {
      ...point,
      id,
      quote: "Accuracy improves",
    });
    assert.equal(result.file, file);
    assert.equal(result.line, 2);
    await invoke("configure", { auto: false });
    await invoke("review:add", {
      text: "Private note",
      anchors: [{ quote: "Accuracy improves", file, line: 2 }],
    });
    const named = (await invoke("history:name", { label: "Draft" })).rows[0];
    assert.equal(
      (await invoke("history:pdf", { id: named.id })).header,
      "%PDF",
    );
    await invoke("write", {
      file,
      before: body,
      text: "\\MisspelledCommand\n",
    });
    await assert.rejects(invoke("build"), /编译失败/);
    const broken = await status();
    assert.ok(broken.stale);
    assert.equal(broken.buildId, id);
    assert.ok(broken.diagnostics.some((d) => d.type === "error"));
    const bad = (await invoke("history:list")).rows[0];
    await invoke("history:restore", { file, id: named.id, right: bad.id });
    assert.equal(fs.readFileSync(bodyPath, "utf8"), body);
    fs.writeFileSync(bodyPath, body + "External changes.\r\n");
    await assert.rejects(
      invoke("write", { file, before: body, text: "overwrite" }),
      /修改|变化|冲突/,
    );
    await invoke("replace", {
      q: "External changes.",
      value: "Revised content.",
    });
    assert.match(fs.readFileSync(bodyPath, "utf8"), /Revised content\.\r\n/);
    await invoke("add", { file: "file.tex" });
    await invoke("move", { file: "file.tex", to: "another/notes.tex" });
    await invoke("remove", { file: "another/notes.tex" });
    await assert.rejects(invoke("read", { file: "../external.tex" }));
    const newItem = {
      entry:
        "@book{More, title={More Data}, author={Author, A}, publisher={Example}, year={2025}}",
      file: "refs.bib",
    };
    await invoke("bib:add", newItem);
    await assert.rejects(invoke("bib:add", newItem), /重复/);
    assert.equal((await invoke("history:git:status")).exists, false);
    await invoke("history:git:init");
    await invoke("history:git:stage", { file: "main.tex" });
    const commit = {
      message: "Test",
      author: "Test",
      email: "test@example.test",
    };
    const index = await invoke("history:git:commit", commit);
    assert.equal(index.files, "main.tex");
    const repo = await invoke("history:git:commit", { ...commit, ...index });
    assert.equal(repo.commits[0].subject, "Test");

    await invoke("configure", {
      entry: "supplement.tex",
      auto: false,
      engine: "lualatex",
    });
    await invoke("build");
    await invoke("configure", { entry: "main.tex" });
    assert.equal((await status()).engine, "pdflatex");
    await invoke("build");
    const savedPDF = path.join(sandbox, "submission.pdf");
    const archive = path.join(sandbox, "source.zip");
    const backup = path.join(sandbox, "private.rmbak");
    const copy = folder("copy");
    await dialogs(savedPDF, backup, copy);
    assert.ok(await invoke("export", { kind: "pdf" }));
    assert.ok(await invoke("export", { kind: "backup" }));
    assert.ok(await invoke("copy"));
    assert.equal(fs.readFileSync(savedPDF).subarray(0, 4).toString(), "%PDF");
    assert.deepEqual(
      fs.readFileSync(path.join(copy, file)),
      fs.readFileSync(bodyPath),
    );
    assert.equal(fs.existsSync(path.join(copy, ".git")), false);
    const privateZip = new AdmZip(backup);
    assert.match(privateZip.readAsText("review.json"), /Private note/);
    const list = ["main.tex", file, "refs.bib"];
    await dialogs(archive, archive, archive);
    await assert.rejects(
      invoke("export", { kind: "zip", list: [...list, ".latexmkrc"] }),
    );
    await assert.rejects(invoke("export", { kind: "zip", list: ["main.tex"] }));
    assert.equal(fs.existsSync(archive), false);
    assert.ok(await invoke("export", { kind: "zip", list, bbl: true }));
    const shipped = new AdmZip(archive);
    assert.deepEqual(
      shipped
        .getEntries()
        .map((e) => e.entryName)
        .sort(),
      [...list, "main.bbl"].sort(),
    );
    assert.match(shipped.readAsText("main.bbl"), /Jane/);
    const unpacked = folder("unpacked");
    const restored = folder("restored");
    await dialogs(archive, unpacked, backup, restored);
    await invoke("new", { kind: "zip" });
    assert.equal((await status()).root, unpacked);
    assert.equal((await status()).trusted, false);
    await assert.rejects(invoke("history:git:init"), /信任/);
    await assert.rejects(invoke("build"), /信任/);
    await invoke("configure", { auto: false });
    await invoke("trust");
    await invoke("build");
    assert.equal((await status()).stale, false);
    assert.equal((await invoke("review:list")).notes.length, 0);
    await invoke("new", { kind: "backup" });
    assert.equal((await status()).root, restored);
    assert.equal((await status()).trusted, false);
    assert.equal((await invoke("review:list")).notes[0].text, "Private note");
    assert.equal(
      (await invoke("history:pdf", { id: named.id })).header,
      "%PDF",
    );
    assert.deepEqual(
      fs.readFileSync(path.join(restored, file)),
      fs.readFileSync(bodyPath),
    );
    assert.equal(fs.existsSync(path.join(restored, ".git")), false);
    const saved = JSON.parse(fs.readFileSync(preferences));
    assert.equal(saved.theme, "dark");
    assert.equal(saved.recent[0], restored);
    assert.equal(saved.retained, "test");
    console.log(
      "Electron worker OK: native dialogs, TeX + SyncTeX, stale PDF, external conflicts, local Git, file edits, .bib, ZIP validation, verified exports, private backup recovery.",
    );
  } finally {
    await app.close().catch(() => {});
  }
}
check().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
