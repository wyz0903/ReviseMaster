import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronRight,
  FileCode2,
  FolderOpen,
  FilePlus2,
  ImagePlus,
  MoreHorizontal,
  Search,
  ListTree,
  X,
  ExternalLink,
  Folder,
  FileText,
  FileImage,
  MessageSquarePlus,
} from "lucide-react";
import type { Call, Workspace, Ref, Location } from "../../contracts/workspace";
import type { Cursor } from "../editor/Source";
import { inputs, tex } from "../../contracts/files";
export function Modal({
  title,
  children,
  close,
  wide = false,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  wide?: boolean;
}) {
  const el = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = el.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog
      ref={el}
      aria-label={title}
      className={"modal" + (wide ? " wide" : "")}
      onCancel={close}
      onClick={(e) => {
        if (e.target === el.current) close();
      }}
    >
      <div>
        <header>
          <h2>{title}</h2>
          <button title="关闭" onClick={close}>
            <X />
          </button>
        </header>
        <div className="modal-body">{children}</div>
      </div>
    </dialog>
  );
}
export function Field({
  label,
  detail,
  children,
}: {
  label: string;
  detail?: string;
  children?: ReactNode;
}) {
  return (
    <div className="field">
      <div>
        <strong>{label}</strong>
        {detail && <p>{detail}</p>}
      </div>
      {children}
    </div>
  );
}
type Props = {
  p: Workspace;
  call: Call;
  locate: (pos: Cursor) => void;
  report: (msg: string) => void;
};
export function QuickJump({
  project,
  recent,
  locate,
  choose,
  open,
  close,
  command,
}: {
  project?: Workspace | null;
  recent: string[];
  locate: Props["locate"];
  choose: (index: number) => void;
  open: (path: string) => void;
  close: () => void;
  command: (name: string) => void;
}) {
  const [query, input] = useState("");
  const [row, select] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  const normalize = (s: string) => s.normalize("NFKC").toLowerCase();
  const actions = useMemo(() => {
    const items: {
      title: string;
      detail: string;
      key: string;
      name: string;
      run: () => void;
    }[] = [];
    function add(title: string, detail: string, run: () => void) {
      items.push({
        title,
        detail,
        name: normalize(title),
        key: normalize(title + " " + detail),
        run,
      });
    }
    if (project) {
      project.index.outline.forEach((l, i) =>
        add(l.quote, l.file + " · " + l.line, () => choose(i)),
      );
      for (const file of project.files)
        add(file.split("/").at(-1)!, file, () => locate({ file }));
    } else
      for (const folder of recent)
        add(folder.split(/[\\/]/).at(-1)!, folder, () => open(folder));
    const panels = project
      ? {
          history: "版本历史",
          bib: "项目文献",
          settings: "编译设置",
          export: "导出与交付",
        }
      : { new: "新建项目" };
    for (const [id, title] of Object.entries({
      ...panels,
      agent: "原聊天连接",
      env: "TeX 环境",
      guide: "使用帮助",
    }))
      add(title, "命令", () => command(id));
    return items;
  }, [project, recent, choose, open, locate, command]);
  const term = normalize(query.trim());
  const words = term.split(/\s+/);
  const rows = term
    ? actions
        .filter((a) => words.every((w) => a.key.includes(w)))
        .map((a) => ({
          ...a,
          score:
            a.name === term
              ? 0
              : a.name.startsWith(term)
                ? 1
                : a.name.includes(term)
                  ? 2
                  : 3,
        }))
        .sort((a, b) => a.score - b.score)
        .slice(0, 80)
    : actions.slice(0, 80);
  const active = Math.min(row, rows.length - 1);
  const go = (i: number) => {
    if (rows[i]) {
      close();
      rows[i].run();
    }
  };
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active, query]);
  return (
    <Modal title="快速跳转" close={close}>
      <input
        ref={box}
        role="combobox"
        aria-label="快速查找"
        aria-expanded="true"
        aria-controls="jump-list"
        aria-activedescendant={active >= 0 ? "jump-" + active : undefined}
        autoFocus
        placeholder={project ? "查找章节、文件或命令" : "查找最近项目或命令"}
        value={query}
        onChange={(e) => {
          input(e.target.value);
          select(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !rows.length) return;
          if (e.key === "Enter") {
            e.preventDefault();
            go(active);
          }
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            select(
              (active + rows.length + (e.key === "ArrowUp" ? -1 : 1)) %
                rows.length,
            );
          }
        }}
      />
      <div className="quick-list" role="listbox" id="jump-list" ref={list}>
        {rows.map((a, i) => (
          <button
            id={"jump-" + i}
            key={i}
            role="option"
            tabIndex={-1}
            aria-selected={active === i}
            onClick={() => go(i)}
          >
            <span>{a.title}</span>
            <small>{a.detail}</small>
          </button>
        ))}
        {!rows.length && <p role="status">没有匹配的项目</p>}
      </div>
      <small className="quick-hint">↑ ↓ 选择　Enter 打开　Esc 关闭</small>
    </Modal>
  );
}
export function Navigator({
  p,
  visible,
  opened,
  call,
  locate,
  report,
  mode,
  setMode,
  query,
  active,
  choose,
  annotate,
}: Props & {
  visible: boolean;
  opened?: string;
  mode: string;
  setMode: (s: string) => void;
  query: string;
  active: number;
  choose: (i: number) => void;
  annotate: (l: Location) => void;
}) {
  const [q, Q] = useState(query),
    [replace, R] = useState(""),
    [offset, setOffset] = useState(0),
    [result, setResult] = useState<{
      hits: Location[];
      total: number;
      q: string;
      offset: number;
    }>(),
    [edit, E] = useState(""),
    [file, B] = useState(""),
    [to, T] = useState("");
  const error = (e: any) => report(e.message);
  const outline = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (visible && mode === "目录") {
      outline.current
        ?.querySelector("[aria-current]")
        ?.scrollIntoView({ block: "nearest" });
    }
  }, [mode, visible, active]);
  useEffect(() => {
    Q(query);
    setOffset(0);
  }, [query]);
  const found =
    result?.q === q && result.offset === offset ? result : undefined;
  useEffect(() => {
    let dead = false;
    if (visible && mode === "搜索" && q) {
      const timer = setTimeout(
        () =>
          call("find", { q, offset })
            .then((r) => {
              if (dead) return;
              if (offset && r.total <= offset) setOffset(0);
              else setResult({ ...r, q, offset });
            })
            .catch(error),
        150,
      );
      return () => {
        dead = true;
        clearTimeout(timer);
      };
    }
  }, [visible, mode, q, offset, p.rev]);
  const open = (type: string, f = "") => {
    E(type);
    B(f);
    T(f);
  };
  function tree(files: string[], prefix = ""): ReactNode {
    const groups = new Map<string, string[]>();
    for (const file of files) {
      const part = file.slice(prefix.length).split("/", 1)[0];
      if (!groups.has(part)) groups.set(part, []);
      if (file.length > prefix.length + part.length)
        groups.get(part)!.push(file);
    }
    return Array.from(groups, ([part, sub]) => {
      const name = prefix + part;
      const icon = tex(name) ? (
        <FileCode2 />
      ) : /\.(pdf|png|jpe?g|webp)$/i.test(name) ? (
        <FileImage />
      ) : (
        <FileText />
      );
      return sub.length ? (
        <details key={name} open>
          <summary>
            <ChevronRight />
            <Folder />
            {part}
          </summary>
          {tree(sub, name + "/")}
        </details>
      ) : (
        <div className="file-row" key={name}>
          <button
            title={name}
            aria-current={name === opened ? "true" : undefined}
            className={name === p.entry ? "main-file" : ""}
            onClick={() => locate({ file: name })}
          >
            {icon}
            <span>{part}</span>
          </button>
          <button
            title={"文件操作 " + name}
            onClick={() => open("文件操作", name)}
          >
            <MoreHorizontal />
          </button>
        </div>
      );
    });
  }
  const fileRows = useMemo(
    () => mode === "文件" && tree(p.files),
    [mode, p.files, p.entry, opened],
  );
  return (
    <aside className="navigation" aria-label="论文导航" hidden={!visible}>
      <div className="nav-switch">
        {["目录", "文件", "搜索"].map((v, i) => (
          <button
            key={v}
            aria-pressed={mode === v}
            aria-keyshortcuts={v === "搜索" ? "Control+Shift+f" : undefined}
            title={v === "搜索" ? "全文搜索  Ctrl + Shift + F" : undefined}
            onClick={() => setMode(v)}
          >
            {
              [
                <ListTree key="d" />,
                <FolderOpen key="f" />,
                <Search key="s" />,
              ][i]
            }
            {v}
          </button>
        ))}
      </div>
      <header>
        <h2>
          {mode === "目录"
            ? "章节目录"
            : mode === "文件"
              ? "项目文件"
              : "全文搜索"}
        </h2>
        {mode === "文件" ? (
          <>
            <button title="新建文件" onClick={() => open("新建文件")}>
              <FilePlus2 />
            </button>
            <button title="导入资源" onClick={() => call("asset").catch(error)}>
              <ImagePlus />
            </button>
          </>
        ) : (
          mode === "目录" && <span>{p.index.outline.length} 项</span>
        )}
      </header>
      {mode === "目录" ? (
        <div
          className="outline scroll"
          ref={outline}
          onKeyDown={(e) => {
            if (e.altKey || e.ctrlKey || e.shiftKey) return;
            const buttons = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>(
                ".chapter > button:first-child",
              ),
            );
            const index = buttons.indexOf(e.target as HTMLButtonElement);
            if (index < 0) return;
            const target =
              e.key === "ArrowDown"
                ? index + 1
                : e.key === "ArrowUp"
                  ? index - 1
                  : e.key === "Home"
                    ? 0
                    : e.key === "End"
                      ? buttons.length - 1
                      : undefined;
            if (target !== undefined) {
              e.preventDefault();
              buttons[target]?.focus();
            }
          }}
        >
          {p.index.outline.map((node, i) => (
            <div
              key={node.file + ":" + node.line + ":" + i}
              data-level={node.level}
              className={i === active ? "chapter current" : "chapter"}
            >
              <button
                aria-current={i === active ? "location" : undefined}
                onClick={() => choose(i)}
                onDoubleClick={() => locate(node)}
                title={node.file + " · " + node.line}
              >
                {node.quote}
              </button>
              <button
                title="批注章节"
                aria-label={"批注章节 " + node.quote}
                onClick={() => annotate(node)}
              >
                <MessageSquarePlus />
              </button>
            </div>
          ))}
          {!p.index.outline.length && <p>未找到章节，打开文件查看源码。</p>}
        </div>
      ) : mode === "文件" ? (
        <div className="file-tree scroll">{fileRows}</div>
      ) : (
        <>
          <div className="find">
            <input
              autoFocus
              aria-label="查找文本"
              placeholder="查找文本"
              value={q}
              onChange={(e) => {
                Q(e.target.value);
                setOffset(0);
              }}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  found?.hits.length
                )
                  locate({ ...found.hits[0], match: q });
              }}
            />
            <input
              placeholder="替换为"
              aria-label="替换为"
              value={replace}
              onChange={(e) => R(e.target.value)}
            />
            <div>
              <span role="status">
                {!q ? "逐行查找" : found ? found.total + " 行" : "查找中…"}
              </span>
              <button
                disabled={!found?.total || q === replace}
                onClick={() =>
                  call("replace", { q, value: replace }).catch(error)
                }
              >
                全部替换
              </button>
            </div>
          </div>
          <div className="scroll" key={q + ":" + offset}>
            {found?.hits.map((l, i) => {
              const pos = l.quote.indexOf(q);
              return (
                <button
                  className="result"
                  key={i}
                  onClick={() => locate({ ...l, match: q })}
                >
                  <strong>
                    {l.file} · {l.line}
                  </strong>
                  {pos < 0 ? (
                    l.quote
                  ) : (
                    <>
                      {l.quote.slice(0, pos)}
                      <mark>{q}</mark>
                      {l.quote.slice(pos + q.length)}
                    </>
                  )}
                </button>
              );
            })}
          </div>
          {found && found.total > 100 && (
            <div className="find-pages">
              <button
                disabled={!offset}
                onClick={() => setOffset(offset - 100)}
              >
                上一页
              </button>
              <small>
                {offset / 100 + 1} / {Math.ceil(found.total / 100)}
              </small>
              <button
                disabled={offset + 100 >= found.total}
                onClick={() => setOffset(offset + 100)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
      <footer>
        <button
          onClick={() =>
            call("reveal", { file: p.entry || p.files[0] }).catch(error)
          }
        >
          <FolderOpen />
          项目文件夹
          <ExternalLink />
        </button>
      </footer>
      {edit && (
        <Modal title={edit} close={() => E("")}>
          {file && <p>{file}</p>}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              call(file ? "move" : "add", { file: file || to, to })
                .then(() => E(""))
                .catch(error);
            }}
          >
            <label>
              相对路径
              <input
                required
                autoFocus
                placeholder="sections/method.tex"
                value={to}
                onChange={(e) => T(e.target.value)}
              />
            </label>
            <div className="actions">
              {file && (
                <>
                  <button
                    type="button"
                    className="danger"
                    onClick={() =>
                      call("remove", { file })
                        .then(() => E(""))
                        .catch(error)
                    }
                  >
                    删除
                  </button>
                  {tex(file) && (
                    <button
                      type="button"
                      onClick={() =>
                        call("configure", { entry: file })
                          .then(() => E(""))
                          .catch(error)
                      }
                    >
                      设为主文件
                    </button>
                  )}
                </>
              )}
              <button className="primary" disabled={!to || file === to}>
                {file ? "重命名或移动" : "创建"}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </aside>
  );
}
export function Bibliography({
  p,
  call,
  locate,
  pm,
  report,
  insert,
}: Props & { pm: string; insert: (key: string) => void }) {
  const [q, Q] = useState(""),
    [remote, V] = useState(false),
    [results, R] = useState<any[]>(),
    [entry, E] = useState(""),
    [file, B] = useState(
      p.files.find((f) => /\.bib$/i.test(f)) || "references.bib",
    ),
    [busy, S] = useState(false),
    [message, M] = useState("");
  const handle = async (task: () => Promise<void>) => {
    S(true);
    M("");
    try {
      await task();
    } catch (e: any) {
      M(e.message);
    } finally {
      S(false);
    }
  };
  const entries = p.index.refs.filter((r) =>
    (r.key + " " + r.quote).toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <div className="bibliography">
      <div className="modes">
        <button aria-pressed={!remote} onClick={() => V(false)}>
          项目文献 · {p.index.refs.length}
        </button>
        <button aria-pressed={remote} onClick={() => V(true)}>
          PaperMaster
        </button>
      </div>
      {remote && (
        <Field
          label="本地文献库"
          detail={pm || "选择 PaperMaster 的命令行程序"}
        >
          <button
            onClick={() => call("pm:set").catch((e) => report(e.message))}
          >
            选择程序
          </button>
        </Field>
      )}
      <form
        className="line"
        onSubmit={(e) => {
          e.preventDefault();
          if (remote && !busy && q.trim() && pm)
            void handle(async () =>
              R(await call("pm:search", { q: q.trim() })),
            );
        }}
      >
        <input
          placeholder={
            remote ? "检索标题、作者或关键词" : "检索引用键、标题或作者"
          }
          autoFocus
          value={q}
          onChange={(e) => {
            Q(e.target.value);
            R(undefined);
          }}
          disabled={busy}
        />
        {remote ? (
          <button className="primary" disabled={!pm || busy || !q.trim()}>
            {busy ? "处理中…" : "检索"}
          </button>
        ) : (
          <button
            type="button"
            onClick={() =>
              E("@article{key,\n  title = {},\n  author = {},\n  year = {}\n}")
            }
          >
            添加条目
          </button>
        )}
      </form>
      {message && <p className="danger">{message}</p>}
      {entry && (
        <div className="bib-import">
          <textarea
            value={entry}
            onChange={(e) => E(e.target.value)}
            rows={7}
          />
          <div className="line">
            <input
              list="bibfiles"
              value={file}
              onChange={(e) => B(e.target.value)}
            />
            <datalist id="bibfiles">
              {p.files
                .filter((f) => /\.bib$/i.test(f))
                .map((f) => (
                  <option value={f} key={f} />
                ))}
            </datalist>
            <button onClick={() => E("")}>取消</button>
            <button
              disabled={busy}
              className="primary"
              onClick={() =>
                handle(async () => {
                  await call("bib:add", { file, entry });
                  E("");
                  V(false);
                  Q("");
                })
              }
            >
              导入
            </button>
          </div>
        </div>
      )}
      {remote && results && !results.length && !busy && (
        <p>文献库中没有匹配结果。</p>
      )}
      {remote
        ? results?.map((v) => (
            <Field
              key={v.id}
              label={v.title || v.id}
              detail={[v.year, v.snippet].filter(Boolean).join(" · ")}
            >
              <button
                disabled={busy}
                onClick={() =>
                  handle(async () =>
                    E((await call("pm:export", { id: v.id })).quote),
                  )
                }
              >
                预览
              </button>
            </Field>
          ))
        : entries.map((r: Ref) => (
            <Field
              key={r.file + r.line}
              label={r.title || r.key}
              detail={r.key + " · " + r.file}
            >
              <button onClick={() => locate(r)}>编辑</button>
              <button onClick={() => insert(r.key)}>引用</button>
            </Field>
          ))}
      {!remote && !entries.length && <p>项目中没有匹配的 BibTeX 条目。</p>}
    </div>
  );
}
export function Delivery({ p, call }: { p: Workspace; call: Call }) {
  const choices = p.files.filter((f) => inputs(f) && !/(^|\/)\./.test(f));
  const [list, L] = useState(
      choices.filter(
        (f) =>
          !p.index.unused.includes(f) &&
          !p.index.entries.some(
            (entry) => entry.replace(/\.tex$/i, ".pdf") === f,
          ),
      ),
    ),
    [bbl, B] = useState(false),
    [busy, S] = useState(false),
    [msg, M] = useState("");
  const issues = [
    ...p.diagnostics.map((v) => v.message),
    ...p.index.missing.map((v) => "待核对 · " + v),
    ...p.index.unused.map((v) => "可能未引用 · " + v),
    ...p.index.duplicates.map((v) => "重复引用键 · " + v),
  ];
  async function send(kind: string) {
    S(true);
    M("");
    try {
      if (await call("export", { kind, list, bbl })) M("已导出");
    } catch (e: any) {
      M(e.message);
    } finally {
      S(false);
    }
  }
  return (
    <div>
      <h3>
        {p.stale || p.trial
          ? "请先编译正式版本"
          : issues.length
            ? "需核对 " + issues.length + " 项"
            : "当前编译未报告问题"}
      </h3>
      {issues.length > 0 && (
        <details className="issues">
          <summary>查看编译与资源检查</summary>
          {issues.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </details>
      )}
      <Field label="最终 PDF" detail={p.entry}>
        <button
          disabled={busy || p.stale || p.trial || !p.buildId}
          onClick={() => send("pdf")}
        >
          导出 PDF
        </button>
      </Field>
      <section className="package-list">
        <h3>投稿源码包 · {list.length} 个文件</h3>
        <p>请核对下列文件。所选源码将在独立目录中复编，成功后才会生成 ZIP。</p>
        <div>
          {choices.map((f) => (
            <label key={f}>
              <input
                type="checkbox"
                disabled={f === p.entry}
                checked={list.includes(f)}
                onChange={(e) =>
                  L(
                    e.target.checked
                      ? [...list, f]
                      : list.filter((v) => v !== f),
                  )
                }
              />
              {f}
            </label>
          ))}
        </div>
        <div className="actions">
          <label>
            <input
              type="checkbox"
              checked={bbl}
              onChange={(e) => B(e.target.checked)}
            />
            包含生成的 .bbl
          </label>
          <button
            className="primary"
            disabled={busy || !p.trusted || !p.entry || p.compiling}
            onClick={() => send("zip")}
          >
            验证并导出
          </button>
        </div>
      </section>
      <Field
        label="完整工作台备份"
        detail="包含项目文件、私有批注和版本历史，仅用于本人恢复。"
      >
        <button disabled={busy} onClick={() => send("backup")}>
          备份
        </button>
      </Field>
      {(msg || busy) && <strong role="status">{busy ? "处理中…" : msg}</strong>}
    </div>
  );
}
