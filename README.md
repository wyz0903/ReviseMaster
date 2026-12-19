# ReviseMaster

[Download for Windows](https://github.com/wyz0903/ReviseMaster/releases/latest) · [Preview and verify](https://wyz0903.github.io/en/tools/revisemaster/) · [Chinese guide](docs/user-guide.md) · [MIT License](LICENSE)

Edit LaTeX beside the compiled PDF, annotate a passage and review each proposed change before you apply it. Projects and revision history stay on your computer.

[![Reviewing a proposed edit alongside the compiled PDF](https://wyz0903.github.io/previews/revisemaster/review.webp)](https://wyz0903.github.io/tools/revisemaster/)

## Run

Run the Windows x64 installer or open `release/win-unpacked/ReviseMaster.exe` from a local build. The installer defaults to `%LOCALAPPDATA%\Programs\ReviseMaster` and preserves settings and project history on upgrade.

1. Select an existing TeX installation or let ReviseMaster install one. Git is bundled.
2. Open the project folder. Press **Ctrl+K** to jump to a file, section or command.
3. To review changes with an agent, open **Agent** and install the connector for your client. The [author guide](docs/user-guide.md) covers comments, drafts and review decisions.

## Updates

ReviseMaster checks GitHub after startup and notifies you when a newer version is available. Select **检查更新** in the header, **Agent** panel or tray menu for a manual check. ReviseMaster verifies the installer size and SHA-256 digest before showing the file in Explorer. Agents can check for desktop and connector updates with [the command-line client](docs/agent-usage.md).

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

Run `npm run package`. Set `REVISEMASTER_GIT_ROOT` if Git for Windows is installed outside the standard Program Files location. Packaging builds the application, bundles the skill with its guide, copies the local Git executable, its runtime dependencies and license information, and writes the Windows installer, unpacked directory, and `revisemaster.skill` archive into `release/`. The full TeX distribution is provisioned separately by the application.

Run `node scripts/check-runtime.cjs` after packaging. It launches the unpacked application with a Windows-only search path, checks first-run detection, selects the test machine's TeX directory explicitly, then verifies Chinese typesetting, local Git and the connector through the bundled runtime. Also exercise the online and offline installation paths on a clean system before general distribution.
