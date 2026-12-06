# Changelog

## 0.4.0 (unpublished source candidate)

Version metadata is staged for the next manual release. Confirm the registry version, official GUI build and real OpenCode Desktop/TUI behavior before publication.

- Check the full npm publication history for duplicate source commits and choose a version above the highest published stable version, rather than trusting a movable latest tag. Missing or malformed registry metadata stops the existing manual release workflow.

- Match saved text-only admission receipts against both pending and delivered native payloads, including the absence of attachments. Protect Goal/GoalX identity markers even when other metadata is incomplete. Ambiguous receipts retain their local drafts for review.
- Correct release documentation to reflect manual-only CI and npm publication; no new automated tests or workflow triggers.

- Localized OpenCode v2 Desktop Queue Manager in 20 languages with a user-selectable, globally persisted language override, automatic host-locale detection, and RTL layout for Arabic and Persian.
- Localized 60 key UI and safety texts per language, including draft/reorder actions, confirmations and an expandable features overview. Uncommon error diagnostics may fall back to English.
- Added a 20-language GitHub guide and crawlable HTML feature page with sitemap entry, plus RTL and locale regression tests. TUI translations remain out of scope.


- Add Desktop drag-and-drop reordering for individual and checkbox-selected groups of draft prompts, preserving relative order and duplicates.
- Add bulk up/down/start/end controls, page/match/all selection, keyboard shortcuts (Alt+arrows/Home/End), selected-row visual feedback and sortable list accessibility.
- Keep OpenCode native admitted queue untouched; reordering is intentionally draft-only. Add pure regression tests for 200-message batches, filtered selections, and stable reordering.

- Built Desktop GUI using the official OpenCode V2 `@opencode/plugin/gui/vite` preset instead of copying a raw CommonJS source file.
- Always register the `/qm` Desktop command (including before a session is chosen), with an explanatory no-session notice, and add a Queue Manager `session.panel` menu launcher.
- Added a Desktop GUI bundle contract smoke test covering the default export, `/qm` and panel registration, based on native V2 plugin patterns.

- Fixed missing OpenCode v2 root entrypoint: new no-op server plugin at `src/index.mjs` and `exports["."]`; prevents `Plugin entrypoint not found` while keeping Desktop and TUI exports separate.
- Added package-root contract test and documented why `configured: true` does not guarantee that experimental Desktop GUI loaded.

- Fixed version detection for actual Windows CLI output like `opencode v2.0.22` (previously falsely reported `cliV2: false`).
- Removed Node.js DEP0190 warning by invoking Windows .cmd shims through explicit `cmd.exe` with `shell: false`, validating fixed arguments before invocation.
- Updated `doctor` to check both the config file and official `opencode plugin list` output, with a clear suggested installation action.
- Added regression tests and Windows troubleshooting instructions.

## 0.3.0 (historical source release; automatic publishing since retired)

- Added a cross-platform CLI (`opencode-queue-manager`) to install, inspect, update and uninstall the plugin.
- Added an explicit opt-in installer/uninstaller for the official npm-distributed OpenCode v2 CLI (`install-opencode` / `uninstall-opencode --yes`); does not affect the Desktop app.
- Added Desktop-only configuration fallback with JSONC-safe changes, preservation of other plugins, and timestamped backups.
- Introduced a supported-host registry for future adapters while documenting that DeepSeek and other LLMs are model providers.
- Added bilingual documentation, more examples, safety notes, an optional SEO-friendly GitHub Pages site, and release instructions.
- Historically introduced OIDC publishing with automatic main-branch triggers. Current CI and npm publication are manual-only; see the current release guide.
- No real OpenCode Desktop app integration testing is claimed.

## 0.2.1

- Prepared public scoped npm package `@bybrawe/opencode-queue-manager`.
- Added packaging verification and CI.
- Preserved Desktop/TUI subpath exports.

## 0.2.0

- Experimental OpenCode v2 GUI panel and TUI queue manager.
- Batch repetition, line import, draft editing, reordering and native queue operations.
