# ReviseMaster application design

## Product and interface

ReviseMaster supports local, single-author TeX development from an empty directory or an existing paper through submission. The project directory owns the manuscript. The active entry's compiled PDF is the reading surface. Direct editing, proposal acceptance and restoration operate on project files. Remote collaboration, remote Git operations and reviewer correspondence are outside the product.

The application bar identifies the active folder, compiler and workbench tools. The title control and title outline entry use the literal label “标题”. Titles in the document retain their original typography. A separate navigation heading, grouped outline depths, natural row height and a filled active row distinguish the hierarchy. The navigation and review panes collapse independently. The source pane opens alongside the page. The inspector presents a single note at a time with fixed actions and a scrolling proposal area. Diagnostic output expands below the reading area. Motion communicates state, respects reduced motion and does not displace the page for transient notifications.

The interface uses a navy application bar, neutral reading surfaces and one cobalt accent for actions, selections and focus. Additions and removals also carry text decorations or explicit signs. Shared typography, color and motion settings live in `src/theme.css`. The compiled page content is independent of those settings.

## Boundaries

- The sandboxed Electron renderer owns interaction and ephemeral view state. CodeMirror handles local editing, history within an open tab, suggestions and navigation. PDF.js renders locally bundled assets and text layers.
- The main process owns windows, the system tray, native dialogs, skill installation and application lifecycle. The isolated preload exposes action requests, notifications and a single-use save acknowledgement for the requesting window.
- A separate utility process owns project access, indexing, compiler orchestration, SQLite, versioned operations, Git and the local Agent service. External programs run in child processes. The renderer never receives the bridge token.
- Shared workspace types and file classes live in `contracts/`. Revision types and validation live together in `core/revision/`. The connector's help defines accepted command names and parameters. The [Agent guide](agent-usage.md) owns the external workflow.

## Lifecycle and storage

Closing the primary window flushes pending source edits and hides the existing window. The project, Agent service and renderer stay alive. A tray click or a second launch restores that window. Explicit quit flushes edits before shutting down the worker and disposing of the tray. A failed save keeps the workspace visible. If tray initialization fails, closing the window uses the explicit quit path.

PDF excerpts reflow physical line breaks only in the review panel. Stored anchors retain the selected text and page coordinates. Outline jumps clear the reader selection and scroll without painting a marker. Explicit source and annotation jumps can briefly highlight their targets.

Each open folder has one workspace identity derived from its normalized absolute path. Opening a different folder disconnects the previous session. Workbench state lives under the user's application data directory, in `ReviseMaster-TeX`. Preferences, the private bridge descriptor, managed environments and per-project workspaces are separate. Moving a folder outside the application changes its identity. Private backup and restore transfer its history.

The project inventory excludes version-control internals, links, temporary writes and known build byproducts. The index resolves literal includes, headings, labels, bibliography entries and common resource paths. Dynamic TeX expansion is evaluated by the compiler. The static index provides suggestions and may flag references resolved by custom macros. Source edits use UTF-8 and preserve the existing line-ending convention. Disk content is compared before overwrite. Concurrent external changes require reconciliation when the editor has unsaved input.

History uses SQLite manifests and deduplicated SHA-256 objects for text, binary inputs and attached PDFs. Consecutive edits to the same file within a minute can share one visible history entry. Ordinary versions expire after the configured period, initially 90 days. Cleanup on open retains named versions, the most recent state and snapshots pinned by pending work. Comparing versions supports whole-file and text-fragment recovery. Named versions record entry, engine, available environment information, matching PDF and revision summary.

Every multi-file change checks the expected input, validates path boundaries, saves a pre-change snapshot and records a recovery journal. New bytes are prepared before file replacement. The journal is cleared with the successful history transaction. On failure or interrupted startup, rollback compares current bytes with both expected states and preserves any independent edits. External processes may observe intermediate disk changes. Git is a separate, explicit local workflow with staging and commit confirmation. Existing parent repositories are detected. No automatic commits, pushes or branch changes occur.

## Build and review

Untrusted projects allow inspection. Compilation and Git require author trust. Build configuration is scoped to an entry. The compiler creates an independent directory from the current snapshot and runs latexmk with SyncTeX. Default execution disables automatic initialization files and shell escape. Loading local initialization files and enabling external commands require distinct permission. A configuration change invalidates its saved permission. The staging directory protects the paper from routine build outputs and is not an operating-system sandbox. Only build trusted sources.

Automatic compilation combines rapid saves and defers the next build while one is active. Successful builds retain PDF and synchronization data. A failed build leaves the last successful PDF visible and marked stale. Trial builds overlay the selected proposal on a temporary snapshot. Trials and submission verification disable custom initialization and shell escape. They never replace project files.

The application records PDF coordinates, text, page rectangles and source candidates. SyncTeX, local text matching, macro definitions and environment boundaries provide evidence. Multiple matches, stale previews and uncertain mappings require author confirmation against the edit. Accepted edits are checked against the immutable job and the latest disk contents. A conflict blocks the full group. Manual changes and author decisions return together through the same bound session. Queue and claim times persist with the job. Inspection counts, distinct read paths and explicit processing stages are transient. The worker sends them as job-scoped events without rewriting review data or reloading the project. The local service exposes no generic shell, Git or direct write interface.

## Delivery

PaperMaster is optional. Its search and BibTeX export commands provide metadata. Imported entries become independent project content. No ongoing library synchronization occurs.

A submission ZIP uses an author-reviewed list of allowed input files, recompiles separately, and optionally includes the generated bibliography. It excludes application state and repository internals. A private backup contains all managed snapshots, attachments, review data and portable entry preferences. Restoring to an empty folder requires fresh execution trust. Git repository history, host credentials and machine installations are separate. Archive handling limits the total size to 1 GiB and the entry count to 50,000. The archive reader rejects traversal, links and colliding paths.
