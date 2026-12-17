const { _electron } = require("playwright");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const base = path.resolve(__dirname, "..");
const exe =
  process.env.REVISEMASTER_TEST_EXE ||
  path.join(base, "release/win-unpacked/ReviseMaster.exe");
async function test() {
  const bin = path.dirname(
    execFileSync("where.exe", ["latexmk.exe"], {
      encoding: "utf8",
      windowsHide: true,
    }).split(/\r?\n/)[0],
  );
  fs.mkdirSync(path.join(base, ".ui-test"), { recursive: true });
  const root = fs.mkdtempSync(path.join(base, ".ui-test", "runtime-"));
  const home = path.join(root, "private");
  const project = path.join(root, "中文稿件");
  fs.mkdirSync(project);
  const env = {
    ...process.env,
    REVISEMASTER_DATA_DIR: home,
    REVISEMASTER_TEST: "1",
  };
  for (const key of Object.keys(env)) {
    if (
      /^(path|REVISEMASTER_TEST_PROJECT|REVISEMASTER_DEV_URL|ELECTRON_RUN_AS_NODE|GIT_.+|TEXMF.+|NODE_PATH)$/i.test(
        key,
      )
    )
      delete env[key];
  }
  env.PATH =
    path.join(process.env.SystemRoot, "System32") +
    ";" +
    process.env.SystemRoot;
  const app = await _electron.launch({
    executablePath: exe,
    args: [],
    env,
    cwd: root,
    timeout: 60000,
  });
  try {
    const w = await app.firstWindow();
    await app.evaluate(
      ({ dialog }, paths) => {
        dialog.showOpenDialog = async () => ({
          canceled: false,
          filePaths: [paths.shift()],
        });
        dialog.showMessageBox = async () => ({ response: 0 });
      },
      [bin, project],
    );
    const api = (action, data = {}) =>
      w.evaluate(
        async ([a, d]) => {
          const r = await window.reviseMaster.invoke(a, d);
          if (!r.ok) throw Error(r.error);
          return r.value;
        },
        [action, data],
      );
    await w.locator(".rm-env").waitFor();
    assert.equal((await api("env:status")).available, false);
    await w
      .getByRole("button", { name: "从离线源安装", exact: true })
      .waitFor();
    await w.screenshot({
      path: path.join(base, ".ui-test", "environment.png"),
      animations: "disabled",
      scale: "css",
    });
    await w.getByRole("button", { name: "选择已有环境", exact: true }).click();
    await w.getByText(bin, { exact: true }).waitFor();
    assert.ok((await api("env:status")).tools.every((t) => t.installed));
    await w.keyboard.press("Escape");
    await w.getByText("新建项目").first().click();
    await w
      .locator("dialog[open]")
      .getByText("中文论文", { exact: true })
      .click();
    await w
      .locator(".textLayer span")
      .filter({ hasText: "论文标题" })
      .first()
      .waitFor({ timeout: 60000 });
    await api("history:git:init");
    assert.ok((await api("history:git:status")).exists);
    const script = (await api("state")).script;
    const descriptor = path.join(home, "bridge.json");
    const reply = JSON.parse(
      execFileSync(
        exe,
        [
          script,
          "connect",
          "--client",
          "other",
          "--session",
          "packaged",
          "--descriptor",
          descriptor,
        ],
        {
          encoding: "utf8",
          windowsHide: true,
          env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
        },
      ),
    );
    assert.ok(reply.connected);
    await w.screenshot({
      path: path.join(base, ".ui-test", "tex-chinese.png"),
      scale: "css",
    });
    console.log(
      "Packaged runtime OK with PATH restricted to Windows: missing-environment prompt, selected TeX, Chinese template, bundled Git and connector.",
    );
  } finally {
    await app.close();
  }
}
test().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
