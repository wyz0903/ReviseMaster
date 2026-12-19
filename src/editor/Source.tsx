import {
  useEffect,
  useState,
  useRef,
  useImperativeHandle,
  forwardRef,
} from "react";
import { basicSetup } from "codemirror";
import { EditorView, keymap } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { indentWithTab } from "@codemirror/commands";
import {
  StreamLanguage,
  HighlightStyle,
  syntaxHighlighting,
  foldService,
  indentService,
} from "@codemirror/language";
import { tags } from "@lezer/highlight";
import "./source.css";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import {
  autocompletion,
  type CompletionContext,
} from "@codemirror/autocomplete";
import { diffLines } from "diff";
import {
  X,
  LocateFixed,
  MessageSquarePlus,
  Search,
  Pin,
  PinOff,
  CornerDownLeft,
} from "lucide-react";
import type { Call, Workspace, Anchor } from "../../contracts/workspace";

export type Cursor = {
  file: string;
  line?: number;
  match?: string;
  insert?: string;
};
export type EditorHandle = {
  flush: () => Promise<void>;
  hasPendingEdits: () => boolean;
};
type Props = {
  p: Workspace;
  call: Call;
  target: Cursor;
  locate: (pos: Cursor) => void;
  note: (a: Anchor) => void;
  forward: (pos: Cursor) => void;
  close: () => void;
  pin: boolean;
  toggle: () => void;
  find: (q: string) => void;
  report: (msg: string) => void;
  saveState: (msg: string) => void;
};
const blocks = [
  "equation",
  "align",
  "figure",
  "table",
  "tabular",
  "itemize",
  "enumerate",
  "abstract",
  "document",
  "proof",
  "theorem",
  "matrix",
  "cases",
  "center",
];
const commands = [
  "begin",
  "end",
  "title",
  "section",
  "subsection",
  "chapter",
  "caption",
  "includegraphics",
  "label",
  "cite",
  "ref",
  "eqref",
  "textbf",
  "textit",
  "input",
  "include",
  "usepackage",
  "frac",
  "sqrt",
  "sum",
  "alpha",
  "beta",
  "mathbf",
  "mathrm",
  "left",
  "right",
];
const snippets: Record<string, string> = {
  章节: "\\section{}",
  公式: "\\begin{equation}\n  \n\\end{equation}",
  图片: "\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=\\linewidth]{}\n  \\caption{}\n  \\label{fig:}\n\\end{figure}",
  表格: "\\begin{table}[htbp]\n  \\centering\n  \\caption{}\n  \\begin{tabular}{ll}\n    A & B \\\\\n    \\hline\n  \\end{tabular}\n\\end{table}",
  交叉引用: "\\ref{}",
  文献引用: "\\cite{}",
};
function complete(ctx: CompletionContext, p: Workspace) {
  const group = ctx.matchBefore(/\\[\w*]+(?:\[[^\]]*\])?\{[^{}]*$/);
  const cmd = ctx.matchBefore(/\\[a-zA-Z]*$/);
  if (group) {
    const match = group.text.split("{")[0];
    const options = match.includes("cite")
      ? p.index.refs.map((r) => ({ label: r.key, detail: r.title }))
      : match.includes("ref")
        ? p.index.labels.map((r) => ({ label: r.quote }))
        : /begin|end/.test(match)
          ? blocks.map((label) => ({ label }))
          : /input|include|bibliography|bibresource/.test(match)
            ? p.files.map((label) => ({ label }))
            : [];
    const start = group.text.lastIndexOf("{") + 1;
    return {
      from: group.from + Math.max(start, group.text.lastIndexOf(",") + 1),
      options,
    };
  }
  if (cmd)
    return {
      from: cmd.from,
      options: [
        ...commands.map((v) => "\\" + v),
        ...p.index.macros.map((m) => m.quote),
      ].map((label) => ({ label, type: "keyword" })),
    };
  return null;
}
type Tab = {
  file: string;
  base: string | null;
  dirty: boolean;
  conflict?: string | null;
  doc: EditorState;
};
const syntax = StreamLanguage.define(stex);
const highlighting = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.tagName, tags.keyword], color: "var(--accent)" },
    {
      tag: [tags.atom, tags.number, tags.variableName],
      color: "var(--code-atom)",
    },
    { tag: tags.comment, color: "var(--muted)", fontStyle: "italic" },
    { tag: tags.bracket, color: "var(--code-bracket)" },
    {
      tag: tags.invalid,
      color: "var(--danger)",
      textDecoration: "underline wavy",
    },
  ]),
);
const folds = foldService.of((state, start, end) => {
  const line = state.doc.lineAt(start);
  const m = line.text.match(/\\begin\{([^}]+)\}/);
  const section = /\\(?:sub)*section\*?\{/.test(line.text);
  if (!m && !section) return null;
  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const next = state.doc.line(n);
    if (
      m
        ? next.text.includes("\\end{" + m[1] + "}")
        : /\\(?:sub)*section\*?\{/.test(next.text)
    )
      return next.from > end + 1 ? { from: end, to: next.from - 1 } : null;
  }
  return section && end < state.doc.length
    ? { from: end, to: state.doc.length }
    : null;
});
const indent = indentService.of((ctx, pos) => {
  const doc = ctx.state.doc,
    n = doc.lineAt(pos).number;
  if (n <= 1) return 0;
  const prev = doc.line(n - 1);
  return Math.max(
    0,
    (prev.text.match(/^\s*/)?.[0].length || 0) +
      (/\\begin\{/.test(prev.text) ? 2 : 0) -
      (/^\s*\\end\{/.test(doc.line(n).text) ? 2 : 0),
  );
});
export default forwardRef<EditorHandle, Props>(function Source(props, ref) {
  const latest = useRef(props);
  latest.current = props;
  const host = useRef<HTMLDivElement>(null),
    view = useRef<EditorView | null>(null),
    active = useRef<Tab | null>(null);
  const tabs = useRef(new Map<string, Tab>()),
    timer = useRef(0),
    serial = useRef(Promise.resolve());
  const [, paint] = useState(0),
    redraw = () => paint((x) => x + 1);
  const [citation, setCitation] = useState("");
  const notifyError = (e: any) => latest.current.report(e.message);
  const flush = () => {
    clearTimeout(timer.current);
    serial.current = serial.current
      .catch(() => {})
      .then(async () => {
        for (const t of tabs.current.values()) {
          if (!t.dirty) continue;
          if (t.conflict !== undefined)
            throw Error("请先处理文件冲突 · " + t.file);
          const doc = t.doc.doc,
            text = doc.toString();
          try {
            t.base = await latest.current.call("write", {
              file: t.file,
              before: t.base,
              text,
            });
            t.dirty = t.doc.doc !== doc;
            redraw();
          } catch (e) {
            const disk = await latest.current
              .call("read", { file: t.file })
              .catch(() => null);
            if (disk !== t.base) t.conflict = disk;
            latest.current.saveState("保存失败");
            redraw();
            throw e;
          }
        }
        latest.current.saveState(
          [...tabs.current.values()].some((t) => t.dirty) ? "待保存" : "已保存",
        );
      });
    return serial.current;
  };
  useImperativeHandle(ref, () => ({
    flush,
    hasPendingEdits: () => [...tabs.current.values()].some((t) => t.dirty),
  }));
  const editorState = (source: string) =>
    EditorState.create({
      doc: source,
      extensions: [
        basicSetup,
        syntax,
        highlighting,
        EditorView.contentAttributes.of({
          "aria-label": "TeX 源码",
          spellcheck: "false",
        }),
        EditorView.lineWrapping,
        folds,
        indent,
        autocompletion({
          override: [(ctx) => complete(ctx, latest.current.p)],
        }),
        keymap.of([
          indentWithTab,
          {
            key: "Mod-s",
            run: () => {
              void flush().catch(notifyError);
              return true;
            },
          },
        ]),
        EditorView.updateListener.of((u) => {
          const t = active.current;
          if (!t) return;
          t.doc = u.state;
          if (!u.docChanged) return;
          t.dirty = true;
          latest.current.saveState("待保存");
          clearTimeout(timer.current);
          timer.current = window.setTimeout(
            () => flush().catch(notifyError),
            650,
          );
          redraw();
        }),
      ],
    });
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      view.current?.destroy();
    },
    [],
  );
  useEffect(() => {
    let disposed = false;
    async function load() {
      const { file, line, match, insert } = props.target;
      let t = tabs.current.get(file);
      if (!t) {
        const base = await props.call("read", { file });
        if (disposed) return;
        t = { file, base, dirty: false, doc: editorState(base) };
        tabs.current.set(file, t);
      }
      active.current = t;
      if (!view.current)
        view.current = new EditorView({ state: t.doc, parent: host.current! });
      else view.current.setState(t.doc);
      const v = view.current;
      if (line) {
        const row = v.state.doc.line(
          Math.max(1, Math.min(line, v.state.doc.lines)),
        );
        const at = match ? row.text.indexOf(match) : -1;
        const pos = row.from + Math.max(0, at);
        v.dispatch({
          selection: {
            anchor: pos,
            head: at >= 0 && match ? pos + match.length : pos,
          },
          effects: EditorView.scrollIntoView(pos, { y: "center" }),
        });
      }
      setCitation(insert || "");
      v.focus();
      redraw();
    }
    void load().catch(notifyError);
    return () => {
      disposed = true;
    };
  }, [props.target]);
  useEffect(() => {
    let dead = false;
    void serial.current
      .catch(() => {})
      .then(async () => {
        for (const t of tabs.current.values()) {
          const disk = await props
            .call("read", { file: t.file })
            .catch(() => null);
          if (dead || disk === t.base) continue;
          if (t.dirty) t.conflict = disk;
          else if (disk === null) {
            tabs.current.delete(t.file);
            if (t === active.current) {
              active.current = null;
              props.close();
            }
          } else {
            t.base = disk;
            t.doc = editorState(disk);
            if (t === active.current) view.current?.setState(t.doc);
          }
          redraw();
        }
      });
    return () => {
      dead = true;
    };
  }, [props.p.rev]);
  const current = active.current;
  useEffect(() => {
    host.current
      ?.closest(".source")
      ?.querySelector(".chosen")
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current?.file]);
  function cursor() {
    const st = view.current!.state,
      sel = st.selection.main,
      ln = st.doc.lineAt(sel.from);
    const quote = st.sliceDoc(sel.from, sel.to);
    const token =
      quote ||
      (ln.text.slice(0, sel.from - ln.from).match(/[\\\w.:/-]+$/)?.[0] || "") +
        (ln.text.slice(sel.from - ln.from).match(/^[\w.:/-]+/)?.[0] || "");
    return {
      file: current!.file,
      line: ln.number,
      quote: quote || ln.text,
      token,
    };
  }
  function definition() {
    const { token } = cursor(),
      idx = props.p.index;
    const found =
      idx.labels.find((l) => l.quote === token) ||
      idx.refs.find((r) => r.key === token) ||
      idx.macros.find((r) => r.quote === token);
    const file = props.p.files.find((f) => f === token || f === token + ".tex");
    if (found || file) props.locate(found || { file: file! });
    else props.report("未找到定义，请选中标签、命令或引用键");
  }
  function resolve(keep: boolean) {
    if (!current || current.conflict === undefined) return;
    current.base = current.conflict;
    delete current.conflict;
    if (keep) void flush().catch(notifyError);
    else {
      current.dirty = false;
      if (current.base === null) {
        tabs.current.delete(current.file);
        props.close();
        return;
      }
      current.doc = editorState(current.base);
      view.current?.setState(current.doc);
      props.saveState("已保存");
    }
    redraw();
  }
  return (
    <section className="source">
      <header>
        <div className="tabs">
          {[...tabs.current.values()].map((t) => (
            <div key={t.file} className={current === t ? "chosen" : ""}>
              <button
                title={t.file}
                aria-current={t === current ? "true" : undefined}
                onClick={() => props.locate({ file: t.file })}
              >
                {t.dirty ? "● " : ""}
                <span>{t.file.split("/").pop()}</span>
              </button>
              <button
                title="关闭文件"
                onClick={() =>
                  flush()
                    .then(() => {
                      tabs.current.delete(t.file);
                      if (current === t) {
                        const other = [...tabs.current.values()].pop();
                        other
                          ? props.locate({ file: other.file })
                          : props.close();
                      }
                      redraw();
                    })
                    .catch(notifyError)
                }
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
        <button
          title="固定并排"
          aria-pressed={props.pin}
          onClick={props.toggle}
        >
          {props.pin ? <PinOff /> : <Pin />}
        </button>
        <button title="收起源码" onClick={props.close}>
          <X />
        </button>
      </header>
      <div className="source-tools">
        <select
          aria-label="插入"
          value=""
          onChange={(e) => {
            const v = view.current;
            if (v) {
              v.dispatch(v.state.replaceSelection(snippets[e.target.value]));
              v.focus();
            }
          }}
        >
          <option value="" disabled>
            插入
          </option>
          {Object.keys(snippets).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
        <button title="跳转到定义" onClick={definition}>
          <CornerDownLeft />
          定义
        </button>
        <button title="查找引用" onClick={() => props.find(cursor().token)}>
          <Search />
          引用
        </button>
        <button title="定位 PDF" onClick={() => props.forward(cursor())}>
          <LocateFixed />
        </button>
        <button title="批注源码选区" onClick={() => props.note(cursor())}>
          <MessageSquarePlus />
        </button>
      </div>
      {citation && (
        <div className="citation-insert">
          <code>{citation}</code>
          <button
            className="primary"
            onClick={() => {
              const v = view.current;
              if (!v) return;
              v.dispatch(v.state.replaceSelection(citation));
              setCitation("");
              v.focus();
            }}
          >
            插入到光标处
          </button>
          <button title="取消插入" onClick={() => setCitation("")}>
            <X />
          </button>
        </div>
      )}
      {current?.conflict !== undefined && (
        <div className="conflict">
          <strong>
            {current.conflict === null ? "磁盘文件已移除" : "磁盘文件已改变"}
          </strong>
          <p>删除线标出磁盘内容，下划线标出当前编辑。</p>
          <pre>
            {diffLines(current.conflict ?? "", current.doc.doc.toString()).map(
              (n, i) =>
                n.added ? (
                  <ins key={i}>{n.value}</ins>
                ) : n.removed ? (
                  <del key={i}>{n.value}</del>
                ) : (
                  n.value
                ),
            )}
          </pre>
          <button onClick={() => resolve(false)}>
            {current.conflict === null ? "放弃编辑并关闭" : "加载磁盘版本"}
          </button>
          <button onClick={() => resolve(true)}>保存当前编辑</button>
        </div>
      )}
      <div className="cm-host" ref={host} />
    </section>
  );
});
