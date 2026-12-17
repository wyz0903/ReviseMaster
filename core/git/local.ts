import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { safePath } from "../project/paths.ts";

export function localGit(
  root: string,
  exe: string,
  trusted: boolean,
  op: string,
  data: any,
) {
  if (!trusted) throw Error("请先信任此项目再使用 Git");
  const marker = path.join(root, ".git");
  if (fs.lstatSync(marker, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error("不能使用链接的 Git 目录");
  const exists = fs.existsSync(marker);
  if (!exists && op === "status") {
    for (
      let parent = path.dirname(root);
      parent !== path.dirname(parent);
      parent = path.dirname(parent)
    ) {
      if (fs.existsSync(path.join(parent, ".git")))
        return { exists: false, parent };
    }
    return { exists: false };
  }
  if (!exists && op !== "init") throw Error("尚未建立 Git 仓库");
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_LITERAL_PATHSPECS: "1",
  } as NodeJS.ProcessEnv;
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_CONFIG_PARAMETERS",
    "GIT_CONFIG_COUNT",
    "GIT_COMMON_DIR",
  ])
    delete env[key];
  const git = (...args: string[]) =>
    execFileSync(
      exe,
      [
        "-c",
        "core.hooksPath=NUL",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "gc.auto=0",
        "-c",
        "core.quotePath=false",
        "-c",
        "color.ui=false",
        ...args,
      ],
      {
        cwd: root,
        env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 30000,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    );
  const revision = (s: string) => {
    if (!/^[a-f0-9]{40,64}$/.test(s)) throw Error("无效的提交编号");
    return s;
  };
  const status = () => {
    const rows = git(
      "status",
      "--porcelain=v1",
      "--no-renames",
      "-z",
      "--untracked-files=all",
    )
      .split("\0")
      .filter(Boolean)
      .map((row) => ({ file: row.slice(3), x: row[0], y: row[1] }));
    let head = "";
    try {
      head = git("rev-parse", "--verify", "HEAD").trim();
    } catch {}
    let branch = "";
    try {
      branch = git("symbolic-ref", "--short", "HEAD").trim();
    } catch {
      branch = head.slice(0, 12);
    }
    const commits = head
      ? git("log", "-100", "--pretty=%H%x00%ai%x00%an%x00%s")
          .trimEnd()
          .split("\n")
          .map((row) => {
            const [sha, date, author, subject] = row.split("\0");
            return { sha, date, author, subject };
          })
      : [];
    return { exists: true, branch, rows, commits };
  };
  const options = [
    "--no-ext-diff",
    "--no-textconv",
    "--ignore-submodules",
    "--no-color",
  ];
  if (["stage", "unstage", "commit"].includes(op)) {
    const dir = git("rev-parse", "--absolute-git-dir").trim();
    if (
      [
        "MERGE_HEAD",
        "REVERT_HEAD",
        "CHERRY_PICK_HEAD",
        "rebase-apply",
        "rebase-merge",
        "sequencer",
      ].some((name) => fs.existsSync(path.join(dir, name)))
    )
      throw Error("仓库存在未完成的合并或变基，请先在外部处理。");
  }
  switch (op) {
    case "status":
      return status();
    case "init":
      if (exists) throw Error("项目已有 Git 仓库");
      git("init", "--template=", "-b", "main");
      return status();
    case "commit": {
      if (!data.message?.trim()) throw Error("请输入提交说明");
      const digest = git("write-tree").trim();
      if (!data.index)
        return {
          index: digest,
          files: git(
            "diff",
            "--cached",
            "--name-only",
            "--no-renames",
            "--",
          ).trimEnd(),
        };
      if (data.index !== digest) throw Error("暂存区已变化，请重新检查");
      const identity: string[] = [];
      if (data.author && data.email)
        identity.push(
          "-c",
          "user.name=" + data.author,
          "-c",
          "user.email=" + data.email,
        );
      git(...identity, "commit", "-m", data.message);
      return status();
    }
    case "show":
      return git("show", ...options, revision(data.sha));
    case "diff":
    case "stage":
    case "unstage": {
      safePath(root, data.file);
      if (op === "diff")
        return git(
          "diff",
          ...options,
          ...(data.staged ? ["--cached"] : []),
          "--",
          data.file,
        );
      if (op === "stage") git("add", "--", data.file);
      else git("reset", "-q", "--", data.file);
      return status();
    }
    default:
      throw Error("未知 Git 操作");
  }
}
