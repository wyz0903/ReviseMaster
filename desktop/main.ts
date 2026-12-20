import {
  app,
  BrowserWindow,
  dialog,
  nativeTheme,
  utilityProcess,
  ipcMain,
  shell,
} from "electron";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import type { Response, UpdateCheckResult } from "../contracts/workspace.ts";
import {
  checkForUpdate,
  downloadUpdateAsset,
  isTrustedReleasePageUrl,
  RELEASES_PAGE_URL,
} from "../core/update.ts";
import { attachTray } from "./tray.ts";

const home =
  process.env.REVISEMASTER_DATA_DIR ||
  path.join(app.getPath("appData"), "ReviseMaster-TeX");
app.setPath("userData", home);
if (process.platform === "win32")
  app.setAppUserModelId("local.revisemaster.app");

type ThemePreference = "system" | "light" | "dark";
const VALID_THEMES = new Set<ThemePreference>(["system", "light", "dark"]);
let themePref: ThemePreference = "system";

const preferencesFile = path.join(home, "preferences.json");
let preferences: Record<string, unknown> = {};
function loadPreferences() {
  if (!fs.existsSync(preferencesFile)) return;
  const saved = JSON.parse(fs.readFileSync(preferencesFile, "utf8"));
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
  preferences = saved;
  if (VALID_THEMES.has(saved.theme)) themePref = saved.theme;
}

// Both theme and project preferences have one writer.
function savePreferences(changes: Record<string, unknown>) {
  const next = { ...preferences, ...changes };
  fs.writeFileSync(preferencesFile + ".new", JSON.stringify(next), "utf8");
  fs.renameSync(preferencesFile + ".new", preferencesFile);
  preferences = next;
}

function resolveTheme(pref: ThemePreference = themePref): "light" | "dark" {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return nativeTheme.shouldUseDarkColors ? "dark" : "light";
}

function currentThemeState() {
  return { preference: themePref, resolved: resolveTheme(themePref) };
}

function broadcastTheme() {
  const state = currentThemeState();
  if (win && !win.isDestroyed()) {
    win.setBackgroundColor(state.resolved === "dark" ? "#141923" : "#ffffff");
    win.webContents.send("rm:state", { theme: state });
  }
}

function setThemePreference(next: unknown) {
  const pref: ThemePreference = VALID_THEMES.has(next as ThemePreference)
    ? (next as ThemePreference)
    : "system";
  savePreferences({ theme: pref });
  themePref = pref;
  nativeTheme.themeSource = pref;
  broadcastTheme();
  return currentThemeState();
}
const test =
  process.env.REVISEMASTER_TEST === "1" && !!process.env.REVISEMASTER_DATA_DIR;
const base = app.getAppPath();
const resources = app.isPackaged ? process.resourcesPath : base;
const icon = path.join(
  resources,
  app.isPackaged ? "icon.ico" : "packaging/icon.ico",
);
const git = app.isPackaged ? path.join(resources, "git/cmd/git.exe") : "git";
const script = path.join(resources, "skills/revisemaster/scripts/agent.mjs");
const appVersion = app.getVersion();
const url =
  (!app.isPackaged && process.env.REVISEMASTER_DEV_URL) ||
  pathToFileURL(path.join(base, "dist/index.html")).href;
let win: BrowserWindow;
let showWindow: (() => void) | undefined;
let worker: Electron.UtilityProcess;
const pending = new Map<string, (r: Response) => void>();
let exiting = false;
let died = false;
let lastUpdate: UpdateCheckResult | null = null;
let downloadingUpdate = false;
function send(action: string, data: any = {}): Promise<Response> {
  if (died)
    return Promise.resolve({
      ok: false,
      error: "后台进程已停止，请重新启动。",
    });
  const id = randomUUID();
  return new Promise((resolve) => {
    pending.set(id, resolve);
    worker.postMessage({ id, action, data });
  });
}
async function native(op: string, d: any) {
  if (!win.isVisible() && ["confirm", "save", "pick"].includes(op))
    showWindow?.();
  if (op === "confirm") {
    return (
      (
        await dialog.showMessageBox(win, {
          type: "warning",
          message: d.title,
          detail: d.detail,
          buttons: [d.label || "确认", "取消"],
          defaultId: 1,
          cancelId: 1,
        })
      ).response === 0
    );
  }
  if (op === "pick") {
    const folder = d.kind === "folder";
    const result = await dialog.showOpenDialog(win, {
      title: d.title,
      properties: folder ? ["openDirectory", "createDirectory"] : ["openFile"],
      filters: d.ext ? [{ name: d.ext.join(" / "), extensions: d.ext }] : [],
    });
    return result.filePaths[0] || null;
  }
  if (op === "save") {
    const r = await dialog.showSaveDialog(win, {
      defaultPath: d.name,
      filters: [{ name: d.ext, extensions: [d.ext] }],
    });
    return r.canceled ? null : r.filePath;
  }
  if (op === "show") return shell.showItemInFolder(d.file);
  throw Error("不支持的本机操作");
}

async function launch() {
  fs.mkdirSync(home, { recursive: true });
  try {
    loadPreferences();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Keep damaged preferences for recovery before the next successful save.
    fs.copyFileSync(
      preferencesFile,
      preferencesFile + ".invalid-" + Date.now(),
    );
  }
  nativeTheme.themeSource = themePref;
  nativeTheme.on("updated", broadcastTheme);
  const initialTheme = resolveTheme(themePref);
  win = new BrowserWindow({
    show: false,
    ...(test ? { opacity: 0, skipTaskbar: true, focusable: false } : {}),
    icon,
    width: 1500,
    height: 980,
    minWidth: 980,
    minHeight: 650,
    autoHideMenuBar: true,
    backgroundColor: initialTheme === "dark" ? "#141923" : "#ffffff",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      backgroundThrottling: !test,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (test) win.setIgnoreMouseEvents(true);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.session.setPermissionRequestHandler(
    (_contents, _perm, answer) => answer(false),
  );
  worker = utilityProcess.fork(path.join(__dirname, "worker.cjs"), [], {
    serviceName: "ReviseMaster workspace",
  });
  worker.on("message", async (m) => {
    if (m.native) {
      try {
        worker.postMessage({
          reply: m.id,
          value: await native(m.native, m.data),
        });
      } catch (e: any) {
        worker.postMessage({ reply: m.id, error: e.message });
      }
    } else if (m.preferences) {
      try {
        savePreferences(m.preferences);
      } catch {
        if (!win.isDestroyed())
          win.webContents.send("rm:state", {
            error: "无法保存最近项目和文献设置。",
          });
      }
    } else if (m.event) {
      if (!win.isDestroyed()) win.webContents.send("rm:state", m.event);
    } else {
      pending.get(m.id)?.(m.response);
      pending.delete(m.id);
    }
  });
  worker.on("exit", (code) => {
    died = true;
    for (const r of pending.values())
      r({ ok: false, error: "工作进程退出 " + code });
    pending.clear();
    if (!exiting && !win.isDestroyed()) {
      showWindow?.();
      win.webContents.send("rm:state", {
        error: "工作进程退出，请重新启动软件。",
      });
    }
  });
  const initial = test
    ? process.env.REVISEMASTER_TEST_PROJECT
    : process.argv
        .slice(app.isPackaged ? 1 : 2)
        .find((s) => s.endsWith(".tex") && path.isAbsolute(s));
  const initialized = send("init", {
    home,
    git,
    script,
    test,
    initial,
    version: appVersion,
    preferences,
  });
  ipcMain.handle("rm:action", async (event, { action, data }) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      typeof action !== "string" ||
      action === "init" ||
      action === "shutdown"
    )
      return { ok: false, error: "请求被拒绝" };
    if (action === "guide")
      return {
        ok: true,
        value: fs.readFileSync(
          path.join(
            resources,
            app.isPackaged ? "user-guide.md" : "docs/user-guide.md",
          ),
          "utf8",
        ),
      };
    if (action === "installSkill") {
      try {
        const targets = test
          ? ["--target", path.join(home, "test-skills", "revisemaster")]
          : [];
        if (
          !(await native("confirm", {
            title: "安装或更新 ReviseMaster skill？",
            detail:
              "将在当前用户的 Codex、Claude 及已配置的 Antigravity 技能目录中安装。已有的不同版本会先备份。",
            label: "安装",
          }))
        )
          return { ok: true };
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [path.join(resources, "scripts/install-skill.mjs"), ...targets],
          {
            windowsHide: true,
            env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          },
        );
        return { ok: true, value: stdout };
      } catch (e: any) {
        return { ok: false, error: e.message };
      }
    }
    if (action === "update:check") {
      lastUpdate = await checkForUpdate(appVersion);
      return { ok: true, value: lastUpdate };
    }
    if (action === "update:download") {
      if (downloadingUpdate)
        return { ok: false, error: "正在下载更新，请稍候。" };
      downloadingUpdate = true;
      try {
        const candidate = lastUpdate ?? (await checkForUpdate(appVersion));
        if (!candidate.updateAvailable) throw Error("请先检查可用更新。");
        const downloaded = await downloadUpdateAsset(candidate, {
          downloadsDir: app.getPath("downloads"),
          currentVersion: appVersion,
        });
        shell.showItemInFolder(downloaded.filePath);
        return { ok: true, value: downloaded };
      } catch (e: any) {
        return { ok: false, error: e.message || "下载更新失败。" };
      } finally {
        downloadingUpdate = false;
      }
    }
    if (action === "update:openRelease") {
      const target = isTrustedReleasePageUrl(data?.url)
        ? data.url
        : RELEASES_PAGE_URL;
      await shell.openExternal(target);
      return { ok: true };
    }
    if (action === "theme:get") {
      return { ok: true, value: currentThemeState() };
    }
    if (action === "theme:set") {
      return { ok: true, value: setThemePreference(data?.preference) };
    }
    const ready = await initialized;
    return ready.ok ? send(action, data) : ready;
  });
  const [start] = await Promise.all([initialized, win.loadURL(url)]);
  if (!start.ok) throw Error(start.error);
  showWindow = attachTray(
    win,
    icon,
    test,
    async () => {
      exiting = true;
      if (died) return;
      const result = await send("shutdown");
      if (!result.ok && !died) {
        exiting = false;
        throw Error(result.error);
      }
      if (!died) worker.kill();
    },
    () => {
      if (!win.isDestroyed())
        win.webContents.send("rm:state", { checkUpdate: true });
    },
  );
  if (test) win.showInactive();
  else win.show();
  if (!test) {
    // Run a silent, offline-safe update check shortly after launch.
    const updateTimer = setTimeout(() => {
      void checkForUpdate(appVersion)
        .then((result) => {
          lastUpdate = result;
          if (result.updateAvailable && !win.isDestroyed()) {
            win.webContents.send("rm:state", { update: result });
          }
        })
        .catch(() => {});
    }, 4500);
    updateTimer.unref();
  }
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app
    .whenReady()
    .then(launch)
    .catch((e) => {
      console.error(e);
      if (!test) dialog.showErrorBox("ReviseMaster", e.message);
      exiting = true;
      app.exit(1);
    });
}
app.on("window-all-closed", () => app.quit());
