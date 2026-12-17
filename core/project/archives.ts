import fs from "node:fs";
import path from "node:path";
import AdmZip from "adm-zip";
import { Project, hash, type Snapshot } from "../history/project.ts";
import { emptyDir, validName, safePath, pathKey } from "./paths.ts";

const maxSize = 1024 ** 3;
const checkSize = (n: number, count: number) => {
  if (!Number.isSafeInteger(n) || n > maxSize || count > 50000)
    throw Error("压缩包超过 1 GB 或 50000 个文件的限制");
};
function checkTree(names: string[]) {
  const paths = new Set(names.map(pathKey));
  if (paths.size !== names.length) throw Error("压缩包包含重复文件");
  for (const name of paths) {
    for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) {
      if (paths.has(name.slice(0, i))) throw Error("文件名与目录冲突：" + name);
    }
  }
}
function readArchive(file: string) {
  checkSize(fs.statSync(file).size, 1);
  const archive = new AdmZip(file);
  const list: Record<string, Buffer> = Object.create(null);
  const seen = new Set<string>();
  let bytes = 0;
  for (const item of archive.getEntries()) {
    const name = item.entryName.replace(/\\/g, "/").replace(/\/$/, "");
    validName(name);
    if (((item.attr >>> 16) & 0xf000) === 0xa000 || seen.has(pathKey(name)))
      throw Error("压缩包存在链接或重名文件：" + name);
    seen.add(pathKey(name));
    checkSize((bytes += item.header.size), seen.size);
    if (!item.isDirectory) {
      const data = item.getData();
      if (data.length !== item.header.size)
        throw Error("压缩文件损坏：" + name);
      list[name] = data;
    }
  }
  checkTree(Object.keys(list));
  return list;
}
export function extractZip(source: string, destination: string) {
  const files = readArchive(source);
  if (
    Object.hasOwn(files, "workspace.json") &&
    !Object.keys(files).some((f) => f.endsWith(".tex"))
  )
    throw Error("工作台备份请使用「恢复备份」导入");
  emptyDir(destination);
  for (const [file, data] of Object.entries(files)) {
    const out = safePath(destination, file);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data, { flag: "wx" });
  }
}
export function zipFiles(destination: string, files: Record<string, Buffer>) {
  const archive = new AdmZip();
  checkTree(Object.keys(files));
  let size = 0;
  const names = new Set<string>();
  for (const [file, data] of Object.entries(files)) {
    validName(file);
    names.add(pathKey(file));
    checkSize((size += data.length), names.size);
    archive.addFile(file, data);
  }
  const bytes = archive.toBuffer();
  checkSize(bytes.length, names.size);
  fs.writeFileSync(destination, bytes, { flag: "wx", flush: true });
}
export function backup(project: Project, destination: string, extra?: any) {
  project.snapshot("备份前");
  const rows = project.list(true).reverse();
  const files: Record<string, Buffer> = Object.create(null);
  const review = path.join(project.dataDir, "review.json");
  if (fs.existsSync(review)) files["review.json"] = fs.readFileSync(review);
  files["workspace.json"] = Buffer.from(
    JSON.stringify({
      format: "ReviseMaster",
      version: 1,
      days: project.days(),
      rows,
      extra,
    }),
  );
  let count = Object.keys(files).length,
    size = Object.values(files).reduce((n, b) => n + b.length, 0);
  for (const s of rows)
    for (const sha of [
      ...Object.values(s.manifest),
      ...Object.values(s.attachments),
    ]) {
      if (files["objects/" + sha]) continue;
      checkSize((size += fs.statSync(project.objectPath(sha)).size), ++count);
      files["objects/" + sha] = project.bytes(sha);
    }
  zipFiles(destination, files);
}
export function restoreBackup(
  source: string,
  destination: string,
  dataDir: string,
) {
  const files = readArchive(source);
  const info = JSON.parse(files["workspace.json"]?.toString() || "{}");
  if (
    info.format !== "ReviseMaster" ||
    info.version !== 1 ||
    !Array.isArray(info.rows) ||
    !info.rows.length
  )
    throw Error("无效的工作台备份");
  const hashes = new Set<string>(),
    ids = new Set<string>();
  for (const s of info.rows as Snapshot[]) {
    if (
      !/^[0-9a-f-]{36}$/.test(s.id) ||
      ids.has(s.id) ||
      typeof s.label !== "string" ||
      !Number.isSafeInteger(s.created) ||
      ![s.named, s.visible, s.pinned].every((v) => v === 0 || v === 1)
    )
      throw Error("历史记录无效");
    ids.add(s.id);
    const names = Object.keys(s.manifest);
    names.forEach(validName);
    checkTree(names);
    for (const sha of [
      ...Object.values(s.manifest),
      ...Object.values(s.attachments),
    ]) {
      if (hashes.has(sha)) continue;
      if (
        !/^[a-f0-9]{64}$/.test(sha) ||
        !files["objects/" + sha] ||
        hash(files["objects/" + sha]) !== sha
      )
        throw Error("历史对象损坏");
      hashes.add(sha);
    }
  }
  emptyDir(destination);
  emptyDir(dataDir);
  const project = new Project(destination, dataDir);
  try {
    project.setDays(info.days);
    for (const sha of hashes)
      fs.writeFileSync(project.objectPath(sha), files["objects/" + sha], {
        flag: "wx",
      });
    for (const s of info.rows) project.importRow(s);
    project.materialize(project.head()!, destination);
    if (files["review.json"])
      fs.writeFileSync(
        path.join(dataDir, "review.json"),
        files["review.json"],
        { flag: "wx" },
      );
    return info.extra;
  } finally {
    project.close();
  }
}
