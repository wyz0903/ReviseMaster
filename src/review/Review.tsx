import {
  memo,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  FileCode2,
  GitCompare,
  Link2,
  LocateFixed,
  MessageSquarePlus,
  ChevronsLeftRight,
  ChevronsRightLeft,
  Plus,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { diffWordsWithSpace } from "diff";
import type { State as WorkspaceState } from "../../contracts/workspace.ts";
import type {
  Anchor,
  Note,
  Variant,
  Job,
  JobProgress,
} from "../../core/revision/changes.ts";
import {
  matchesLocation,
  locationChoices,
} from "../../core/revision/changes.ts";
import { isPdfText, reviewQuote } from "./quote";
import "./review.css";

type Props = {
  call: (action: string, data?: any) => Promise<any>;
  connection: WorkspaceState["agent"];
  allowed: boolean;
  openAgent: () => void;
  anchor?: Anchor | null;
  onLocate: (anchor: Anchor) => void;
};
type ActiveJob = Pick<
  Job,
  "id" | "status" | "kind" | "error" | "queuedAt" | "claimedAt"
> & {
  count: number;
  progress?: JobProgress;
};
type State = {
  notes: Note[];
  decisions: number;
  jobs: ActiveJob[];
  connection: { revision: number };
};
const labels = {
  draft: "待发送",
  queued: "已排队",
  processing: "处理中",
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
  connection: { revision: -1 },
};
function Timer({ start }: { start: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.floor((now - start) / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    <time title="本批发送至今">
      {pad(Math.floor(s / 60))}:{pad(s % 60)}
    </time>
  );
}

function Activity({
  job,
  connection,
  allowed,
  openAgent,
  retry,
  busy,
  blocked,
}: {
  job: ActiveJob;
  connection: Props["connection"];
  allowed: boolean;
  openAgent: () => void;
  retry: () => void;
  busy: boolean;
  blocked: boolean;
}) {
  const feedback = job.kind === "decisions";
  const failed = job.status === "failed";
  const queued = job.status === "queued";
  const access = !connection.client ? "连接原聊天" : !allowed ? "授权读取" : "";
  const info = job.progress;
  const title = failed
    ? "处理失败"
    : queued
      ? blocked
        ? "等待前一批完成"
        : "等待原聊天领取"
      : info?.stage === "checking"
        ? "正在核对修改"
        : info?.stage === "drafting"
          ? "正在起草方案"
          : info?.read
            ? "已读 " + info.read + " 个文件"
            : info?.files !== undefined
              ? "已查看项目目录"
              : "原聊天已领取";
  const hint = failed
    ? job.error
    : access
      ? "任务已保留，可在原聊天恢复。"
      : queued
        ? !blocked && !connection.waiting
          ? "请回到原聊天，让它继续等待批注。"
          : ""
        : info?.latest
          ? (info.stage ? "已读 " + info.read + " 个文件 · " : "最近读取 · ") +
            info.latest
          : info?.files !== undefined
            ? "可读文件 " + info.files + " 个"
            : "等待原聊天返回结果。";
  return (
    <div className={"rr-activity" + (failed ? " rr-failed" : "")}>
      <div className="rr-row">
        <strong role="status">
          {feedback && "反馈 · "}
          {title}
        </strong>
        {!failed && job.queuedAt && <Timer start={job.queuedAt} />}
      </div>
      {hint && <p>{hint}</p>}
      <div className="rr-row">
        {!feedback && <span>本批 {job.count} 条批注</span>}
        {access && !failed && <button onClick={openAgent}>{access}</button>}
        {!queued && (
          <button disabled={busy} onClick={retry}>
            <RotateCcw size={13} />
            {feedback ? "重试反馈" : "重试整批"}
          </button>
        )}
      </div>
    </div>
  );
}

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
  const deferred = useDeferredValue(after);
  const changes = useMemo(
    () => diffWordsWithSpace(before, deferred, { timeout: 80 }),
    [before, deferred],
  );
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
  connection,
  allowed,
  openAgent,
  anchor,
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
  const [wide, setWide] = useState(false);
  const { notes, jobs } = state;
  const [filter, setFilter] = useState<"all" | "ready" | "draft" | "batch">("all");
  const [progress, setProgress] = useState<JobProgress>();
  useEffect(
    () =>
      window.reviseMaster.subscribe((event) => {
        if (event.reviewProgress) setProgress(event.reviewProgress);
      }),
    [],
  );
  useEffect(() => {
    if (!connection.client) setProgress(undefined);
  }, [connection.client]);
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
  const composing = compose || !current;
  const submit = composing && !!text.trim();
  const count = drafts + (submit && !editing ? 1 : 0);
  const batch = current?.job ? notes.filter(note => note.job === current.job) : [];
  const accepted = batch.filter(note => note.status === "accepted").length;
  const rejected = batch.filter(note => note.status === "rejected").length;
  function files(note: Note) {
    const versions = note.choice ? [note.choice] : note.variants || [];
    return [...new Set(versions.flatMap(v => v.edits.map(e => e.renameTo ? e.path + " → " + e.renameTo : e.path)))].join("、");
  }
  const summary = "已采纳 " + accepted + " · 已拒绝 " + rejected + " · 共 " + batch.length + " 条";
  const [receipt, setReceipt] = useState("");
  async function copyReview() {
    const lines = batch.map((note,i) => [
      (i+1) + ". " + labels[note.status] + " · " + (note.anchors.map(label).join("、") || "全文与项目"),
      note.text,
      note.choice && "选择：" + note.choice.title,
      files(note) && (note.choice ? "文件：" : "候选文件：") + files(note)
    ].filter(Boolean).join("\n"));
    try {
      await navigator.clipboard.writeText(["审阅记录 · " + summary, ...lines].join("\n\n"));
      setReceipt("已复制");
    } catch {setError("无法写入剪贴板，请重试。");}
  }
  useEffect(() => setReceipt(""), [all, notes]);
  const nextReady =
    ready && incoming.length > 1
      ? incoming[(incoming.indexOf(current) + 1) % incoming.length]
      : !ready
        ? incoming[0]
        : undefined;
  const heading = current?.status || "draft";
  const load = async () => {
    const id = ++serial.current;
    const update: State = await call("review:list");
    if (id === serial.current) setState(update);
  };
  useEffect(() => {
    if (connection.revision <= state.connection.revision) return;
    load().catch((e) => setError(e.message));
    return () => {
      ++serial.current;
    };
  }, [connection.revision]);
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
  }, [current?.id, compose, all, filter]);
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
    if ((refine || draft) && !editing && text.trim()) {
      setError("还有一条未添加的要求，请先保存这条批注。");
      input.current?.focus();
      return;
    }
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
      if (
        name === "retry" &&
        jobs.some((j) => j.id === data.id && j.status === "processing")
      ) {
        const confirmed = await call("confirm", {
          title: "重新发送这批任务？",
          detail: "本批原有回复将失效。请先确认原聊天已停止处理。",
          label: "重新发送",
        });
        if (!confirmed) return;
      }
      const r = await call("review:" + name, data);
      after?.(r);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAction("");
    }
  }
  function add(send = false) {
    if (!text.trim()) return;
    const selection =
      scope === "project" ? [] : anchors.map((a) => ({ ...a, scope }));
    const draft = {
      id: editing,
      text: text.trim(),
      anchors: selection,
      followUp,
    };
    act(
      send ? "send" : editing ? "update" : "add",
      send ? { draft } : draft,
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
  const pendingJob = jobs.find((j) => j.kind === "decisions") ||
    jobs.find(j => j.status === "processing" && (compose || all || j.id !== current?.job));
  const activeJob = jobs.find((j) => j.id === current?.job);
  const activity = (job: ActiveJob) => (
    <Activity
      key={job.id}
      job={progress?.id === job.id ? { ...job, progress } : job}
      connection={connection}
      allowed={allowed}
      openAgent={openAgent}
      busy={busy}
      blocked={jobs.some((j) => j.id !== job.id && j.status === "processing")}
      retry={() => act("retry", { id: job.id })}
    />
  );
  return (
    <aside
      className={wide ? "rm-review rr-wide" : "rm-review"}
      aria-label="修订"
      aria-busy={busy}
    >
      <header>
        <h2>修订</h2>
        <button
          title={wide ? "还原宽度" : "加宽修订栏"}
          aria-pressed={wide}
          onClick={() => setWide(!wide)}
        >
          {wide ? (
            <ChevronsRightLeft size={16} />
          ) : (
            <ChevronsLeftRight size={16} />
          )}
        </button>
        <button
          type="button"
          disabled={busy || !!editing || !notes.length}
          aria-pressed={all}
          onClick={() => {
            setCompose(false);
            setFilter("all");
            setAll(!all);
          }}
        >
          全部 <span>{notes.length}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          title={
            editing ? "继续编辑" : text.trim() ? "继续填写批注" : "新建批注"
          }
          aria-label={
            editing ? "继续编辑" : text.trim() ? "继续填写批注" : "新建批注"
          }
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
          {nextReady && (
            <button
              type="button"
              className="rr-incoming"
              onClick={() => show(nextReady)}
            >
              {ready ? "下一条待审" : "待审阅"} {incoming.length}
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
        {composing ? (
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
              disabled={busy}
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
                  if (!e.repeat) add(e.shiftKey);
                }
              }}
            />
            <div className="rr-row">
              <small className="rr-muted">先存为草稿</small>
              <button
                title="保存草稿 (Ctrl + Enter)"
                disabled={!text.trim() || busy}
                onClick={() => add()}
              >
                <Plus size={14} />
                {editing ? "保存批注" : "添加批注"}
              </button>
            </div>
            {!current && !anchors.length && (
              <p className="rr-muted">
                在 PDF 中划词或框选图表可指定位置。发送后，逐条对照原文并决定是否采纳。
              </p>
            )}
            {(!connection.client || !allowed) && <button className="rr-link" onClick={openAgent}>
              {connection.client ? "授权 Agent 读取当前项目" : "连接 Agent 领取批注"}
            </button>}
          </div>
        ) : all ? (
          <div className="rr-index">
            <div
              className="rr-tools rr-scope"
              role="group"
              aria-label="筛选批注"
            >
              {!!batch.length && <button aria-pressed={filter === "batch"} onClick={() => setFilter("batch")}>本批 {batch.length}</button>}
              {(["all", "ready", "draft"] as const).map((key) => (
                <button
                  key={key}
                  aria-pressed={filter === key}
                  onClick={() => setFilter(key)}
                >
                  {key === "all"
                    ? "全部 " + notes.length
                    : key === "ready"
                      ? "待审 " + incoming.length
                      : "草稿 " + drafts}
                </button>
              ))}
            </div>
            {filter === "batch" && <div className="rr-row rr-summary">
              <small>{summary}</small>
              <button onClick={copyReview}>{receipt || "复制审阅记录"}</button>
            </div>}
            {filter !== "batch" && filter !== "all" &&
              !notes.some((note) => note.status === filter) && (
                <p className="rr-muted">暂无{labels[filter]}批注</p>
              )}
            {notes.map(
              (note, i) =>
                (filter === "all" || note.status === filter || (filter === "batch" && batch.includes(note))) && (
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
                    <small className="rr-reference">{note.anchors.map(label).join("、") || "全文与项目"}
                      {files(note) && " · " + files(note)}</small>
                  </button>
                ),
            )}
          </div>
        ) : (
          <>
            <div className="rr-request">
              <div className="rr-row">
                <small>本次批注</small>
                {!!batch.length && <button className="rr-batch" title="查看本批审阅记录" onClick={() => {setFilter("batch"); setAll(true);}}>
                  本批已审 {accepted + rejected}/{batch.length} ›
                </button>}
              </div>
              <h3>{current.text}</h3>
            </div>
            {activeJob && activity(activeJob)}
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
      {pendingJob && <div className="rr-feedback">{activity(pendingJob)}</div>}
      <footer>
        <button
          disabled={busy || (!submit && (!drafts || !!editing))}
          className={count && (!ready || composing) ? "primary rr-primary" : ""}
          title={
            submit
              ? "提交当前要求和全部草稿 (Ctrl + Shift + Enter)"
              : "一起发送已添加的草稿"
          }
          onClick={() => {
            if (submit) return add(true);
            const first = notes.find((note) => note.status === "draft");
            if (first) act("send", {}, () => show(first));
          }}
        >
          <Send size={14} />
          {submit ? (editing ? "保存并发送" : "添加并发送") : "发送批注"}
          {count ? " " + count : ""}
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
