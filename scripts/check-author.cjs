const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { _electron: electron } = require("playwright");

const base = path.resolve(__dirname, "..");
const tests = path.join(base, ".ui-test");
fs.mkdirSync(tests, { recursive: true });
const sandbox = fs.mkdtempSync(path.join(tests, "author-"));
function folder(name) {
  const dir = path.join(sandbox, name);
  fs.mkdirSync(dir);
  return dir;
}
const paper = folder("样稿 Project");
const template = folder("期刊模板");
const starter = folder("Article");
const entry = "main.tex";
const method = "sections/method.tex";
const main = [
  "\\documentclass{article}",
  "\\begin{document}",
  "Initial draft.",
  "\\input{sections/method}",
  "\\end{document}",
  "",
].join("\r\n");
const section = "\\section{Methods}\r\nWe count samples.\r\n";
fs.mkdirSync(path.join(template, "sections"));
fs.writeFileSync(path.join(template, entry), main);
fs.writeFileSync(path.join(template, method), section);
const disk = (file) => fs.readFileSync(path.join(paper, file), "utf8");
const env = {
  ...process.env,
  REVISEMASTER_TEST: "1",
  REVISEMASTER_DATA_DIR: folder("private"),
};
delete env.ELECTRON_RUN_AS_NODE;
delete env.REVISEMASTER_TEST_PROJECT;
delete env.REVISEMASTER_DEV_URL;
delete env.PAPERMASTER_EXE;

async function check() {
  const exe = process.env.REVISEMASTER_TEST_EXE;
  const app = await electron.launch({
    executablePath: exe || require("electron"),
    args: exe ? [] : [base],
    env,
    cwd: base,
    timeout: 60000,
  });
  let page;
  try {
    page = await app.firstWindow({ timeout: 60000 });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await app.evaluate(
      ({ BrowserWindow, dialog }, [template, paper, starter]) => {
        BrowserWindow.getAllWindows()[0].setContentSize(1440, 900);
        const paths = [template, paper, starter];
        dialog.showOpenDialog = async (_win, options) => {
          const dir = paths.shift();
          if (!dir || !options.properties.includes("openDirectory"))
            throw Error("Unexpected file picker");
          return { canceled: false, filePaths: [dir] };
        };
        dialog.showMessageBox = async (_win, options) => {
          if (
            !options.message.includes("信任") ||
            !options.detail.includes(paper)
          )
            throw Error("Unexpected confirmation");
          return { response: 0, checkboxChecked: false };
        };
      },
      [template, paper, starter],
    );
    const invoke = (action) =>
      page.evaluate(async (action) => {
        const result = await window.reviseMaster.invoke(action, {});
        if (!result.ok) throw Error(result.error);
        return result.value;
      }, action);
    const project = async () => (await invoke("state")).project;
    const button = (name) => page.getByRole("button", { name, exact: true });
    const title = (name) => page.getByTitle(name, { exact: true });
    const editor = page.locator(".source .cm-content");
    const compile = page.locator(".chrome .compile");
    const pdfText = (text) =>
      page
        .locator(".textLayer span")
        .filter({ hasText: text })
        .first()
        .waitFor({ timeout: 60000 });
    const open = async (file) => {
      await page
        .locator(".file-tree")
        .getByTitle(file, { exact: true })
        .click();
      await page
        .locator(".tabs .chosen")
        .getByTitle(file, { exact: true })
        .waitFor();
    };
    const selectLine = async (line) => {
      await editor.focus();
      await page.keyboard.press("Control+Home");
      for (let i = 1; i < line; ++i) await page.keyboard.press("ArrowDown");
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
    };
    const replaceLine = async (line, text) => {
      await selectLine(line);
      await page.keyboard.insertText(text);
    };
    const saved = async () => {
      await page
        .locator(".status")
        .getByText("已保存", { exact: true })
        .waitFor();
      assert.equal(await page.locator(".tabs").getByText(/●/).count(), 0);
    };

    await page.getByRole("heading", { name: "论文项目" }).waitFor();
    assert.equal(await project(), null);
    assert.deepEqual((await invoke("state")).recent, []);
    await page.screenshot({
      path: path.join(tests, "welcome.png"),
      scale: "css",
    });
    await page.keyboard.press("Control+n");
    await page.getByRole("dialog", { name: "新建项目" }).waitFor();
    await page.keyboard.press("Escape");
    await page.keyboard.press("F1");
    await page.getByRole("dialog", { name: "使用帮助" }).waitFor();
    await page.keyboard.press("Escape");
    await button("新建项目").click();
    await page
      .locator("dialog[open]")
      .getByText("使用期刊模板", { exact: true })
      .click();
    await page.getByRole("heading", { name: "检查项目来源" }).waitFor();
    assert.equal((await project()).root, paper);
    assert.equal((await project()).trusted, false);
    assert.ok(await compile.isDisabled());
    assert.equal(disk(entry), main);
    assert.equal(disk(method), section);
    await title("编译设置").click();
    await page
      .locator(".field")
      .filter({ hasText: "编辑后自动编译" })
      .getByRole("checkbox")
      .click();
    await page.waitForFunction(
      async () =>
        !(await window.reviseMaster.invoke("state", {})).value.project.auto,
    );
    await page.keyboard.press("Escape");
    await page.locator(".toolbar").getByText("信任项目").click();
    await compile.click();
    await pdfText("We count samples.");

    await button("文件").click();
    await open(entry);
    await replaceLine(3, "Revised draft.");
    await open(method);
    await replaceLine(2, "We count pairs.");
    await page.keyboard.press("Control+s");
    await saved();
    assert.equal(disk(entry), main.replace("Initial", "Revised"));
    assert.equal(disk(method), section.replace("samples", "pairs"));

    // Change the same line on disk before the editor's autosave.
    const conflict = async (local, external) => {
      await replaceLine(2, local);
      const different = section.replace("We count samples.", external);
      fs.writeFileSync(path.join(paper, method), different);
      await page.keyboard.press("Control+s");
      const panel = page.locator(".conflict");
      await panel.waitFor();
      assert.ok((await panel.locator("ins").innerText()).includes(local));
      assert.ok((await panel.locator("del").innerText()).includes(external));
      assert.equal(disk(method), different);
    };
    await conflict("Local draft.", "External change.");
    await title("项目首页").click();
    await page.getByText(/请先处理文件冲突/).waitFor();
    assert.equal((await project()).root, paper);
    await button("加载磁盘版本").click();
    await editor.getByText("External change.", { exact: true }).waitFor();
    await saved();
    assert.equal(
      disk(method),
      section.replace("We count samples.", "External change."),
    );
    const final = "We count complete pairs.";
    await conflict(final, "Another edit.");
    await button("保存当前编辑").click();
    await saved();
    assert.equal(disk(method), section.replace("We count samples.", final));
    await selectLine(2);
    await title("批注源码选区").click();
    await page.locator(".rr-quote").getByText(final, { exact: true }).waitFor();
    await page.getByLabel("修订要求").fill("请说明配对标准。");
    await button("添加批注").click();
    await button("发送批注 1").waitFor();
    await title("项目首页").click();
    await page.locator(".welcome .recent").filter({ hasText: paper }).click();
    await button("发送批注 1").waitFor();
    const [note] = (await invoke("review:list")).notes;
    assert.equal(note.status, "draft");
    assert.equal(note.anchors[0].file, method);
    assert.equal(note.anchors[0].line, 2);
    assert.equal(note.anchors[0].quote, final);
    await compile.click();
    await pdfText(final);
    const good = (await project()).buildId;

    await button("文件").click();
    await open(method);
    await replaceLine(2, "\\UndefinedAuthorCommand");
    await page.keyboard.press("Control+Enter");
    const error = page
      .locator(".diagnostics .danger")
      .filter({ hasText: "Undefined control sequence" })
      .first();
    await error.waitFor({ timeout: 60000 });
    const failed = await project();
    assert.ok(failed.stale);
    assert.equal(failed.buildId, good);
    assert.ok(
      failed.diagnostics.some(
        (d) => d.type === "error" && d.file === method && d.line === 2,
      ),
    );
    await pdfText(final);
    await open(entry);
    await error.click();
    await page
      .locator(".tabs .chosen")
      .getByTitle(method, { exact: true })
      .waitFor();
    await button("完整日志").click();
    assert.match(
      await page.locator(".diagnostics pre").innerText(),
      /UndefinedAuthorCommand/,
    );
    await title("关闭诊断").click();
    await replaceLine(2, "All pairs are complete.");
    await compile.click();
    await pdfText("All pairs are complete.");
    assert.notEqual((await project()).buildId, good);
    assert.equal((await project()).stale, false);
    assert.equal(fs.readFileSync(path.join(template, entry), "utf8"), main);
    assert.equal(fs.readFileSync(path.join(template, method), "utf8"), section);
    await replaceLine(2, "Recovered from a concurrent rename.");
    fs.renameSync(path.join(paper, method), path.join(paper, "moved.tex"));
    await page.keyboard.press("Control+s");
    await page.getByText("磁盘文件已移除").waitFor();
    await button("保存当前编辑").click();
    await saved();
    assert.match(disk(method), /Recovered from a concurrent rename/);
    assert.match(disk("moved.tex"), /All pairs are complete/);
    await button("文献").click();
    await button("添加条目").click();
    await page
      .locator(".bib-import textarea")
      .fill(
        "@article{partial, title={Draft}, author={A. Writer}, year={2026}}",
      );
    await button("导入").click();
    await page
      .locator(".bibliography .field")
      .getByText("引用", { exact: true })
      .click();
    await button("插入到光标处").waitFor();
    assert.ok(!disk(method).includes("\\cite"));
    await selectLine(2);
    await page.keyboard.press("End");
    await button("插入到光标处").click();
    await page.keyboard.press("Control+s");
    await saved();
    assert.ok(disk(method).includes("rename.\\cite{partial}"));
    await title("项目首页").click();
    await button("新建项目").click();
    await page
      .locator("dialog[open]")
      .getByText("英文论文", { exact: true })
      .click();
    await pdfText("Paper title");
    assert.equal((await project()).root, starter);
    assert.equal((await project()).trusted, true);
    assert.deepEqual(errors, []);
    console.log(
      "Author UI OK: templates, multi-file saves, both conflict choices, selection, recent projects, compiler diagnostics and recovery.",
      sandbox,
    );
  } catch (e) {
    if (page && !page.isClosed()) {
      console.error((await page.locator("body").innerText()).slice(-1400));
      await page.screenshot({ path: path.join(sandbox, "failure.png") });
    }
    throw e;
  } finally {
    await app.close().catch(() => {});
  }
}
check().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
