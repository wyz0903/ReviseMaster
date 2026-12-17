import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const base = path.resolve(
  fileURLToPath(new URL("../dist-git", import.meta.url)),
);
const input =
  process.env.REVISEMASTER_GIT_ROOT ||
  path.join(process.env.ProgramFiles || "C:/Program Files", "Git");
const bin = path.join(input, "mingw64", "bin");
const files = new Set(["git.exe"]);
fs.mkdirSync(path.join(base, "cmd"), { recursive: true });
// Include Git's built-in local commands and their transitive DLLs, not credentials or user settings.
for (const name of files) {
  const source = path.join(bin, name);
  const destination = path.join(base, "cmd", name);
  if (
    !fs.existsSync(destination) ||
    !fs.readFileSync(source).equals(fs.readFileSync(destination))
  ) {
    fs.copyFileSync(source, destination);
  }
  const image = fs.readFileSync(source, "latin1");
  for (const match of image.matchAll(/([\w+.-]+\.dll)\x00/gi)) {
    if (fs.existsSync(path.join(bin, match[1]))) files.add(match[1]);
  }
}
fs.copyFileSync(
  path.join(input, "LICENSE.txt"),
  path.join(base, "LICENSE.txt"),
);
fs.cpSync(
  path.join(input, "mingw64", "share", "licenses"),
  path.join(base, "licenses"),
  { recursive: true },
);
const git = path.join(base, "cmd", "git.exe");
const version = execFileSync(git, ["--version"], {
  env: { SystemRoot: process.env.SystemRoot, PATH: "" },
  encoding: "utf8",
  windowsHide: true,
}).trim();
fs.writeFileSync(
  path.join(base, "SOURCE.txt"),
  [
    version,
    "Git for Windows",
    "https://github.com/git-for-windows/git/releases/tag/v" + version.slice(12),
    "https://github.com/git-for-windows/MSYS2-packages",
    "https://github.com/git-for-windows/MINGW-packages",
    "",
  ].join("\n"),
);
console.log(version, "bundled for local operations");
