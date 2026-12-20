#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parseArgs } from "node:util";
const protocol = 2;
const appVersion = "1.3.0";
const repo = "wyz0903/ReviseMaster";
const releasesPage = "https://github.com/" + repo + "/releases";
const latestApi = "https://api.github.com/repos/" + repo + "/releases/latest";
const commands = {
  connect: "--client claude-code|claude-desktop|codex-desktop|antigravity|other",
  status: "",
  "check-update": "[--session CHAT_ID]",
  open: "--path ABS_PROJECT",
  inspect: "[--snapshot ID | --job ID]",
  read: "--snapshot ID --path RELATIVE_FILE [--out ABS_FILE]",
  wait: "[--out ABS_FILE] [--timeout 600]",
  progress: "--job ID --stage drafting|checking",
  propose: "--job ID --file ABS_JSON",
  complete: "--job ID --summary TEXT",
  fail: "--job ID --error TEXT",
};
function parseSemVer(input) {
  if (typeof input !== "string") return null;
  const m =
    /^[vV]?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/.exec(
      input.trim(),
    );
  if (!m) return null;
  const pre = m[4] ? m[4].split(".") : [];
  if (pre.some((p) => /^0\d+$/.test(p))) return null;
  return { major: +m[1], minor: +m[2], patch: +m[3], pre };
}
function isNewer(candidate, current) {
  const a = parseSemVer(candidate);
  const b = parseSemVer(current);
  if (!a || !b) return false;
  for (const k of ["major", "minor", "patch"]) {
    if (a[k] !== b[k]) return a[k] > b[k];
  }
  if (!a.pre.length && !b.pre.length) return false;
  if (!a.pre.length) return true;
  if (!b.pre.length) return false;
  const len = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < len; i++) {
    if (i >= a.pre.length) return false;
    if (i >= b.pre.length) return true;
    const la = a.pre[i];
    const lb = b.pre[i];
    if (la === lb) continue;
    const na = /^\d+$/.test(la);
    const nb = /^\d+$/.test(lb);
    if (na && nb) return +la > +lb;
    if (na !== nb) return !na;
    return la > lb;
  }
  return false;
}
async function checkUpdateDirect(currentVersion) {
  const empty = (error) => ({
    tool: "ReviseMaster",
    repo,
    currentVersion,
    latestVersion: null,
    updateAvailable: false,
    releaseUrl: releasesPage,
    publishedAt: null,
    notes: "",
    assets: [],
    ...(error ? { error } : {}),
  });
  try {
    const res = await fetch(latestApi, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "ReviseMaster/" + currentVersion,
        "X-GitHub-Api-Version": "2022-11-28",
      },
      signal: AbortSignal.timeout(10000),
    });
    if (res.status === 404) return empty("No public release found yet.");
    if (!res.ok) return empty("Update check failed (HTTP " + res.status + ").");
    const data = await res.json();
    const parsed = parseSemVer(data?.tag_name || data?.name || "");
    const latestVersion = parsed
      ? `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.pre.length ? "-" + parsed.pre.join(".") : ""}`
      : null;
    const assets = Array.isArray(data?.assets)
      ? data.assets
          .filter(
            (a) =>
              a &&
              typeof a.name === "string" &&
              typeof a.browser_download_url === "string" &&
              /^https:\/\//i.test(a.browser_download_url),
          )
          .map((a) => ({
            name: a.name,
            downloadUrl: a.browser_download_url,
            size: Number(a.size) || 0,
            ...(typeof a.content_type === "string"
              ? { contentType: a.content_type }
              : {}),
          }))
      : [];
    return {
      tool: "ReviseMaster",
      repo,
      currentVersion,
      latestVersion,
      updateAvailable:
        data?.draft !== true &&
        data?.prerelease !== true &&
        isNewer(latestVersion, currentVersion),
      releaseUrl:
        typeof data?.html_url === "string" &&
        data.html_url.startsWith("https://github.com/" + repo + "/")
          ? data.html_url
          : releasesPage,
      publishedAt:
        typeof data?.published_at === "string" ? data.published_at : null,
      notes: typeof data?.body === "string" ? data.body.trim() : "",
      assets,
    };
  } catch {
    return empty("Unable to reach GitHub update service.");
  }
}
async function main() {
  const [command, ...raw] = process.argv.slice(2);
  if (!command || ["help", "--help"].includes(command)) {
    console.log(
      "ReviseMaster " +
        appVersion +
        " • protocol " +
        protocol +
        " • Node.js 20+\nAll commands except check-update take --session CHAT_ID and optional --descriptor ABS_PATH.",
    );
    for (const [key, args] of Object.entries(commands))
      console.log(key.padEnd(14) + args);
    return;
  }
  if (!Object.hasOwn(commands, command))
    throw Error("Unknown command. Use --help.");
  const { values: args } = parseArgs({
    args: raw,
    options: Object.fromEntries(
      [
        "session",
        "descriptor",
        "client",
        "path",
        "snapshot",
        "job",
        "stage",
        "out",
        "timeout",
        "file",
        "summary",
        "error",
      ].map((k) => [k, { type: "string" }]),
    ),
  });
  const required = (k) => {
    if (!args[k]?.trim()) throw Error("Missing --" + k);
    return args[k];
  };
  const absolute = (k) => {
    const f = required(k);
    if (!path.isAbsolute(f)) throw Error("--" + k + " must be absolute.");
    return f;
  };
  const config =
    process.env.APPDATA ||
    process.env.XDG_CONFIG_HOME ||
    path.join(os.homedir(), ".config");
  const descriptorPath = args.descriptor
    ? absolute("descriptor")
    : path.join(config, "ReviseMaster-TeX", "bridge.json");
  if (command === "check-update") {
    if (args.out) throw Error("--out requires read or wait.");
    let descriptor = null;
    if (fs.existsSync(descriptorPath)) {
      try {
        descriptor = JSON.parse(fs.readFileSync(descriptorPath, "utf8"));
      } catch {}
    }
    if (
      descriptor &&
      descriptor.version === protocol &&
      /^http:\/\/127\.0\.0\.1:\d+$/.test(descriptor.url || "") &&
      typeof descriptor.token === "string"
    ) {
      try {
        const res = await fetch(descriptor.url + "/check-update", {
          method: "POST",
          redirect: "error",
          headers: {
            Authorization: "Bearer " + descriptor.token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            version: protocol,
            sessionId: args.session || "",
          }),
          signal: AbortSignal.timeout(15000),
        });
        const body = await res.json();
        if (res.ok) {
          console.log(JSON.stringify(body, null, 2));
          return;
        }
      } catch {
        if (args.descriptor)
          throw Error("Unable to reach local ReviseMaster bridge.");
      }
    }
    const result = await checkUpdateDirect(
      descriptor?.appVersion || appVersion,
    );
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  const sessionId = required("session");
  const descriptor = JSON.parse(fs.readFileSync(descriptorPath, "utf8"));
  if (descriptor.version !== protocol)
    throw Error(
      "Protocol mismatch. Update the skill and open the matching desktop build.",
    );
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(descriptor.url))
    throw Error("Invalid local descriptor.");
  const out = args.out ? absolute("out") : undefined;
  if (out) {
    if (!["read", "wait"].includes(command))
      throw Error("--out requires read or wait.");
    if (fs.existsSync(out))
      throw Error("Choose a new output path to avoid overwriting a file.");
    fs.mkdirSync(path.dirname(out), { recursive: true });
  }
  async function request(data = {}) {
    const res = await fetch(descriptor.url + "/" + command, {
      method: "POST",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + descriptor.token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ version: protocol, sessionId, ...data }),
      signal: AbortSignal.timeout(command === "open" ? 300000 : 60000),
    });
    const body = await res.json();
    if (!res.ok) throw Error(body.error || "Request rejected.");
    return body;
  }
  const job = () => required("job");
  let result;
  switch (command) {
    case "connect":
      result = await request({ client: required("client") });
      break;
    case "status":
      result = await request();
      break;
    case "open":
      result = await request({ path: absolute("path") });
      break;
    case "inspect":
      result = await request({ snapshot: args.snapshot, jobId: args.job });
      break;
    case "read":
      result = await request({
        path: required("path"),
        snapshot: required("snapshot"),
      });
      if (out) {
        fs.writeFileSync(out, Buffer.from(result.content, result.encoding), {
          flag: "wx",
          mode: 0o600,
        });
        result = { path: result.path, snapshot: result.snapshot, file: out };
      }
      break;
    case "wait": {
      const timeout = Number(args.timeout ?? 600);
      if (!Number.isFinite(timeout) || timeout < 1 || timeout > 43200)
        throw Error("Use a timeout of 1–43200 seconds.");
      const deadline = Date.now() + timeout * 1000;
      do {
        result = await request({
          timeoutMs: Math.min(45000, deadline - Date.now()),
        });
        if (result.job || result.disconnected) break;
      } while (Date.now() < deadline);
      if (result.job && out) {
        fs.writeFileSync(out, JSON.stringify(result.job, null, 2), {
          flag: "wx",
          mode: 0o600,
        });
        result = { jobId: result.job.id, kind: result.job.kind, file: out };
      }
      break;
    }
    case "progress":
      result = await request({ jobId: job(), stage: required("stage") });
      break;
    case "propose":
      result = await request({
        jobId: job(),
        response: JSON.parse(
          fs.readFileSync(absolute("file"), "utf8").replace(/^\uFEFF/, ""),
        ),
      });
      break;
    case "complete":
      result = await request({ jobId: job(), summary: required("summary") });
      break;
    case "fail":
      result = await request({ jobId: job(), error: required("error") });
      break;
  }
  console.log(JSON.stringify(result, null, 2));
}
main().catch((error) => {
  console.error(
    JSON.stringify({
      error:
        error.code === "ENOENT"
          ? "Open ReviseMaster and check the descriptor and input paths."
          : error.message,
    }),
  );
  process.exitCode = 1;
});
