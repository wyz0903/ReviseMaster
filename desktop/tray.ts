import { app, BrowserWindow, ipcMain, Menu, Tray } from "electron";
import { randomUUID } from "node:crypto";

type CloseIntent = "hide" | "quit";
type Pending = { ticket: string; intent: CloseIntent; timer: NodeJS.Timeout };

export function attachTray(
  win: BrowserWindow,
  icon: string,
  test: boolean,
  shutdown: () => Promise<void>,
  onCheckUpdate?: () => void,
) {
  let tray: Tray | undefined;
  let pending: Pending | undefined;
  let quitting = false;
  let explained = false;

  function cancelPending() {
    if (pending) clearTimeout(pending.timer);
    pending = undefined;
  }

  function show() {
    if (quitting || win.isDestroyed()) return;
    if (pending?.intent === "hide") cancelPending();
    if (win.isMinimized()) win.restore();
    if (test) return win.showInactive();
    win.show();
    win.focus();
  }

  async function finish(intent: CloseIntent) {
    if (intent === "hide" && tray && !tray.isDestroyed()) {
      win.hide();
      if (!explained && !test) {
        explained = true;
        tray.displayBalloon({
          title: "ReviseMaster 正在后台运行",
          content: "单击托盘图标返回工作台，右键选择“退出”可关闭程序。",
          noSound: true,
        });
      }
      return;
    }
    quitting = true;
    try {
      await shutdown();
      app.quit();
    } catch (error) {
      quitting = false;
      show();
      win.webContents.send("rm:state", { error: String(error) });
    }
  }

  function request(intent: CloseIntent) {
    if (quitting || win.isDestroyed()) return;
    if (pending) {
      if (intent === "quit") pending.intent = "quit";
      return;
    }
    if (win.webContents.isCrashed()) {
      void finish("quit");
      return;
    }
    const ticket = randomUUID();
    const timer = setTimeout(() => {
      pending = undefined;
      show();
      win.webContents.send("rm:state", {
        error: "未收到保存确认，工作台保持打开。",
      });
    }, 15000);
    pending = { ticket, intent, timer };
    win.webContents.send("rm:closing", ticket);
  }

  // A renderer can only acknowledge its own in-flight save, never choose to quit.
  ipcMain.on("rm:flushed", (event, ticket, saved) => {
    if (
      !pending ||
      pending.ticket !== ticket ||
      win.isDestroyed() ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame
    )
      return;
    const { intent } = pending;
    cancelPending();
    if (saved !== true) show();
    else void finish(intent);
  });

  try {
    tray = new Tray(icon);
    tray.setToolTip("ReviseMaster");
    const menu = Menu.buildFromTemplate([
      { label: "显示工作台", click: show },
      {
        label: "检查更新",
        click: () => {
          show();
          onCheckUpdate?.();
        },
      },
      { type: "separator" },
      { label: "退出", click: () => request("quit") },
    ]);
    tray.setContextMenu(menu);
    tray.on("click", show);
    tray.on("double-click", show);
    tray.on("balloon-click", show);
    if (test) Object.assign(app, { __rmTestTray: { tray, menu } });
  } catch (error) {
    // Never leave the user with an unreachable hidden window.
    tray?.destroy();
    tray = undefined;
    console.error("System tray unavailable", error);
  }
  win.on("close", (event) => {
    if (quitting) return;
    event.preventDefault();
    request(tray ? "hide" : "quit");
  });
  app.on("before-quit", (event) => {
    if (quitting || win.isDestroyed()) return;
    event.preventDefault();
    request("quit");
  });
  app.on("second-instance", show);
  win.once("closed", () => {
    cancelPending();
    tray?.destroy();
  });
  return show;
}
