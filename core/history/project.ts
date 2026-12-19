import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import {
  emptyDir,
  isGenerated,
  pathKey,
  projectFiles,
  safePath,
  validName,
} from "../project/paths.ts";

export type Change = {
  path: string;
  before: Buffer | null;
  after: Buffer | null;
};
export type Manifest = Record<string, string>;
type Write = {
  path: string;
  before: string | null;
  after: string | null;
  token: string;
};
export type Snapshot = {
  id: string;
  label: string;
  named: number;
  pinned: number;
  visible: number;
  created: number;
  manifest: Manifest;
  meta: any;
  attachments: Manifest;
};
export const hash = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const decode = (r: any): Snapshot => ({
  ...r,
  manifest: JSON.parse(r.manifest),
  meta: JSON.parse(r.meta),
  attachments: JSON.parse(r.attachments),
});
const equal = (a: Buffer | null, b: Buffer | null) =>
  a === null || b === null ? a === b : a.equals(b);
const within = (root: string, dir: string) => {
  const relative = path.relative(root, dir);
  return (
    !relative ||
    (!relative.startsWith(".." + path.sep) &&
      relative !== ".." &&
      !path.isAbsolute(relative))
  );
};
export class Project {
  root: string;
  dataDir: string;
  meta: any = {};
  private db: DatabaseSync;
  private objects: string;
  private cache = new Map<string, { stamp: string; sha: string }>();
  constructor(root: string, dataDir: string) {
    this.root = fs.realpathSync.native(root);
    if (!fs.statSync(this.root).isDirectory())
      throw Error("需要一个 TeX 项目文件夹");
    if (within(this.root, path.resolve(dataDir)))
      throw Error("项目不能包含应用数据目录");
    fs.mkdirSync(dataDir, { recursive: true });
    this.dataDir = fs.realpathSync.native(dataDir);
    if (within(this.root, this.dataDir) || within(this.dataDir, this.root))
      throw Error("项目与历史目录必须分离");
    this.objects = path.join(this.dataDir, "objects");
    fs.mkdirSync(this.objects, { recursive: true });
    this.db = new DatabaseSync(path.join(this.dataDir, "history.sqlite"), {
      allowExtension: false,
    });
    this.db.exec(
      "PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, label TEXT NOT NULL, named INTEGER NOT NULL, pinned INTEGER NOT NULL, visible INTEGER NOT NULL, created INTEGER NOT NULL, manifest TEXT NOT NULL, meta TEXT NOT NULL, attachments TEXT NOT NULL); CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY CHECK(id=1), writes TEXT NOT NULL); CREATE TABLE IF NOT EXISTS preferences(days INTEGER NOT NULL)",
    );
    try {
      this.recover();
      this.prune();
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  close() {
    this.db.close();
  }
  files() {
    return projectFiles(this.root);
  }
  read(file: string) {
    return fs.readFileSync(safePath(this.root, file));
  }
  current(file: string): Buffer | null {
    const dest = safePath(this.root, file);
    return fs.existsSync(dest) ? fs.readFileSync(dest) : null;
  }
  objectPath(sha: string) {
    if (!/^[a-f0-9]{64}$/.test(sha)) throw Error("无效的历史对象");
    return path.join(this.objects, sha);
  }
  private put(buf: Buffer) {
    const sha = hash(buf);
    const location = this.objectPath(sha);
    if (!fs.existsSync(location)) {
      const tmp = location + ".tmp";
      fs.writeFileSync(tmp, buf, { flush: true });
      fs.renameSync(tmp, location);
    }
    return sha;
  }
  bytes(sha: string) {
    const b = fs.readFileSync(this.objectPath(sha));
    if (hash(b) !== sha) throw Error("历史对象损坏");
    return b;
  }
  private scan() {
    const manifest: Manifest = Object.create(null);
    for (const file of this.files()) {
      const st = fs.statSync(safePath(this.root, file), { bigint: true });
      const stamp = [st.size, st.mtimeNs, st.ctimeNs, st.ino].join(":");
      const prev = this.cache.get(file);
      const sha = prev?.stamp === stamp ? prev.sha : this.put(this.read(file));
      this.cache.set(file, { stamp, sha });
      manifest[file] = sha;
    }
    return manifest;
  }
  head(): string | null {
    return (
      (this.db
        .prepare("SELECT id FROM snapshots ORDER BY rowid DESC LIMIT 1")
        .get()?.id as string) ?? null
    );
  }
  get(id: string) {
    const r = this.db.prepare("SELECT * FROM snapshots WHERE id=?").get(id);
    if (!r) throw Error("历史版本不存在或已清理");
    return decode(r);
  }
  list(all = false): Snapshot[] {
    return this.db
      .prepare(
        "SELECT * FROM snapshots " +
          (all ? "" : "WHERE visible=1 ") +
          "ORDER BY rowid DESC",
      )
      .all()
      .map(decode);
  }
  summaries() {
    return this.db
      .prepare(
        `SELECT id,created,label,named,
      json_extract(attachments,'$.pdf') IS NOT NULL AS pdf,
      json_extract(meta,'$.entry') AS entry,json_extract(meta,'$.engine') AS engine
      FROM snapshots WHERE visible=1 ORDER BY rowid DESC`,
      )
      .all()
      .map(({ pdf, ...row }) => ({ ...row, pdf: Boolean(pdf) }));
  }
  paths(id: string) {
    return Object.keys(this.get(id).manifest);
  }
  snapshotReader(id: string) {
    const index = this.get(id).manifest;
    return (file: string) => {
      validName(file);
      if (!Object.hasOwn(index, file))
        throw Error("指定版本中不存在文件：" + file);
      return this.bytes(index[file]);
    };
  }
  blob(id: string, file: string) {
    return this.snapshotReader(id)(file);
  }
  days() {
    return Number(
      this.db.prepare("SELECT days FROM preferences LIMIT 1").get()?.days ?? 90,
    );
  }
  setDays(days: number) {
    if (!Number.isSafeInteger(days) || days < 1 || days > 36500)
      throw Error("历史保留天数应在 1 到 36500 之间");
    this.db
      .prepare("INSERT OR REPLACE INTO preferences(rowid,days) VALUES(1,?)")
      .run(days);
  }
  private prune() {
    const cutoff = Date.now() - 86400000 * this.days();
    const deleted = this.db
      .prepare(
        "DELETE FROM snapshots WHERE named=0 AND pinned=0 AND created<? AND rowid < (SELECT MAX(rowid) FROM snapshots)",
      )
      .run(cutoff).changes;
    if (!deleted) return;
    const keep = new Set<string>();
    const used = this.db
      .prepare(`SELECT value FROM snapshots, json_each(snapshots.manifest)
      UNION SELECT value FROM snapshots, json_each(snapshots.attachments)`);
    for (const row of used.iterate()) keep.add(String(row.value));
    for (const sha of fs.readdirSync(this.objects))
      if (/^[a-f0-9]{64}$/.test(sha) && !keep.has(sha))
        fs.unlinkSync(this.objectPath(sha));
    this.cache.clear();
  }
  importRow(s: Snapshot) {
    this.db
      .prepare("INSERT INTO snapshots VALUES(?,?,?,?,?,?,?,?,?)")
      .run(
        s.id,
        s.label,
        s.named,
        s.pinned,
        s.visible,
        s.created,
        JSON.stringify(s.manifest),
        JSON.stringify(s.meta),
        JSON.stringify(s.attachments),
      );
  }
  snapshot(label: string, named = false, meta: any = this.meta) {
    const before = this.head();
    const manifest = this.scan();
    const latest = before ? this.get(before) : null;
    const same =
      latest && JSON.stringify(latest.manifest) === JSON.stringify(manifest);
    const matches = (row: Snapshot) =>
      ["engine", "entry"].every(
        (k) => !meta?.[k] || !row.meta?.[k] || meta[k] === row.meta[k],
      );
    const sameBuild = same && matches(latest);
    if (sameBuild && !named) return latest.id;
    const id = randomUUID();
    let attachments = sameBuild ? latest.attachments : {};
    if (named && meta?.pdfId) {
      const pdf = this.db
        .prepare("SELECT * FROM snapshots WHERE id=?")
        .get(meta.pdfId);
      if (
        pdf &&
        pdf.manifest === JSON.stringify(manifest) &&
        matches(decode(pdf))
      )
        attachments = decode(pdf).attachments;
    }
    this.importRow({
      id,
      label,
      named: Number(named),
      pinned: 0,
      visible: 1,
      created: Date.now(),
      manifest,
      meta,
      attachments,
    });
    return id;
  }
  pin(id: string, pinned = true) {
    this.db
      .prepare("UPDATE snapshots SET pinned=? WHERE id=?")
      .run(Number(pinned), id);
  }
  attach(id: string, key: string, data: Buffer) {
    const s = this.get(id);
    if (s.named && Object.hasOwn(s.attachments, key)) return;
    const attachments = { ...s.attachments, [key]: this.put(data) };
    this.db
      .prepare("UPDATE snapshots SET attachments=? WHERE id=?")
      .run(JSON.stringify(attachments), id);
  }
  attachment(id: string, key: string) {
    const a = this.get(id).attachments;
    return Object.hasOwn(a, key) ? this.bytes(a[key]) : null;
  }
  materialize(id: string, targetDir: string, paths?: string[]) {
    emptyDir(targetDir);
    const index = this.get(id).manifest;
    for (const file of paths ?? Object.keys(index)) {
      const dest = safePath(targetDir, file);
      if (!Object.hasOwn(index, file)) throw Error("快照不存在文件：" + file);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, this.bytes(index[file]), { flag: "wx" });
    }
  }
  private temp(w: Write) {
    if (!/^[a-f0-9-]{36}$/.test(w.token)) throw Error("临时路径错误");
    return path.join(
      path.dirname(safePath(this.root, w.path)),
      ".rm-write-" + w.token,
    );
  }
  private recover() {
    const raw = this.db.prepare("SELECT writes FROM journal").get()?.writes;
    if (!raw) return;
    const writes = JSON.parse(String(raw)) as Write[];
    for (const w of writes.reverse()) {
      const now = this.current(w.path);
      const current = now === null ? null : hash(now);
      const temp = this.temp(w);
      fs.rmSync(temp, { force: true });
      if (current === w.before) continue;
      // Keep newer external writes. Still roll back the other members of the interrupted group.
      if (current !== w.after) continue;
      const dest = safePath(this.root, w.path);
      if (w.before === null) fs.unlinkSync(dest);
      else {
        fs.writeFileSync(temp, this.bytes(w.before), {
          flag: "wx",
          flush: true,
        });
        fs.renameSync(temp, dest);
      }
    }
    this.cache.clear();
    this.db.exec("DELETE FROM journal");
  }
  apply(changes: Change[], label: string): string {
    if (this.db.prepare("SELECT 1 FROM journal").get())
      throw Error("请重新打开项目以恢复中断的操作");
    const seen = new Set<string>();
    const writes: Write[] = [];
    for (const c of changes) {
      if (isGenerated(c.path))
        throw Error("编译辅助文件不受项目历史管理：" + c.path);
      const key = pathKey(c.path);
      if (seen.has(key)) throw Error("同一文件需合并为一个变更：" + c.path);
      seen.add(key);
      if (!equal(this.current(c.path), c.before))
        throw Error("文件已被外部修改，请比较后重试：" + c.path);
      if (!equal(c.before, c.after))
        writes.push({
          path: c.path,
          token: randomUUID(),
          before: c.before === null ? null : this.put(c.before),
          after: c.after === null ? null : this.put(c.after),
        });
    }
    const pre = this.snapshot("外部更改");
    if (!writes.length) return pre;
    const previous = this.get(pre);
    this.db
      .prepare("INSERT INTO journal VALUES(1,?)")
      .run(JSON.stringify(writes));
    try {
      for (const w of writes)
        if (w.after !== null) {
          const temp = this.temp(w);
          fs.mkdirSync(path.dirname(temp), { recursive: true });
          fs.writeFileSync(temp, this.bytes(w.after), {
            flag: "wx",
            flush: true,
          });
        }
      for (const w of writes) {
        const now = this.current(w.path);
        if ((now === null ? null : hash(now)) !== w.before)
          throw Error("文件写入期间发生冲突：" + w.path);
        const dest = safePath(this.root, w.path);
        if (w.after === null) fs.unlinkSync(dest);
        else fs.renameSync(this.temp(w), dest);
        this.cache.delete(w.path);
      }
      this.db.exec("BEGIN IMMEDIATE");
      const id = this.snapshot(label);
      if (
        id !== pre &&
        writes.length === 1 &&
        /^(编辑|自动保存)/.test(label) &&
        previous.label === label &&
        !previous.named &&
        !previous.pinned &&
        Date.now() - previous.created < 60000
      ) {
        const ancestor = this.db
          .prepare(
            "SELECT manifest FROM snapshots WHERE rowid<(SELECT rowid FROM snapshots WHERE id=?) ORDER BY rowid DESC LIMIT 1",
          )
          .get(pre);
        if (
          ancestor &&
          JSON.parse(String(ancestor.manifest))[writes[0].path] !==
            previous.manifest[writes[0].path]
        )
          this.db.prepare("UPDATE snapshots SET visible=0 WHERE id=?").run(pre);
      }
      this.db.exec("DELETE FROM journal; COMMIT");
      return id;
    } catch (e) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      this.recover();
      throw e;
    }
  }
}
