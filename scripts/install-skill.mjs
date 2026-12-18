import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "skills", "revisemaster");
const args = process.argv.slice(2);
const build = args.includes("--build");
const bundle = path.join(root, "build", "skills", "revisemaster");
const packed = fs.existsSync(path.join(source, "references", "agent-usage.md"));
const input = (f) => fs.readFileSync(path.join(source, f), "utf8");
let helper = input("scripts/agent.mjs");
const pkgFile = path.join(root, "package.json");
if (!packed && fs.existsSync(pkgFile)) {
  const pkgVersion = JSON.parse(fs.readFileSync(pkgFile, "utf8")).version;
  if (typeof pkgVersion === "string" && pkgVersion.trim()) {
    helper = helper.replace(
      /const appVersion\s*=\s*"[^"]+";/,
      `const appVersion = ${JSON.stringify(pkgVersion.trim())};`,
    );
  }
}
const version = Number(helper.match(/const protocol\s*=\s*(\d+)/)?.[1]);
if (!version) throw Error("Missing connector protocol version.");
const files = {
  "SKILL.md": input("SKILL.md").replace(
    "../../docs/agent-usage.md",
    "references/agent-usage.md",
  ),
  "scripts/agent.mjs": helper,
  "references/agent-usage.md": packed
    ? input("references/agent-usage.md")
    : fs.readFileSync(path.join(root, "docs", "agent-usage.md"), "utf8"),
};
function install(destination) {
  const parent = path.dirname(destination);
  if (
    path.basename(destination) !== "revisemaster" ||
    path.resolve(destination) === path.resolve(source)
  )
    throw Error("Expected a standalone revisemaster installation directory.");
  const has = fs.existsSync(destination);
  if (has) {
    const stat = fs.lstatSync(destination);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw Error("Installation directory cannot be a link or a regular file.");
    const current = path.join(destination, "scripts", "agent.mjs");
    const other = fs.existsSync(current)
      ? Number(
          fs
            .readFileSync(current, "utf8")
            .match(/const protocol\s*=\s*(\d+)/)?.[1],
        )
      : 0;
    if (!build && other > version)
      throw Error(
        "This skill uses a newer protocol. Update the desktop application first.",
      );
    const tree = fs.readdirSync(destination, {
      recursive: true,
      withFileTypes: true,
    });
    if (
      tree.length === 5 &&
      tree.every((f) => !f.isSymbolicLink()) &&
      Object.entries(files).every(
        ([f, value]) =>
          fs.existsSync(path.join(destination, f)) &&
          fs.readFileSync(path.join(destination, f), "utf8") === value,
      )
    ) {
      console.log("Current protocol " + version + " · " + destination);
      return;
    }
  }
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, ".revisemaster-stage-"));
  for (const [file, content] of Object.entries(files)) {
    const full = path.join(stage, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content);
  }
  const backup = path.join(
    path.dirname(parent),
    "revisemaster-skill-backups",
    Date.now() + "-" + randomUUID(),
  );
  if (has) {
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.renameSync(destination, backup);
  }
  try {
    fs.renameSync(stage, destination);
  } catch (error) {
    if (has && !fs.existsSync(destination)) fs.renameSync(backup, destination);
    throw error;
  }
  if (has && !build) console.log("Previous files retained at " + backup);
  console.log("Installed protocol " + version + " · " + destination);
}
if (build) install(bundle);
else if (args[0] === "--target" && args[1]) install(path.resolve(args[1]));
else if (args.length) throw Error("Use --build or --target PATH/revisemaster.");
else {
  install(
    path.join(
      process.env.CODEX_HOME || path.join(os.homedir(), ".codex"),
      "skills",
      "revisemaster",
    ),
  );
  install(
    path.join(
      process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"),
      "skills",
      "revisemaster",
    ),
  );
  const geminiConfig = path.join(os.homedir(), ".gemini", "config");
  if (fs.existsSync(geminiConfig)) {
    install(path.join(geminiConfig, "skills", "revisemaster"));
  }
}
