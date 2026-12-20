import {
  lazy,
  Suspense,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useCallback,
} from "react";
import {
  Check,
  CircleCheck,
  CircleDashed,
  LoaderCircle,
  Clock3,
  ChevronDown,
  CodeXml,
  PanelLeft,
  PanelRight,
  FileText,
  FilePlus,
  FileArchive,
  FolderOpen,
  ArrowUpRight,
  Settings2,
  Search,
  History as Clock,
  MessagesSquare,
  PackageOpen,
  BookMarked,
  CircleHelp,
  Play,
  Square,
  Files,
  X,
  TriangleAlert,
  Copy,
  FileCode2,
  ShieldCheck,
  ChevronRight,
  RefreshCw,
  Terminal,
  ArchiveRestore,
  Download,
  Sun,
  Moon,
  Monitor,
} from "lucide-react";
import type {
  Call,
  Response,
  State,
  Anchor,
  UpdateCheckResult,
  UpdateDownloadResult,
} from "../contracts/workspace";
import { editable, tex } from "../contracts/files";
import type { PdfJump } from "./reader/Reader";
import type { EditorHandle, Cursor } from "./editor/Source";
import {
  Modal,
  Field,
  Navigator,
  QuickJump,
  Bibliography,
  Delivery,
} from "./workspace/Panels";
const Reader = lazy(() => import("./reader/Reader"));
const Source = lazy(() => import("./editor/Source"));
const Review = lazy(() => import("./review/Review"));
const History = lazy(() => import("./history/History"));
const Environment = lazy(() => import("./diagnostics/Environment"));
const loading = (
  <div className="pane-loading" role="status">
    正在加载…
  </div>
);

declare global {
  interface Window {
    reviseMaster: {
      invoke: (a: string, d: any) => Promise<Response>;
      checkUpdate: () => Promise<Response>;
      downloadUpdate: () => Promise<Response>;
      openReleasePage: (url?: string) => Promise<Response>;
      getTheme?: () => Promise<Response>;
      setTheme?: (preference: "system" | "light" | "dark") => Promise<Response>;
      subscribe: (fn: (event: any) => void) => () => void;
      onClosing: (fn: () => Promise<boolean>) => () => void;
    };
  }
}
const bridge = window.reviseMaster;
const request: Call = async (a, d = {}) => {
  const r = await bridge.invoke(a, d);
  if (!r.ok) throw Error(r.error);
  return r.value;
};
const flushFirst =
  /^(home|open|new|build|configure|copy|asset|move|remove|add|replace|export|trust|history:(restore|fragment|list|name|commit|git.*)|review:(apply|undo|trial|send|feedback)|bib:add)$/;
const last = (v: string) => v.split(/[\\/]/).pop();
export default function App() {
  const [state, S] = useState<State>(),
    [panel, P] = useState(""),
    [notice, N] = useState(""),
    [mode, M] = useState("目录"),
    [query, Q] = useState(""),
    [active, A] = useState(0),
    [code, C] = useState<Cursor>(),
    [pin, Pin] = useState(false);
  const [diag, D] = useState(false),
    [nav, L] = useState(true),
    [review, R] = useState(true),
    [anchor, H] = useState<Anchor>(),
    [jump, J] = useState<PdfJump | null>(null),
    [pdf, B] = useState<Uint8Array>(),
    [page, G] = useState({ n: 1, total: 0 }),
    [save, W] = useState("已保存");
  const [preview, V] = useState<{
      name: string;
      bytes: Uint8Array;
      src?: string;
    }>(),
    [guide, Guide] = useState(""),
    [log, Log] = useState(false);
  const editor = useRef<EditorHandle>(null),
    projectId = useRef<string | undefined>(undefined),
    step = useRef(0),
    toast = useRef(0);
  const [antigravity, setAntigravity] = useState(false);
  const [copied, setCopied] = useState(false);
  const [install, Installed] = useState("");
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [updateBusy, setUpdateBusy] = useState<"" | "checking" | "downloading">(
    "",
  );
  const [updateDownload, setUpdateDownload] =
    useState<UpdateDownloadResult | null>(null);
  const [themePref, setThemePref] = useState<"system" | "light" | "dark">(
    "system",
  );
  const applyThemeState = useCallback(
    (next?: {
      preference?: "system" | "light" | "dark";
      resolved?: "light" | "dark";
    }) => {
      if (!next) return;
      const resolved = next.resolved === "dark" ? "dark" : "light";
      document.documentElement.dataset.theme = resolved;
      if (next.preference) setThemePref(next.preference);
    },
    [],
  );
  const cycleTheme = useCallback(() => {
    const order: ("system" | "light" | "dark")[] = ["system", "light", "dark"];
    const next = order[(order.indexOf(themePref) + 1) % order.length];
    void bridge.setTheme?.(next).then((r) => {
      if (r?.ok) applyThemeState(r.value);
    });
  }, [themePref, applyThemeState]);
  const p = state?.project,
    a = state?.agent;
  const hasErrors = p?.diagnostics.some((d) => d.type === "error");
  const report = useCallback((msg: string) => {
    N(msg);
    clearTimeout(toast.current);
    toast.current = window.setTimeout(() => N(""), 5400);
  }, []);
  const error = useCallback((e: any) => report(String(e.message || e)), []);
  const refresh = useCallback(async () => {
    const seq = ++step.current;
    try {
      const next: State = await request("state");
      if (seq !== step.current) return;
      if (next.project?.id !== projectId.current) {
        projectId.current = next.project?.id;
        C(undefined);
        D(false);
        J(null);
        B(undefined);
        A(0);
        H(undefined);
        M("目录");
        Q("");
        P("");
        L(true);
        R(true);
        G({ n: 1, total: 0 });
        W("已保存");
        Pin(false);
      }
      S(next);
    } catch (e) {
      error(e);
    }
  }, []);
  const flush = useCallback(async () => {
    const target = editor.current;
    if (!target) return;
    await target.flush();
    if (target.hasPendingEdits())
      throw Error("保存期间源码有新改动，请确认后重试。");
  }, []);
  const call: Call = useCallback(
    async (action, data = {}) => {
      const id = projectId.current;
      if (flushFirst.test(action)) await flush();
      if (id !== projectId.current) throw Error("项目已切换，操作已取消。");
      return request(action, { ...data, projectId: id });
    },
    [flush],
  );
  const run = (action: string, data?: any) => call(action, data).catch(error);
  const modal = (s: string) =>
    void (async () => {
      await flush();
      if (s === "guide") Guide(await call("guide"));
      P(s);
    })().catch(error);
  const close = () => P("");
  const checkUpdate = useCallback(async () => {
    setUpdateBusy("checking");
    try {
      const res = await bridge.checkUpdate();
      if (!res.ok) throw Error(res.error);
      const next = res.value as UpdateCheckResult;
      setUpdateInfo(next);
      setUpdateDownload((prev) =>
        prev && next.latestVersion && prev.fileName.includes(next.latestVersion)
          ? prev
          : null,
      );
      return next;
    } catch (e) {
      error(e);
      return null;
    } finally {
      setUpdateBusy("");
    }
  }, [error]);
  const downloadUpdate = useCallback(async () => {
    if (!updateInfo) return;
    setUpdateBusy("downloading");
    try {
      const res = await bridge.downloadUpdate();
      if (!res.ok) throw Error(res.error);
      const saved = res.value as UpdateDownloadResult;
      setUpdateDownload(saved);
      report("新版安装包已下载并通过 SHA-256 校验，已在文件夹中显示。");
    } catch (e) {
      error(e);
    } finally {
      setUpdateBusy("");
    }
  }, [updateInfo, report, error]);
  const openUpdateModal = useCallback(
    (forceCheck = false) => {
      P("update");
      if (forceCheck || !updateInfo) void checkUpdate();
    },
    [updateInfo, checkUpdate],
  );
  const keys = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      e.repeat ||
      e.altKey ||
      document.querySelector("dialog[open]")
    )
      return;
    if (e.key === "F1") {
      e.preventDefault();
      modal("guide");
      return;
    }
    if (!e.ctrlKey) return;
    const key = e.key.toLowerCase();
    if (key === "k" && !e.shiftKey && state) {
      e.preventDefault();
      e.stopPropagation();
      modal("jump");
      return;
    }
    if (key === "n" && !e.shiftKey) {
      e.preventDefault();
      modal("new");
      return;
    }
    if (e.shiftKey && key === "f" && p) {
      e.preventDefault();
      e.stopPropagation();
      L(true);
      M("搜索");
      requestAnimationFrame(() =>
        document.querySelector<HTMLInputElement>(".find input")?.select(),
      );
      return;
    }
    if (
      p &&
      !e.shiftKey &&
      e.key === "Enter" &&
      !(e.target instanceof HTMLTextAreaElement)
    ) {
      e.preventDefault();
      e.stopPropagation();
      if (p.trusted && p.entry && !p.compiling) void run("build");
    }
    if (!e.shiftKey && key === "o") {
      e.preventDefault();
      void run("open");
    }
  });
  useEffect(() => {
    const unsub = bridge.subscribe((event) => {
      if (event.reviewProgress) return;
      if (event.error) report(event.error);
      if (event.message) report(event.message);
      if (event.diagnostics) D(true);
      if (event.theme) {
        applyThemeState(event.theme);
        return;
      }
      if (event.update) {
        const next = event.update as UpdateCheckResult;
        setUpdateInfo(next);
        if (next.updateAvailable && next.latestVersion) {
          report(
            "发现新版本 v" +
              next.latestVersion +
              "，可点击顶部“检查更新”查看并下载。",
          );
        }
        return;
      }
      if (event.checkUpdate) {
        P("update");
        void checkUpdate();
        return;
      }
      void refresh();
    });
    const off = bridge.onClosing(async () => {
      try {
        await flush();
        return true;
      } catch (e) {
        error(e);
        return false;
      }
    });
    document.addEventListener("keydown", keys, true);
    void bridge.getTheme?.().then((r) => {
      if (r?.ok) applyThemeState(r.value);
    });
    void refresh()
      .then(() => call("env:status"))
      .then((env) => {
        if (!env.available) P("env");
      })
      .catch(error);
    return () => {
      unsub();
      off();
      document.removeEventListener("keydown", keys, true);
    };
  }, []);
  useEffect(() => {
    let dead = false;
    if (!p?.buildId) {
      B(undefined);
      return;
    }
    void call("pdf", { id: p.buildId })
      .then((bytes) => {
        if (!dead && bytes)
          B(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
      })
      .catch(error);
    return () => {
      dead = true;
    };
  }, [p?.id, p?.buildId]);
  useEffect(() => {
    if (!preview?.src) return;
    const url = preview.src;
    return () => URL.revokeObjectURL(url);
  }, [preview]);
  useEffect(() => {
    if (p && p.trusted && !p.entry) M("文件");
  }, [p?.entry, p?.id]);
  const find = (q: string) => {
    Q(q);
    L(true);
    M("搜索");
  };
  function locate(pos: Cursor) {
    if (!p) return;
    if (editable(pos.file)) {
      if (window.innerWidth < 1320) L(false);
      C({ ...pos });
    } else if (/\.(pdf|png|gif|jpe?g|webp)$/i.test(pos.file))
      void call("resource", pos)
        .then((b) => {
          const bytes = new Uint8Array(b);
          V({
            name: pos.file,
            bytes,
            src: /\.pdf$/i.test(pos.file)
              ? undefined
              : URL.createObjectURL(new Blob([bytes])),
          });
        })
        .catch(error);
    else void run("reveal", pos);
  }
  const hideCode = () =>
    void flush()
      .then(() => {
        C(undefined);
        L(true);
      })
      .catch(error);
  function annotate(x: Anchor) {
    H({ ...x });
    R(true);
  }
  async function navigate(pos: Cursor, origin: "outline" | "source") {
    const v = await call("forward", pos);
    if (v) J({ ...v, origin });
    else if (code?.file === pos.file) report("没有匹配的排版位置，请重新编译");
    else locate(pos);
  }
  function chapter(i: number) {
    if (!p?.index.outline[i]) return;
    A(i);
    if (!pin && code) hideCode();
    if (pdf && p.index.outline[i].quote === "标题") {
      J({ page: 1, origin: "outline" });
      return;
    }
    void navigate(p.index.outline[i], "outline").catch(error);
  }
  async function selection(x: Anchor, edit = false) {
    const target = await call("inverse", { ...x, id: p?.buildId });
    if (edit) {
      if (target.file) locate({ file: target.file, line: target.line });
      else report("未找到源码位置，请在项目中搜索文字");
    } else annotate({ ...x, ...target });
  }
  function onPage(n: number, total: number) {
    G({ n, total });
    void run("page", { page: n });
  }
  const enter = (kind: string) => run("new", { kind });
  const newMenu = (
    <div className="create">
      {[
        ["blank", "空白论文", "仅包含基础文档环境"],
        ["english", "英文论文", "Article · pdfLaTeX"],
        ["chinese", "中文论文", "CTeX · XeLaTeX"],
        ["template", "使用期刊模板", "复制本地模板文件夹"],
      ].map(([kind, title, description]) => (
        <button key={kind} onClick={() => enter(kind)}>
          <FileText />
          <span>
            <strong>{title}</strong>
            <small>{description}</small>
          </span>
          <ChevronRight />
        </button>
      ))}
    </div>
  );
  const connected = !!a?.client;
  const instruction = (antigravity ? "/revisemaster 请用 --client antigravity" : "请使用 revisemaster skill") +
    '，运行连接器 "' + state?.script + '" 绑定当前聊天。等待我在 ReviseMaster 授权，再通过连接器领取任务、报告进度并提交备选方案。请勿直接编辑项目文件。';
  const agentUI = (
    <>
      <Field
        label={connected ? a!.client! : "连接外部 Agent"}
        detail={
          connected
            ? a!.sessionId
            : "先安装配套技能，再将连接指令发到你希望使用的原聊天中。"
        }
      >
        {connected && (
          <button onClick={() => run("review:disconnect")}>断开连接</button>
        )}
      </Field>
      {p && (
        <Field
          label={p.agentAllowed ? "已授权当前项目" : "尚未授权当前项目"}
          detail={p.root}
        >
          {!p.agentAllowed && (
            <button
              className="primary"
              disabled={!connected}
              onClick={() => run("authorize")}
            >
              授权读取
            </button>
          )}
        </Field>
      )}
      {connected && (
        <p>
          {a?.waiting
            ? "原聊天正在等待任务"
            : "原聊天未在等待，若已中断请恢复等待"}{" "}
          · 待处理 {a?.pending} 项
        </p>
      )}
      <Field label="连接指令" detail={connected ? "切换聊天前请先断开现有连接。" : "连接成功后，在这里授权读取当前项目。"}>
        <select aria-label="选择聊天工具" value={antigravity ? "antigravity" : "default"}
          onChange={e => {setAntigravity(e.target.value === "antigravity"); setCopied(false);}}>
          <option value="default">Codex / Claude</option>
          <option value="antigravity">Antigravity</option>
        </select>
        <button disabled={!state?.script} onClick={async () => {
          try {await navigator.clipboard.writeText(instruction); setCopied(true);}
          catch {document.querySelector<HTMLTextAreaElement>('[aria-label="连接指令"]')?.select();}
        }}>{copied ? "已复制" : "复制指令"}</button>
      </Field>
      <textarea aria-label="连接指令" readOnly rows={4} value={instruction} onFocus={(e) => e.target.select()} />
      <Field label="配套技能" detail="安装到 Codex、Claude 和已配置的 Antigravity。">
        <button
          onClick={() =>
            call("installSkill")
              .then((value) => Installed(value || ""))
              .catch((e) => Installed(e.message))
          }
        >
          安装或更新
        </button>
      </Field>
      {install && <pre className="copyable">{install}</pre>}
      <Field
        label={"软件版本 v" + (state?.version || "1.0.3")}
        detail={
          updateInfo?.updateAvailable && updateInfo.latestVersion
            ? "发现新版本 v" + updateInfo.latestVersion
            : "检查 GitHub 上的最新桌面版与配套 skill。"
        }
      >
        <button onClick={() => openUpdateModal(true)}>检查更新</button>
      </Field>
    </>
  );
  const launch = state && !p && (
    <main className="welcome">
      <h1>论文项目</h1>
      <aside>
        <div className="launch-actions">
          <button
            className="primary"
            aria-keyshortcuts="Control+o"
            onClick={() => run("open")}
          >
            <FolderOpen />
            打开项目
            <kbd aria-hidden="true">Ctrl O</kbd>
          </button>
          <button aria-keyshortcuts="Control+n" onClick={() => modal("new")}>
            <FilePlus />
            新建项目
            <kbd aria-hidden="true">Ctrl N</kbd>
          </button>
          <button onClick={() => run("open", { tex: true })}>
            <FileCode2 />
            打开 TeX
          </button>
          <button onClick={() => enter("zip")}>
            <FileArchive />
            导入 ZIP
          </button>
        </div>
        <div className="launch-tools">
          <button onClick={() => enter("backup")}>
            <ArchiveRestore />
            恢复备份
          </button>
          <button onClick={() => modal("agent")}>
            <MessagesSquare />
            连接原聊天
          </button>
          <button onClick={() => modal("env")}>
            <Settings2 />
            TeX 环境
          </button>
          <button onClick={() => modal("guide")}>
            <CircleHelp />
            使用帮助
            <kbd aria-hidden="true">F1</kbd>
          </button>
        </div>
      </aside>
      <section className="recent-projects">
        <h2>最近打开</h2>
        {state.recent.length ? (
          state.recent.map((path) => (
            <button
              className="recent"
              key={path}
              title={path}
              onClick={() => run("open", { path })}
            >
              <FolderOpen />
              <span>
                <strong>{last(path)}</strong>
                <small>{path}</small>
              </span>
              <ArrowUpRight />
            </button>
          ))
        ) : (
          <>
            <p>
              <Clock3 />
              打开过的项目会显示在这里。
            </p>
            <h2>从模板开始</h2>
            {newMenu}
          </>
        )}
      </section>
    </main>
  );
  return (
    <div className="app-shell">
      <header className="chrome">
        {p ? (
          <button
            className="brand"
            title="项目首页"
            onClick={() => run("home")}
          >
            <span aria-hidden="true" />
            ReviseMaster
          </button>
        ) : (
          <div className="brand">
            <span aria-hidden="true" />
            ReviseMaster
          </div>
        )}
        {p && (
          <>
            <button
              className="project-btn"
              title={p.root}
              onClick={() => modal("project")}
            >
              <span>{p.name}</span>
              <ChevronDown />
            </button>
            <button
              className={"compile" + (p.compiling ? " running" : "")}
              disabled={!p.trusted || !p.entry}
              title={p.compiling ? "停止编译" : "编译  Ctrl + Enter"}
              aria-keyshortcuts={p.compiling ? undefined : "Control+Enter"}
              onClick={() => run(p.compiling ? "stop" : "build")}
            >
              {p.compiling ? (
                <>
                  <Square />
                  停止
                </>
              ) : (
                <>
                  <Play />
                  编译
                </>
              )}
            </button>
            <button
              className="engine"
              title="编译设置"
              onClick={() => modal("settings")}
            >
              <span>
                {{
                  pdflatex: "pdfLaTeX",
                  xelatex: "XeLaTeX",
                  lualatex: "LuaLaTeX",
                }[p.engine] || p.engine}
              </span>
              <ChevronDown />
            </button>
            <div className="spacer" />
            <button title="项目文献" onClick={() => modal("bib")}>
              <BookMarked />
              文献
            </button>
            <button onClick={() => modal("history")}>
              <Clock />
              版本
            </button>
            <button onClick={() => modal("export")}>
              <PackageOpen />
              交付
            </button>
            <span className="chrome-divider" />
            <button onClick={() => modal("agent")}>
              <span className={"dot" + (connected ? " online" : "")} />
              Agent
            </button>
          </>
        )}
        {!p && <div className="spacer" />}
        <button
          title="快速跳转  Ctrl + K"
          aria-label="快速跳转"
          className="jump-trigger"
          aria-keyshortcuts="Control+k"
          disabled={!state}
          onClick={() => modal("jump")}
        >
          <Search />
          <kbd>Ctrl K</kbd>
        </button>
        <button
          className={updateInfo?.updateAvailable ? "update-ready" : undefined}
          title={
            updateInfo?.updateAvailable && updateInfo.latestVersion
              ? "检查更新 · 发现新版本 v" + updateInfo.latestVersion
              : "检查更新"
          }
          onClick={() => openUpdateModal(!updateInfo)}
        >
          <Download />
          {updateInfo?.updateAvailable && <span className="dot online" />}
        </button>
        <button
          title={
            themePref === "dark"
              ? "外观：深色模式（点击切换为跟随系统）"
              : themePref === "light"
                ? "外观：浅色模式（点击切换为深色）"
                : "外观：跟随系统（点击切换为浅色）"
          }
          aria-label="切换外观主题"
          onClick={cycleTheme}
        >
          {themePref === "dark" ? (
            <Moon />
          ) : themePref === "light" ? (
            <Sun />
          ) : (
            <Monitor />
          )}
        </button>
        <button title="TeX 环境" onClick={() => modal("env")}>
          <Settings2 />
        </button>
        <button
          title="使用帮助"
          aria-keyshortcuts="F1"
          onClick={() => modal("guide")}
        >
          <CircleHelp />
        </button>
      </header>
      {launch}
      {p && state && (
        <>
          <div className="toolbar" role="group" aria-label="编辑与预览">
            <button title="切换导航" aria-pressed={nav} onClick={() => L(!nav)}>
              <PanelLeft />
            </button>
            <button
              onClick={() => chapter(0)}
              disabled={!p.index.outline.length}
            >
              <FileText />
              标题
            </button>
            <span className="divider" />
            <select
              title="编译入口"
              aria-label="编译入口"
              value={p.entry}
              onChange={(e) => run("configure", { entry: e.target.value })}
            >
              {[...new Set([p.entry, ...p.index.entries])].map((f) => (
                <option key={f} value={f}>
                  {f || "未选择入口"}
                </option>
              ))}
            </select>
            <button
              aria-pressed={!!code}
              title="打开或收起源码"
              disabled={!p.entry && !code}
              onClick={() => (code ? hideCode() : locate({ file: p.entry }))}
            >
              <CodeXml />
              源码
            </button>
            <div className="spacer" />
            {!p.trusted ? (
              <button className="primary" onClick={() => run("trust")}>
                <ShieldCheck />
                信任项目
              </button>
            ) : p.trial ? (
              <button className="primary" onClick={() => run("return")}>
                试编译预览 · 返回正式稿
              </button>
            ) : (
              <button
                className={
                  "build-state " +
                  (p.compiling
                    ? "busy"
                    : hasErrors
                      ? "danger"
                      : p.stale && pdf
                        ? "stale"
                        : "")
                }
                title="查看编译诊断"
                onClick={() => D(!diag)}
              >
                {p.compiling ? (
                  <LoaderCircle />
                ) : hasErrors ? (
                  <TriangleAlert />
                ) : p.stale ? (
                  <CircleDashed />
                ) : (
                  <CircleCheck />
                )}
                {p.compiling
                  ? "正在编译"
                  : hasErrors && !pdf
                    ? "编译失败"
                    : p.stale
                      ? pdf
                        ? "预览已过期"
                        : "等待编译"
                      : "编译成功"}
                {p.diagnostics.length > 0 && " · " + p.diagnostics.length}
              </button>
            )}
            <button
              title="编译诊断"
              aria-pressed={diag}
              onClick={() => D(!diag)}
            >
              <Terminal />
            </button>
            <button
              title="切换审阅"
              aria-pressed={review}
              onClick={() => R(!review)}
            >
              <PanelRight />
            </button>
          </div>
          <main
            className={
              "work" +
              (nav ? "" : " no-nav") +
              (review ? "" : " no-review") +
              (code ? " coding" : "")
            }
          >
            <Navigator
              key={p.id}
              visible={nav}
              opened={code?.file}
              p={p}
              call={call}
              report={report}
              locate={locate}
              mode={mode}
              setMode={M}
              active={active}
              choose={chapter}
              query={query}
              annotate={annotate}
            />
            <section className="center">
              <div className="panes">
                {code && (
                  <Suspense fallback={loading}>
                    <Source
                      ref={editor}
                      p={p}
                      call={call}
                      target={code}
                      locate={locate}
                      close={hideCode}
                      note={annotate}
                      forward={(pos) =>
                        void navigate(pos, "source").catch(error)
                      }
                      pin={pin}
                      toggle={() => Pin(!pin)}
                      find={find}
                      report={report}
                      saveState={W}
                    />
                  </Suspense>
                )}
                {pdf ? (
                  <Suspense fallback={loading}>
                    <Reader
                      pdf={pdf}
                      outline={p.index.outline}
                      onChapter={A}
                      onSelect={(x) => void selection(x).catch(error)}
                      onEdit={(x) => void selection(x, true).catch(error)}
                      jump={jump}
                      initialPage={p.page}
                      onPage={onPage}
                    />
                  </Suspense>
                ) : (
                  <div className="no-pdf">
                    <section>
                      <h2>
                        {!p.entry
                          ? "选择编译入口"
                          : !p.trusted
                            ? "检查项目来源"
                            : p.compiling
                              ? "正在编译论文"
                              : p.diagnostics.length
                                ? "未生成 PDF"
                                : "尚未编译"}
                      </h2>
                      <p>
                        {!p.entry
                          ? "请在项目文件中创建或选择 TeX 主文件。"
                          : !p.trusted
                            ? "可以先浏览文件与源码。确认来源后，再启用编译和 Git。"
                            : p.diagnostics[0]?.message || p.entry}
                      </p>
                      <div className="line">
                        {!p.entry ? (
                          <button
                            onClick={() => {
                              L(true);
                              M("文件");
                            }}
                          >
                            项目文件
                          </button>
                        ) : (
                          <>
                            <button
                              disabled={p.compiling}
                              className="primary"
                              onClick={() => run(p.trusted ? "build" : "trust")}
                            >
                              {p.trusted ? "编译" : "信任项目"}
                            </button>
                            {!code && (
                              <button onClick={() => locate({ file: p.entry })}>
                                查看源码
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </section>
                  </div>
                )}
              </div>
              {diag && (
                <section className="diagnostics">
                  <header>
                    <button aria-pressed={!log} onClick={() => Log(false)}>
                      诊断 · {p.diagnostics.length}
                    </button>
                    <button aria-pressed={log} onClick={() => Log(true)}>
                      完整日志
                    </button>
                    <div className="spacer" />
                    <button title="关闭诊断" onClick={() => D(false)}>
                      <X />
                    </button>
                  </header>
                  {log ? (
                    <pre>{p.log || "暂无编译记录"}</pre>
                  ) : (
                    <div>
                      {!p.diagnostics.length && <p>暂无诊断</p>}
                      {p.diagnostics.map((d, i) => (
                        <button
                          key={i}
                          className={d.type === "error" ? "danger" : ""}
                          onClick={() =>
                            locate({
                              file:
                                d.file && p.files.includes(d.file)
                                  ? d.file
                                  : p.entry,
                              line: d.line,
                            })
                          }
                        >
                          <TriangleAlert />
                          <b>
                            {d.file}
                            {d.line ? " · " + d.line : ""}
                          </b>{" "}
                          {d.message}
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </section>
            <div className="inspector" hidden={!review}>
              <Suspense fallback={loading}>
                <Review
                  key={p.id}
                  connection={state!.agent}
                  allowed={p.agentAllowed}
                  openAgent={() => modal("agent")}
                  anchor={anchor}
                  call={call}
                  onLocate={(x) => {
                    if (x.page) J({ ...x, origin: "annotation" });
                    else if (x.file) locate({ file: x.file, line: x.line });
                  }}
                />
              </Suspense>
            </div>
          </main>
          <footer className="status">
            <button onClick={() => modal("agent")}>
              <span className={"dot" + (connected ? " online" : "")} />
              {connected
                ? p.agentAllowed
                  ? a?.waiting
                    ? "原聊天等待中"
                    : "原聊天已连接"
                  : "等待项目授权"
                : "未绑定原聊天"}
            </button>
            <div className="spacer" />
            <span>{p.index.refs.length} 条文献</span>
            <span>{p.files.length} 个文件</span>
            {page.total > 0 && (
              <span>
                第 {page.n} / {page.total} 页
              </span>
            )}
            <span
              className={"save-state" + (save === "保存失败" ? " danger" : "")}
            >
              {save === "已保存" ? (
                <Check />
              ) : save === "保存失败" ? (
                <TriangleAlert />
              ) : (
                <Clock3 />
              )}
              {save}
            </span>
          </footer>
        </>
      )}
      {panel === "jump" && state && (
        <QuickJump
          project={p}
          recent={state.recent}
          locate={locate}
          choose={chapter}
          open={(path) => run("open", { path })}
          command={modal}
          close={close}
        />
      )}
      {panel === "history" && p && (
        <Suspense fallback={loading}>
          <History
            call={call}
            refresh={refresh}
            files={p.files}
            trusted={p.trusted}
            onClose={close}
            onPdf={(bytes) =>
              V({ name: "历史 PDF", bytes: new Uint8Array(bytes) })
            }
          />
        </Suspense>
      )}
      {panel === "env" && (
        <Modal title="运行环境" close={close}>
          <Suspense fallback={loading}>
            <Environment call={call} onClose={close} />
          </Suspense>
        </Modal>
      )}
      {panel === "agent" && (
        <Modal title="原聊天连接" close={close}>
          {agentUI}
        </Modal>
      )}
      {panel === "update" && (
        <Modal title="检查更新" close={close}>
          <Field
            label={
              "当前版本 v" +
              (state?.version || updateInfo?.currentVersion || "1.1.0")
            }
            detail="wyz0903/ReviseMaster"
          >
            <button
              disabled={updateBusy !== ""}
              onClick={() => void checkUpdate()}
            >
              {updateBusy === "checking" ? "正在检查…" : "重新检查"}
            </button>
          </Field>
          <Field
            label={
              updateBusy === "checking"
                ? "正在检查最新版本…"
                : updateInfo?.error
                  ? "暂时无法获取更新"
                  : updateInfo?.updateAvailable && updateInfo.latestVersion
                    ? "发现新版本 v" + updateInfo.latestVersion
                    : "当前已是最新版本"
            }
            detail={
              updateBusy === "checking"
                ? "正在连接 GitHub Releases…"
                : updateInfo?.error
                  ? updateInfo.error
                  : updateInfo?.latestVersion
                    ? "最新正式版 v" +
                      updateInfo.latestVersion +
                      (updateInfo.publishedAt
                        ? " · 发布于 " + updateInfo.publishedAt.slice(0, 10)
                        : "")
                    : "未检测到更高的正式版本。"
            }
          />
          {updateInfo?.notes && (
            <pre className="copyable update-notes">{updateInfo.notes}</pre>
          )}
          {updateDownload && (
            <Field
              label="已下载并通过 SHA-256 校验"
              detail={
                updateDownload.filePath +
                "\nSHA-256: " +
                updateDownload.sha256.slice(0, 16) +
                "…"
              }
            />
          )}
          <div className="actions">
            <button
              onClick={() =>
                void bridge.openReleasePage(updateInfo?.releaseUrl).catch(error)
              }
            >
              查看发布页
            </button>
            {updateInfo?.updateAvailable &&
              updateInfo.assets.some((asset) => /\.exe$/i.test(asset.name)) && (
                <button
                  className="primary"
                  disabled={updateBusy !== ""}
                  onClick={() => void downloadUpdate()}
                >
                  {updateBusy === "downloading"
                    ? "正在下载…"
                    : "下载新版安装包"}
                </button>
              )}
          </div>
        </Modal>
      )}
      {panel === "new" && (
        <Modal title="新建项目" close={close}>
          {newMenu}
        </Modal>
      )}
      {panel === "guide" && (
        <Modal wide title="使用帮助" close={close}>
          <article className="guide">
            {guide
              .split("\n")
              .map((line, i) =>
                line.startsWith("#") ? (
                  <h3 key={i}>{line.replace(/^#+ /, "")}</h3>
                ) : (
                  <p key={i}>
                    {line
                      .replaceAll("**", "")
                      .replaceAll(String.fromCharCode(96), "")}
                  </p>
                ),
              )}
          </article>
        </Modal>
      )}
      {panel === "project" && p && (
        <Modal title={p.name} close={close}>
          <p>{p.root}</p>
          <div className="create">
            <button onClick={() => run("home")}>
              <FolderOpen />
              返回项目首页
            </button>
            <button onClick={() => modal("new")}>
              <FilePlus />
              新建项目
            </button>
            <button onClick={() => run("open")}>
              <Files />
              打开其他项目
            </button>
            <button
              onClick={() =>
                call("copy")
                  .then((ok) => {
                    if (ok) {
                      close();
                      report("已另存项目副本");
                    }
                  })
                  .catch(error)
              }
            >
              <Copy />
              另存副本
            </button>
            <button onClick={() => run("trust")}>
              <ShieldCheck />
              {p.trusted ? "撤销项目信任" : "信任项目"}
            </button>
          </div>
        </Modal>
      )}
      {panel === "settings" && p && (
        <Modal title="编译设置" close={close}>
          <Field label="入口文件">
            <select
              value={p.entry}
              onChange={(e) => run("configure", { entry: e.target.value })}
            >
              {p.files.filter(tex).map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </Field>
          <Field label="编译引擎">
            <select
              value={p.engine}
              onChange={(e) => run("configure", { engine: e.target.value })}
            >
              {["pdflatex", "xelatex", "lualatex"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </Field>
          <Field label="参考文献处理">
            <select
              value={p.bibliography}
              onChange={(e) =>
                run("configure", { bibliography: e.target.value })
              }
            >
              <option value="auto">自动检测</option>
              <option value="conditional">仅在存在 .bib 时运行</option>
              <option value="off">保留现有 .bbl</option>
            </select>
          </Field>
          <Field label="严格检查" detail="将编译器警告视为错误">
            <input
              type="checkbox"
              checked={p.strictWarnings}
              onChange={(e) =>
                run("configure", { strictWarnings: e.target.checked })
              }
            />
          </Field>
          <Field label="编辑后自动编译">
            <input
              type="checkbox"
              checked={p.auto}
              onChange={(e) => run("configure", { auto: e.target.checked })}
            />
          </Field>
          {!!p.rc.length && (
            <Field label="项目构建配置" detail={p.rc.join(" · ")}>
              <input
                type="checkbox"
                checked={p.trustRc}
                disabled={!p.trusted}
                onChange={() => run("configure", { permission: "rc" })}
              />
            </Field>
          )}
          <Field label="允许外部命令" detail="Shell escape">
            <input
              type="checkbox"
              disabled={!p.trusted}
              checked={p.shellEscape}
              onChange={() => run("configure", { permission: "shell" })}
            />
          </Field>
          <div className="actions">
            <button disabled={p.compiling} onClick={() => run("clean")}>
              清理编译缓存
            </button>
            <button
              disabled={p.compiling || !p.trusted}
              className="primary"
              onClick={() => {
                close();
                void run("build");
              }}
            >
              <RefreshCw />
              重新构建
            </button>
          </div>
        </Modal>
      )}
      {panel === "bib" && p && (
        <Modal title="参考文献" wide close={close}>
          <Bibliography
            p={p}
            call={call}
            pm={state!.pm}
            report={report}
            locate={(x) => {
              close();
              locate(x);
            }}
            insert={(key) => {
              close();
              locate({
                file: code && tex(code.file) ? code.file : p.entry,
                insert: "\\cite{" + key + "}",
              });
            }}
          />
        </Modal>
      )}
      {panel === "export" && p && (
        <Modal title="投稿与备份" close={close}>
          <Delivery p={p} call={call} />
        </Modal>
      )}
      {preview && (
        <Modal title={preview.name} close={() => V(undefined)} wide>
          <div className="preview">
            {preview.src ? (
              <img src={preview.src} />
            ) : (
              <Suspense fallback={loading}>
                <Reader
                  pdf={preview.bytes}
                  onSelect={() => {}}
                  onEdit={() => {}}
                />
              </Suspense>
            )}
          </div>
        </Modal>
      )}
      {notice && (
        <div className="toast" role="status">
          {notice}
          <button title="关闭提示" onClick={() => N("")}>
            <X />
          </button>
        </div>
      )}
    </div>
  );
}
