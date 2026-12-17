import { memo, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  GitCompare,
  Link2,
  LocateFixed,
  MessageSquarePlus,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { diffWordsWithSpace } from "diff";
import type { Anchor, Note, Variant } from "../../core/revision/changes.ts";
import {
  matchesLocation,
  locationChoices,
} from "../../core/revision/changes.ts";
import { isPdfText, reviewQuote } from "./quote";
import "./review.css";

type Props = {
  call: (action: string, data?: any) => Promise<any>;
  project: any;
  anchor?: Anchor | null;
  refresh: () => void;
  onLocate: (anchor: Anchor) => void;
};
type State = {
  notes: Note[];
  decisions: number;
  jobs: { id: string; status: string; kind: string; error?: string }[];
  connection: { client?: string; waiting: boolean };
};
const labels = {
  draft: "待发送",
  queued: "已排队",
  processing: "生成中",
  ready: "待审阅",
  accepted: "已采纳",
  rejected: "已拒绝",
  failed: "失败",
  undone: "已撤销",
};
const empty: State = {
  notes: [],
  decisions: 0,
  jobs: [],
  connection: { waiting: false },
};
function label(anchor: Anchor) {
  return (
    [
      anchor.page ? "第 " + anchor.page + " 页" : "",
      anchor.file ? anchor.file + (anchor.line ? " · " + anchor.line : "") : "",
    ]
      .filter(Boolean)
      .join(" / ") || "选区"
  );
}
function prose(text: string) {
  return text
    .replace(
      /\\(?:textbf|emph|textit|textrm|textnormal|underline)\{([^{}]*)\}/g,
      "$1",
    )
    .replace(/\\(?:cite\w*|ref|eqref)\{([^{}]+)\}/g, "[$1]")
    .replace(/\\([%&#_])/g, "$1")
    .replace(/~/g, " ");
}
const changed = (a: Anchor) => a.ambiguous || (a.candidates?.length || 0) > 1;
const Excerpt = memo(function Excerpt({ anchor }: { anchor: Anchor }) {
  return (
    <p className={isPdfText(anchor) ? "rr-pdf-quote" : undefined}>
      {reviewQuote(anchor) || "框选区域"}
    </p>
  );
});
const Comparison = memo(function Comparison({
  before,
  after,
}: {
  before: string;
  after: string;
}) {
  const changes = diffWordsWithSpace(before, after, { timeout: 80 });
  return (
    <div className="rr-diff">
      <small>{changes ? "修改对照" : "原文"}</small>
      {changes?.map((d, k) =>
        d.added ? (
          <ins key={k}>{d.value}</ins>
        ) : d.removed ? (
          <del key={k}>{d.value}</del>
        ) : (
          <span key={k}>{d.value}</span>
        ),
      ) ?? before}
    </div>
  );
});
function Preview({
  variant,
  values,
  setValues,
}: {
  variant: Variant;
  values: string[];
  setValues: (values: string[]) => void;
}) {
  const [diff, setDiff] = useState(false);
  const [source, setSource] = useState(false);
  return (
    <>
      <div className="rr-tools" role="group" aria-label="方案视图">
        <button
          type="button"
          aria-pressed={diff}
          onClick={() => setDiff(!diff)}
        >
          <GitCompare size={14} />
          对照原文
        </button>
        <button
          type="button"
          aria-pressed={source}
          onClick={() => setSource(!source)}
        >
          <FileCode2 size={14} />
          编辑源码
        </button>
      </div>
      {variant.edits.map((edit, i) => {
        const text = values[i] ?? edit.after;
        const readonly = !source && /[\\{}$]/.test(edit.after);
        return (
          <div className="rr-edit" key={i}>
            <div className="rr-path">
              <span>
                {edit.before === null ? "新建 · " : i ? "关联 · " : ""}
                {edit.path}
                {edit.line ? " · " + edit.line : ""}
                {edit.renameTo ? " → " + edit.renameTo : ""}
              </span>
              {text !== edit.after && <small>已编辑</small>}
            </div>
            {diff && <Comparison before={edit.before ?? ""} after={text} />}
            {readonly ? (
              <div className="rr-prose">{prose(text) || "删除此处原文"}</div>
            ) : (
              <textarea
                className={source ? "rr-code" : "rr-prose"}
                aria-label={"编辑方案 " + (i + 1)}
                placeholder={edit.before ? "删除此处原文" : "新建空文件"}
                spellCheck={false}
                value={text}
                rows={Math.max(
                  2,
                  Math.min(
                    10,
                    text.split("\n").length + Math.round(text.length / 30),
                  ),
                )}
                onChange={(e) =>
                  setValues(
                    variant.edits.map((_, j) =>
                      i === j ? e.target.value : values[j],
                    ),
                  )
                }
              />
            )}
          </div>
        );
      })}
    </>
  );
}
export default function Review({
  call,
  project,
  anchor,
  refresh,
  onLocate,
}: Props) {
  const [state, setState] = useState<State>(empty);
  const [selected, select] = useState("");
  const [index, choose] = useState(0);
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const [locations, setLocations] = useState<Record<number, number>>({});
  const [action, setAction] = useState("");
  const busy = !!action;
  const [error, setError] = useState("");
  const [compose, setCompose] = useState(false);
  const [text, setText] = useState("");
  const [editing, setEditing] = useState("");
  const [followUp, setFollowUp] = useState<Variant>();
  const [anchors, setAnchors] = useState<Anchor[]>([]);
  const [scope, setScope] = useState<"project" | "section" | "selection">(
    "project",
  );
  const [linking, setLinking] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const serial = useRef(0);
  const prev = useRef<Anchor | null>(null);
  const [all, setAll] = useState(false);
  const { notes, connection, jobs } = state;
  const current =
    notes.find((n) => n.id === selected) ||
    notes.find((n) => n.status === "ready") ||
    notes.at(-1);
  const n = current ? notes.indexOf(current) : -1;
  const variants = current?.variants || [];
  const active = index < variants.length ? index : 0;
  const v = variants[active];
  const cache = current?.id + "/" + active;
  const values = v ? edits[cache] || v.edits.map((e) => e.after) : [];
  const drafts = notes.filter((n) => n.status === "draft").length;
  const incoming = notes.filter((n) => n.status === "ready");
  const ready = current?.status === "ready";
  const heading = current?.status || "draft";
  const load = async () => {
    const id = ++serial.current;
    const update: State = await call("review:list");
    if (id === serial.current) setState(update);
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
    return () => {
      ++serial.current;
    };
  }, [project]);
  useEffect(() => {
    if (!anchor || prev.current === anchor) return;
    prev.current = anchor;
    setError("");
    setScope("selection");
    setCompose(true);
    setAll(false);
    setAnchors((list) => (linking ? [...list, anchor] : [anchor]));
    setLinking(false);
  }, [anchor]);
  useEffect(() => {
    choose(0);
    setLocations({});
    setError("");
  }, [current?.id]);
  useEffect(() => {
    scroll.current?.scrollTo(0, 0);
  }, [current?.id, compose, all]);
  function show(note: Note) {
    select(note.id);
    setAll(false);
    setCompose(false);
    setLinking(false);
  }
  function editNote(refine = false, draft = false) {
    setCompose(true);
    setAll(false);
    setLinking(false);
    if ((refine || draft) && current) {
      setEditing(draft ? current.id : "");
      setFollowUp(
        draft
          ? current.followUp
          : current.choice ||
              (v
                ? {
                    ...v,
                    edits: v.edits.map((e, i) => ({ ...e, after: values[i] })),
                  }
                : undefined),
      );
      setText(current.text + (refine ? "\n补充要求：" : ""));
      setAnchors(current.anchors);
      setScope(current.anchors.length ? "selection" : "project");
    }
    setTimeout(() => input.current?.focus(), 0);
  }
  async function act(name: string, data: any = {}, after?: (r: any) => void) {
    if (busy) return;
    setAction(name);
    setError("");
    try {
      const r = await call("review:" + name, data);
      after?.(r);
      await load();
      refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction("");
    }
  }
  function add() {
    const selection =
      scope === "project" ? [] : anchors.map((a) => ({ ...a, scope }));
    act(
      editing ? "update" : "add",
      { id: editing, text: text.trim(), anchors: selection, followUp },
      (id) => {
        setAnchors([]);
        setText("");
        setCompose(false);
        select(id);
        setScope("project");
        setLinking(false);
        setEditing("");
        setFollowUp(undefined);
      },
    );
  }
  const payload = {
    id: current?.id,
    index: active,
    after: values,
    location: locations,
  };
  const unresolved = !!current?.anchors.some(
    (a, i) => changed(a) && locations[i] === undefined,
  );
  const pendingJob = jobs.find(
    (j) => j.kind === "decisions" && j.status !== "queued",
  );
  return (
    <aside className="rm-review" aria-label="修订" aria-busy={busy}>
      <header>
        <h2>修订</h2>
        <button
          type="button"
          disabled={!notes.length}
          aria-pressed={all}
          onClick={() => {
            setCompose(false);
            setAll(!all);
          }}
        >
          全部 <span>{notes.length}</span>
        </button>
        <button
          type="button"
          title="新建批注"
          aria-label="新建批注"
          onClick={() => editNote()}
        >
          <MessageSquarePlus size={17} />
        </button>
      </header>
      {!!current && !compose && !all && (
        <div className="rr-nav">
          <span role="status" className={"rr-status rr-" + heading}>
            {labels[heading]}
          </span>
          {incoming.length > 0 && !ready && (
            <button
              type="button"
              className="rr-incoming"
              onClick={() => show(incoming[0])}
            >
              待审阅 {incoming.length}
            </button>
          )}
          <span className="rr-space" />
          <button
            type="button"
            title="上一条"
            disabled={n < 1}
            onClick={() => show(notes[n - 1])}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {n + 1} / {notes.length}
          </span>
          <button
            type="button"
            title="下一条"
            disabled={n === notes.length - 1}
            onClick={() => show(notes[n + 1])}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}
      <div className="rr-scroll" ref={scroll}>
        {compose || !current ? (
          <div className="rr-compose">
            <div className="rr-row rr-compose-title">
              <strong>{editing ? "编辑批注" : "修订要求"}</strong>
              <span className="rr-space" />
              {!anchors.length && <small>全文与项目</small>}
              {current && (
                <button
                  onClick={() => {
                    setCompose(false);
                    setLinking(false);
                    if (editing) {
                      setEditing("");
                      setText("");
                      setAnchors([]);
                      setScope("project");
                      setFollowUp(undefined);
                    }
                  }}
                  title={editing ? "取消编辑" : "暂时收起"}
                >
                  <X size={16} />
                </button>
              )}
            </div>
            {followUp && <small>继续修改 · {followUp.title}</small>}
            {anchors.length > 0 && (
              <div
                className="rr-tools rr-scope"
                role="group"
                aria-label="批注范围"
              >
                <button
                  aria-pressed={scope === "selection"}
                  onClick={() => setScope("selection")}
                >
                  选区
                </button>
                <button
                  aria-pressed={scope === "section"}
                  onClick={() => setScope("section")}
                >
                  所在章节
                </button>
                <button
                  aria-pressed={scope === "project"}
                  onClick={() => setScope("project")}
                >
                  全文与项目
                </button>
              </div>
            )}
            {scope !== "project" &&
              anchors.map((a, i) => (
                <div className="rr-quote" key={i}>
                  <div className="rr-row">
                    <button onClick={() => onLocate(a)} title="定位到原文">
                      <LocateFixed size={14} />
                      <span>{label(a)}</span>
                    </button>
                    <button
                      title="移除此处"
                      onClick={() => {
                        setAnchors(anchors.filter((_, k) => k !== i));
                        if (anchors.length === 1) {
                          setScope("project");
                          setLinking(false);
                        }
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <Excerpt anchor={a} />
                </div>
              ))}
            {anchors.length > 0 && scope !== "project" && (
              <button
                className="rr-link"
                aria-pressed={linking}
                onClick={() => setLinking(!linking)}
              >
                <Link2 size={14} />
                {linking ? "请在论文中继续选择" : "关联另一处"}
              </button>
            )}
            <textarea
              aria-label="修订要求"
              ref={input}
              placeholder={
                scope === "project"
                  ? "例如，统一全文中方法名称的写法"
                  : "说明此处希望如何修改"
              }
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (
                  (e.ctrlKey || e.metaKey) &&
                  e.key === "Enter" &&
                  text.trim() &&
                  !e.nativeEvent.isComposing
                ) {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <div className="rr-row">
              <kbd>Ctrl + Enter</kbd>
              <button
                className="primary rr-primary"
                disabled={!text.trim() || busy}
                onClick={add}
              >
                <Plus size={14} />
                {editing ? "保存批注" : "添加批注"}
              </button>
            </div>
            {!current && !anchors.length && (
              <p className="rr-muted">
                在 PDF 中划词或框选图表，即可批注指定位置。多条批注可一起发送。
              </p>
            )}
          </div>
        ) : all ? (
          <div className="rr-index">
            {notes.map((note, i) => (
              <button
                key={note.id}
                aria-pressed={current.id === note.id}
                onClick={() => show(note)}
              >
                <small>
                  {i + 1}
                  <span className={"rr-status rr-" + note.status}>
                    {labels[note.status]}
                  </span>
                </small>
                <span>{note.text}</span>
              </button>
            ))}
          </div>
        ) : (
          <>
            <h3>{current.text}</h3>
            {!current.anchors.length && (
              <div className="rr-path">全文与项目</div>
            )}
            {current.anchors.map((a, i) => (
              <div className="rr-quote" key={i}>
                <button
                  type="button"
                  onClick={() => onLocate(a)}
                  title="定位到原文"
                >
                  <LocateFixed size={14} />
                  <span>{label(a)}</span>
                </button>
                <Excerpt anchor={a} />
                {ready && changed(a) && (
                  <fieldset>
                    <legend>请确认源码位置</legend>
                    {locationChoices(a, v).map((option, j) => {
                      const match = v.edits.some((e) =>
                        matchesLocation(e, option),
                      );
                      return (
                        <label key={j}>
                          <input
                            type="radio"
                            disabled={!match}
                            name={"location-" + i}
                            checked={locations[i] === j}
                            onChange={() => {
                              setLocations({ ...locations, [i]: j });
                              onLocate(option);
                            }}
                          />
                          <span>
                            {label(option)} {!match && "（此方案未改动）"}
                            <small>{option.quote?.slice(0, 100)}</small>
                          </span>
                        </label>
                      );
                    })}
                  </fieldset>
                )}
              </div>
            ))}
            {heading === "draft" && (
              <>
                <button onClick={() => editNote(false, true)}>编辑批注</button>
                <button
                  onClick={() => act("remove", { id: current.id })}
                  disabled={busy}
                  className="danger"
                >
                  <Trash2 size={14} />
                  删除批注
                </button>
              </>
            )}
            {heading === "queued" && (
              <p className="rr-muted">
                {connection.client
                  ? "等待原聊天领取任务。"
                  : "请连接原聊天，已排队的批注会保留。"}
              </p>
            )}
            {(heading === "processing" || heading === "failed") && (
              <>
                <p className="rr-muted">
                  {current.error ||
                    "原聊天正在处理本批要求。仅在任务中断后重试。"}
                </p>
                <button
                  disabled={busy}
                  onClick={() => act("retry", { id: current.job })}
                >
                  <RotateCcw size={14} />
                  重试整批
                </button>
              </>
            )}
            {ready && v && (
              <>
                <div className="rr-row rr-option-title">
                  <strong>修改方案</strong>
                  <small>
                    {v.edits.length > 1
                      ? "含 " + (v.edits.length - 1) + " 处关联修改"
                      : "1 处修改"}
                  </small>
                </div>
                <div
                  className="rr-options"
                  role="group"
                  aria-label="修改方案"
                  onKeyDown={(e) => {
                    const step =
                      e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
                    if (!step) return;
                    const buttons = [
                      ...e.currentTarget.querySelectorAll("button"),
                    ];
                    const focused = buttons.indexOf(
                      e.target as HTMLButtonElement,
                    );
                    if (focused < 0) return;
                    e.preventDefault();
                    const next =
                      buttons[
                        (focused + step + buttons.length) % buttons.length
                      ];
                    next.focus();
                    next.click();
                  }}
                >
                  {variants.map((variant, i) => (
                    <button
                      key={i}
                      aria-pressed={active === i}
                      onClick={() => {
                        if (i === active) return;
                        choose(i);
                        setLocations({});
                        setError("");
                      }}
                    >
                      <b>{i + 1}</b>
                      <span>{variant.title}</span>
                      <Check size={14} aria-hidden="true" />
                    </button>
                  ))}
                </div>
                <p className="rr-reason">{v.reason}</p>
                <Preview
                  key={current.id}
                  variant={v}
                  values={values}
                  setValues={(a) => setEdits({ ...edits, [cache]: a })}
                />
                {values.some((value, i) => value !== v.edits[i].after) && (
                  <button
                    onClick={() => {
                      const next = { ...edits };
                      delete next[cache];
                      setEdits(next);
                    }}
                  >
                    还原此方案
                  </button>
                )}
              </>
            )}
            {current.choice && (
              <>
                <h3>{current.choice.title}</h3>
                {current.choice.edits.map((e, i) => (
                  <div key={i}>
                    <div className="rr-path">{e.path}</div>
                    <p className="rr-prose">{prose(e.after)}</p>
                  </div>
                ))}
              </>
            )}
            {heading === "accepted" && (
              <button
                disabled={busy}
                onClick={() => act("undo", { id: current.id })}
              >
                <RotateCcw size={14} />
                撤销采纳
              </button>
            )}
            {["accepted", "rejected", "undone"].includes(heading) && (
              <button onClick={() => editNote(true)}>继续修改</button>
            )}
          </>
        )}
      </div>
      {error && (
        <div className="rr-error" role="alert">
          {error}
          <button title="关闭错误提示" onClick={() => setError("")}>
            <X size={14} />
          </button>
        </div>
      )}
      {ready && !compose && !all && (
        <div className="rr-actions">
          <div className="rr-row">
            <button
              className="danger"
              disabled={busy}
              onClick={() => act("reject", { id: current.id })}
            >
              拒绝
            </button>
            <button disabled={busy} onClick={() => editNote(true)}>
              继续修改
            </button>
            <button disabled={busy} onClick={() => act("trial", payload)}>
              {action === "trial" ? "编译中" : "试编译"}
            </button>
          </div>
          <button
            className="primary rr-primary"
            disabled={busy || unresolved}
            title={unresolved ? "请先确认源码位置" : ""}
            onClick={() => act("apply", payload)}
          >
            <Check size={15} />
            {action === "apply"
              ? "正在采纳"
              : unresolved
                ? "待确认位置"
                : v?.edits.length > 1
                  ? "采纳全部 " + v.edits.length + " 处"
                  : "采纳"}
          </button>
        </div>
      )}
      {pendingJob && (
        <div className="rr-row rr-feedback">
          <small>{pendingJob.error || "反馈确认中"}</small>
          <button onClick={() => act("retry", { id: pendingJob.id })}>
            重试反馈
          </button>
        </div>
      )}
      <footer>
        <button
          disabled={busy || !drafts || !!editing}
          className={drafts && !ready ? "primary rr-primary" : ""}
          onClick={() =>
            act("send", {}, () => {
              setAll(false);
              if (!text.trim() && !anchors.length) setCompose(false);
            })
          }
        >
          <Send size={14} />
          发送批注{drafts ? " " + drafts : ""}
        </button>
        <button
          disabled={
            busy || !notes.length || jobs.some((j) => j.kind === "decisions")
          }
          onClick={() => act("feedback")}
        >
          集中反馈{state.decisions ? " " + state.decisions : ""}
        </button>
      </footer>
    </aside>
  );
}
