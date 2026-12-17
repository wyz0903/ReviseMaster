import fs from "node:fs";
import path from "node:path";

const reserved =
  /^(?:\.git|\.svn|\.hg|\.revisemaster|node_modules|(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$)(?:\..*)?)$/i;
const temporary = /^\.rm-write-[a-f0-9-]+$/i;
const generated =
  /(?:\.synctex(?:\.gz)?(?:\(busy\))?|\.run\.xml|\.(?:aux|bcf|blg|fdb_latexmk|fls|glo|glg|gls|idx|ilg|ind|lof|log|lot|nav|out|snm|toc|vrb|xdv))$/i;
export const isGenerated = (file: string) => generated.test(file);

export function validName(name: string) {
  if (
    !name ||
    name.length > 4096 ||
    name
      .split("/")
      .some(
        (part) =>
          !part ||
          /[\x00-\x1f\\:*?"<>|]|[. ]$/.test(part) ||
          reserved.test(part) ||
          temporary.test(part) ||
          /^(?:git|revisem)~\d+$/i.test(part),
      )
  )
    throw Error("不允许访问此项目路径：" + name);
}

export function safePath(root: string, file: string): string {
  validName(file);
  let current = path.resolve(root);
  for (const part of file.split("/")) {
    current = path.join(current, part);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) throw Error("不能通过链接访问项目外部：" + file);
    if (st && !st.isDirectory() && !st.isFile())
      throw Error("不支持的路径：" + file);
  }
  return current;
}

export function projectFiles(root: string): string[] {
  const files: string[] = [];
  function walk(rel: string) {
    for (const ent of fs.readdirSync(path.join(root, rel), {
      withFileTypes: true,
    })) {
      if (
        ent.isSymbolicLink() ||
        reserved.test(ent.name) ||
        temporary.test(ent.name)
      )
        continue;
      const item = rel + ent.name;
      if (ent.isDirectory()) walk(item + "/");
      else if (ent.isFile() && !generated.test(item)) {
        validName(item);
        files.push(item);
      }
    }
  }
  walk("");
  return files.sort();
}

export function emptyDir(root: string) {
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink() || fs.readdirSync(root).length)
    throw Error("请选择空目录");
}

export function pathKey(name: string) {
  return name.toLowerCase();
}
