import path from "node:path";
import fs from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import {
  Project,
  safePath,
  projectFiles,
  historyAction,
  extractZip,
  backup,
  restoreBackup,
  zipFiles,
  type Change,
} from "../core/project/index.ts";
import {
  index,
  search,
  locate,
  editable,
  decode,
  eol,
  tex,
  inputs,
  guess,
} from "../core/indexer.ts";
import { templates } from "../core/templates.ts";
import {
  references,
  duplicate,
  paperMaster,
} from "../core/bibliography/index.ts";
import {
  compile,
  forward,
  inverse,
  envAction,
} from "../core/compiler/index.ts";
import { createAgent } from "../core/agent/index.ts";
import type {
  Workspace,
  State,
  Native,
  Engine,
} from "../contracts/workspace.ts";

const channel = process.parentPort;
const questions = new Map<
  string,
  { resolve: (v: any) => void; reject: (err: Error) => void }
>();
const native: Native = (op, data = {}) =>
  new Promise((resolve, reject) => {
    const id = randomUUID();
    questions.set(id, { resolve, reject });
    channel.postMessage({ id, native: op, data });
  });
const confirm = (title: string, detail: string, label?: string) =>
  native("confirm", { title, detail, label });
const askDir = (title: string) => native("pick", { kind: "folder", title });
const notify = (event: any = { changed: true }) =>
  channel.postMessage({ event });
const digest = (key: string) => createHash("sha256").update(key).digest("hex");
function json(file: string, otherwise: any) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return otherwise;
  }
}
function save(file: string, obj: any) {
  fs.writeFileSync(file + ".new", JSON.stringify(obj));
  fs.renameSync(file + ".new", file);
}
const engines = ["pdflatex", "xelatex", "lualatex"];
type Config = {
  entry?: string;
  trusted?: boolean;
  options: Record<
    string,
    {
      engine: Engine;
      auto: boolean;
      strictWarnings?: boolean;
      bibliography?: string;
      rc?: string;
      shell?: string;
      page?: number;
    }
  >;
};
type Build = {
  root: string;
  pdf: string;
  entry: string;
  id: string;
  snapshot: string;
  engine: string;
  environment: any;
};
let home: string,
  script: string,
  git: string,
  appVersion = "",
  pm = "",
  recent: string[] = [],
  test = false;
let project: Project | null = null,
  state: Workspace | null = null,
  config: Config = { options: {} },
  agent: Awaited<ReturnType<typeof createAgent>>;
let good: Build | undefined,
  trial: Build | undefined,
  controller: AbortController | undefined;
let watcher: fs.FSWatcher | undefined,
  timer: NodeJS.Timeout | undefined,
  changeTimer: NodeJS.Timeout | undefined;
let rerun = false;
const prefs = () => channel.postMessage({ preferences: { recent, pm } });
let pageTimer: ReturnType<typeof setTimeout> | undefined;
function settings() {
  clearTimeout(pageTimer);
  pageTimer = undefined;
  save(path.join(project!.dataDir, "config.json"), config);
}
const read = (file: string) => decode(project!.read(file));
const dataFor = (root: string) =>
  path.join(
    home,
    "workspaces",
    digest(fs.realpathSync.native(root).toLowerCase()),
  );
const option = () => config.options[state!.entry];
function fingerprint(files: string[]) {
  return digest(files.map((f) => f + ":" + digest(read(f))).join("|"));
}
function manifestId(p: Project, id: string) {
  try {
    return JSON.stringify(p.get(id).manifest);
  } catch {
    return "";
  }
}
const latestFile = (p: Project, entry: string) =>
  path.join(p.dataDir, "latest-" + digest(entry) + ".json");
function previous(p: Project, s: Workspace, id: string) {
  const artifact = json(latestFile(p, s.entry), null);
  if (
    artifact?.entry === s.entry &&
    fs.existsSync(artifact.pdf) &&
    fs
      .realpathSync(artifact.pdf)
      .startsWith(path.join(p.dataDir, "builds") + path.sep)
  ) {
    good = artifact;
    s.buildId = artifact.id;
    s.stale =
      artifact.engine !== s.engine ||
      manifestId(p, artifact.snapshot) !== manifestId(p, id);
    p.meta = {
      ...p.meta,
      environment: artifact.environment,
      pdfId: artifact.snapshot,
    };
  }
}
const selected = () => trial || good;
function info(): State {
  return {
    project: state,
    script,
    agent: agent.status(),
    recent,
    pm,
    ...(appVersion ? { version: appVersion } : {}),
  };
}
function refreshIndex(preferred?: string) {
  const p = project!,
    s = state!;
  s.files = p.files();
  const entry = [preferred, s.entry, config.entry, "main.tex"].find(
    (f) => f && s.files.includes(f) && tex(f),
  );
  const tree = index(s.files, read, entry);
  const chosen = entry || tree.entries[0] || s.files.find(tex) || "";
  if (chosen !== s.entry) {
    trial = undefined;
    good = undefined;
    s.buildId = undefined;
    s.log = "";
    s.diagnostics = [];
  }
  s.entry = config.entry = chosen;
  s.index = tree;
  if (!Object.hasOwn(config.options, chosen)) {
    let engine: Engine = "pdflatex";
    try {
      if (chosen) engine = guess(read(chosen));
    } catch {}
    config.options[chosen] = { auto: true, engine };
  }
  const opt = option();
  s.engine = engines.includes(opt.engine) ? opt.engine : "pdflatex";
  s.page = Number(opt.page) || 1;
  s.auto = opt.auto !== false;
  s.strictWarnings = !!opt.strictWarnings;
  s.bibliography = opt.bibliography || "auto";
  s.rc = s.files.filter(
    (f) =>
      /(?:^|\/)\.?latexmkrc$/i.test(f) &&
      [".", path.posix.dirname(chosen)].includes(path.posix.dirname(f)),
  );
  s.trustRc = !!s.rc.length && opt.rc === fingerprint(s.rc);
  s.shellEscape = !!opt.shell && opt.shell === fingerprint(s.rc);
  s.rev++;
  p.meta = {
    entry: s.entry,
    engine: s.engine,
    environment: good?.environment,
    pdfId: good?.snapshot,
  };
  settings();
}
function schedule() {
  clearTimeout(timer);
  if (!state?.trusted || !state?.auto || !state?.entry) return;
  timer = setTimeout(() => {
    if (controller) {
      rerun = true;
      return;
    }
    void build().catch(report);
  }, 850);
}
function report(e: any) {
  notify({ error: String(e.message || e) });
}
function changed() {
  const s = state!;
  trial = undefined;
  s.trial = false;
  s.buildId = good?.id;
  s.stale = true;
  refreshIndex();
  notify();
  schedule();
}
function closeProject() {
  if (pageTimer) settings();
  clearTimeout(timer);
  clearTimeout(changeTimer);
  rerun = false;
  controller?.abort();
  controller = undefined;
  watcher?.close();
  watcher = undefined;
  project?.close();
  project = null;
  state = null;
  good = undefined;
  trial = undefined;
}
function open(target: string, owned = false, restored?: Config) {
  const full = fs.realpathSync.native(target),
    file = fs.statSync(full).isFile();
  const root = file ? path.dirname(full) : full;
  if (!fs.existsSync(root) || (file && !tex(full)))
    throw Error("请选择论文目录或 TeX 文件");
  const dir = dataFor(root);
  if (
    root.toLowerCase().startsWith(home.toLowerCase() + path.sep) ||
    home.toLowerCase().startsWith(root.toLowerCase() + path.sep)
  )
    throw Error("不能把软件数据目录作为论文项目");
  const next = new Project(root, dir);
  closeProject();
  project = next;
  config = json(path.join(dir, "config.json"), { options: {} });
  if (restored) {
    config = { entry: restored.entry, options: {} };
    for (const [key, v] of Object.entries(restored.options || {}))
      if (tex(key) && engines.includes(v.engine))
        config.options[key] = {
          engine: v.engine,
          auto: !!v.auto,
          strictWarnings: !!v.strictWarnings,
          bibliography: v.bibliography,
        };
  }
  if (owned) config.trusted = true;
  state = {
    id: path.basename(dir),
    root,
    name: path.basename(root),
    entry: "",
    rev: 0,
    trusted: !!config.trusted,
    agentAllowed: false,
    auto: true,
    stale: true,
    compiling: false,
    diagnostics: [],
    log: "",
  } as unknown as Workspace;
  try {
    refreshIndex(file ? path.basename(full) : undefined);
    const id = next.snapshot("打开项目");
    previous(next, state, id);
    recent = [root, ...recent.filter((x) => x !== root)].slice(0, 18);
    prefs();
    agent.switchProject();
    watcher = fs.watch(root, { recursive: true }, (_event, name) => {
      if (!name || /(^|[\\/])(\.git|\.rm-write-)/.test(String(name))) return;
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => {
        if (next !== project) return;
        try {
          const old = next.head();
          if (old !== next.snapshot("外部修改")) changed();
        } catch (e) {
          report(e);
        }
      }, 400);
    });
    watcher.on("error", report);
    notify();
    if (state.stale) schedule();
  } catch (e) {
    closeProject();
    agent.switchProject();
    notify();
    throw e;
  }
}
async function newProject(d: any) {
  let source = "";
  if (["zip", "template", "backup"].includes(d.kind)) {
    source =
      d.kind === "template"
        ? await askDir("选择期刊模板文件夹")
        : await native("pick", {
            ext: d.kind === "backup" ? ["rmbak", "zip"] : ["zip"],
          });
    if (!source) return;
  }
  const dest = await askDir("选择或新建空的项目文件夹");
  if (!dest) return;
  if (fs.readdirSync(dest).length) throw Error("目标文件夹必须为空");
  if (d.kind === "zip") extractZip(source, dest);
  else if (d.kind === "backup")
    return open(dest, false, restoreBackup(source, dest, dataFor(dest)));
  else if (d.kind === "template") {
    for (const file of projectFiles(source)) {
      const target = safePath(dest, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(
        safePath(source, file),
        target,
        fs.constants.COPYFILE_EXCL,
      );
    }
  } else {
    if (!Object.hasOwn(templates, d.kind)) throw Error("未知模板");
    fs.writeFileSync(
      path.join(dest, "main.tex"),
      templates[d.kind as keyof typeof templates],
      { flag: "wx" },
    );
  }
  open(dest, !source);
}
function cleanCache(p: Project, keep: string[]) {
  const base = path.join(p.dataDir, "builds");
  if (!fs.existsSync(base)) return;
  for (const filename of fs.readdirSync(p.dataDir))
    if (/^latest-[a-f0-9]{64}\.json$/.test(filename)) {
      const record = json(path.join(p.dataDir, filename), null);
      if (record?.root) keep.push(record.root);
    }
  for (const d of fs.readdirSync(base, { withFileTypes: true })) {
    if (
      !d.isDirectory() ||
      d.isSymbolicLink() ||
      !/^run-[A-Za-z0-9]+$/.test(d.name)
    )
      continue;
    const root = path.resolve(base, d.name);
    if (root.startsWith(base + path.sep) && !keep.includes(root))
      fs.rmSync(root, { force: true, recursive: true, maxRetries: 2 });
  }
}
async function build(
  delta?: Change[],
  pkg?: { list: string[]; output: string; bbl: boolean },
) {
  const p = project!,
    s = state!;
  if (!s.trusted) throw Error("请先信任此项目");
  if (!s.entry) throw Error("请选择 TeX 入口");
  if (controller) throw Error("正在编译，请等待或停止当前任务");
  clearTimeout(timer);
  const ctrl = (controller = new AbortController());
  const entry = s.entry,
    engine = s.engine;
  s.compiling = true;
  notify();
  try {
    const id = p.snapshot("编译前");
    const base = path.join(p.dataDir, "builds");
    fs.mkdirSync(base, { recursive: true });
    const root = fs.mkdtempSync(path.join(base, "run-"));
    p.materialize(id, root, pkg?.list);
    for (const c of delta || []) {
      const dest = safePath(root, c.path);
      if (
        c.before === null
          ? fs.existsSync(dest)
          : !fs.existsSync(dest) || !fs.readFileSync(dest).equals(c.before)
      )
        throw Error("试编译时文件已变化");
      if (c.after === null) fs.unlinkSync(dest);
      else {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, c.after);
      }
    }
    const rcMatched =
      s.rc.every(
        (f) =>
          fs.existsSync(safePath(root, f)) &&
          fs.readFileSync(safePath(root, f)).equals(p.read(f)),
      ) &&
      (!s.rc.length || option().rc === fingerprint(s.rc));
    const privileged = !pkg && !delta && rcMatched;
    const result = await compile({
      root,
      entry,
      engine,
      dataDir: home,
      signal: ctrl.signal,
      strictWarnings: s.strictWarnings,
      bibliography: s.bibliography,
      trustRc: privileged && s.trustRc,
      shellEscape: privileged && s.shellEscape,
    });
    if (
      p !== project ||
      ctrl.signal.aborted ||
      s.entry !== entry ||
      s.engine !== engine
    )
      return;
    s.log = result.log.slice(-120000);
    s.diagnostics = result.diagnostics;
    if (!result.ok) {
      if (!delta && !pkg) s.stale = true;
      notify({ diagnostics: true });
      throw Error(
        pkg
          ? "投稿包复编失败，未导出"
          : delta
            ? "试编译失败"
            : "编译失败，请查看诊断",
      );
    }
    if (pkg) {
      const list = Object.fromEntries(pkg.list.map((f) => [f, p.blob(id, f)]));
      if (pkg.bbl) {
        const bbl = result.pdf.replace(/\.pdf$/i, ".bbl");
        if (!fs.existsSync(bbl)) throw Error("没有生成 .bbl 文件");
        list[entry.replace(/\.(tex|ltx)$/i, ".bbl")] = fs.readFileSync(bbl);
      }
      zipFiles(pkg.output, list);
      return true;
    }
    const artifact = {
      id: randomUUID(),
      snapshot: id,
      entry,
      engine,
      root,
      pdf: result.pdf,
      environment: result.environment,
    };
    if (!fs.realpathSync(artifact.pdf).startsWith(root + path.sep))
      throw Error("编译文件超出目录");
    if (delta) {
      trial = artifact;
      s.trial = true;
    } else {
      good = artifact;
      trial = undefined;
      s.trial = false;
      save(latestFile(p, s.entry), good);
      p.attach(id, "pdf", fs.readFileSync(artifact.pdf));
      p.meta = { entry, engine, pdfId: id, environment: artifact.environment };
    }
    s.stale = manifestId(p, id) !== manifestId(p, p.snapshot("外部修改"));
    s.buildId = artifact.id;
    if (s.stale) schedule();
    return true;
  } finally {
    if (controller === ctrl) {
      controller = undefined;
      s.compiling = false;
      notify();
      try {
        cleanCache(p, [good?.root || "", trial?.root || ""]);
      } catch (e) {
        report(e);
      }
      if (rerun) {
        rerun = false;
        schedule();
      }
    }
  }
}

async function run(action: string, d: any = {}): Promise<any> {
  if (action === "init") {
    home = d.home;
    git = d.git;
    script = d.script;
    appVersion = typeof d.version === "string" ? d.version : "";
    test = d.test;
    const pref = d.preferences;
    recent = Array.isArray(pref.recent)
      ? pref.recent
          .filter((item: unknown) => typeof item === "string")
          .slice(0, 18)
      : [];
    pm =
      (typeof pref.pm === "string" && pref.pm) ||
      process.env.PAPERMASTER_EXE ||
      "";
    agent = await createAgent({
      directory: home,
      appVersion,
      project: () => project,
      allow: () => !!state?.agentAllowed,
      notify: () => notify(),
      progress: (reviewProgress) => notify({ reviewProgress }),
      open: async (target) => {
        if (state) throw Error("请先在工作台关闭当前项目");
        if (
          !(await confirm(
            "允许原聊天请求打开此项目？",
            target + "\n打开后仍需单独授权源码访问。",
            "打开",
          ))
        )
          return false;
        open(target);
        return true;
      },
      trial: build,
      info: () => ({
        entry: state?.entry,
        engine: state?.engine,
        stale: state?.stale,
        diagnostics: state?.diagnostics.slice(0, 80),
        snapshot: project?.head(),
      }),
    });
    if (d.initial) open(d.initial, test);
    return;
  }
  if (action === "shutdown") {
    await envAction(home, "env:cancel");
    await agent.close();
    closeProject();
    return;
  }
  if (action === "state") return info();
  if (action === "pick") return native("pick", { kind: d.kind });
  if (action === "confirm") return confirm(d.title, d.detail, d.label);
  if (action === "new") return newProject(d);
  if (action === "home") {
    closeProject();
    agent.switchProject();
    notify();
    return;
  }
  if (action === "open") {
    const target =
      d.path && recent.includes(d.path)
        ? d.path
        : await native(
            "pick",
            d.tex ? { ext: ["tex", "ltx"] } : { kind: "folder" },
          );
    if (target) open(target);
    return;
  }
  if (action.startsWith("env:")) {
    if (
      ["env:offline", "env:use"].includes(action) &&
      !(await confirm(
        "仅选择受信任的 TeX 环境",
        String(d.path) + "\n此目录中的程序将以你的身份运行。",
        "允许",
      ))
    )
      throw Error("已取消");
    const value = await envAction(home, action, d);
    if (["env:online", "env:offline"].includes(action)) {
      const initialBin = value.bin;
      const watch = setInterval(async () => {
        try {
          const next = await envAction(home, "env:status");
          if (next.activity.running) return;
          clearInterval(watch);
          if (next.available && next.bin !== initialBin) {
            if (state) {
              state.stale = true;
              schedule();
            }
            notify({ message: "TeX Live 已安装并启用" });
          } else if (next.activity.message)
            notify({ message: next.activity.message });
        } catch (e) {
          clearInterval(watch);
          report(e);
        }
      }, 2000);
      watch.unref();
    }
    if (state && ["env:use", "env:auto"].includes(action)) {
      state.stale = true;
      notify();
      schedule();
    }
    return value;
  }
  if (action === "review:disconnect") {
    if (state) state.agentAllowed = false;
    return agent.action(action, d);
  }
  const s = state,
    p = project;
  if (!s || !p) throw Error("请先打开项目");
  if (d.projectId && s.id !== d.projectId)
    throw Error("项目已切换，操作已取消");
  const ensure = () => {
    if (p !== project) throw Error("项目已切换");
  };
  const update = (changes: Change[], label: string) => {
    ensure();
    const id = p.apply(changes, label);
    changed();
    return id;
  };
  if (action.startsWith("history:")) {
    const meta = { ...p.meta, ...(await agent.action("review:meta", {})) };
    const result = await historyAction(p, action, d, git, s.trusted, meta);
    if (["history:restore", "history:fragment"].includes(action)) changed();
    return result;
  }
  if (action.startsWith("review:")) {
    const result = await agent.action(action, d);
    if (["review:apply", "review:undo"].includes(action)) changed();
    return result;
  }
  if (action === "authorize") {
    if (!agent.status().sessionId) throw Error("请先在原聊天运行连接命令");
    if (
      !(await confirm(
        "允许该聊天读取此项目？",
        agent.status().sessionId +
          "\n" +
          p.root +
          "\n原聊天可读取论文快照中的源码与资源并提交修改建议。",
        "授权",
      ))
    )
      return;
    ensure();
    s.agentAllowed = true;
    notify();
    return;
  }
  if (action === "trust") {
    if (
      !s.trusted &&
      !(await confirm(
        "信任此项目并允许编译与 Git 操作？",
        p.root + "\n请先检查项目来源。TeX、Git 配置和钩子可能运行本地程序。",
        "信任",
      ))
    )
      return;
    ensure();
    s.trusted = config.trusted = !s.trusted;
    settings();
    if (s.trusted) schedule();
    else {
      controller?.abort();
      delete option().rc;
      delete option().shell;
      refreshIndex();
    }
    notify();
    return;
  }
  if (action === "configure") {
    if (controller) throw Error("请先停止编译");
    if (d.entry && s.files.includes(d.entry) && tex(d.entry))
      refreshIndex(d.entry);
    if (engines.includes(d.engine)) option().engine = d.engine;
    if (typeof d.strictWarnings === "boolean")
      option().strictWarnings = d.strictWarnings;
    if (["auto", "off", "conditional"].includes(d.bibliography))
      option().bibliography = d.bibliography;
    if (typeof d.auto === "boolean") option().auto = d.auto;
    if (["rc", "shell"].includes(d.permission)) {
      const key = d.permission as "rc" | "shell",
        stamp = fingerprint(s.rc);
      if (!option()[key] || option()[key] !== stamp) {
        if (
          !s.trusted ||
          !(await confirm(
            "允许此入口运行外部命令？",
            s.entry +
              "\n" +
              (key === "rc" ? s.rc.join("\n") : "Shell escape") +
              "\n仅在确认项目代码安全后启用。",
            "启用",
          ))
        )
          return;
        ensure();
        option()[key] = stamp;
      } else delete option()[key];
    }
    refreshIndex();
    s.stale = true;
    if (d.entry) previous(p, s, p.snapshot("切换编译入口"));
    notify();
    schedule();
    return;
  }
  if (action === "page") {
    if (
      !Number.isSafeInteger(d.page) ||
      d.page <= 0 ||
      d.page === s.page ||
      s.trial
    )
      return;
    option().page = s.page = d.page;
    clearTimeout(pageTimer);
    pageTimer = setTimeout(() => {
      try {
        settings();
      } catch (e) {
        report(e);
      }
    }, 350);
    return;
  }
  if (action === "build") return build();
  if (action === "stop") {
    clearTimeout(timer);
    rerun = false;
    controller?.abort();
    return;
  }
  if (action === "clean") {
    if (controller) throw Error("请先停止编译");
    if (good) {
      s.buildId = undefined;
      good = undefined;
      fs.rmSync(latestFile(p, s.entry), { force: true });
    }
    trial = undefined;
    cleanCache(p, []);
    s.trial = false;
    s.stale = true;
    notify();
    return;
  }
  if (action === "return") {
    trial = undefined;
    s.trial = false;
    s.buildId = good?.id;
    notify();
    if (s.stale) schedule();
    return;
  }
  if (action === "pdf") {
    const a = selected();
    if (a && a.id === d.id) return fs.readFileSync(a.pdf);
    return null;
  }
  if (action === "inverse") {
    const a = selected();
    if (!a || a.id !== d.id) throw Error("预览已更新，请重新选择");
    const hits = await inverse({
      ...a,
      dataDir: home,
      page: d.page,
      x: d.x,
      y: d.y,
    }).catch(() => []);
    ensure();
    const choices = locate(d.quote || "", hits, s.files, read);
    const duplicate =
      !!d.quote && choices.some((c) => c.quote.split(d.quote).length > 2);
    return {
      file: choices[0]?.file,
      line: choices[0]?.line,
      candidates: choices,
      ambiguous:
        s.stale ||
        !!trial ||
        duplicate ||
        choices.length !== 1 ||
        !d.quote ||
        !choices[0]?.quote.includes(d.quote),
      snapshot: a.snapshot,
    };
  }
  if (action === "forward") {
    const a = selected();
    if (!a || !s.files.includes(d.file)) return null;
    return forward({
      ...a,
      dataDir: home,
      file: d.file,
      line: d.line,
      column: d.column,
    });
  }
  if (action === "reveal")
    return native("show", { file: safePath(s.root, d.file || s.entry) });
  if (action === "read") {
    if (!editable(d.file)) throw Error("请通过资源预览打开该文件");
    return read(d.file);
  }
  if (action === "resource") {
    if (!/\.(pdf|png|gif|jpe?g|webp)$/i.test(d.file))
      throw Error("此格式请在文件管理器查看");
    return p.read(d.file);
  }
  if (action === "write") {
    if (!editable(d.file)) throw Error("无法保存此文件类型");
    const after = eol(d.before ?? "", d.text);
    update(
      [
        {
          path: d.file,
          before: d.before === null ? null : Buffer.from(d.before),
          after: Buffer.from(after),
        },
      ],
      "编辑 · " + d.file,
    );
    return after;
  }
  if (action === "add")
    return update(
      [{ path: d.file, before: null, after: Buffer.alloc(0) }],
      "新建 " + d.file,
    );
  if (action === "asset") {
    const src = await native("pick", {
      ext: [
        "png",
        "jpg",
        "jpeg",
        "webp",
        "pdf",
        "eps",
        "svg",
        "bib",
        "tex",
        "sty",
        "cls",
        "csv",
        "bst",
      ],
    });
    if (src)
      return update(
        [
          {
            path: (d.dir ? d.dir + "/" : "") + path.basename(src),
            before: null,
            after: fs.readFileSync(src),
          },
        ],
        "导入 " + path.basename(src),
      );
    return;
  }
  if (action === "move" || action === "remove") {
    const del = action === "remove",
      old = p.read(d.file);
    const edits: Change[] = [{ path: d.file, before: old, after: null }];
    if (!del) {
      safePath(p.root, d.to);
      edits.push({ path: d.to, before: null, after: old });
    }
    const short = path.posix.basename(d.file, path.posix.extname(d.file));
    const affected = search(
      s.files.filter((f) => f !== d.file),
      read,
      short,
      0,
      10,
    );
    const title = del ? "删除 " + d.file + "？" : d.file + " → " + d.to;
    if (
      !(await confirm(
        title,
        "可能受影响的位置 " +
          affected.total +
          " 处，引用路径需自行核对。\n" +
          affected.hits
            .map((v) => v.file + ":" + v.line + " " + v.quote.slice(0, 95))
            .join("\n"),
        del ? "删除" : "移动",
      ))
    )
      return;
    return update(edits, title);
  }
  if (action === "find") {
    const offset =
      Number.isSafeInteger(d.offset) && d.offset > 0 ? d.offset : 0;
    return search(s.files, read, d.q, offset);
  }
  if (action === "replace") {
    if (!d.q || d.q === d.value) throw Error("请填写不同的查找和替换内容");
    const edits: Change[] = [];
    for (const f of s.index.textFiles) {
      const before = p.read(f),
        text = decode(before);
      if (text.includes(d.q))
        edits.push({
          path: f,
          before,
          after: Buffer.from(text.split(d.q).join(d.value)),
        });
    }
    if (
      edits.length &&
      (await confirm(
        "在 " + edits.length + " 个文件中全部替换？",
        d.q + " → " + d.value + "\n" + edits.map((c) => c.path).join("\n"),
        "替换",
      ))
    )
      return update(edits, "全文替换");
    return;
  }
  if (action === "pm:set") {
    const exe = await native("pick", {
      ext: ["exe"],
      title: "选择 papermaster-agent.exe",
    });
    if (exe && (await confirm("使用此 PaperMaster 程序？", exe, "允许"))) {
      pm = exe;
      prefs();
      notify();
    }
    return;
  }
  if (action === "pm:search") return paperMaster(pm, d.q);
  if (action === "pm:export") return paperMaster(pm, "", d.id);
  if (action === "bib:add") {
    const r = references("", d.entry)[0];
    if (!r || !/\.bib$/i.test(d.file)) throw Error("文献格式或目标无效");
    const existing = duplicate(s.index.refs, r);
    if (existing)
      throw Error(
        "发现重复条目或键，请先核对 " + existing.file + " 中的 " + existing.key,
      );
    const before = p.current(d.file),
      text = before ? decode(before) : "";
    return update(
      [
        {
          path: d.file,
          before,
          after: Buffer.from(
            text + eol(text, (text ? "\n" : "") + r.quote + "\n"),
          ),
        },
      ],
      "导入文献 " + r.key,
    );
  }
  if (action === "copy") {
    const to = await askDir("选择空文件夹");
    if (to) {
      ensure();
      p.materialize(p.snapshot("另存副本"), to);
    }
    return !!to;
  }
  if (action === "export") {
    const ext =
      d.kind === "backup" ? "rmbak" : d.kind === "pdf" ? "pdf" : "zip";
    const dest = await native("save", { name: s.name + "." + ext, ext });
    if (!dest) return false;
    ensure();
    if (fs.existsSync(dest)) throw Error("请使用新的文件名，以免覆盖已有文件");
    if (
      path
        .resolve(dest)
        .toLowerCase()
        .startsWith(s.root.toLowerCase() + path.sep)
    )
      throw Error("请导出到项目以外的目录");
    if (ext === "rmbak")
      backup(p, dest, { entry: s.entry, options: config.options });
    else if (ext === "pdf") {
      if (
        !good ||
        s.stale ||
        trial ||
        manifestId(p, good.snapshot) !== manifestId(p, p.snapshot("导出前"))
      )
        throw Error("请先编译当前版本");
      fs.copyFileSync(good.pdf, dest, fs.constants.COPYFILE_EXCL);
    } else {
      if (
        !Array.isArray(d.list) ||
        !d.list.includes(s.entry) ||
        d.list.some(
          (f: string) =>
            !s.files.includes(f) || !inputs(f) || /(^|\/)\./.test(f),
        )
      )
        throw Error("请核对投稿文件清单");
      return build(undefined, { list: d.list, output: dest, bbl: d.bbl });
    }
    return true;
  }
  throw Error("未知操作 " + action);
}
channel.on("message", async ({ data: m }) => {
  if (m.reply) {
    const entry = questions.get(m.reply);
    questions.delete(m.reply);
    if (m.error) entry?.reject(Error(m.error));
    else entry?.resolve(m.value);
    return;
  }
  try {
    channel.postMessage({
      id: m.id,
      response: { ok: true, value: await run(m.action, m.data) },
    });
  } catch (e: any) {
    channel.postMessage({
      id: m.id,
      response: { ok: false, error: e.message },
    });
  }
});
