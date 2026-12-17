import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import {
  Project,
  backup,
  restoreBackup,
  zipFiles,
  extractZip,
  safePath,
  historyAction,
} from "../core/project/index.ts";
const work = () => {
  fs.mkdirSync(".ui-test", { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(".ui-test", "版本 test-"));
  const root = path.join(dir, "paper"),
    data = path.join(dir, "private");
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, "chapters"));
  fs.writeFileSync(path.join(root, "main.tex"), "A\r\nmiddle\r\nB\r\n");
  fs.writeFileSync(path.join(root, "chapters", "摘要.tex"), "原文");
  fs.writeFileSync(path.join(root, "paper.aux"), "temporary");
  fs.writeFileSync(path.join(root, "plot.pdf"), Buffer.from([0, 1, 2, 3]));
  return { dir, root, data, p: new Project(root, data) };
};
const b = (s: string) => Buffer.from(s);
test("immutable automatic history, named PDF, linked edits, external conflicts, hunk restoration, private backup", async (t) => {
  const { dir, p } = work();
  t.after(() => p.close());
  const a = p.snapshot("original");
  p.attach(a, "pdf", b("%PDF"));
  const named = p.snapshot("first", true, {
    entry: "main.tex",
    engine: "xelatex",
    pdfId: a,
  });
  assert.equal(p.attachment(named, "pdf")?.toString(), "%PDF");
  const { rows } = await historyAction(p, "history:list", {}, "", false, {});
  assert.equal(rows[0].pdf, true);
  assert.equal(rows[0].entry, "main.tex");
  assert.deepEqual(p.files(), ["chapters/摘要.tex", "main.tex", "plot.pdf"]);
  const changes = [
    {
      path: "main.tex",
      before: p.read("main.tex"),
      after: b("C\r\nmiddle\r\nD\r\n"),
    },
    { path: "chapters/摘要.tex", before: b("原文"), after: b("新稿") },
  ];
  assert.throws(() =>
    p.apply([changes[0], { ...changes[1], before: b("other") }], "conflict"),
  );
  assert.equal(p.read("main.tex").toString(), "A\r\nmiddle\r\nB\r\n");
  const id = p.apply(changes, "linked");
  assert.equal(p.blob(id, "chapters/摘要.tex").toString(), "新稿");
  assert.equal(p.blob(a, "chapters/摘要.tex").toString(), "原文");
  const options = { id: named, right: id, file: "main.tex", index: 1 };
  await historyAction(p, "history:fragment", options, "", false, {});
  assert.equal(p.read("main.tex").toString(), "C\r\nmiddle\r\nB\r\n");
  await assert.rejects(
    historyAction(p, "history:fragment", options, "", false, {}),
  );
  await historyAction(
    p,
    "history:restore",
    { ...options, right: p.head() },
    "",
    false,
    {},
  );
  assert.equal(p.read("main.tex").toString(), "A\r\nmiddle\r\nB\r\n");
  assert.equal(p.read("chapters/摘要.tex").toString(), "新稿");
  const zip = path.join(dir, "backup.zip");
  fs.writeFileSync(path.join(p.dataDir, "review.json"), '{"notes":[]}');
  backup(p, zip, { entry: "main.tex" });
  const root = path.join(dir, "new"),
    data = path.join(dir, "history");
  assert.deepEqual(restoreBackup(zip, root, data), { entry: "main.tex" });
  const r = new Project(root, data);
  t.after(() => r.close());
  assert.equal(r.attachment(named, "pdf")?.toString(), "%PDF");
  assert.equal(r.head(), p.head());
  assert.equal(r.read("chapters/摘要.tex").toString(), "新稿");
  assert.equal(
    fs.readFileSync(path.join(data, "review.json"), "utf8"),
    '{"notes":[]}',
  );
  assert.equal(fs.readdirSync(path.join(r.dataDir, "objects")).length, 7);
});
test("project containment, empty-directory ZIP extraction and duplicate path rejection", (t) => {
  const { dir, root, p } = work();
  t.after(() => p.close());
  for (const file of [
    "../paper/main.tex",
    "C:/unsafe",
    "x/.git/config",
    "x/.git./a",
    "foo/COM1.tex",
    "a\\b",
    "dir//file",
    "a:NUL",
  ])
    assert.throws(() => safePath(root, file));
  fs.symlinkSync(p.dataDir, path.join(root, "junction"), "junction");
  assert.throws(() => p.read("junction/history.sqlite"));
  const zip = path.join(dir, "paper.zip");
  assert.throws(() =>
    zipFiles(zip, { "main.tex": b("x"), "MAIN.TEX": b("y") }),
  );
  zipFiles(zip, { "intro/摘要.tex": b("新") });
  assert.throws(() => extractZip(zip, root));
  const out = path.join(dir, "extracted");
  extractZip(zip, out);
  assert.equal(fs.readFileSync(path.join(out, "intro/摘要.tex"), "utf8"), "新");
});
test("cleanup keeps pinned and named history, recovers interrupted writes on launch", (t) => {
  const { p, root, data } = work();
  const first = p.snapshot("pinned");
  p.pin(first);
  const named = p.snapshot("named", true);
  const temp = p.apply(
    [{ path: "chapters/摘要.tex", before: b("原文"), after: b("middle") }],
    "temp",
  );
  const latest = p.apply(
    [{ path: "chapters/摘要.tex", before: b("middle"), after: b("last") }],
    "later",
  );
  const before = p.get(latest).manifest["chapters/摘要.tex"];
  const after = p.get(temp).manifest["chapters/摘要.tex"];
  p.close();
  const db = new DatabaseSync(path.join(data, "history.sqlite"));
  db.exec("UPDATE snapshots SET created=0");
  db.prepare("INSERT INTO journal VALUES(1,?)").run(
    JSON.stringify([
      { path: "chapters/摘要.tex", before, after, token: randomUUID() },
    ]),
  );
  db.close();
  fs.writeFileSync(path.join(root, "chapters/摘要.tex"), "middle");
  const q = new Project(root, data);
  t.after(() => q.close());
  assert.equal(q.read("chapters/摘要.tex").toString(), "last");
  assert.deepEqual(
    q.list().map((s) => s.id),
    [latest, named, first],
  );
  assert.throws(() => q.get(temp));
});
test("local Git is trust-gated, requires explicit staging and confirms the exact index", async (t) => {
  const { p } = work();
  t.after(() => p.close());
  const git = fs.existsSync("dist-git/cmd/git.exe")
    ? path.resolve("dist-git/cmd/git.exe")
    : "git";
  const run = (op: string, data: any = {}, trust = true) =>
    historyAction(p, "history:git:" + op, data, git, trust, {});
  await assert.rejects(run("init", {}, false));
  assert.equal((await run("init")).exists, true);
  await run("stage", { file: "main.tex" });
  await run("unstage", { file: "main.tex" });
  await run("stage", { file: "main.tex" });
  const data = { message: "first", author: "Test", email: "test@example.test" };
  const stage = await run("commit", data);
  assert.equal(stage.files, "main.tex");
  await run("stage", { file: "chapters/摘要.tex" });
  await assert.rejects(run("commit", { ...data, ...stage }));
  const reread = await run("commit", data);
  const status = await run("commit", { ...data, ...reread });
  assert.equal(status.commits[0].subject, "first");
  assert.match(await run("show", { sha: status.commits[0].sha }), /原文/);
  assert.ok(status.rows.some((r: any) => r.file === "plot.pdf" && r.x === "?"));
});

test("coalesced writes preserve historical builds and their immutable labels", (t) => {
  const { p } = work();
  t.after(() => p.close());
  p.meta = { entry: "main.tex", engine: "pdflatex" };
  const base = p.snapshot("initial");
  p.attach(base, "pdf", b("old PDF"));
  const named = p.snapshot("submitted", true);
  p.attach(named, "pdf", b("another PDF"));
  assert.equal(p.attachment(named, "pdf")?.toString(), "old PDF");
  p.meta = { entry: "other.tex", engine: "lualatex", pdfId: named };
  const different = p.snapshot("other entry");
  assert.notEqual(different, named);
  assert.equal(p.attachment(different, "pdf"), null);
  const change = (text: string) =>
    p.apply(
      [{ path: "main.tex", before: p.read("main.tex"), after: b(text) }],
      "编辑 · main.tex",
    );
  const first = change("draft");
  const second = change("finished");
  assert.ok(!p.list().some((row) => row.id === first));
  assert.ok(p.list().some((row) => row.id === second));
  assert.equal(p.blob(first, "main.tex").toString(), "draft");
  assert.throws(() =>
    p.apply([{ path: "new.aux", before: null, after: b("generated") }], "aux"),
  );
});

test("recovery preserves independent external changes while rolling back partial writes", (t) => {
  const { p, root, data } = work();
  const initial = p.get(p.snapshot("initial"));
  const second = p.get(
    p.apply(
      ["main.tex", "chapters/摘要.tex"].map((file) => ({
        path: file,
        before: p.read(file),
        after: b("interrupted"),
      })),
      "group",
    ),
  );
  p.close();
  const db = new DatabaseSync(path.join(data, "history.sqlite"));
  db.prepare("DELETE FROM snapshots WHERE id=?").run(second.id);
  const writes = ["main.tex", "chapters/摘要.tex"].map((file) => ({
    path: file,
    before: initial.manifest[file],
    after: second.manifest[file],
    token: randomUUID(),
  }));
  db.prepare("INSERT INTO journal VALUES(1,?)").run(JSON.stringify(writes));
  db.close();
  fs.writeFileSync(path.join(root, "chapters/摘要.tex"), "new external edit");
  const restored = new Project(root, data);
  t.after(() => restored.close());
  assert.equal(restored.read("main.tex").toString(), "A\r\nmiddle\r\nB\r\n");
  assert.equal(
    restored.read("chapters/摘要.tex").toString(),
    "new external edit",
  );
});
