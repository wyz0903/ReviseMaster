import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type {
  UpdateAsset,
  UpdateCheckResult,
  UpdateDownloadResult,
} from "../contracts/workspace.ts";

export type { UpdateAsset, UpdateCheckResult, UpdateDownloadResult };

export const UPDATE_TOOL = "ReviseMaster" as const;
export const UPDATE_REPO = "wyz0903/ReviseMaster" as const;
export const RELEASES_PAGE_URL =
  "https://github.com/wyz0903/ReviseMaster/releases";
export const LATEST_RELEASE_API_URL =
  "https://api.github.com/repos/wyz0903/ReviseMaster/releases/latest";
export const DEFAULT_UPDATE_TIMEOUT_MS = 10000;
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 180000;

export type ParsedSemVer = {
  major: number;
  minor: number;
  patch: number;
  prerelease: string[];
};

const SEMVER_RE =
  /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemVer(input: string | null | undefined): ParsedSemVer | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  const match = SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const prerelease = match[4] ? match[4].split(".") : [];
  for (const part of prerelease) {
    if (/^0\d+$/.test(part)) return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  };
}

export function normalizeVersion(input: string | null | undefined): string | null {
  const parsed = parseSemVer(input);
  if (!parsed) return null;
  const core = `${parsed.major}.${parsed.minor}.${parsed.patch}`;
  return parsed.prerelease.length
    ? `${core}-${parsed.prerelease.join(".")}`
    : core;
}

export function compareSemVer(
  a: string | null | undefined,
  b: string | null | undefined,
): -1 | 0 | 1 | null {
  const left = parseSemVer(a);
  const right = parseSemVer(b);
  if (!left || !right) return null;
  for (const key of ["major", "minor", "patch"] as const) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  const lp = left.prerelease;
  const rp = right.prerelease;
  if (!lp.length && !rp.length) return 0;
  if (!lp.length) return 1;
  if (!rp.length) return -1;
  const len = Math.max(lp.length, rp.length);
  for (let i = 0; i < len; i++) {
    if (i >= lp.length) return -1;
    if (i >= rp.length) return 1;
    const li = lp[i];
    const ri = rp[i];
    if (li === ri) continue;
    const lNum = /^\d+$/.test(li);
    const rNum = /^\d+$/.test(ri);
    if (lNum && rNum) return Number(li) > Number(ri) ? 1 : -1;
    if (lNum !== rNum) return lNum ? -1 : 1;
    return li > ri ? 1 : -1;
  }
  return 0;
}

export function isNewerVersion(
  candidate: string | null | undefined,
  current: string | null | undefined,
): boolean {
  return compareSemVer(candidate, current) === 1;
}

export function isTrustedReleasePageUrl(rawUrl: string | null | undefined): boolean {
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      !parsed.username && !parsed.password && !parsed.port &&
      parsed.hostname === "github.com" &&
      (parsed.pathname === "/wyz0903/ReviseMaster" ||
        parsed.pathname.startsWith("/wyz0903/ReviseMaster/"))
    );
  } catch {
    return false;
  }
}

export function isTrustedDownloadUrl(rawUrl: string | null | undefined): boolean {
  if (!isTrustedReleasePageUrl(rawUrl)) return false;
  return /^\/wyz0903\/ReviseMaster\/releases\/download\/[^/]+\/[^/]+$/.test(new URL(rawUrl!).pathname);
}

function safeAssetName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (
    !trimmed ||
    trimmed === "." ||
    trimmed === ".." ||
    /[\\/:*?"<>|\x00-\x1f]/.test(trimmed)
  )
    return null;
  return trimmed;
}

function emptyResult(currentVersion: string, error?: string): UpdateCheckResult {
  return {
    tool: UPDATE_TOOL,
    repo: UPDATE_REPO,
    currentVersion: normalizeVersion(currentVersion) || currentVersion,
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: RELEASES_PAGE_URL,
    publishedAt: null,
    notes: "",
    assets: [],
    ...(error ? { error } : {}),
  };
}

export function parseReleasePayload(
  payload: unknown,
  currentVersion: string,
): UpdateCheckResult {
  if (!payload || typeof payload !== "object") {
    return emptyResult(currentVersion, "更新信息格式无效。");
  }
  const data = payload as Record<string, unknown>;
  const latestVersion = normalizeVersion(
    typeof data.tag_name === "string"
      ? data.tag_name
      : typeof data.name === "string"
        ? data.name
        : null,
  );
  const releaseUrl = isTrustedReleasePageUrl(
    typeof data.html_url === "string" ? data.html_url : null,
  )
    ? (data.html_url as string)
    : RELEASES_PAGE_URL;
  const publishedAt =
    typeof data.published_at === "string" && data.published_at.trim()
      ? data.published_at.trim()
      : null;
  const notes = typeof data.body === "string" ? data.body.trim() : "";
  const rawAssets = Array.isArray(data.assets) ? data.assets : [];
  const assets: UpdateAsset[] = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== "object") continue;
    const asset = item as Record<string, unknown>;
    const name = safeAssetName(asset.name);
    const downloadUrl =
      typeof asset.browser_download_url === "string"
        ? asset.browser_download_url.trim()
        : "";
    const size =
      typeof asset.size === "number" && Number.isFinite(asset.size) && asset.size >= 0
        ? asset.size
        : 0;
    if (!name || !/^https?:\/\//i.test(downloadUrl)) continue;
    assets.push({
      name,
      downloadUrl,
      size,
      ...(typeof asset.content_type === "string"
        ? { contentType: asset.content_type }
        : {}),
    });
  }
  const draft = data.draft === true;
  const prerelease = data.prerelease === true;
  const normalizedCurrent = normalizeVersion(currentVersion) || currentVersion;
  return {
    tool: UPDATE_TOOL,
    repo: UPDATE_REPO,
    currentVersion: normalizedCurrent,
    latestVersion,
    updateAvailable:
      !draft && !prerelease && isNewerVersion(latestVersion, normalizedCurrent),
    releaseUrl,
    publishedAt,
    notes,
    assets,
  };
}

export type CheckUpdateOptions = {
  fetchImpl?: typeof fetch;
  apiUrl?: string;
  timeoutMs?: number;
};

export async function checkForUpdate(
  currentVersion: string,
  options: CheckUpdateOptions = {},
): Promise<UpdateCheckResult> {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const apiUrl = options.apiUrl ?? LATEST_RELEASE_API_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_UPDATE_TIMEOUT_MS;
  const normalizedCurrent = normalizeVersion(currentVersion) || currentVersion;
  try {
    const res = await fetchImpl(apiUrl, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": `${UPDATE_TOOL}/${normalizedCurrent}`,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) {
      return emptyResult(normalizedCurrent, "当前仓库尚未发布正式版本。");
    }
    if (!res.ok) {
      return emptyResult(
        normalizedCurrent,
        `检查更新失败（HTTP ${res.status}）。`,
      );
    }
    const payload = await res.json();
    return parseReleasePayload(payload, normalizedCurrent);
  } catch {
    return emptyResult(normalizedCurrent, "无法连接更新服务，请检查网络连接。");
  }
}

export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    const hash = match[1].toLowerCase();
    let name = match[2].trim();
    if (
      (name.startsWith('"') && name.endsWith('"')) ||
      (name.startsWith("'") && name.endsWith("'"))
    ) {
      name = name.slice(1, -1);
    }
    name = name.replace(/^\.\//, "");
    const base = path.posix.basename(name.replace(/\\/g, "/"));
    map.set(name, hash);
    map.set(base, hash);
    map.set(base.toLowerCase(), hash);
  }
  return map;
}

export function selectWindowsExeAsset(assets: UpdateAsset[]): UpdateAsset | null {
  const exes = assets.filter((a) => /\.exe$/i.test(a.name));
  if (!exes.length) return null;
  return (
    exes.find((a) => /^revisemaster.*setup.*\.exe$/i.test(a.name)) ||
    exes.find((a) => /setup.*\.exe$/i.test(a.name)) ||
    exes.find((a) => /^revisemaster/i.test(a.name)) ||
    exes[0]
  );
}

export function selectSha256SumsAsset(assets: UpdateAsset[]): UpdateAsset | null {
  return (
    assets.find((a) => a.name.toLowerCase() === "sha256sums.txt") || null
  );
}

export function selectSkillAsset(assets: UpdateAsset[]): UpdateAsset | null {
  return (
    assets.find((a) => a.name.toLowerCase() === "revisemaster.skill") ||
    assets.find((a) => /\.skill$/i.test(a.name)) ||
    null
  );
}

async function fileSha256(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = fs.createReadStream(filePath);
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

function chooseDestination(downloadsDir: string, fileName: string): string {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  let candidate = path.join(downloadsDir, fileName);
  for (let i = 1; i <= 999 && fs.existsSync(candidate); i++) {
    candidate = path.join(downloadsDir, `${stem} (${i})${ext}`);
  }
  if (fs.existsSync(candidate)) throw Error("下载目录中同名文件过多。");
  return candidate;
}

export type DownloadUpdateOptions = {
  downloadsDir: string;
  currentVersion: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  allowInsecureForTest?: boolean;
};

export async function downloadUpdateAsset(
  result: UpdateCheckResult,
  options: DownloadUpdateOptions,
): Promise<UpdateDownloadResult> {
  const exeAsset = selectWindowsExeAsset(result.assets);
  if (!exeAsset) throw Error("最新发行版中未找到 Windows 可执行文件。");
  const safeName = safeAssetName(exeAsset.name);
  if (!safeName || !/\.exe$/i.test(safeName)) {
    throw Error("安装包文件名无效。");
  }
  if (!options.allowInsecureForTest && !isTrustedDownloadUrl(exeAsset.downloadUrl)) {
    throw Error("不受信任的下载地址。");
  }
  if (!Number.isSafeInteger(exeAsset.size) || exeAsset.size <= 0) {
    throw Error("缺少有效的安装包大小。");
  }
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DOWNLOAD_TIMEOUT_MS;
  const userAgent = `${UPDATE_TOOL}/${normalizeVersion(options.currentVersion) || options.currentVersion}`;

  let expectedHash: string | undefined;
  const sumsAsset = selectSha256SumsAsset(result.assets);
  if (
    sumsAsset &&
    (options.allowInsecureForTest || isTrustedDownloadUrl(sumsAsset.downloadUrl))
  ) {
    const sumsRes = await fetchImpl(sumsAsset.downloadUrl, {
      method: "GET",
      headers: { "User-Agent": userAgent },
      signal: AbortSignal.timeout(DEFAULT_UPDATE_TIMEOUT_MS),
    });
    if (!sumsRes.ok) {
      throw Error(`无法下载校验文件 SHA256SUMS.txt（HTTP ${sumsRes.status}）。`);
    }
    const sums = parseSha256Sums(await sumsRes.text());
    expectedHash =
      sums.get(safeName) ?? sums.get(safeName.toLowerCase());
  }

  if (!expectedHash) throw Error("缺少安装包的 SHA-256 校验值，已取消下载。");
  fs.mkdirSync(options.downloadsDir, { recursive: true });
  const existingPath = path.join(options.downloadsDir, safeName);
  if (fs.existsSync(existingPath) && fs.statSync(existingPath).size === exeAsset.size) {
    const existingHash = await fileSha256(existingPath);
    if (existingHash === expectedHash) {
      return {
        filePath: existingPath,
        fileName: safeName,
        size: fs.statSync(existingPath).size,
        sha256: existingHash,
        verified: true,
      };
    }
  }

  const res = await fetchImpl(exeAsset.downloadUrl, {
    method: "GET",
    headers: { "User-Agent": userAgent },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok || !res.body) {
    throw Error(`下载新版安装包失败（HTTP ${res.status}）。`);
  }

  const tempPath = path.join(
    options.downloadsDir,
    `.${safeName}.${randomUUID()}.part`,
  );
  const hash = createHash("sha256");
  let size = 0;
  const reader = res.body.getReader();
  const expectedSize = exeAsset.size;
  async function* chunks() {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      size += value.byteLength;
      if (size > expectedSize) throw Error("安装包大小超出发布记录。");
      hash.update(value);
      yield value;
    }
  }
  try {
    await fs.promises.writeFile(tempPath, chunks(), { flag: "wx" });
    if (size !== expectedSize) throw Error("安装包下载不完整。");
    const actualHash = hash.digest("hex");
    if (actualHash !== expectedHash) {
      throw Error("安装包 SHA-256 校验失败，已取消保存。");
    }
    const targetPath = chooseDestination(options.downloadsDir, safeName);
    // Publish the verified file without replacing a concurrent download.
    try {
      await fs.promises.link(tempPath, targetPath);
    } catch (e: any) {
      if (e.code === "EEXIST") throw e;
      await fs.promises.copyFile(tempPath, targetPath, fs.constants.COPYFILE_EXCL);
    }
    return {
      filePath: targetPath,
      fileName: path.basename(targetPath),
      size,
      sha256: actualHash,
      verified: true,
    };
  } finally {
    await reader.cancel().catch(() => {});
    await fs.promises.rm(tempPath, { force: true });
  }
}
