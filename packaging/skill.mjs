import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import AdmZip from "adm-zip";

const root = fileURLToPath(new URL("../", import.meta.url));
const source = path.join(root, "build", "skills", "revisemaster");
const releaseDir = path.join(root, "release");
const output = path.join(releaseDir, "revisemaster.skill");

if (!fs.existsSync(path.join(source, "SKILL.md"))) {
  throw Error("Built skill directory missing. Run npm run build first.");
}

fs.mkdirSync(releaseDir, { recursive: true });
const zip = new AdmZip();
zip.addLocalFolder(source, "revisemaster");
zip.writeZip(output);
console.log("Packaged skill archive:", output);
