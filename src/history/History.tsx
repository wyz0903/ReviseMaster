import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  ArrowUpFromLine,
  Check,
  ChevronLeft,
  FileDiff,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  History as Clock,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import "./history.css";

type Props = {
  call: (action: string, data?: any) => Promise<any>;
  refresh: () => void;
  files: string[];
  trusted: boolean;
  onClose: () => void;
  onPdf?: (bytes: Uint8Array) => void;
};
type Row = {
  id: string;
  label: string;
  created: number;
  named: number;
  pdf: boolean;
  entry?: string;
  engine?: string;
};
type Comparison = {
  meta: any;
  files: Array<{
    file: string;
    kind: "same" | "added" | "changed" | "removed";
  }>;
};
type Delta = {
  binary: boolean;
  oldSize?: number;
  newSize?: number;
  changes: Array<{ value: string; added?: boolean; removed?: boolean }>;
  fragments: Array<{ before: string; after: string; start: number }>;
};
type GitRow = { file: string; x: string; y: string };
type Commit = { sha: string; date: string; subject: string; author: string };
type Repo = {
  exists: boolean;
  parent?: string;
  branch: string;
  rows: GitRow[];
  commits: Commit[];
};
const when = (n: number) =>
  new Date(n).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
const labels = { same: "", added: "新增", removed: "删除", changed: "修改" };
const statuses: Record<string, string> = {
  draft: "草稿",
  queued: "待处理",
  processing: "处理中",
  ready: "待审阅",
  accepted: "已采纳",
  rejected: "已拒绝",
  failed: "失败",
  undone: "已撤销",
};

export default function History(props: Props) {
  const { call, refresh, trusted, onClose, onPdf } = props;
  const dialog = useRef<HTMLDialogElement>(null);
  const [git, setGit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [left, L] = useState("");
  const [right, R] = useState("");
  const [rows, Rows] = useState<Row[]>([]);
  const [days, Days] = useState("90");
  const [savedDays, saved] = useState("90");
  const [label, setLabel] = useState("");
  const [all, showAll] = useState(false);
  const [comparison, C] = useState<Comparison>();
  const [file, F] = useState("");
  const [delta, D] = useState<Delta>();
  const [repo, G] = useState<Repo>();
  const [log, setLog] = useState(false);
  const [preview, setPreview] = useState<{ id: string; text: string }>();
  const [message, setMessage] = useState("");
  const [author, setAuthor] = useState("");
  const [email, setEmail] = useState("");
  const [confirm, setConfirm] = useState<{
    title: string;
    detail: string;
    perform: () => Promise<void>;
  }>();
  const named = rows.find((r) => r.id === left);
  const current = right === rows[0]?.id;
  const changed = comparison?.files.filter((f) => f.kind !== "same") || [];
  const diffFile = async (id: string, other: string, name: string) => {
    F(name);
    D(undefined);
    if (name) D(await call("history:diff", { id, right: other, file: name }));
  };
  const compare = async (id: string, other: string) => {
    L(id);
    R(other);
    const pair: Comparison = await call("history:compare", {
      id,
      right: other,
    });
    C(pair);
    const first = pair.files.find((f) => f.kind !== "same");
    if (!first) showAll(true);
    await diffFile(id, other, first?.file || pair.files[0]?.file || "");
  };
  const list = async (op = "list", data?: any) => {
    const result = await call("history:" + op, data);
    Rows(result.rows);
    Days(String(result.days));
    saved(String(result.days));
    const newest = result.rows[0];
    const previous = result.rows[1] || newest;
    if (newest)
      await compare(op === "name" ? newest.id : previous.id, newest.id);
  };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message || String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    void run(() => list());
    return () => node.close();
  }, []);
  const restore = async (index?: number, files?: string[]) => {
    await call(index === undefined ? "history:restore" : "history:fragment", {
      id: left,
      right,
      file,
      index,
      files,
    });
    await refresh();
    await list();
  };
  const askRestore = (index?: number, files?: string[]) => {
    const detail = files ? files.join("\n") : file;
    const title =
      index !== undefined
        ? "恢复此片段？"
        : files
          ? "恢复全部差异？"
          : "恢复此文件？";
    setConfirm({
      title,
      detail: detail + "\n\n将写入项目目录，恢复前自动保留当前状态。",
      perform: () => restore(index, files),
    });
  };
  const openPdf = async () => {
    const bytes = await call("history:pdf", { id: left });
    if (!bytes) throw Error("此版本暂无编译结果");
    if (onPdf) {
      onPdf(bytes);
      onClose();
      return;
    }
    const a = document.createElement("a");
    a.download = (named?.label || "version") + ".pdf";
    a.href = URL.createObjectURL(
      new Blob([new Uint8Array(bytes)], { type: "application/pdf" }),
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const command = (op: string, data?: any) => call("history:git:" + op, data);
  const gitAction = async (op: string, data?: any) => {
    G(await command(op, data));
    setPreview(undefined);
  };
  const prepareCommit = async () => {
    const data = { message, author, email };
    const { files, index } = await command("commit", data);
    if (!files) throw Error("请先暂存要提交的文件");
    setConfirm({
      title: "提交当前暂存内容？",
      detail: files + "\n\n" + message,
      perform: async () => {
        await gitAction("commit", { ...data, index });
        setMessage("");
      },
    });
  };
  const active = comparison?.files.find((f) => f.file === file);
  const noteList = Array.isArray(comparison?.meta?.review)
    ? comparison.meta.review
    : [];
  const env = comparison?.meta?.environment;
  return (
    <dialog
      className="rm-history"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (confirm) setConfirm(undefined);
        else if (!busy) onClose();
      }}
      aria-label="版本管理"
    >
      <header className="rh-title" inert={!!confirm}>
        <h2>版本管理</h2>
        <button
          disabled={busy || !!confirm}
          aria-pressed={!git}
          onClick={() => {
            setGit(false);
            setError("");
          }}
        >
          <Clock size={16} />
          本地历史
        </button>
        <button
          disabled={busy || !!confirm}
          aria-pressed={git}
          onClick={() => {
            setGit(true);
            if (trusted) void run(() => gitAction("status"));
          }}
        >
          <GitBranch size={16} />
          Git
        </button>
        <span aria-live="polite">{busy ? "处理中…" : ""}</span>
        <button
          aria-label="关闭版本管理"
          title="关闭版本管理 (Esc)"
          onClick={onClose}
          disabled={busy}
        >
          <X size={18} />
        </button>
      </header>
      <fieldset
        className="rh-body"
        disabled={busy || !!confirm}
        inert={!!confirm}
        aria-busy={busy}
      >
        {!git ? (
          <>
            <aside>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(async () => {
                    await list("name", { label });
                    setLabel("");
                  });
                }}
              >
                <input
                  value={label}
                  maxLength={120}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder="命名当前版本"
                  aria-label="新版本名称"
                />
                <button
                  type="submit"
                  disabled={!label.trim()}
                  aria-label="创建命名版本"
                  title="创建命名版本"
                >
                  <Plus size={16} />
                </button>
              </form>
              <div className="rh-scroll" aria-label="本地版本列表" role="group">
                {rows.map((row, i) => (
                  <button
                    className="rh-row"
                    aria-pressed={left === row.id}
                    onClick={() => void run(() => compare(row.id, right))}
                    key={row.id}
                  >
                    <strong>{row.label}</strong>
                    <small>
                      {i === 0 ? "当前 · " : null}
                      {row.named ? "已命名 · " : ""}
                      {when(row.created)}
                    </small>
                  </button>
                ))}
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void run(() => list("days", { days }));
                }}
              >
                <label>
                  自动保留{" "}
                  <input
                    type="number"
                    min="1"
                    max="36500"
                    aria-label="保留天数"
                    value={days}
                    onChange={(e) => Days(e.target.value)}
                  />{" "}
                  天
                </label>
                <button
                  disabled={days === savedDays}
                  aria-label="应用保留天数"
                  title="应用保留天数"
                  type="submit"
                >
                  <Check size={15} />
                </button>
              </form>
            </aside>
            <main>
              <div className="rh-tools">
                <strong title={named?.label}>{named?.label}</strong>
                <ArrowRight size={16} aria-hidden />
                <select
                  aria-label="与版本比较"
                  value={right}
                  onChange={(e) =>
                    void run(() => compare(left, e.target.value))
                  }
                >
                  {rows.map((r, i) => (
                    <option key={r.id} value={r.id}>
                      {i === 0 ? "当前文件" : r.label} · {when(r.created)}
                    </option>
                  ))}
                </select>
                {named?.pdf && (
                  <button onClick={() => void run(openPdf)}>
                    <FileText size={14} />
                    {onPdf ? "查看" : "下载"} PDF
                  </button>
                )}
                <button
                  disabled={!current || !changed.length}
                  title={
                    !current
                      ? "选择当前文件后可恢复"
                      : "将所有差异恢复到所选版本"
                  }
                  onClick={() =>
                    askRestore(
                      undefined,
                      changed.map((f) => f.file),
                    )
                  }
                >
                  恢复全部
                </button>
              </div>
              <div className="rh-info">
                {[
                  named?.entry,
                  named?.engine,
                  typeof env === "string" ? env : env?.version,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {noteList.length > 0 && (
                  <details>
                    <summary>修订记录 · {noteList.length}</summary>
                    {noteList.map((n: any, i: number) => (
                      <p key={i}>
                        {typeof n === "string" ? n : n.text || n.request}{" "}
                        {statuses[n.status]} {n.title}
                      </p>
                    ))}
                  </details>
                )}
              </div>
              <div className="rh-tools">
                <FileDiff size={16} aria-hidden />
                <select
                  aria-label="比较文件"
                  value={file}
                  onChange={(e) =>
                    void run(() => diffFile(left, right, e.target.value))
                  }
                >
                  {(all ? comparison?.files : changed)?.map((f) => (
                    <option value={f.file} key={f.file}>
                      {labels[f.kind]} {f.file}
                    </option>
                  ))}
                </select>
                <label>
                  <input
                    type="checkbox"
                    checked={all}
                    onChange={(e) => {
                      showAll(e.target.checked);
                      if (!e.target.checked && active?.kind === "same")
                        void run(() =>
                          diffFile(left, right, changed[0]?.file || ""),
                        );
                    }}
                  />
                  全部文件
                </label>
                <button
                  disabled={!file || !current || active?.kind === "same"}
                  title={
                    !current ? "选择当前文件后可恢复" : "将文件恢复到所选版本"
                  }
                  onClick={() => askRestore()}
                >
                  <RotateCcw size={14} />
                  恢复文件
                </button>
              </div>
              <div className="rh-scroll rh-compare">
                {!file && busy ? null : !file ? (
                  <p>所选版本内容一致</p>
                ) : delta?.binary ? (
                  <p>
                    二进制资源　{delta.oldSize ?? "无"} →{" "}
                    {delta.newSize ?? "无"} 字节
                  </p>
                ) : (
                  <Diff
                    delta={delta}
                    current={current && active?.kind === "changed"}
                    ask={askRestore}
                  />
                )}
              </div>
              <div className="rh-foot">
                <span>{changed.length} 个文件有差异</span>
                {current ? (
                  <span className="rh-legend">
                    <span>
                      <Minus size={14} aria-hidden />
                      历史内容
                    </span>
                    <span>
                      <Plus size={14} aria-hidden />
                      当前内容
                    </span>
                  </span>
                ) : (
                  "正在比较历史版本。选择当前文件后可恢复"
                )}
              </div>
            </main>
          </>
        ) : !trusted ? (
          <p className="rh-empty">信任项目后可使用本地 Git。</p>
        ) : !repo?.exists ? (
          <div className="rh-empty">
            {repo && (
              <>
                {repo.parent ? (
                  <p>
                    此目录属于上级 Git 仓库。要使用已有历史，请打开仓库根目录。
                    <br />
                    {repo.parent}
                  </p>
                ) : (
                  <p>项目根目录没有 Git 仓库。</p>
                )}
                <button
                  className="rh-action primary"
                  onClick={() => void run(() => gitAction("init"))}
                >
                  {repo.parent ? "创建独立嵌套仓库" : "初始化本地仓库"}
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <aside>
              <div className="rh-tools">
                <button
                  aria-pressed={!log}
                  onClick={() => {
                    setLog(false);
                    setPreview(undefined);
                  }}
                >
                  工作区
                </button>
                <button
                  aria-pressed={log}
                  onClick={() => {
                    setLog(true);
                    setPreview(undefined);
                  }}
                >
                  提交历史
                </button>
              </div>
              <div className="rh-scroll">
                {log && !repo.commits.length && (
                  <p className="rh-placeholder">还没有提交记录</p>
                )}
                {log
                  ? repo.commits.map((c) => (
                      <button
                        key={c.sha}
                        className="rh-row"
                        aria-pressed={preview?.id === c.sha}
                        onClick={() =>
                          void run(async () =>
                            setPreview({
                              id: c.sha,
                              text: await command("show", { sha: c.sha }),
                            }),
                          )
                        }
                      >
                        <strong>
                          <GitCommitHorizontal size={14} aria-hidden />
                          {c.subject}
                        </strong>
                        <small>
                          {c.sha.slice(0, 7)} · {c.author} ·{" "}
                          {c.date.slice(0, 10)}
                        </small>
                      </button>
                    ))
                  : [true, false].map((staged) => (
                      <section key={String(staged)}>
                        <h3>{staged ? "已暂存" : "未暂存"}</h3>
                        {repo.rows
                          .filter((r) =>
                            staged ? r.x !== " " && r.x !== "?" : r.y !== " ",
                          )
                          .map((r) => (
                            <div className="rh-git-row" key={r.file}>
                              <button
                                aria-pressed={
                                  preview?.id === `${staged}:${r.file}`
                                }
                                onClick={() =>
                                  void run(async () =>
                                    setPreview({
                                      id: `${staged}:${r.file}`,
                                      text:
                                        r.x === "?"
                                          ? "新文件 · 暂存后可查看差异"
                                          : await command("diff", {
                                              file: r.file,
                                              staged,
                                            }),
                                    }),
                                  )
                                }
                              >
                                <b>{staged ? r.x : r.y}</b>
                                {r.file}
                              </button>
                              <button
                                title={staged ? "取消暂存" : "暂存"}
                                aria-label={
                                  (staged ? "取消暂存 " : "暂存 ") + r.file
                                }
                                onClick={() =>
                                  void run(() =>
                                    gitAction(staged ? "unstage" : "stage", {
                                      file: r.file,
                                    }),
                                  )
                                }
                              >
                                {staged ? (
                                  <ChevronLeft size={15} />
                                ) : (
                                  <Plus size={15} />
                                )}
                              </button>
                            </div>
                          ))}
                      </section>
                    ))}
              </div>
            </aside>
            <main>
              <div className="rh-tools">
                <GitBranch size={15} />
                <strong title={repo.branch}>{repo.branch}</strong>
                <button onClick={() => void run(() => gitAction("status"))}>
                  <RefreshCw size={14} />
                  刷新
                </button>
              </div>
              <div className="rh-scroll rh-compare">
                {preview ? (
                  <pre>{preview.text}</pre>
                ) : (
                  <p>
                    {log
                      ? "选择提交以查看改动"
                      : repo.rows.length
                        ? "选择文件以查看差异"
                        : "工作区没有更改"}
                  </p>
                )}
              </div>
              {!log && (
                <div className="rh-commit">
                  <details>
                    <summary>本次提交身份 · 默认使用 Git 配置</summary>
                    <input
                      placeholder="作者"
                      aria-label="作者"
                      value={author}
                      onChange={(e) => setAuthor(e.target.value)}
                    />
                    <input
                      placeholder="邮箱"
                      aria-label="邮箱"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </details>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void run(prepareCommit);
                    }}
                  >
                    <input
                      placeholder="提交说明"
                      aria-label="提交说明"
                      value={message}
                      onChange={(e) => setMessage(e.target.value)}
                    />
                    <button
                      className="rh-action primary"
                      disabled={
                        !message.trim() ||
                        !repo.rows.some((r) => r.x !== " " && r.x !== "?")
                      }
                    >
                      <ArrowUpFromLine size={14} />
                      提交到本地
                    </button>
                  </form>
                </div>
              )}
            </main>
          </>
        )}
      </fieldset>
      {error && (
        <div className="rh-error" role="alert">
          {error}
        </div>
      )}
      {confirm && (
        <div className="rh-confirm">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-label={confirm.title}
          >
            <h2>{confirm.title}</h2>
            <pre>{confirm.detail}</pre>
            <div className="rh-tools">
              <button autoFocus onClick={() => setConfirm(undefined)}>
                取消
              </button>
              <button
                className="rh-action primary"
                onClick={() => {
                  setConfirm(undefined);
                  void run(confirm.perform);
                }}
              >
                确认
              </button>
            </div>
          </section>
        </div>
      )}
    </dialog>
  );
}

function Diff({
  delta,
  current,
  ask,
}: {
  delta?: Delta;
  current: boolean;
  ask: (i: number) => void;
}) {
  let i = -1;
  return (
    <pre>
      {delta?.changes.map((c, k) => {
        const prev = delta.changes[k - 1];
        const first = (c.added || c.removed) && !(prev?.added || prev?.removed);
        if (first) i++;
        const index = i;
        return (
          <span
            className={c.added ? "rh-add" : c.removed ? "rh-del" : ""}
            key={k}
          >
            {first && current && (
              <button onClick={() => ask(index)}>恢复片段</button>
            )}
            {c.value}
          </span>
        );
      })}
    </pre>
  );
}
