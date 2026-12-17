import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import AdmZip from "adm-zip";

const windows = process.platform === "win32";
const exe = windows ? ".exe" : "";
const tools = [
  "latexmk",
  "xelatex",
  "pdflatex",
  "lualatex",
  "biber",
  "bibtex",
  "synctex",
];

function decode(output: Buffer) {
  const utf8 = output.toString("utf8");
  if (windows && utf8.includes("\uFFFD")) {
    try {
      return new TextDecoder("gb18030").decode(output);
    } catch {}
  }
  return utf8;
}

export function run(
  bin: string,
  tool: string,
  args: string[],
  cwd: string,
  options: {
    signal?: AbortSignal;
    timeout?: number;
    perl?: boolean;
    progress?: (s: string) => void;
  } = {},
) {
  const signal = options.signal;
  signal?.throwIfAborted();
  if (!bin) throw new Error("请先配置 TeX Live 环境。");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    LC_ALL: "C",
    TEXLIVE_WINDOWS_TRY_EXTERNAL_PERL: "0",
    NoDefaultCurrentDirectoryInExePath: "1",
    openout_any: "p",
  };
  for (const key of Object.keys(env)) {
    if (
      /^(?:path|perl.*|synctex_editor|synctex_viewer|texmfcnf|texinputs|latexmkrc)$/i.test(
        key,
      )
    )
      delete env[key];
  }
  env.PATH = bin + path.delimiter + (process.env.PATH ?? "");
  if (options.perl) env.PERL5LIB = path.resolve(bin, "../lib");
  return new Promise<{ code: number; log: string }>((resolve, reject) => {
    const p = spawn(path.join(bin, tool + exe), args, {
      cwd,
      env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      detached: !windows,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped = false;
    const collect = (b: Buffer) => {
      chunks.push(b);
      size += b.length;
      while (size > 2_000_000 && chunks.length > 1)
        size -= chunks.shift()!.length;
      options.progress?.(decode(b));
    };
    p.stdout.on("data", collect);
    p.stderr.on("data", collect);
    const stop = () => {
      if (stopped || !p.pid || p.exitCode !== null) return;
      stopped = true;
      if (windows) {
        const kill = spawn(
          path.join(
            process.env.SystemRoot || "C:\\Windows",
            "System32/taskkill.exe",
          ),
          ["/PID", String(p.pid), "/T", "/F"],
          { windowsHide: true, stdio: "ignore" },
        );
        kill.on("error", () => p.kill());
      } else {
        try {
          process.kill(-p.pid, "SIGKILL");
        } catch {
          p.kill();
        }
      }
    };
    const timer = setTimeout(stop, options.timeout ?? 240_000);
    signal?.addEventListener("abort", stop, { once: true });
    const clear = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
    };
    p.once("error", (err) => {
      clear();
      reject(err);
    });
    p.once("close", (code) => {
      clear();
      if (signal?.aborted) return reject(signal.reason);
      if (stopped) return reject(new Error(tool + " 超时，已停止。"));
      resolve({ code: code ?? -1, log: decode(Buffer.concat(chunks)) });
    });
  });
}
function findBin(dir: string) {
  return [dir, path.join(dir, "bin", "windows"), path.join(dir, "bin")].find(
    (bin) =>
      path.isAbsolute(bin) && fs.existsSync(path.join(bin, "latexmk" + exe)),
  );
}
const preference = (dataDir: string) =>
  path.join(dataDir, "tex-environment.json");
function selected(dataDir: string): string {
  if (!fs.existsSync(preference(dataDir))) return "";
  const setting = JSON.parse(fs.readFileSync(preference(dataDir), "utf8"));
  return setting.bin || "";
}
function systemBin() {
  const envPaths = (process.env.PATH || "").split(path.delimiter);
  return (
    envPaths
      .map((s) => s.replace(/^"|"$/g, ""))
      .find(
        (p) =>
          path.isAbsolute(p) && fs.existsSync(path.join(p, "latexmk" + exe)),
      ) || ""
  );
}
export function texInfo(dataDir: string) {
  const bin = selected(dataDir) || systemBin();
  const versionFile = path.resolve(bin, "../../release-texlive.txt");
  const year =
    bin && fs.existsSync(versionFile)
      ? fs.readFileSync(versionFile, "utf8").match(/TeX Live.*?(\d{4})/i)?.[1]
      : "";
  return {
    bin,
    version: year ? "TeX Live " + year : bin ? "TeX Live" : "未配置",
  };
}
function choose(dataDir: string, dir: string) {
  const bin = dir ? findBin(dir) : "";
  if (dir && !bin)
    throw new Error(
      "未找到 latexmk，请选择 TeX Live 根目录或其 bin/windows 子目录。",
    );
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(preference(dataDir), JSON.stringify({ bin }));
}
const repository = "https://mirrors.ctan.org/systems/texlive/tlnet/";
async function download(url: string, cap: number, signal: AbortSignal) {
  const response = await fetch(url, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]),
  });
  if (!response.ok || !response.url.startsWith("https://") || !response.body)
    throw new Error("无法通过 HTTPS 下载 TeX Live 安装程序。");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > cap) {
      await reader.cancel();
      throw new Error("下载超过预期大小，请检查网络。");
    }
    chunks.push(value);
  }
  return { url: response.url, bytes: Buffer.concat(chunks) };
}

async function bootstrap(temp: string, signal: AbortSignal) {
  const archive = await download(
    repository + "install-tl.zip",
    128 * 1024 * 1024,
    signal,
  );
  const digest = await download(
    new URL("install-tl.zip.sha512", archive.url).href,
    1024,
    signal,
  );
  const expected = digest.bytes.toString().trim().split(/\s+/)[0].toLowerCase();
  if (createHash("sha512").update(archive.bytes).digest("hex") !== expected)
    throw new Error("TeX Live 安装包校验失败，请稍后重试。");
  const zip = new AdmZip(archive.bytes);
  const entry = zip
    .getEntries()
    .find((z) => /^(?:install-tl-[\d-]+\/)?install-tl$/.test(z.entryName));
  if (!entry) throw new Error("未识别 TeX Live 安装包结构。");
  zip.extractAllTo(temp, false);
  return {
    source: path.dirname(path.join(temp, entry.entryName)),
    mirror: new URL(".", archive.url).href,
  };
}

const activity = { running: false, message: "", log: "" };
let active: AbortController | undefined;
let installing: Promise<void> | undefined;
async function install(
  dataDir: string,
  offline: string | undefined,
  signal: AbortSignal,
) {
  if (!windows) throw new Error("独立安装仅支持 Windows x64。");
  const base = path.join(dataDir, "environments");
  fs.mkdirSync(base, { recursive: true });
  const work = fs.mkdtempSync(path.join(base, "install-"));
  const target = path.join(base, "texlive-" + Date.now());
  const { source, mirror } = offline
    ? { source: offline, mirror: offline.replaceAll("\\", "/") }
    : await bootstrap(work, signal);
  const perl = path.join(source, "tlpkg/tlperl/bin");
  if (
    !fs.existsSync(path.join(perl, "perl.exe")) ||
    !fs.existsSync(path.join(source, "install-tl")) ||
    (offline &&
      (!fs.existsSync(path.join(source, "archive")) ||
        !fs.existsSync(path.join(source, "tlpkg/texlive.tlpdb"))))
  )
    throw new Error(
      "离线安装需要官方完整 TeX Live 安装源的根目录（含 install-tl、archive 与 tlpkg）。",
    );
  const profile = path.join(work, "install.profile");
  fs.writeFileSync(
    profile,
    [
      "selected_scheme scheme-full",
      "TEXDIR " + target.replaceAll("\\", "/"),
      "binary_windows 1",
      "instopt_portable 1",
      "tlpdbopt_desktop_integration 0",
      "tlpdbopt_file_assocs 0",
      "tlpdbopt_w32_multi_user 0",
      "tlpdbopt_create_formats 1",
    ].join("\n") + "\n",
  );
  activity.message = "正在安装完整 TeX Live";
  const result = await run(
    perl,
    "perl",
    [
      path.join(source, "install-tl"),
      "-no-gui",
      "-portable",
      "-profile",
      profile,
      "-repository",
      mirror,
    ],
    work,
    {
      signal,
      perl: true,
      timeout: 1000 * 60 * 60 * 12,
      progress: (s) => (activity.log = (activity.log + s).slice(-3000)),
    },
  );
  const bin = findBin(target);
  if (
    result.code !== 0 ||
    !bin ||
    !tools.every((t) => fs.existsSync(path.join(bin, t + exe)))
  )
    throw new Error("安装未完成，原环境保持不变。请查看安装日志。");
  choose(dataDir, target);
}
function status(dataDir: string) {
  const info = texInfo(dataDir);
  const base = path.join(dataDir, "environments");
  return {
    ...info,
    available: !!info.bin && !!findBin(info.bin),
    automatic: !selected(dataDir),
    managed: fs.existsSync(base)
      ? fs
          .readdirSync(base)
          .filter((x) => x.startsWith("texlive-"))
          .map((x) => path.join(base, x))
          .filter((x) => !!findBin(x))
      : [],
    tools: tools.map((name) => ({
      name,
      installed: !!info.bin && fs.existsSync(path.join(info.bin, name + exe)),
    })),
    activity: { ...activity },
  };
}
export async function envAction(
  dataDir: string,
  action: string,
  data?: { path?: string },
) {
  switch (action) {
    case "env:status":
      break;
    case "env:use": {
      if (!data?.path || !path.isAbsolute(data.path))
        throw new Error("请选择 TeX Live 目录。");
      choose(dataDir, data.path);
      break;
    }
    case "env:auto":
      choose(dataDir, "");
      break;
    case "env:cancel":
      active?.abort();
      await installing;
      break;
    case "env:online":
    case "env:offline": {
      if (activity.running) throw new Error("已有安装任务正在运行。");
      const offline = action === "env:offline";
      if (offline && (!data?.path || !path.isAbsolute(data.path)))
        throw new Error("请选择离线安装源。");
      active = new AbortController();
      const signal = active.signal;
      Object.assign(activity, {
        running: true,
        message: offline ? "正在检查安装介质" : "正在下载并校验安装程序",
        log: "",
      });
      installing = install(dataDir, offline ? data!.path : undefined, signal)
        .then(() => {
          activity.message = "安装完成，已切换到新环境。";
        })
        .catch((e: Error) => {
          activity.message = signal.aborted ? "已停止安装。" : e.message;
        })
        .finally(() => {
          activity.running = false;
          active = undefined;
          installing = undefined;
        });
      break;
    }
    default:
      throw new Error("未知环境操作。");
  }
  return status(dataDir);
}
