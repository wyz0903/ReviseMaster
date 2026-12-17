const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const execFile = require("node:util").promisify(
  require("node:child_process").execFile,
);
const { setTimeout: delay } = require("node:timers/promises");
const { _electron: electron } = require("playwright");

const base = path.resolve(__dirname, "..");
const tests = path.join(base, ".ui-test");
fs.mkdirSync(tests, { recursive: true });
const root = fs.mkdtempSync(path.join(tests, "tray-"));
const paper = path.join(root, "Paper");
const home = path.join(root, "private");
const source = path.join(paper, "main.tex");
const descriptor = path.join(home, "bridge.json");
fs.mkdirSync(paper);
fs.writeFileSync(
  source,
  [
    "\\documentclass{article}",
    "\\begin{document}",
    "First page.",
    "\\newpage",
    "Second page.",
    "\\newpage",
    "Third page.",
    "\\end{document}",
    "",
  ].join("\n"),
);

async function check() {
  const exe = process.env.REVISEMASTER_TEST_EXE;
  const env = {
    ...process.env,
    REVISEMASTER_DATA_DIR: home,
    REVISEMASTER_TEST: "1",
    REVISEMASTER_TEST_PROJECT: paper,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.REVISEMASTER_DEV_URL;
  delete env.PAPERMASTER_EXE;
  const desktop = await electron.launch({
    executablePath: exe || require("electron"),
    args: exe ? [] : [base],
    cwd: base,
    env,
    timeout: 60000,
  });
  let page;
  try {
    page = await desktop.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const invoke = (action, data = {}) =>
      page.evaluate(
        async ([action, data]) => {
          const result = await window.reviseMaster.invoke(action, data);
          if (!result.ok) throw Error(result.error);
          return result.value;
        },
        [action, data],
      );
    const button = (name) => page.getByRole("button", { name, exact: true });
    const editor = page.locator(".source .cm-content");
    const draft = page.getByLabel("修订要求");
    const pageNumber = page.getByLabel("页码", { exact: true });
    const read = () => fs.readFileSync(source, "utf8");
    const append = async (comment) => {
      await editor.focus();
      await page.keyboard.press("Control+End");
      await page.keyboard.insertText(comment);
    };
    await page
      .locator(".textLayer span")
      .filter({ hasText: "First page" })
      .first()
      .waitFor({ timeout: 60000 });
    const windowId = await desktop.evaluate(({ app, BrowserWindow }) => {
      const { tray, menu } = app.__rmTestTray;
      if (
        tray.isDestroyed() ||
        !["显示工作台", "退出"].every((label) =>
          menu.items.some((item) => item.label === label && item.enabled),
        )
      )
        throw Error("Missing tray or tray actions");
      const win = BrowserWindow.getAllWindows()[0];
      win.setContentSize(1440, 780);
      return win.id;
    });
    const visible = async (expected) => {
      const deadline = Date.now() + 12000;
      do {
        const windowState = await desktop.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().map((win) => ({
            id: win.id,
            visible: win.isVisible() && !win.isMinimized(),
          })),
        );
        assert.deepEqual(
          windowState.map((win) => win.id),
          [windowId],
        );
        if (windowState[0].visible === expected) return;
        await delay(50);
      } while (Date.now() < deadline);
      assert.fail(
        expected
          ? "Tray failed to restore window"
          : "Close failed to hide window",
      );
    };
    const close = () =>
      desktop.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0].close();
      });
    const menuClick = (label) =>
      desktop.evaluate(({ app }, text) => {
        const item = app.__rmTestTray.menu.items.find(
          (item) => item.label === text,
        );
        if (!item?.enabled) throw Error("Unavailable tray action " + text);
        item.click();
      }, label);
    const workerPid = () => JSON.parse(fs.readFileSync(descriptor, "utf8")).pid;
    const originalPid = workerPid();
    const { id, buildId } = (await invoke("state")).project;
    await invoke("configure", { auto: false });
    await page.getByTitle("打开或收起源码").click();
    await editor.waitFor();
    const text = "暂时保留这条未发送的批注。";
    await draft.fill(text);
    await pageNumber.fill("2");
    await pageNumber.press("Enter");
    await page.waitForFunction(
      () =>
        document.querySelector(".rm-pdf-scroll").scrollTop > 100 &&
        document.querySelector('input[aria-label="页码"]').value === "2",
    );
    await append("% Saved on hide");
    await close();
    await visible(false);
    assert.match(read(), /Saved on hide/);
    assert.equal(workerPid(), originalPid);
    const hidden = (await invoke("state")).project;
    assert.equal(hidden.id, id);
    assert.equal(hidden.buildId, buildId);
    await desktop.evaluate(({ app }) => {
      app.__rmTestTray.tray.emit("click");
    });
    await visible(true);
    assert.equal(await pageNumber.inputValue(), "2");
    assert.equal(await draft.inputValue(), text);
    await close();
    await visible(false);
    await menuClick("显示工作台");
    await visible(true);
    await close();
    await visible(false);
    await execFile(exe || require("electron"), exe ? [] : [base], {
      cwd: base,
      env,
      windowsHide: true,
      timeout: 15000,
    });
    await visible(true);
    assert.equal(await draft.inputValue(), text);
    assert.equal(await pageNumber.inputValue(), "2");
    await draft.fill("");

    // Race an external save against the editor's debounced write.
    await append("\n% Unsaved local change");
    fs.appendFileSync(source, "\n% External edit");
    const external = read();
    await close();
    await page.locator(".conflict").waitFor();
    await visible(true);
    assert.equal(read(), external);
    // Exercise recovery if quit is requested while a conflict is hidden.
    await desktop.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].hide();
    });
    await visible(false);
    await menuClick("退出");
    await visible(true);
    assert.equal(workerPid(), originalPid);
    assert.equal(read(), external);
    await button("加载磁盘版本").click();
    await page.locator(".conflict").waitFor({ state: "detached" });
    await append("\n% Saved on quit");
    await Promise.all([
      desktop.waitForEvent("close", { timeout: 20000 }),
      menuClick("退出"),
    ]);
    assert.equal(read(), external + "\n% Saved on quit");
    assert.ok(
      !fs.existsSync(descriptor),
      "Worker shutdown left its descriptor",
    );
    assert.deepEqual(errors, []);
    console.log(
      "Tray OK: background worker, PDF and draft, restore, conflict recovery, saved exit.",
      root,
    );
  } finally {
    // Never let a failed assertion leave a hidden test app waiting on user input.
    if (!page?.isClosed())
      await desktop.evaluate(({ app }) => app.exit(1)).catch(() => {});
    await desktop.close().catch(() => {});
  }
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
