# ReviseMaster

A local Windows x64 workbench for authoring TeX projects and reviewing changes in the compiled PDF.

- Repository: `https://github.com/wyz0903/ReviseMaster`
- Current release: `v1.1.0`
- License: [MIT](LICENSE)

## Run

Download and run the Windows x64 installer (`ReviseMaster-1.1.0-win-x64-setup.exe`) from GitHub Releases (supports custom installation directory; defaults to per-user `%LOCALAPPDATA%\Programs\ReviseMaster` and preserves user settings and local history across upgrades), or open `release/win-unpacked/ReviseMaster.exe` from a local build. The application includes Git, supports Light / Dark / Follow System theme switching, and lets you select or provision a TeX installation on first use. Open **Agent** to install the connector skill in the current user's Codex and Claude skill directories.

## Updates

ReviseMaster performs a silent, offline-safe update check against `wyz0903/ReviseMaster` after startup and notifies you only when a newer release exists. You can also check and download updates manually from the header button, the **Agent** panel, or the system tray menu (**检查更新**); downloaded `.exe` installers are verified against `SHA256SUMS.txt` when provided and revealed in Explorer. AI agents can discover newer desktop releases and `revisemaster.skill` packages via `node scripts/agent.mjs check-update` (documented in [Agent usage](docs/agent-usage.md)).

## Documentation map

- [Author guide](docs/user-guide.md) covers the desktop workflow in Simplified Chinese.
- [Application design](docs/application-design.md) defines product behavior, data ownership and implementation boundaries.
- [Agent usage](docs/agent-usage.md) is the canonical external protocol guide. The skill package includes a generated copy.
- [Skill entry point](skills/revisemaster/SKILL.md) defines when to activate this workflow.
- [Engineering rules](AGENTS.md) govern code, language, documentation and verification.

## Development

Use Windows x64, Node.js 24 with npm, Git for Windows and a complete TeX Live installation on PATH. In PowerShell from the repository root:

```powershell
npm ci
npm run build
npm start
```

Use `npm run dev` for the development server. Restart it after main process or worker changes. To update locally installed skills from the checkout, run `npm run install:skill`.

## Verification

```powershell
npm run typecheck
npm test
npm run build
npm run test:desktop
npm run test:ui
npm run test:author
npm run test:tray
```

Tests create isolated workspaces in `.ui-test/`. For the optional PaperMaster integration, run the desktop suite once to create a sample PDF, set `REVISEMASTER_TEST_PAPERMASTER` to the absolute path to `papermaster-agent.exe`, then run `npm test`. Set `REVISEMASTER_TEST_EXE` to the absolute path to the unpacked desktop executable to exercise that build in the Electron suites. Automated connector tests simulate host sessions. Test each actual client separately before claiming unattended waiting support.

## Windows package

Run `npm run package`. Set `REVISEMASTER_GIT_ROOT` if Git for Windows is installed outside the standard Program Files location. Packaging builds the application, bundles the skill with its guide, copies the local Git executable, its runtime dependencies and license information, and writes the Windows NSIS installer (`ReviseMaster-1.1.0-win-x64-setup.exe`), unpacked directory, and `revisemaster.skill` archive into `release/`. The full TeX distribution is provisioned separately by the application.

Run `node scripts/check-runtime.cjs` after packaging. It launches the unpacked application with a Windows-only search path, checks first-run detection, selects the test machine's TeX directory explicitly, then verifies Chinese typesetting, local Git and the connector through the bundled runtime. Also exercise the online and offline installation paths on a clean system before general distribution.
