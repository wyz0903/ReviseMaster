# Engineering rules

- ReviseMaster is a Windows desktop application. Treat the user's project files as authoritative. Keep local state, trials and tests outside them. Never test with a user's live project, library, bridge or history.
- Replace superseded code, tests, configuration, dependencies and entry points together. Do not add compatibility aliases or design-history sections. Protect author data on upgrade.
- For repository cleanup, move obsolete files and generated leftovers to `trash/<dated-batch>/<original-relative-path>` without overwriting earlier batches. Keep this archive outside search, builds and releases. Do not permanently delete archived files or move author data.
- Use TypeScript for product logic, English for code comments and engineering documentation and Simplified Chinese for interface text and author help. Use precise field names and consistent terms.
- Maintain one owner per documented fact. Follow the documentation map in README. Link to the owner. Package the Agent guide from its maintained source. Change contracts, validation and executable examples together.
- Renderer actions go through the isolated preload and bounded handlers. Gate execution, project disclosure and destructive actions. Preserve safety checks for paths, immutable proposals and conflicting disk changes.
- Preserve the compact hierarchy, restrained accent, natural outline row heights, keyboard and reduced motion support. Keep proposal actions visible. Use the actual compiled PDF as the reading surface.
- Run type checks, unit and integration tests, and real Electron checks with isolated data. Inspect desktop rendering at narrow and wide sizes. Test the packaged executable and distinguish verified behavior from deployment assumptions.
