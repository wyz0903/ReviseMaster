const { _electron: electron } = require("playwright");
const fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict");
const exec = require("node:util").promisify(
  require("node:child_process").execFile,
);
const base = path.resolve(__dirname, "..");
const tests = path.join(base, ".ui-test");
fs.mkdirSync(tests, { recursive: true });
const root = fs.mkdtempSync(path.join(tests, "workbench-"));
const home = path.join(root, "data"),
  paper = path.join(root, "Interpolation");
fs.mkdirSync(paper);
const original = "We compare interpolation rules on a fixed grid.";
const after = "We evaluate interpolation rules on a common grid.";
fs.writeFileSync(
  path.join(paper, "main.tex"),
  String.raw`\documentclass[11pt]{article}
\usepackage[margin=26mm]{geometry}
\usepackage{amsmath,booktabs}
\usepackage[hidelinks]{hyperref}
\title{Interpolation on Irregular Grids}
\author{Numerical Analysis Group}
\date{}
\begin{document}
\maketitle
\begin{abstract}
We compare interpolation rules on a fixed grid.
The approximation error of a piecewise linear interpolant depends on both the local curvature of the underlying function and the distance between adjacent nodes. We study this dependence under a controlled perturbation of the node locations.
\end{abstract}
\section{Introduction}
Consider a set of ordered points on a compact interval. Given the samples of a smooth function at these points, we want to reconstruct intermediate values without introducing additional extrema. We start with the standard linear interpolant and examine how its error varies as the spacing changes.
\input{method}
\section{Results and discussion}
The error increases with the spacing between adjacent nodes. We report the results at each resolution in Table~\ref{tab:results}.
\begin{table}[ht]
\centering\caption{Interpolation error on the test grid.}\label{tab:results}
\begin{tabular}{lrr}\toprule
Grid & Nodes & Maximum error \\\midrule
Coarse & 16 & 0.012 \\
Fine & 32 & 0.003 \\\bottomrule
\end{tabular}
\end{table}
\section{Conclusion}
The comparison uses a fixed grid.
\appendix
\section{Additional experiments}
\input{appendix}
\end{document}
`,
);
fs.writeFileSync(
  path.join(paper, "method.tex"),
  String.raw`\section{Methods}
\subsection{Local approximation}
For a twice continuously differentiable function on $[a,b]$, the approximation error on each interval satisfies
\begin{equation}
  \|f-I_h f\|_{\infty}\leq \frac{h^2}{8} \max_{x\in[a,b]}|f''(x)|.
\end{equation}
Here $h$ is the largest distance between two consecutive nodes. This bound separates the influence of the mesh from that of the function.
\subsection{Experimental setup}
We evaluate the interpolant on a dense uniform grid and record the maximum absolute deviation from the reference function.
`,
);
fs.writeFileSync(
  path.join(paper, "appendix.tex"),
  Array.from(
    { length: 17 },
    (_, i) =>
      "\\subsection{Grid " +
      (i + 1) +
      " and sensitivity to the distribution of sample locations}\n\\subsubsection{Boundary conditions and reconstruction error}\nTest data.\n",
  ).join(""),
);
const env = {
  ...process.env,
  REVISEMASTER_DATA_DIR: home,
  REVISEMASTER_TEST: "1",
  REVISEMASTER_TEST_PROJECT: paper,
};
delete env.ELECTRON_RUN_AS_NODE;
const exe = process.env.REVISEMASTER_TEST_EXE;
async function main() {
  const app = await electron.launch({
    executablePath: exe || require("electron"),
    args: exe ? [] : [base],
    cwd: base,
    env,
    timeout: 60000,
  });
  let w,
    errors = [];
  try {
    w = await app.firstWindow({ timeout: 60000 });
    w.setDefaultTimeout(13000);
    w.on("pageerror", (e) => {
      console.error(e);
      errors.push(e.message);
    });
    w.on("console", (msg) => {
      if (msg.type() === "error") console.error(msg.text().slice(0, 250));
    });
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0 });
    });
    const shot = async (name) => {
      await w.evaluate(async () => {
        await document.fonts.ready;
        await Promise.allSettled(
          document
            .getAnimations()
            .filter(
              (animation) =>
                animation.effect.getTiming().iterations !== Infinity,
            )
            .map((animation) => animation.finished),
        );
      });
      return w.screenshot({
        path: path.join(tests, name + ".png"),
        scale: "css",
        animations: "disabled",
      });
    };
    const button = (text) => w.getByRole("button", { name: text, exact: true });
    const cli = async (...args) =>
      JSON.parse(
        (
          await exec(
            process.execPath,
            [
              path.join(base, "build/skills/revisemaster/scripts/agent.mjs"),
              ...args,
              "--session",
              "isolated-chat",
              "--descriptor",
              path.join(home, "bridge.json"),
            ],
            { windowsHide: true },
          )
        ).stdout,
      );
    const source = path.join(paper, "main.tex");
    const atPDF = () =>
      w
        .locator(".textLayer span")
        .filter({ hasText: "compare interpolation" })
        .first();
    await atPDF().waitFor({ timeout: 50000 });
    console.log("PDF loaded");
    for (const [width, height] of [
      [1440, 990],
      [1200, 760],
      [980, 650],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) =>
          BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [width, height],
      );
      await w.waitForFunction((width) => window.innerWidth === width, width);
      await w.evaluate(
        () =>
          new Promise((r) =>
            requestAnimationFrame(() => requestAnimationFrame(r)),
          ),
      );
      const values = await w.evaluate(() => {
        const rows = [
          ...document.querySelectorAll(".chapter>button:first-child"),
        ];
        const last = rows.at(-1),
          outline = document.querySelector(".outline");
        const ok = rows.every((b, i) => {
          const range = document.createRange();
          range.selectNodeContents(b);
          const t = range.getBoundingClientRect(),
            r = b.getBoundingClientRect();
          return (
            t.top >= r.top - 1 &&
            t.bottom <= r.bottom + 1 &&
            (!i || rows[i - 1].getBoundingClientRect().bottom <= r.top + 1)
          );
        });
        outline.scrollTop = outline.scrollHeight;
        const scroll =
          last.getBoundingClientRect().bottom <=
          outline.getBoundingClientRect().bottom + 1;
        outline.scrollTop = 0;
        const headers = [
          ".nav-switch",
          ".rm-pdf-tools",
          ".rm-review > header",
        ].map((s) => document.querySelector(s).getBoundingClientRect());
        return {
          ok,
          aligned: headers.every(
            (h) => Math.abs(h.bottom - headers[0].bottom) < 2,
          ),
          hierarchy:
            parseFloat(
              getComputedStyle(document.querySelector(".navigation h2"))
                .fontSize,
            ) > parseFloat(getComputedStyle(rows[0]).fontSize),
          scroll,
          first: rows[0].innerText,
          count: rows.length,
          overflow: document.body.scrollWidth > innerWidth,
          tools: document.querySelector(".chrome").scrollWidth <= innerWidth,
        };
      });
      console.log(width, values);
      assert.ok(
        values.ok &&
          values.aligned &&
          values.hierarchy &&
          values.scroll &&
          values.tools &&
          values.count > 30 &&
          !values.overflow,
      );
      assert.equal(values.first, "标题");
      await shot("tex-" + width);
    }
    const pdfScroll = w.locator(".rm-pdf-scroll");
    await pdfScroll.focus();
    await w.keyboard.press("Control+f");
    await w.getByLabel("PDF 搜索").fill("interpolation");
    await w.locator(".textLayer .highlight.selected").first().waitFor();
    await w.keyboard.press("Escape");
    assert.equal(await w.getByLabel("PDF 搜索").count(), 0);
    const box = button("框选公式或图表");
    await box.click();
    assert.equal(await box.getAttribute("aria-pressed"), "true");
    await w.keyboard.press("Escape");
    assert.equal(await box.getAttribute("aria-pressed"), "false");
    await pdfScroll.focus();
    await w.keyboard.press("Control+Shift+f");
    const query = w.getByLabel("查找文本");
    await query.fill("compare");
    await w.locator(".result").first().waitFor();
    assert.equal(
      await w.locator(".result mark").first().innerText(),
      "compare",
    );
    const toggleNav = w.getByTitle("切换导航");
    await toggleNav.click();
    await toggleNav.click();
    assert.equal(await query.inputValue(), "compare");
    await button("目录").click();
    const chapters = w.locator(".chapter > button:first-child");
    await chapters.first().focus();
    await w.keyboard.press("ArrowDown");
    assert.ok(
      await chapters.nth(1).evaluate((el) => el === document.activeElement),
    );
    await w.emulateMedia({ reducedMotion: "reduce" });
    assert.equal(
      await button("目录").evaluate(
        (b) => getComputedStyle(b).transitionDuration,
      ),
      "0s",
    );
    await w.emulateMedia({ reducedMotion: "no-preference" });
    await pdfScroll.evaluate((el) => (el.scrollTop = 0));
    const pageText = w.locator('.page[data-page-number="1"] .textLayer');
    const raw = await pageText.evaluate((layer) => {
      const spans = Array.from(
        layer.querySelectorAll("span:not(.markedContent)"),
      );
      const start = spans.find((el) => el.textContent.includes("Consider"));
      const end = spans.find((el) => el.textContent.includes("Methods"));
      if (!start || !end)
        throw Error("Introduction missing from PDF text layer");
      const range = document.createRange();
      range.setStart(start, 0);
      range.setEndBefore(end);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      const text = selection.toString().trim();
      start.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      return text;
    });
    assert.match(
      raw,
      /[\r\n]/,
      "The selected PDF paragraph spans physical lines",
    );
    const excerpt = w.locator(".rr-quote > p").first();
    await excerpt.waitFor();
    const reflowed = await excerpt.textContent();
    assert.doesNotMatch(reflowed, /[\r\n]/);
    const paragraph = fs
      .readFileSync(source, "utf8")
      .split("\n")
      .find((line) => line.startsWith("Consider "));
    assert.ok(
      reflowed.startsWith(paragraph),
      "The displayed text matches the source paragraph",
    );
    // Trigger the chapter without a pointer down, which would clear the native
    // selection before the reader could handle it.
    await button("Conclusion").evaluate((el) => el.click());
    await w.waitForFunction(
      () => document.querySelector(".rm-pdf-scroll").scrollTop > 50,
    );
    assert.ok(await w.evaluate(() => window.getSelection().isCollapsed));
    assert.equal(
      await pdfScroll.locator(".rm-sync-flash, .rm-pdf-box").count(),
      0,
    );
    assert.equal(await excerpt.textContent(), reflowed);
    await w.getByTitle("定位到原文").click();
    await pdfScroll.locator(".rm-pdf-box").first().waitFor();
    await chapters.first().click();
    await pdfScroll
      .locator(".rm-pdf-box")
      .first()
      .waitFor({ state: "detached" });
    await w.getByTitle("移除此处").click();
    await excerpt.waitFor({ state: "detached" });
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setContentSize(1440, 970),
    );
    await cli("connect", "--client", "antigravity");
    await button("Agent").click();
    await w.getByLabel("选择聊天工具").selectOption("antigravity");
    assert.match(await w.getByLabel("连接指令", {exact:true}).inputValue(), /^\/revisemaster .*--client antigravity/);
    await button("安装或更新").click();
    await w.locator("pre.copyable").waitFor();
    const installed = path.join(
      home,
      "test-skills",
      "revisemaster",
      "scripts",
      "agent.mjs",
    );
    assert.ok(fs.existsSync(installed));
    if (exe) {
      const result = await exec(
        exe,
        [
          installed,
          "status",
          "--session",
          "isolated-chat",
          "--descriptor",
          path.join(home, "bridge.json"),
        ],
        { env: { ...env, ELECTRON_RUN_AS_NODE: "1" }, windowsHide: true },
      );
      assert.ok(JSON.parse(result.stdout).connected);
    }
    await button("授权读取").click();
    await w.getByText("已授权当前项目").waitFor();
    await w.locator("dialog[open] header button").first().click();
    await atPDF().waitFor();
    await atPDF().evaluate((el) => {
      const node = el.firstChild,
        range = document.createRange();
      range.selectNodeContents(node);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    });
    await w.locator(".rr-quote").first().waitFor();
    await w
      .getByLabel("修订要求")
      .fill("改用更准确的动词，同步调整结论中的说法。");
    await button("添加批注").click();
    await w.getByRole("button", { name: /发送批注/ }).click();
    const out = path.join(root, "job.json");
    await cli("wait", "--out", out, "--timeout", "5");
    const task = JSON.parse(fs.readFileSync(out)),
      job = task.job || task;
    await w.getByText("原聊天已领取").waitFor();
    await cli("inspect", "--job", job.id);
    await cli("read", "--snapshot", job.snapshot, "--path", "main.tex");
    await w.getByText("已读 1 个文件").waitFor();
    await cli("progress", "--job", job.id, "--stage", "drafting");
    await w.getByText("正在起草方案").waitFor();
    await w.getByText(/最近读取|已读 1 个文件 · main.tex/).waitFor();
    await shot("review-progress");
    const variants = ["突出评价方法", "概括比较对象", "说明网格设置"].map(
      (title, i) => ({
        title,
        reason: "明确说明所用网格及评价对象，保持摘要与结论表述一致。",
        edits: [
          {
            path: "main.tex",
            before: original,
            after: [
              after,
              "We compare several approaches to interpolation.",
              "All rules use the same evaluation grid.",
            ][i],
          },
          {
            path: "main.tex",
            before: "The comparison uses a fixed grid.",
            after: "All rules are evaluated on the same grid.",
          },
        ],
      }),
    );
    const file = path.join(root, "proposals.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ notes: [{ noteId: job.notes[0].id, variants }] }),
    );
    await cli("propose", "--job", job.id, "--file", file);
    await w.locator(".rr-options").waitFor();
    await w.getByText("本次批注").waitFor();
    assert.equal(
      await w
        .locator(".rr-quote p")
        .first()
        .evaluate((el) => getComputedStyle(el).textAlign),
      "justify",
    );
    await shot("review-ready");
    await w.getByTitle("查看本批审阅记录").click();
    await button("复制审阅记录").waitFor();
    assert.match(await w.locator(".rr-reference").first().textContent(), /main.tex/);
    await w.locator(".rr-index > button").first().click();
    const widthBefore = await w
      .locator(".rm-review")
      .evaluate((el) => el.clientWidth);
    await w.getByTitle("加宽修订栏").click();
    assert.ok(
      (await w.locator(".rm-review").evaluate((el) => el.clientWidth)) >
        widthBefore,
    );
    await shot("review-wide");
    await w.getByTitle("还原宽度").click();
    await button("对照原文").click();
    await w
      .getByLabel("编辑方案 1", { exact: true })
      .fill(after.replace("common", "shared"));
    const options = w.locator(".rr-options button");
    await options.first().focus();
    await w.keyboard.press("ArrowDown");
    assert.equal(await options.nth(1).getAttribute("aria-pressed"), "true");
    await w.keyboard.press("ArrowUp");
    assert.equal(await options.first().getAttribute("aria-pressed"), "true");
    const proposal = w.getByLabel("编辑方案 1", { exact: true });
    assert.equal(
      await proposal.inputValue(),
      after.replace("common", "shared"),
    );
    await w.locator(".rr-diff ins").first().waitFor();
    await w.locator(".rr-diff del").first().waitFor();
    for (const [width, height] of [
      [980, 650],
      [1200, 760],
      [1440, 970],
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) =>
          BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [width, height],
      );
      await w.waitForFunction((width) => window.innerWidth === width, width);
      assert.ok(
        await w.evaluate(() => {
          const scroll = document.querySelector(".rr-scroll");
          const button = document.querySelector(".rr-actions .rr-primary");
          const top = button.getBoundingClientRect().top;
          scroll.scrollTop = scroll.scrollHeight;
          const r = button.getBoundingClientRect();
          scroll.scrollTop = 0;
          return (
            r.top === top &&
            r.top >= scroll.getBoundingClientRect().bottom - 1 &&
            r.bottom <= innerHeight &&
            r.right <= innerWidth &&
            scroll.scrollWidth <= scroll.clientWidth
          );
        }),
        "Pinned proposal controls at " + width,
      );
      if (width === 980) await shot("review-narrow");
    }
    await proposal.focus();
    const radio = w.locator(".rm-review input[type=radio]:enabled");
    if (await radio.count()) await radio.first().check();
    await shot("review-tex");
    await button("试编译").click();
    await w.getByText(/试编译预览/).waitFor({ timeout: 40000 });
    assert.ok(fs.readFileSync(source, "utf8").includes(original));
    await w.getByRole("button", { name: /采纳全部/ }).click();
    await w.waitForFunction(async () => {
      const r = await window.reviseMaster.invoke("read", { file: "main.tex" });
      return r.value.includes("shared grid");
    });
    await w.getByTitle("打开或收起源码").click();
    await w.locator(".cm-content").first().waitFor();
    await w.locator(".cm-content").first().focus();
    await w.keyboard.press("Control+End");
    await w.keyboard.type("% Edited in the source pane");
    await w.keyboard.press("Control+s");
    await w.waitForFunction(async () => {
      const r = await window.reviseMaster.invoke("read", { file: "main.tex" });
      return r.value.includes("Edited in the source pane");
    });
    await shot("source-tex");
    await w.getByTitle("收起源码", { exact: true }).click();
    await w.getByRole("button", { name: /集中反馈/ }).click();
    const feedbackFile = path.join(root, "feedback.json");
    await cli("wait", "--out", feedbackFile, "--timeout", "5");
    const result = JSON.parse(fs.readFileSync(feedbackFile));
    assert.equal((result.job || result).kind, "decisions");
    await cli(
      "complete",
      "--job",
      (result.job || result).id,
      "--summary",
      "Received",
    );
    await button("版本").click();
    await w
      .locator('dialog.rm-history .rh-body[aria-busy="false"] .rh-row')
      .first()
      .waitFor();
    await shot("history-tex");
    await w.keyboard.press("Escape");
    await w.getByTitle("新建批注").click();
    await w.getByLabel("修订要求").fill("核对术语。");
    await button("添加并发送 1").waitFor();
    await w.keyboard.press("Control+Shift+Enter");
    await w.getByText("等待原聊天领取").waitFor();
    const follow = await cli("wait", "--timeout", "5");
    assert.equal(follow.job.notes[0].text, "核对术语。");
    await cli("fail", "--job", follow.job.id, "--error", "测试中断");
    await w.getByText("测试中断").waitFor();
    await button("重试整批").click();
    await w.getByText("等待原聊天领取").waitFor();
    await w.keyboard.press("Control+k");
    const jump = w.getByRole("combobox", { name: "快速查找" });
    await jump.waitFor();
    assert.ok(await jump.evaluate((el) => el === document.activeElement));
    await jump.fill("项目文献");
    await w.keyboard.press("Enter");
    await w.getByRole("dialog", { name: /文献/ }).waitFor();
    await w.keyboard.press("Escape");
    await button("快速跳转").click();
    await jump.fill("main.tex");
    assert.equal(
      await w.locator("#jump-list [aria-selected=true] span").innerText(),
      "main.tex",
    );
    await shot("quick-jump");
    await w.keyboard.press("Escape");
    await w.keyboard.press("Control+Shift+f");
    await query.fill("spacing");
    await w.locator(".result").filter({ hasText: "spacing" }).first().click();
    await w.locator(".cm-selectionBackground, .cm-content").first().waitFor();
    assert.deepEqual(errors, []);
    console.log("UI revision round trip OK", root);
  } catch (e) {
    if (w && !w.isClosed()) {
      console.error((await w.locator("body").innerText()).slice(-1400));
      await w.screenshot({ path: path.join(tests, "failure.png") });
    }
    throw e;
  } finally {
    await app.close();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
