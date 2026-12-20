import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type { Change, Project } from "../project/index.ts";
import {
  allowed,
  changes,
  decode,
  reverse,
  textPath,
  matchesLocation,
  locationChoices,
} from "../revision/changes.ts";
import type {
  Note,
  Job,
  JobProgress,
  Queue,
  Variant,
} from "../revision/changes.ts";
import { checkForUpdate, type UpdateCheckResult } from "../update.ts";

type Options = {
  directory: string;
  project: () => Project | null | undefined;
  allow?: () => boolean;
  open: (path: string) => Promise<boolean>;
  trial: (changes: Change[]) => Promise<unknown>;
  info?: () => any;
  notify: () => void;
  progress?: (event: JobProgress) => void;
  appVersion?: string;
  checkUpdate?: () => Promise<UpdateCheckResult>;
};
type Binding = { sessionId: string; client: string; lastSeen: number };
const version = 2;
const initial = (): Queue => ({ notes: [], jobs: [], decisions: [] });
function write(file: string, data: unknown) {
  const tmp = file + "." + randomUUID() + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  fs.renameSync(tmp, file);
}
// Only the records change. Frozen anchors, variants and history stay immutable.
function copyQueue(queue: Queue): Queue {
  return {
    ...queue,
    notes: queue.notes.map((note) => ({ ...note })),
    jobs: queue.jobs.map((job) => ({ ...job })),
    decisions: queue.decisions.slice(),
  };
}
function noteBy(queue: Queue, id: string) {
  const note = queue.notes.find((x) => x.id === id);
  if (!note) throw Error("批注不存在。");
  return note;
}
function jobBy(queue: Queue, id: string | undefined) {
  const job = queue.jobs.find((x) => x.id === id);
  if (!job) throw Error("任务不存在。");
  return job;
}
function restore(dir: string) {
  const file = path.join(dir, "review.json");
  const state: Queue = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : initial();
  if (
    !Array.isArray(state.notes) ||
    !Array.isArray(state.jobs) ||
    !Array.isArray(state.decisions)
  )
    throw Error("修订数据格式错误。");
  return state;
}
function retained(q: Queue) {
  const pins = new Set<string>();
  if (q.baseline) pins.add(q.baseline);
  const ready = new Set(
    q.notes.filter((n) => n.status === "ready").map((n) => n.job),
  );
  for (const job of q.jobs) {
    if (job.status !== "completed" || ready.has(job.id)) {
      pins.add(job.snapshot);
      if (job.previous) pins.add(job.previous);
    }
  }
  return pins;
}
export async function createAgent(opts: Options) {
  const secret = randomBytes(32).toString("hex");
  const descriptor = path.join(opts.directory, "bridge.json");
  let binding: Binding | null = null;
  let waiter: {
    res: http.ServerResponse;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  let queue: Queue = initial(),
    lastDir = "";
  const visible = new Set<string>();
  let revision = 0;
  let progress: JobProgress | undefined;
  const reads = new Set<string>();
  function track(job: Job, detail: Partial<JobProgress>, file?: string) {
    if (progress?.id !== job.id) {
      progress = { id: job.id, read: 0 };
      reads.clear();
    }
    if (file) {
      if (progress.latest === file) return;
      reads.add(file);
      detail = { latest: file, read: reads.size };
    }
    progress = { ...progress, ...detail };
    opts.progress?.(progress);
  }
  function active() {
    const p = opts.project();
    if ((p?.dataDir || "") !== lastDir) {
      queue = p ? restore(p.dataDir) : initial();
      lastDir = p?.dataDir || "";
      revision++;
    }
    return p;
  }
  function permit() {
    if (!opts.allow || opts.allow()) return active();
    return null;
  }
  const status = () => ({
    ...binding,
    version,
    waiting: !!waiter,
    revision,
    pending: queue.jobs.filter((j) =>
      ["queued", "processing"].includes(j.status),
    ).length,
  });
  function commit(p: Project, next: Queue) {
    const before = retained(queue),
      after = retained(next);
    for (const snapshot of after)
      if (!before.has(snapshot)) p.pin(snapshot, true);
    write(path.join(p.dataDir, "review.json"), next);
    queue = next;
    revision++;
    if (
      progress &&
      !next.jobs.some(
        (job) => job.id === progress?.id && job.status === "processing",
      )
    ) {
      progress = undefined;
      reads.clear();
    }
    for (const snapshot of before)
      if (!after.has(snapshot)) p.pin(snapshot, false);
    opts.notify();
  }
  function summary(permitProject: Project | null | undefined) {
    return permitProject
      ? { name: path.basename(permitProject.root), ...opts.info?.() }
      : null;
  }
  function finish(body: any) {
    if (!waiter) return;
    clearTimeout(waiter.timer);
    const res = waiter.res;
    waiter = null;
    res.end(JSON.stringify(body));
    opts.notify();
  }
  function disconnect() {
    binding = null;
    revision++;
    visible.clear();
    progress = undefined;
    reads.clear();
    finish({ disconnected: true });
    opts.notify();
  }
  function switchProject() {
    disconnect();
    lastDir = "";
    queue = initial();
    active();
  }
  function deliver() {
    if (!binding || !waiter) return;
    const p = permit();
    if (!p) return;
    if (queue.jobs.some((j) => j.status === "processing")) return;
    const index = queue.jobs.findIndex((j) => j.status === "queued");
    if (index < 0) return;
    const next = copyQueue(queue);
    const job = next.jobs[index];
    job.status = "processing";
    job.claimedAt = Date.now();
    job.owner = binding.sessionId;
    for (const note of next.notes)
      if (note.job === job.id) note.status = "processing";
    commit(p, next);
    visible.add(job.snapshot);
    if (job.previous) visible.add(job.previous);
    finish({ job: { ...job, owner: undefined } });
  }
  function inspectProject(p: Project, snapshot?: string) {
    if (snapshot && !visible.has(snapshot))
      throw Error("此会话未获授权读取指定版本。");
    const id = snapshot || p.snapshot("Agent 查看项目");
    visible.add(id);
    const files = p.paths(id).filter(allowed);
    const job = currentJob(id);
    if (job && progress?.files !== files.length)
      track(job, { files: files.length });
    return { snapshot: id, files, project: summary(p) };
  }
  function currentJob(snapshot: string) {
    return queue.jobs.find(
      (j) =>
        j.status === "processing" &&
        j.owner === binding?.sessionId &&
        (j.snapshot === snapshot || j.previous === snapshot),
    );
  }
  function decisions(p: Project, base: string | undefined, now: string) {
    if (base === now) return [];
    const old: Record<string, string> = base ? p.get(base).manifest : {};
    const current = p.get(now).manifest;
    // Immutable manifest entries already contain the full object digest.
    return [...new Set([...Object.keys(old), ...Object.keys(current)])].filter(
      (k) => allowed(k) && old[k] !== current[k],
    );
  }
  async function action(name: string, data: any = {}): Promise<any> {
    const p = active();
    if (name === "review:disconnect") {
      disconnect();
      return true;
    }
    if (name === "review:status") return status();
    if (name === "review:meta")
      return {
        review: queue.notes.map(({ text, status, choice }) => ({
          text,
          status,
          title: choice?.title,
        })),
      };
    if (name === "review:list")
      return {
        notes: queue.notes,
        decisions: queue.decisions.length,
        jobs: queue.jobs
          .filter((j) => j.status !== "completed")
          .map(({ id, status, kind, error, queuedAt, claimedAt, notes }) => ({
            id,
            status,
            kind,
            error,
            queuedAt,
            claimedAt,
            count: notes.length,
            progress: progress?.id === id ? progress : undefined,
          })),
        connection: status(),
      };
    if (!p) throw Error("请先打开项目。");
    const q = copyQueue(queue);
    const submit = name === "review:send" && data.draft;
    let added: string | undefined;
    if (submit || name === "review:add" || name === "review:update") {
      const input = submit || data;
      const update = name === "review:update" || (submit && input.id);
      if (!input.text?.trim() || !Array.isArray(input.anchors))
        throw Error("请输入修订要求。");
      const note: Note = update
        ? noteBy(q, input.id)
        : { id: randomUUID(), text: "", anchors: [], status: "draft" };
      if (note.status !== "draft") throw Error("此批注已发送。");
      const version = p.head() || p.snapshot("批注位置");
      note.text = input.text.trim();
      note.anchors = input.anchors.map((a: any) => ({
        ...a,
        kind: a.kind || "source",
        snapshot: a.snapshot || version,
      }));
      note.followUp = input.followUp;
      if (!update) q.notes.push(note);
      if (!submit) {
        commit(p, q);
        return note.id;
      }
      added = note.id;
    }
    if (name === "review:send" || name === "review:feedback") {
      const send = name === "review:send";
      const notes = send
        ? q.notes.filter((n) => n.status === "draft")
        : q.decisions;
      if (send && !notes.length) throw Error("没有待发送批注。");
      const snapshot = p.snapshot(send ? "发送批注" : "集中反馈");
      const job: Job = {
        id: randomUUID(),
        kind: send ? "revision" : "decisions",
        notes: structuredClone(notes),
        status: "queued",
        queuedAt: Date.now(),
        snapshot,
      };
      job.project = summary(p);
      if (!send) {
        job.previous = q.baseline;
        job.changed = decisions(p, q.baseline, snapshot);
        q.decisions = [];
        q.baseline = snapshot;
      } else {
        q.baseline ??= snapshot;
        for (const n of notes) {
          n.status = "queued";
          n.job = job.id;
        }
      }
      q.jobs.push(job);
      commit(p, q);
      deliver();
      return added || job.id;
    }
    if (name === "review:retry") {
      const job = jobBy(q, data.id);
      if (job.status !== "failed" && job.status !== "processing")
        throw Error("任务状态已变化。");
      // New IDs prevent delayed replies from overwriting a retried task.
      const old = job.id;
      job.id = randomUUID();
      job.owner = undefined;
      job.received = undefined;
      job.queuedAt = Date.now();
      job.claimedAt = undefined;
      job.status = "queued";
      job.error = undefined;
      for (const n of q.notes)
        if (n.job === old) {
          n.job = job.id;
          n.status = "queued";
          n.error = undefined;
        }
      commit(p, q);
      deliver();
      return true;
    }
    const n = noteBy(q, data.id);
    if (name === "review:remove" && n.status === "draft") {
      q.notes = q.notes.filter((note) => note.id !== n.id);
    } else if (name === "review:reject" && n.status === "ready") {
      n.status = "rejected";
      q.decisions.push(structuredClone(n));
    } else if (name === "review:undo" && n.status === "accepted") {
      p.apply(reverse(p, n), "撤销采纳 · " + n.text);
      n.status = "undone";
      q.decisions.push(structuredClone(n));
    } else if (
      (name === "review:apply" || name === "review:trial") &&
      n.status === "ready" &&
      n.variants
    ) {
      const selected = n.variants[data.index];
      if (
        !selected ||
        !Array.isArray(data.after) ||
        data.after.length !== selected.edits.length
      )
        throw Error("请选择完整方案。");
      const variant: Variant = {
        ...selected,
        edits: selected.edits.map((e, i) => ({ ...e, after: data.after[i] })),
      };
      const job = jobBy(q, n.job);
      const delta = changes(p, job.snapshot, variant, true);
      if (name === "review:trial") return opts.trial(delta);
      const locations = n.anchors.map((a, i) => {
        if (!a.ambiguous && (a.candidates?.length ?? 0) < 2) return -1;
        const loc = data.location?.[i];
        const target = locationChoices(a, variant)[loc];
        if (!Number.isInteger(loc) || !target)
          throw Error("请先确认有歧义的源码位置。");
        if (!variant.edits.some((e) => matchesLocation(e, target)))
          throw Error("选定位置与方案涉及的行不符。请继续提出要求。");
        return loc;
      });
      const pre = p.snapshot("采纳前 · " + n.text);
      const post = p.apply(delta, "采纳 · " + variant.title);
      n.status = "accepted";
      n.choice = variant;
      n.location = locations;
      n.undo = { pre, post, files: delta.map((e) => e.path) };
      q.decisions.push(structuredClone(n));
    } else throw Error("操作不可用或批注状态已变化。");
    commit(p, q);
    return true;
  }
  async function dispatch(route: string, data: any, res: http.ServerResponse) {
    if (data.version !== version) throw Error("请更新 ReviseMaster skill。");
    if (route === "/check-update") {
      if (opts.checkUpdate) return await opts.checkUpdate();
      return await checkForUpdate(opts.appVersion || "0.0.0");
    }
    if (route === "/connect") {
      if (
        !["claude-code", "claude-desktop", "codex-desktop", "antigravity", "other"].includes(
          data.client,
        ) ||
        typeof data.sessionId !== "string" ||
        !data.sessionId.trim() ||
        data.sessionId.length > 200
      )
        throw Error("请指定客户端类型和原聊天 ID。");
      if (
        binding &&
        (binding.sessionId !== data.sessionId || binding.client !== data.client)
      )
        throw Error("请先在工作台断开已绑定的原聊天。");
      binding = {
        sessionId: data.sessionId,
        client: data.client,
        lastSeen: Date.now(),
      };
      opts.notify();
      return {
        connected: true,
        version,
        ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
        project: summary(permit()),
      };
    }
    if (!binding || binding.sessionId !== data.sessionId)
      throw Error("请从绑定的原聊天连接工作台。");
    binding.lastSeen = Date.now();
    if (route === "/open") {
      if (typeof data.path !== "string" || !path.isAbsolute(data.path))
        throw Error("项目需使用绝对路径。");
      if (!(await opts.open(data.path))) throw Error("作者未批准打开此项目。");
      return { opened: true, reconnect: !binding };
    }
    const p = permit();
    if (route === "/status")
      return {
        connected: true,
        version,
        ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
        waiting: !!waiter,
        project: summary(p),
        processing: p
          ? queue.jobs
              .filter(
                (j) => j.status === "processing" && j.owner === data.sessionId,
              )
              .map((j) => j.id)
          : [],
      };
    if (!p) throw Error("请在工作台打开项目并授权 Agent 访问。");
    // A reconnect may resume a previously claimed task using its original session.
    for (const j of queue.jobs)
      if (j.status === "processing" && j.owner === binding.sessionId) {
        visible.add(j.snapshot);
        if (j.previous) visible.add(j.previous);
      }
    if (route === "/inspect") {
      if (data.jobId) {
        const j = jobBy(queue, data.jobId);
        if (j.status !== "processing" || j.owner !== binding.sessionId)
          throw Error("此任务不属于当前会话。");
        return {
          job: { ...j, owner: undefined },
          ...inspectProject(p, j.snapshot),
        };
      }
      return inspectProject(p, data.snapshot);
    }
    if (route === "/read") {
      if (
        !visible.has(data.snapshot) ||
        !allowed(data.path) ||
        !p.paths(data.snapshot).includes(data.path)
      )
        throw Error("未授权的项目文件或快照。");
      const file = p.blob(data.snapshot, data.path);
      if (file.length > 32 * 1024 * 1024)
        throw Error("单个资源不能超过 32 MB。");
      const text = textPath(data.path);
      const content = text ? decode(file) : file.toString("base64");
      const job = currentJob(data.snapshot);
      if (job) track(job, {}, data.path);
      return {
        snapshot: data.snapshot,
        path: data.path,
        encoding: text ? "utf8" : "base64",
        content,
      };
    }
    if (route === "/progress") {
      const job = jobBy(queue, data.jobId);
      if (job.status !== "processing" || job.owner !== binding.sessionId)
        throw Error("此任务不属于当前会话。");
      if (data.stage !== "drafting" && data.stage !== "checking")
        throw Error("未知处理阶段。");
      if (progress?.stage !== data.stage) track(job, { stage: data.stage });
      return { ok: true };
    }
    if (route === "/wait") {
      if (waiter) throw Error("此聊天已有等待任务。");
      if (queue.jobs.some((j) => j.status === "processing"))
        throw Error(
          "已有处理中任务，请使用 status 和 inspect --job 恢复，或在工作台重试。",
        );
      waiter = {
        res,
        timer: setTimeout(
          () => finish({ idle: true }),
          Math.max(500, Math.min(45000, Number(data.timeoutMs) || 45000)),
        ),
      };
      res.once("close", () => {
        if (waiter?.res === res) {
          clearTimeout(waiter.timer);
          waiter = null;
          opts.notify();
        }
      });
      opts.notify();
      deliver();
      return undefined;
    }
    const q = copyQueue(queue);
    const job = jobBy(q, data.jobId);
    if (job.owner !== binding.sessionId) throw Error("任务不属于当前聊天。");
    const receipt = createHash("sha256")
      .update(JSON.stringify([route, data.response, data.summary, data.error]))
      .digest("hex");
    if (job.received === receipt) return { ok: true };
    if (job.status !== "processing") throw Error("任务已结束或未领取。");
    if (route === "/propose" && job.kind === "revision") {
      const notes = data.response?.notes;
      if (!Array.isArray(notes) || notes.length !== job.notes.length)
        throw Error("请为本批每条批注提交方案。");
      for (const pending of job.notes) {
        const note = noteBy(q, pending.id);
        const variants = notes.find((n) => n.noteId === note.id)?.variants;
        if (
          !Array.isArray(variants) ||
          variants.length < 2 ||
          variants.length > 5
        )
          throw Error("每条批注需要 2 至 5 个方案。");
        for (const v of variants) changes(p, job.snapshot, v, false);
        note.variants = variants;
        note.status = "ready";
      }
      job.status = "completed";
    } else if (route === "/complete" && job.kind === "decisions") {
      job.summary = String(data.summary || "");
      job.status = "completed";
    } else if (route === "/fail") {
      job.error = String(data.error || "任务处理失败。");
      job.status = "failed";
      for (const note of q.notes)
        if (note.job === job.id) {
          note.status = "failed";
          note.error = job.error;
        }
    } else throw Error("未知操作或错误的任务类型。");
    job.received = receipt;
    commit(p, q);
    deliver();
    return { ok: true };
  }
  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    const incoming = Buffer.from(req.headers.authorization || ""),
      expected = Buffer.from("Bearer " + secret);
    if (
      req.method !== "POST" ||
      req.headers.origin !== undefined ||
      req.socket.remoteAddress !== "127.0.0.1" ||
      incoming.length !== expected.length ||
      !timingSafeEqual(incoming, expected)
    ) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: "本机连接认证失败。" }));
      return;
    }
    try {
      const bytes: Buffer[] = [];
      let count = 0;
      for await (const chunk of req) {
        count += chunk.length;
        if (count > 10 * 1024 * 1024) throw Error("请求超过 10 MB。");
        bytes.push(chunk);
      }
      const result = await dispatch(
        req.url || "",
        JSON.parse(Buffer.concat(bytes).toString("utf8")),
        res,
      );
      if (result !== undefined) res.end(JSON.stringify(result));
    } catch (e) {
      if (waiter?.res === res) {
        clearTimeout(waiter.timer);
        waiter = null;
      }
      res.writeHead(400);
      res.end(JSON.stringify({ error: (e as Error).message }));
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("本地 Agent 服务未能启动。");
  fs.mkdirSync(opts.directory, { recursive: true });
  write(descriptor, {
    url: "http://127.0.0.1:" + address.port,
    version,
    ...(opts.appVersion ? { appVersion: opts.appVersion } : {}),
    token: secret,
    pid: process.pid,
  });
  return {
    action,
    status,
    switchProject,
    async close() {
      disconnect();
      if (
        fs.existsSync(descriptor) &&
        JSON.parse(fs.readFileSync(descriptor, "utf8")).token === secret
      )
        fs.unlinkSync(descriptor);
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
