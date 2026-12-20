import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createAgent } from "../core/agent/index.ts";
import { Project } from "../core/project/index.ts";
import { changes, type Variant } from "../core/revision/changes.ts";
const exec = promisify(execFile);
const script = path.resolve("skills/revisemaster/scripts/agent.mjs");
async function sandbox() {
  fs.mkdirSync(".ui-test", { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(".ui-test/agent-"));
  const root = path.join(dir, "稿件 Project");
  fs.mkdirSync(root);
  const main = path.join(root, "main.tex");
  const original = "Alpha one.\r\nAlpha two.\r\nRepeated.\r\nRepeated.\r\n";
  fs.writeFileSync(main, original);
  fs.writeFileSync(path.join(root, "end.tex"), "Final result.");
  fs.writeFileSync(path.join(root, "private.env"), "excluded");
  const p = new Project(root, path.join(dir, "data"));
  let allow = true;
  const start = () =>
    createAgent({
      directory: dir,
      project: () => p,
      allow: () => allow,
      open: async () => false,
      trial: async (changes) =>
        changes.map((c) => [c.path, c.after?.toString()]),
      notify: () => {},
    });
  let api = await start();
  const descriptor = path.join(dir, "bridge.json");
  const cli = async (...args: string[]) =>
    JSON.parse(
      (
        await exec(
          process.execPath,
          [
            script,
            ...args,
            "--descriptor",
            descriptor,
            "--session",
            "original",
          ],
          { windowsHide: true },
        )
      ).stdout,
    );
  async function request(
    route: string,
    data: any = {},
    sessionId = "original",
    origin = false,
  ) {
    const { url, token } = JSON.parse(fs.readFileSync(descriptor, "utf8"));
    const res = await fetch(url + "/" + route, {
      method: "POST",
      headers: {
        authorization: "Bearer " + token,
        ...(origin ? { origin: "http://localhost" } : {}),
      },
      body: JSON.stringify({ version: 2, sessionId, ...data }),
    });
    const result = await res.json();
    if (!res.ok) throw Error(result.error);
    return result;
  }
  return {
    p,
    root,
    dir,
    main,
    original,
    cli,
    request,
    gate(v: boolean) {
      allow = v;
    },
    ui: (name: string, data?: any) => api.action("review:" + name, data),
    async restart() {
      await api.close();
      api = await start();
      api.switchProject();
    },
    async close() {
      await api.close();
      p.close();
    },
  };
}
const variants: Variant[] = [
  {
    title: "Brief",
    reason: "Concise",
    edits: [
      { path: "main.tex", before: "Alpha one.", after: "Short." },
      { path: "end.tex", before: "Final result.", after: "Summary." },
    ],
  },
  {
    title: "Explicit",
    reason: "Clear",
    edits: [
      { path: "main.tex", before: "Alpha one.", after: "The first alpha." },
    ],
  },
];
test("Original-chat helper reads frozen files, sends proposals and receives accepted and manual edits", async (t) => {
  const s = await sandbox();
  t.after(s.close);
  const { cli, ui, request, main, p, dir } = s;
  await cli("connect", "--client", "codex-desktop");
  const mark = {
    file: "main.tex",
    line: 1,
    quote: "Alpha one.",
    kind: "text",
    page: 2,
    rects: [{ page: 2, x: 4, y: 10, width: 40, height: 12 }],
  };
  const note = await ui("add", { text: "改写", anchors: [mark] });
  await ui("update", { id: note, text: "改得简短些", anchors: [mark] });
  const queued = await ui("send");
  const { job } = await cli("wait", "--timeout", "2");
  assert.equal(job.id, queued);
  assert.ok(job.queuedAt > 0 && job.claimedAt >= job.queuedAt);
  assert.equal(job.notes[0].id, note);
  assert.deepEqual(job.notes[0].anchors[0], {
    ...mark,
    snapshot: job.snapshot,
  });
  assert.equal(job.notes[0].text, "改得简短些");
  fs.appendFileSync(main, "Additional text.\r\n");
  const snap = await cli("inspect", "--job", queued);
  assert.equal(snap.snapshot, job.snapshot);
  assert.deepEqual(snap.files, ["end.tex", "main.tex"]);
  const frozen = await cli(
    "read",
    "--snapshot",
    job.snapshot,
    "--path",
    "main.tex",
  );
  assert.equal(frozen.content, s.original);
  await request("read", { snapshot: job.snapshot, path: "main.tex" });
  await cli("progress", "--job", queued, "--stage", "drafting");
  assert.deepEqual((await ui("list")).jobs[0].progress, {
    id: queued,
    files: 2,
    read: 1,
    latest: "main.tex",
    stage: "drafting",
  });
  await assert.rejects(request("progress", { jobId: queued, stage: "custom" }));
  await assert.rejects(
    request("progress", { jobId: queued, stage: "checking" }, "other"),
  );
  await request("progress", { jobId: queued, stage: "checking" });
  assert.equal((await ui("list")).jobs[0].progress.stage, "checking");
  const file = path.join(dir, "variants.json");
  const response = { notes: [{ noteId: note, variants }] };
  fs.writeFileSync(file, JSON.stringify(response));
  await cli("propose", "--job", queued, "--file", file);
  await request("propose", { jobId: queued, response });
  await assert.rejects(
    request("progress", { jobId: queued, stage: "drafting" }),
  );
  await assert.rejects(request("propose", { jobId: queued, response: {} }));
  const selection = { id: note, index: 0, after: ["Authored.", "Summary."] };
  const preview = await ui("trial", selection);
  assert.equal(preview.length, 2);
  assert.match(fs.readFileSync(main, "utf8"), /^Alpha one/);
  await ui("apply", selection);
  assert.equal(
    fs.readFileSync(main, "utf8"),
    s.original.replace("Alpha one.", "Authored.") + "Additional text.\r\n",
  );
  assert.equal(p.read("end.tex").toString(), "Summary.");
  await ui("feedback");
  const decision = (await cli("wait", "--timeout", "2")).job;
  assert.equal(decision.previous, job.snapshot);
  assert.equal(decision.notes[0].choice.edits[0].after, "Authored.");
  assert.deepEqual(decision.changed, ["end.tex", "main.tex"]);
  await cli("complete", "--job", decision.id, "--summary", "ok");
  await s.restart();
  await ui("undo", { id: note });
  assert.equal(
    fs.readFileSync(main, "utf8"),
    s.original + "Additional text.\r\n",
  );
  assert.equal(p.read("end.tex").toString(), "Final result.");
});
test("All client labels, authorization, explicit retries, long polling and restart recovery", async (t) => {
  const s = await sandbox();
  t.after(s.close);
  const { ui, request } = s;
  for (const client of [
    "claude-code",
    "claude-desktop",
    "codex-desktop",
    "antigravity",
    "other",
  ]) {
    await request("connect", { client });
    assert.equal((await ui("status")).client, client);
    await ui("disconnect");
  }
  await assert.rejects(request("connect", { client: "other", version: 1 }));
  await request("connect", { client: "other" });
  await assert.rejects(request("connect", { client: "other" }, "intruder"));
  await assert.rejects(request("status", {}, "original", true));
  s.gate(false);
  await assert.rejects(request("inspect"));
  await assert.rejects(request("wait"));
  s.gate(true);
  await assert.rejects(request("open", { path: s.root }));
  const wait = request("wait", { timeoutMs: 2500 });
  const one = await ui("add", { text: "A", anchors: [] });
  const two = await ui("add", { text: "B", anchors: [] });
  const jobId = await ui("send");
  const { job } = await wait;
  assert.equal(job.notes.length, 2);
  const inspect = await request("inspect", { snapshot: job.snapshot });
  assert.deepEqual(inspect.files, ["end.tex", "main.tex"]);
  for (const file of ["../main.tex", "private.env", ".git/config"])
    await assert.rejects(
      request("read", { snapshot: job.snapshot, path: file }),
    );
  await s.restart();
  await request("connect", { client: "other" });
  assert.equal((await request("inspect", { jobId })).job.notes[1].id, two);
  await assert.rejects(
    request("propose", {
      jobId,
      response: { notes: [{ noteId: one, variants }] },
    }),
  );
  assert.ok(
    (await ui("list")).notes.every((n: any) => n.status === "processing"),
  );
  await request("fail", { jobId, error: "offline" });
  await ui("retry", { id: jobId });
  const retry = (await request("wait")).job;
  assert.notEqual(retry.id, jobId);
  await assert.rejects(request("fail", { jobId, error: "late" }));
  await request("propose", {
    jobId: retry.id,
    response: { notes: [one, two].map((noteId) => ({ noteId, variants })) },
  });
  assert.ok((await ui("list")).notes.every((n: any) => n.status === "ready"));
});
test("Submitting a new or edited draft queues the entire batch atomically", async (t) => {
  const s = await sandbox();
  t.after(s.close);
  const { ui, request } = s;
  await request("connect", { client: "other" });
  const id = await ui("add", { text: "one", anchors: [] });
  await assert.rejects(ui("send", { draft: { id, text: "  ", anchors: [] } }));
  assert.equal((await ui("list")).notes[0].status, "draft");
  const added = await ui("send", { draft: { text: "two", anchors: [] } });
  const { job } = await request("wait");
  assert.deepEqual(
    job.notes.map((n: any) => n.id),
    [id, added],
  );
  await request("read", { snapshot: job.snapshot, path: "main.tex" });
  await ui("retry", { id: job.id });
  await assert.rejects(
    request("progress", { jobId: job.id, stage: "drafting" }),
  );
  const retry = (await request("wait")).job;
  assert.equal((await ui("list")).jobs[0].progress, undefined);
  await request("fail", { jobId: retry.id, error: "paused" });
  const last = await ui("add", { text: "draft", anchors: [] });
  assert.equal(
    await ui("send", { draft: { id: last, text: "edited", anchors: [] } }),
    last,
  );
  const next = (await request("wait")).job;
  assert.equal(next.notes.length, 1);
  assert.equal(next.notes[0].text, "edited");
});

test("Selection ambiguity requires approval of the actual edited line; linked conflicts do not write", async (t) => {
  const s = await sandbox();
  t.after(s.close);
  const { ui, request, p } = s;
  await request("connect", { client: "other" });
  const note = await ui("add", {
    text: "Repeat",
    anchors: [
      {
        quote: "Repeated.",
        candidates: [3, 4].map((line) => ({
          file: "main.tex",
          line,
          quote: "Repeated.",
        })),
      },
    ],
  });
  const jobId = await ui("send");
  await request("wait");
  const variant = {
    title: "Selected",
    reason: "Choose line",
    edits: [
      { path: "main.tex", before: "Repeated.", after: "New text.", line: 4 },
      variants[0].edits[1],
    ],
  };
  await request("propose", {
    jobId,
    response: { notes: [{ noteId: note, variants: [variant, variants[1]] }] },
  });
  const payload = { id: note, index: 0, after: ["New text.", "Summary."] };
  await assert.rejects(ui("apply", payload));
  await assert.rejects(ui("apply", { ...payload, location: [0] }));
  fs.writeFileSync(path.join(s.root, "end.tex"), "Changed independently.");
  await assert.rejects(ui("apply", { ...payload, location: [1] }));
  assert.equal(p.read("main.tex").toString(), s.original);
  fs.writeFileSync(path.join(s.root, "end.tex"), "Final result.");
  await ui("apply", { ...payload, location: [1] });
  assert.ok(
    p.read("main.tex").toString().endsWith("Repeated.\r\nNew text.\r\n"),
  );
});
test("Linked patches preserve adjacent spans, CRLF and line-specific matches", async (t) => {
  const s = await sandbox();
  t.after(s.close);
  const { p, main } = s;
  const content = Array.from(
    { length: 240 },
    () => "Alpha beta. Alpha gamma.\r\n",
  ).join("");
  fs.writeFileSync(main, content);
  const id = p.snapshot("many edits");
  const variant = (edits: Variant["edits"]) => ({
    title: "many",
    reason: "test",
    edits,
  });
  const edits = Array.from({ length: 200 }, (_, i) => ({
    path: "main.tex",
    line: 200 - i,
    before: "Alpha beta.",
    after: "Short.",
  }));
  const [result] = changes(p, id, variant(edits), false);
  assert.equal(
    result.after?.toString(),
    "Short. Alpha gamma.\r\n".repeat(200) +
      "Alpha beta. Alpha gamma.\r\n".repeat(40),
  );
  const part = (before: string, line: number) => ({
    path: "main.tex",
    line,
    before,
    after: "X",
  });
  assert.ok(
    changes(
      p,
      id,
      variant([part("Alpha beta.", 2), part(" Alpha gamma.", 2)]),
      true,
    )[0]
      .after?.toString()
      .includes("XX\r\n"),
  );
  assert.throws(
    () => changes(p, id, variant([part("Alpha", 1)]), false),
    /重复/,
  );
  assert.throws(
    () => changes(p, id, variant([part("gamma", 242)]), false),
    /行号/,
  );
  assert.throws(
    () =>
      changes(
        p,
        id,
        variant([part("Alpha beta.", 1), part("beta.", 1)]),
        false,
      ),
    /重叠/,
  );
  assert.equal(fs.readFileSync(main, "utf8"), content);
});

test("Project proposals can create and rename text files, but reject ambiguous or unsafe replacements", async (t) => {
  const s = await sandbox();
  t.after(s.close);
  const p = s.p,
    snapshot = p.snapshot("baseline");
  const attempt = (edits: Variant["edits"]) =>
    changes(p, snapshot, { title: "files", reason: "build", edits }, true);
  for (const file of [
    "../secret.tex",
    ".git/hook.tex",
    "main.tex:extra.tex",
    "bad.exe",
    "CON.tex",
    "file.tex/../x.tex",
    "MAIN.TEX",
  ]) {
    assert.throws(() => attempt([{ path: file, before: null, after: "no" }]));
  }
  assert.throws(() =>
    attempt([{ path: "main.tex", before: "Repeated.", after: "Which?" }]),
  );
  assert.throws(() => attempt([variants[0].edits[0], variants[0].edits[0]]));
  const group = attempt([
    { path: "extra/test.tex", before: null, after: "new" },
    {
      path: "end.tex",
      renameTo: "extra/end.tex",
      before: "Final result.",
      after: "Renamed.",
    },
  ]);
  p.apply(group, "file operations");
  assert.equal(p.read("extra/test.tex").toString(), "new");
  assert.equal(p.read("extra/end.tex").toString(), "Renamed.");
  assert.equal(p.files().includes("end.tex"), false);
});
test("Skill packaging has one command guide, updates edited copies with recovery and supports repeated installs", async () => {
  fs.mkdirSync(".ui-test", { recursive: true });
  const base = fs.mkdtempSync(path.resolve(".ui-test/skill-"));
  const target = path.join(base, "skills/revisemaster");
  const install = () =>
    exec(process.execPath, ["scripts/install-skill.mjs", "--target", target], {
      windowsHide: true,
    });
  await install();
  const read = (f: string) => fs.readFileSync(path.join(target, f), "utf8");
  assert.equal(
    read("references/agent-usage.md"),
    fs.readFileSync("docs/agent-usage.md", "utf8"),
  );
  await install();
  assert.ok(!fs.existsSync(path.join(base, "revisemaster-skill-backups")));
  fs.appendFileSync(path.join(target, "SKILL.md"), "\nAuthor-specific note");
  await install();
  const backups = path.join(base, "revisemaster-skill-backups");
  const restored = fs.readFileSync(
    path.join(backups, fs.readdirSync(backups)[0], "SKILL.md"),
    "utf8",
  );
  assert.match(restored, /Author-specific note/);
  assert.doesNotMatch(read("SKILL.md"), /Author-specific note/);
});
test("Agent bridge and connector CLI expose structured update discovery", async (t) => {
  fs.mkdirSync(".ui-test", { recursive: true });
  const dir = fs.mkdtempSync(path.resolve(".ui-test/agent-update-"));
  const api = await createAgent({
    directory: dir,
    project: () => null,
    open: async () => false,
    trial: async () => [],
    notify: () => {},
    appVersion: "1.0.3",
    checkUpdate: async () => ({
      tool: "ReviseMaster",
      repo: "wyz0903/ReviseMaster",
      currentVersion: "1.0.3",
      latestVersion: "1.0.4",
      updateAvailable: true,
      releaseUrl: "https://github.com/wyz0903/ReviseMaster/releases/tag/v1.0.4",
      publishedAt: "2026-12-20T10:00:00Z",
      notes: "New release",
      assets: [
        {
          name: "revisemaster.skill",
          downloadUrl:
            "https://github.com/wyz0903/ReviseMaster/releases/download/v1.0.4/revisemaster.skill",
          size: 6200,
        },
      ],
    }),
  });
  t.after(() => api.close());
  const descriptor = path.join(dir, "bridge.json");
  const desc = JSON.parse(fs.readFileSync(descriptor, "utf8"));
  assert.equal(desc.appVersion, "1.0.3");
  const { stdout } = await exec(
    process.execPath,
    [script, "check-update", "--descriptor", descriptor],
    { windowsHide: true },
  );
  const result = JSON.parse(stdout);
  assert.equal(result.tool, "ReviseMaster");
  assert.equal(result.repo, "wyz0903/ReviseMaster");
  assert.equal(result.currentVersion, "1.0.3");
  assert.equal(result.latestVersion, "1.0.4");
  assert.equal(result.updateAvailable, true);
  assert.equal(result.assets[0].name, "revisemaster.skill");
});
