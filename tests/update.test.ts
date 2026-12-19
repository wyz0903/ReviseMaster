import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  UPDATE_REPO,
  UPDATE_TOOL,
  RELEASES_PAGE_URL,
  parseSemVer,
  normalizeVersion,
  compareSemVer,
  isNewerVersion,
  parseReleasePayload,
  checkForUpdate,
  parseSha256Sums,
  selectWindowsExeAsset,
  selectSkillAsset,
  downloadUpdateAsset,
} from "../core/update.ts";

test("SemVer parsing, normalization, and comparison handle tags, prereleases, and invalid input", () => {
  assert.deepEqual(parseSemVer("v1.0.3"), {
    major: 1,
    minor: 0,
    patch: 3,
    prerelease: [],
  });
  assert.equal(normalizeVersion("V1.2.3+build.7"), "1.2.3");
  assert.equal(normalizeVersion("v1.0.4-rc.1"), "1.0.4-rc.1");

  assert.equal(compareSemVer("1.0.3", "1.0.2"), 1);
  assert.equal(compareSemVer("v1.0.10", "1.0.2"), 1);
  assert.equal(compareSemVer("1.1.0", "1.0.99"), 1);
  assert.equal(compareSemVer("2.0.0", "1.9.9"), 1);
  assert.equal(compareSemVer("1.0.3", "v1.0.3+meta"), 0);
  assert.equal(compareSemVer("1.0.2", "1.0.3"), -1);

  assert.equal(compareSemVer("1.0.3", "1.0.3-rc.1"), 1);
  assert.equal(compareSemVer("1.0.3-alpha.10", "1.0.3-alpha.2"), 1);
  assert.equal(compareSemVer("1.0.3-alpha", "1.0.3-1"), 1);
  assert.equal(compareSemVer("1.0.3-alpha.1", "1.0.3-alpha"), 1);

  assert.equal(isNewerVersion("v1.0.4", "1.0.3"), true);
  assert.equal(isNewerVersion("1.0.3", "1.0.3"), false);
  assert.equal(isNewerVersion("1.0.3-rc.1", "1.0.3"), false);

  for (const invalid of ["", "1.0", "v1.0.01", "1.0.3-", "1.0.3-01", "latest"]) {
    assert.equal(parseSemVer(invalid), null);
    assert.equal(compareSemVer(invalid, "1.0.3"), null);
    assert.equal(isNewerVersion(invalid, "1.0.3"), false);
  }
});

test("parseReleasePayload produces structured result and filters unsafe fields", () => {
  const payload = {
    tag_name: "v1.0.4",
    html_url: "https://github.com/wyz0903/ReviseMaster/releases/tag/v1.0.4",
    published_at: "2026-12-20T10:00:00Z",
    body: "  Bug fixes and improvements.\n",
    draft: false,
    prerelease: false,
    assets: [
      {
        name: "ReviseMaster 1.0.4.exe",
        browser_download_url:
          "https://github.com/wyz0903/ReviseMaster/releases/download/v1.0.4/ReviseMaster%201.0.4.exe",
        size: 12345678,
        content_type: "application/octet-stream",
      },
      {
        name: "revisemaster.skill",
        browser_download_url:
          "https://github.com/wyz0903/ReviseMaster/releases/download/v1.0.4/revisemaster.skill",
        size: 6400,
      },
      {
        name: "../escape.exe",
        browser_download_url: "https://github.com/wyz0903/ReviseMaster/bad.exe",
        size: 100,
      },
    ],
  };

  const result = parseReleasePayload(payload, "1.0.3");
  assert.equal(result.tool, UPDATE_TOOL);
  assert.equal(result.repo, UPDATE_REPO);
  assert.equal(result.currentVersion, "1.0.3");
  assert.equal(result.latestVersion, "1.0.4");
  assert.equal(result.updateAvailable, true);
  assert.equal(
    result.releaseUrl,
    "https://github.com/wyz0903/ReviseMaster/releases/tag/v1.0.4",
  );
  assert.equal(result.publishedAt, "2026-12-20T10:00:00Z");
  assert.equal(result.notes, "Bug fixes and improvements.");
  assert.equal(result.assets.length, 2);
  assert.equal(selectWindowsExeAsset(result.assets)?.name, "ReviseMaster 1.0.4.exe");
  assert.equal(
    selectWindowsExeAsset([
      { name: "ReviseMaster-1.1.0-win-x64.exe", downloadUrl: "https://github.com/wyz0903/ReviseMaster/releases/download/v1.1.0/ReviseMaster-1.1.0-win-x64.exe", size: 100 },
      { name: "ReviseMaster-1.1.0-win-x64-setup.exe", downloadUrl: "https://github.com/wyz0903/ReviseMaster/releases/download/v1.1.0/ReviseMaster-1.1.0-win-x64-setup.exe", size: 100 },
    ])?.name,
    "ReviseMaster-1.1.0-win-x64-setup.exe",
  );
  assert.equal(selectSkillAsset(result.assets)?.name, "revisemaster.skill");

  const same = parseReleasePayload(payload, "1.0.4");
  assert.equal(same.updateAvailable, false);

  const prerelease = parseReleasePayload(
    { ...payload, prerelease: true, html_url: "https://evil.example/release" },
    "1.0.3",
  );
  assert.equal(prerelease.updateAvailable, false);
  assert.equal(prerelease.releaseUrl, RELEASES_PAGE_URL);

  const malformed = parseReleasePayload(null, "1.0.3");
  assert.equal(malformed.updateAvailable, false);
  assert.equal(malformed.latestVersion, null);
  assert.ok(malformed.error);
});

test("checkForUpdate sends User-Agent and stays offline-safe on HTTP and network failures", async () => {
  let receivedHeaders: HeadersInit | undefined;
  const okRes = await checkForUpdate("1.0.3", {
    fetchImpl: async (_url, init) => {
      receivedHeaders = init?.headers;
      return new Response(
        JSON.stringify({
          tag_name: "v1.0.5",
          html_url: "https://github.com/wyz0903/ReviseMaster/releases/tag/v1.0.5",
          published_at: "2026-12-25T00:00:00Z",
          body: "Release notes",
          assets: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });
  assert.equal((receivedHeaders as Record<string, string>)["User-Agent"], "ReviseMaster/1.0.3");
  assert.equal(okRes.updateAvailable, true);
  assert.equal(okRes.latestVersion, "1.0.5");

  const notFound = await checkForUpdate("1.0.3", {
    fetchImpl: async () => new Response("Not Found", { status: 404 }),
  });
  assert.equal(notFound.updateAvailable, false);
  assert.equal(notFound.latestVersion, null);
  assert.ok(notFound.error);

  const offline = await checkForUpdate("1.0.3", {
    fetchImpl: async () => {
      throw new TypeError("fetch failed");
    },
  });
  assert.equal(offline.updateAvailable, false);
  assert.equal(offline.latestVersion, null);
  assert.ok(offline.error);
});

test("parseSha256Sums and downloadUpdateAsset verify SHA-256 and reject tampered downloads", async (t) => {
  const payload = Buffer.from("fake-revisemaster-portable-binary-v1.0.4");
  const goodHash = createHash("sha256").update(payload).digest("hex");
  const badHash = "0".repeat(64);
  const sumsText = [
    "# Release checksums",
    `${goodHash}  ReviseMaster 1.0.4.exe`,
    `${badHash} *./revisemaster.skill`,
  ].join("\n");

  const parsedSums = parseSha256Sums(sumsText);
  assert.equal(parsedSums.get("ReviseMaster 1.0.4.exe"), goodHash);
  assert.equal(parsedSums.get("revisemaster.skill"), badHash);

  let activeSums = sumsText;
  const server = http.createServer((req, res) => {
    if (req.url === "/exe") {
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      res.end(payload);
    } else if (req.url === "/sums") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(activeSums);
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const base = `http://127.0.0.1:${addr.port}`;

  fs.mkdirSync(".ui-test", { recursive: true });
  const downloadsDir = fs.mkdtempSync(path.resolve(".ui-test/update-dl-"));

  const updateResult = parseReleasePayload(
    {
      tag_name: "v1.0.4",
      html_url: "https://github.com/wyz0903/ReviseMaster/releases/tag/v1.0.4",
      published_at: "2026-12-20T10:00:00Z",
      body: "Update",
      assets: [
        {
          name: "ReviseMaster 1.0.4.exe",
          browser_download_url: `${base}/exe`,
          size: payload.length,
        },
        {
          name: "SHA256SUMS.txt",
          browser_download_url: `${base}/sums`,
          size: sumsText.length,
        },
      ],
    },
    "1.0.3",
  );

  const downloaded = await downloadUpdateAsset(updateResult, {
    downloadsDir,
    currentVersion: "1.0.3",
    allowInsecureForTest: true,
  });
  assert.equal(downloaded.verified, true);
  assert.equal(downloaded.sha256, goodHash);
  assert.equal(downloaded.fileName, "ReviseMaster 1.0.4.exe");
  assert.equal(fs.readFileSync(downloaded.filePath).equals(payload), true);

  // Tampered checksum should reject and leave no partial file behind.
  const badDir = fs.mkdtempSync(path.resolve(".ui-test/update-bad-"));
  activeSums = `${badHash}  ReviseMaster 1.0.4.exe\n`;
  await assert.rejects(
    downloadUpdateAsset(updateResult, {
      downloadsDir: badDir,
      currentVersion: "1.0.3",
      allowInsecureForTest: true,
    }),
    /SHA-256/,
  );
  const options = { downloadsDir: badDir, currentVersion: "1.0.3", allowInsecureForTest: true };
  activeSums = "";
  await assert.rejects(downloadUpdateAsset(updateResult, options), /SHA-256/);
  activeSums = sumsText;
  const asset = updateResult.assets[0];
  asset.size = payload.length - 1;
  await assert.rejects(downloadUpdateAsset(updateResult, options), /大小/);
  asset.size = payload.length + 1;
  await assert.rejects(downloadUpdateAsset(updateResult, options), /不完整/);
  assert.deepEqual(fs.readdirSync(badDir), []);
  asset.size = payload.length;
  asset.downloadUrl = "https://github.com/other/repo/releases/download/v1/setup.exe";
  await assert.rejects(downloadUpdateAsset(updateResult, { ...options, allowInsecureForTest: false }), /不受信任/);
});
