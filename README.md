# OpenCode Queue Manager — Batch prompts for Desktop & TUI

**Build a queue of 100–200 (or custom-count) prompts, edit and reorder them before sending, then manage OpenCode's native message queue.** Open-source, MIT-licensed extension for **OpenCode v2 Desktop and TUI**.

[![npm](https://img.shields.io/npm/v/%40bybrawe%2Fopencode-queue-manager?label=npm)](https://www.npmjs.com/package/@bybrawe/opencode-queue-manager) [![CI](https://github.com/ByBrawe/OpenCode-Queue-Manager/actions/workflows/ci.yml/badge.svg)](https://github.com/ByBrawe/OpenCode-Queue-Manager/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

[**Türkçe rehber**](docs/tr/README.md) · [**20-language guide**](docs/languages/README.md) · [Installation](#installation) · [Examples](#examples) · [FAQ](#faq) · [Roadmap](#other-platforms-and-model-providers)

> **Experimental:** OpenCode v2's Desktop GUI plugin SDK changes between releases. Automated mock tests pass, but actual OpenCode Desktop/TUI compatibility still requires testing. The install/update helper is already available on npm; future package updates require an explicit release dispatch. Published versions are listed at [npm](https://www.npmjs.com/package/@bybrawe/opencode-queue-manager).

## Highlights

| Feature | Desktop GUI | TUI |
| --- | --- | --- |
| Repeat a prompt 10 / 25 / 50 / 100 / 200 / custom (1–500) times | Yes | Yes |
| Paste a newline-separated task list or import `.txt` | Yes | Yes |
| Save drafts per session before submitting | Yes | Yes (separate store) |
| Edit, delete, duplicate, reorder and sort drafts | Yes | Yes |
| Search and multi-select drafts | Yes | Via terminal menus (limited) |
| Send to native OpenCode queue | Yes | Yes |
| Inspect/remove queued pending prompts | Yes | Yes |
| Install/uninstall CLI helper (Windows/macOS/Linux) | Terminal helper | Terminal helper |
| 20-language interface, automatic host locale, manual language picker, RTL | Yes | No (English TUI) |

Publishing drafts to OpenCode **starts real model work and may incur usage charges**. The word “publish” in the UI means *send to the OpenCode message queue*, not publish this package to npm. Editing/reordering applies to drafts, not already queued messages.

## Installation

### Fastest: official OpenCode v2 CLI

OpenCode v2 has a built-in plugin manager. You can install the current **published** package directly:

```sh
opencode plugin add @bybrawe/opencode-queue-manager
opencode plugin list
```

Restart OpenCode Desktop or TUI and open a session; use `/qm` or search the command palette for **Queue Manager**. A GUI plugin is loaded in Desktop only if the current OpenCode v2 Desktop app supports its experimental `./gui-experimental` export. [Official plugin reference](https://opencode.ai/v2/docs/plugins).

### One-command installer (current npm release)

Our installer recognizes the OpenCode CLI. If it's missing, it can edit only the user's Desktop/server `opencode.jsonc` as a fallback. It preserves unrelated settings and creates a timestamped backup for changes.

```sh
npx @bybrawe/opencode-queue-manager install
npx @bybrawe/opencode-queue-manager doctor
npx @bybrawe/opencode-queue-manager update
npx @bybrawe/opencode-queue-manager uninstall
```

**Note:** `npm install @bybrawe/opencode-queue-manager` downloads the npm package into the current folder but does **not** register it with OpenCode. Run `npx @bybrawe/opencode-queue-manager@latest install` (or `opencode plugin add @bybrawe/opencode-queue-manager`), then `doctor`. Windows OpenCode CLI versions such as `opencode v2.0.22` are recognized. The installer does not require globally installing the package.

Config-mode installation refuses a legacy-only V1 `plugin` array rather than silently mixing configuration dialects. Use the official OpenCode v2 CLI or migrate the configuration to `plugins` first. Invalid UTF-8 config files are not rewritten; existing UTF-8 BOMs are preserved. Backups are synced before replacing the existing configuration.

For Desktop-only installations with no `opencode` command on `PATH`:

```sh
npx @bybrawe/opencode-queue-manager install --method config
npx @bybrawe/opencode-queue-manager uninstall --method config
```

For a **dry run** before writing anything:

```sh
npx @bybrawe/opencode-queue-manager install --dry-run
npx @bybrawe/opencode-queue-manager doctor --json
```

The CLI helper can also install the **official OpenCode v2 CLI** via npm; these operations require a separate explicit `--yes` flag and do **not** install/uninstall the Desktop app:

```sh
npx @bybrawe/opencode-queue-manager install-opencode --yes
npx @bybrawe/opencode-queue-manager uninstall-opencode --yes
```

`uninstall-opencode` refuses to remove an OpenCode CLI installed by a different package manager. To install the **Desktop application**, use [OpenCode's official download page](https://opencode.ai/download). [Full install, upgrade, uninstall, backup and troubleshooting guide](docs/en/installation.md).

### Configure manually

Add the package to your **global** `~/.config/opencode/opencode.jsonc` (Windows: `%USERPROFILE%\.config\opencode\opencode.jsonc`) without overwriting existing options:

For current main's file-mode installer and `doctor`, the global directory follows `OPENCODE_CONFIG_DIR`, then `XDG_CONFIG_HOME/opencode`, then the default home directory. The correction is unreleased. Use `--config PATH` to explicitly select a different file (including a project-specific `OPENCODE_CONFIG`); automatic file mode does not silently edit that override. The native CLI path remains host-owned.

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["@bybrawe/opencode-queue-manager"]
}
```

OpenCode Desktop reads the global `opencode.json(c)`. TUI also loads active packages from the server; use `cli.json` only for TUI-local plugins. Avoid configuring both unnecessarily. See [OpenCode plugin docs](https://opencode.ai/v2/docs/cli/plugins).

## Quick start

1. Install the plugin and restart OpenCode v2.
2. Open a session and choose **Queue Manager** (`/qm`).
3. Enter `devam et` (or any custom prompt), select **100**, **200** or a custom count.
4. Review the numbered **draft list**. Search, sort, move, edit or delete unwanted entries.
5. Confirm **Send to native queue**. Start with 2–3 messages to verify the host integration.
6. Review **native pending queue** to cancel entries that have not started yet.

## Examples

**Repeat an instruction 100 times**

```text
Prompt: devam et
Count: 100
Drafts: 100 numbered entries
Action: Review -> Send to native queue
```

**Work from a task list** — save the following as `tasks.txt`, then paste or import it:

```text
Check all failing tests and summarize root causes.
Fix TypeScript errors without changing public APIs.
Run lint, formatting and unit tests.
Document the remaining blockers and stop when complete.
```

**Recover from a wrong working directory** — fix the root path first; repeating an error 200 times will not solve it.

**Edit a staged task** — select an entry, update its text and move it before other entries; only then submit the queue.

Examples: [`examples/messages.txt`](examples/messages.txt), [`examples/tasks.txt`](examples/tasks.txt), [`examples/desktop-opencode.jsonc`](examples/desktop-opencode.jsonc). More usage scenarios: [English examples](docs/en/examples.md) and [Turkish guide](docs/tr/README.md).

## Other platforms and model providers

**OpenCode v2 is the only implemented host adapter.** The installer and host registry are separated in `src/platforms/registry.mjs` so community contributors can add other supported coding-agent applications later. The adapter contract and acceptance tests are documented in [platform adapters](docs/en/platform-adapters.md). Cursor, Claude Code, Codex and other clients are **not** claimed to be supported.

**DeepSeek, Anthropic, OpenAI, OpenRouter and similar names identify model providers, not additional host applications.** The queue manager sends text to OpenCode's session and uses whichever model is selected there. DeepSeek works through OpenCode's provider integration; Queue Manager does **not** collect or manage API keys. OpenCode: `/connect` → choose provider → `/models` → choose a model. [Provider docs](https://opencode.ai/v2/docs/providers).

A reference to “harmless” has not been mapped to a verified coding-agent host; no support is claimed. If a specific host tool is requested, an adapter must be built and integration-tested against its APIs.

## Limits and safety

- **Desktop GUI:** experimental SDK; host installation and UI integration are not yet tested in a real Desktop app in this repository's current automated suite.
- Queue Manager drafts in Desktop and TUI are not synchronized. Native queue items use the same session/server inbox.
- Sorting, editing and reordering **cannot atomically modify already queued native items**; these actions happen before sending.
- Canceling a pending item does not stop a model request that is already running.
- A crash between successful native queue admission and a local draft checkpoint could duplicate a prompt when retried.
- The installer alters only the selected user's OpenCode global config (or calls the official OpenCode v2 plugin manager). Timestamped backups may contain your other OpenCode settings, including credentials if you placed them there: keep them private.
- The OpenCode CLI is optional for Desktop users; Node.js 20+ is required for the installer (via `npx`), not for OpenCode Desktop itself.

## Development

```sh
npm install
npm run verify
npm pack --dry-run
node bin/opencode-queue-manager.mjs doctor
```

The `verify` and `prepack` commands build and perform syntax checks only; the npm test entrypoint has been retired. Neither source inspection nor a syntax check verifies actual Desktop/TUI runtime behavior. The npm package contains the two OpenCode plugin entries and the standalone installer binary. Read [CONTRIBUTING](CONTRIBUTING.md) and [platform adapters](docs/en/platform-adapters.md) before contributing.

**npm publishing is manual.** A maintainer may explicitly dispatch the [release workflow](.github/workflows/publish-npm.yml) on `main`. Pushes and pull requests do not trigger CI or publication. OIDC release configuration is unchanged. See [release details](docs/en/releasing.md).

## FAQ

**Does 200 messages automatically cost 200 model calls?** The app may begin processing each queued message; the number and cost of provider calls depend on the host, model and session behavior. Do not flood the queue without reviewing it.

**Can I reorder a message after sending it?** Not directly using the public native queue API. Cancel outstanding pending messages and stage a corrected list instead.

**Does this work with DeepSeek?** As an OpenCode-selected model provider, yes in principle. It is not an independent DeepSeek app integration, and real model/provider combinations must be tested on the host.

**Can I remove the plugin later?** Yes: `opencode plugin remove @bybrawe/opencode-queue-manager` or the installer `uninstall` command. This will not remove OpenCode or your projects.

**How do I get the project indexed in Google?** Enable GitHub Pages from `/docs`, register the URL in Google Search Console, and submit its sitemap; discovery and ranking are not guaranteed. See [SEO checklist](docs/en/seo.md).

## Links

- [npm](https://www.npmjs.com/package/@bybrawe/opencode-queue-manager)
- [Source, issues and contributions](https://github.com/ByBrawe/OpenCode-Queue-Manager)
- [OpenCode v2 official docs](https://opencode.ai/v2/docs)
- [English installation](docs/en/installation.md) · [Türkçe kullanım](docs/tr/README.md) · [Platform adapters](docs/en/platform-adapters.md)

## License

MIT — see [LICENSE](LICENSE). Independent community project; not an official OpenCode product.

### Windows diagnostic / npm audit notes

If `doctor` shows `cliFound: true` and `cliV2: true` but `configured: false`, a registration was not observed in that diagnostic snapshot. A partial or unavailable native inventory is not proof of removal. Running `npm i` in `C:\\Users\\...\\` does not activate it; use `npx @bybrawe/opencode-queue-manager@latest install` or `opencode plugin add @bybrawe/opencode-queue-manager`. `doctor` inspects both the fallback config file and the OpenCode CLI's plugin list when available.

`npm audit` reports vulnerabilities in **the current working directory's entire dependency tree**, including transitive packages. Do not assume every warning is a defect in Queue Manager, and avoid `npm audit fix --force` in your Windows user home directory. Inspect the report before changing dependencies. `@opencode/plugin` is a documented runtime dependency for OpenCode v2 plugins.


### OpenCode v2 default server export

Queue Manager ships the three standard host exports: `.` (minimal, no-op
server definition), `./tui` and `./gui-experimental`. The server definition
is needed for OpenCode to resolve npm packages as plugins; a missing root
export previously caused `Plugin entrypoint not found` in the OpenCode log.
An installer `doctor` result of `configured: true` means the package is
**registered**, not that its GUI has successfully loaded. The GUI remains
experimental and host-dependent.


### OpenCode Desktop: why `/qm` may not appear

The experimental Desktop UI must be loaded **by the Desktop app's own background server**. It is not installed or registered by running `npm i` in Windows CMD. The package now builds `./gui-experimental` with the **official OpenCode GUI Vite preset**. The `/qm` palette/slash command is always registered if GUI setup succeeds; the `Queue Manager` launcher is also available in the session panel's `+` menu. Without an active chat session the command shows a notice.

1. Run `opencode plugin update @bybrawe/opencode-queue-manager` to install the newest npm package. Exact version pins need explicit config edits.
2. Restart Desktop and go to **Settings → Extensions → Plugins**. Make sure the current Desktop server's `@bybrawe/opencode-queue-manager` row is loaded, its GUI switch is on, and use **Reload** after failures.
3. Open a chat session; type `/qm` or search the command palette for Queue Manager, or use the session panel's `+` launcher.
4. If Desktop reports `SQLiteError: disk I/O error`, fix the OpenCode background service before debugging the GUI. A running server with a failing database cannot load a GUI plugin.

OpenCode's GUI SDK is **experimental**. Passing our plugin contract tests does not prove compatibility with every Desktop version; inspect the live plugin status if it is missing. [Official Desktop GUI plugin reference](https://opencode.ai/v2/docs/build/plugins/gui).


### Drag-and-drop and bulk queue ordering (Desktop)

Within the **draft list** (before sending to OpenCode):

- Drag the **⠿** handle and drop on a message to move it before or after that row. Select multiple checkboxes first to drag those rows **as one group**, keeping their relative order.
- Use **↑ Seçilileri yukarı / ↓ Seçilileri aşağı** to move multiple selected rows one step, or **⇡ Başa / ⇣ Sona** to move them to the beginning or end. All changes operate on the underlying full draft list, including when filtered or paginated.
- **Bu sayfayı seç** selects the current page, **Eşleşenleri seç** selects filtered matches across pages, and **Tümünü seç** selects all drafts. Selections persist across pages. **Seçimi kaldır** clears them.
- The drag handle supports **Alt+ArrowUp / Alt+ArrowDown / Alt+Home / Alt+End** for accessible keyboard reordering. Each row still offers single-message move buttons.
- Reordering changes **only local drafts** and doesn't invoke a model or alter already accepted native inbox messages. Sort and review drafts, then explicitly confirm **Tümünü kuyruğa aktar**. Already running/admitted queue items cannot safely be reordered with OpenCode's published Inbox API; queued items can be listed or canceled separately.

## Localization: 20 languages (Desktop)

Open Queue Manager with `/qm`. Select a language from the panel's **Language / Dil / 🌐** dropdown. The **Auto** option follows OpenCode Desktop's interface language; picking a language overrides it. Your selection is **remembered globally**, including after restarting Desktop. It does **not** translate or modify user-authored prompts, queued messages, or saved drafts.

Supported languages: **Turkish, English, German, French, Spanish, Italian, Portuguese (Brazil), Russian, Ukrainian, Polish, Dutch, Swedish, Japanese, Korean, Simplified Chinese, Arabic, Hindi, Indonesian, Vietnamese and Persian**. Arabic and Persian use right-to-left panel direction.

Localized: menu labels, list controls, batch/drag-and-drop instructions, confirmations and cost/safety warnings, plus the expandable **feature overview** in the panel. Common uncommon error diagnostics fall back to English for languages other than English/Turkish. The **TUI is not yet fully translated**; this release's 20-language selector applies to the Desktop GUI.

Read the [**20-language feature descriptions and safety notes**](docs/languages/README.md), or the [searchable HTML language page](https://bybrawe.github.io/OpenCode-Queue-Manager/languages.html). Community corrections and improvements are welcome.

### SDK 2.4.4 migration (unreleased)

The native inbox cancellation guard protects both ByBrawe GoalX/Loop metadata and the host's own Goal attachment kickoff (`source: "goal"` plus `goalID`). The GUI shares the same guard with TUI. The checked-in CommonJS bundle is regenerated from the complete multilingual and drag-and-drop source using `node scripts/build-gui-offline.mjs` when registry access is unavailable. This is a narrow source-only packaging utility, not the official SDK build. Before publishing, run the existing `npm run build` (OpenCode's Vite preset) and validate against the real Desktop host. No npm publication is implied.

Native admission/location hardening (unreleased): Desktop snapshots the selected server connection, session and workspace location before async actions. It checks that the returned inbox item belongs to the requested session and updates drafts through a guarded SDK storage mutation. If the session moves or reconnects during admission, the accepted draft is retained for review rather than modifying a different store. A crash or lost response can still leave a previously accepted message in drafts; review the inbox before retrying. A durable idempotency ledger is not implemented.

### Recovering uncertain admissions (unreleased)

Queue Manager reserves a native `msg_` ID for the first draft before sending. On a lost response, an explicit retry reuses that ID; OpenCode 2.4.4 reconciles pending or delivered items with the same identity. Draft editing is blocked until the reserved admission is acknowledged or the user explicitly discards only the uncertain local draft. Review native inbox and history before retrying, especially if an item was cancelled. TUI awaits its durable store update. Desktop's SDK `Persisted.update()` is synchronous in memory but asynchronous on disk, so a hard crash before storage flush can still lose the reservation. This is not an exactly-once guarantee across crashes, clients or server changes. New labels have English/Turkish text and English fallback for other languages.

Uncertain admission recovery (unreleased): before retrying a reserved message ID, Queue Manager reads the native inbox and exact delivered message. A matching pending or delivered message consumes only the local draft and does not send another prompt. A missing message can mean cancellation/deletion; another send requires separate confirmation. If a saved receipt no longer matches the first draft, the recovery action can clear only the receipt, preserving all drafts. Network/lookup errors retain the receipt. Packaging builds and syntax-checks but no longer automatically invokes the test suite. The Desktop persistence flush remains asynchronous, and real host validation is still required.

Manual package workflows (unreleased): the former four-job OS/Node matrix is now a single manually dispatched package build/syntax/tarball check. The manual npm release workflow builds once, checks package contents, then publishes that prepared artifact without re-running lifecycle scripts. Neither workflow runs on push or executes the local test suite. No workflow or npm release was triggered by this change.

Desktop native queue (unreleased): searchable, paginated pending list with protected host-managed items marked separately, page selection, and last-confirmed status. A failed refresh keeps the previous snapshot for inspection but disables cancellation until the host confirms a fresh list. Automatic polling pauses when the document is hidden. Both clients validate the returned session identity and unique inbox IDs before selecting cancellation targets. Native items are not reordered; only local drafts can be reordered.

Batch sending (unreleased): choose all drafts or the first 25/50/100/200 in either interface. Desktop additionally displays admission progress and offers **Stop after current message**. Stopping is cooperative: it does not abort an in-flight admission, cancel a native message, interrupt a model turn, or discard unsent drafts. A failed or uncertain admission retains its existing recovery receipt. Index-based row actions are tied to the rendered session and exact draft snapshot; local reordering preserves its own selection.

Native request deadlines (unreleased): both interfaces bound the caller's wait for list, lookup, prompt and cancellation operations even if a client ignores abort. A timed-out mutation remains uncertain and is never automatically retried. Successful cancellation HTTP responses are acknowledgements, not proof an item was removed (the host can no-op if already delivered). The TUI treats pending-display refresh separately from the confirmed operation. Desktop honors Stop before retrying an absent admission and rejects malformed user entries as cancellation targets.

Terminal queue browsing (unreleased): TUI draft and native inbox lists show 50 records per page, allow text/ID search, refresh and read-only message previews. Protected native entries remain inspectable but cannot be cancelled. Filtering preserves the original draft index and the exact confirmed draft snapshot. Both interfaces limit text imports to 4 MiB in addition to the existing line-count limit; TUI reads only bounded data from regular files. Menu-operation errors return to the manager when the session remains selected.

Installer safeguards (unreleased): config-mode install preserves existing enabled Queue Manager package pins and options, or re-enables the existing disabled entry. Uninstall removes only this plugin's registrations. Duplicate root `plugins` arrays and ambiguous enabled entries are rejected rather than silently overwritten. Config writes detect intervening edits before replacement and create a private backup of the exact edited snapshot; this is a best-effort external-change check, not an atomic transaction with other configuration editors. `doctor` separately reports disabled config registrations.

Additional unreleased safeguards: the Desktop and TUI cancellation paths compare the confirmed prompt payload against the refreshed native inbox before cancelling. Goal-marked inputs remain protected even when their metadata is incomplete. The config-mode installer uses an existing `opencode.json` when `opencode.jsonc` is absent; if both exist it requires an explicit `--config PATH` instead of guessing. `doctor` shows registrations in both files separately. Native CLI-managed installs are unchanged.

Config-mode editing (unreleased): the installer preserves existing plugin order, unrelated JSONC entries and comments instead of serializing the entire plugins array. Existing enabled registrations retain their exact token; a single disabled registration can be enabled without losing its pin or options. Ambiguous disabled registrations require explicit review. Windows UTF-8 BOMs are accepted. The parsed result is checked before replacement; this is not a general-purpose JSONC formatter.

Draft storage (unreleased): Desktop and TUI limit newly staged/edited draft text to 16 MiB of UTF-8 content per session (repeated entries count individually). Existing oversized lists are never automatically truncated; reordering, removing and sending existing drafts remain possible. When an uncertain receipt is missing, the queue is checked again after explicit retry confirmation. These are best-effort safeguards, not a distributed exactly-once guarantee.

Publish reporting (unreleased): Desktop and TUI distinguish host-confirmed admissions from completed local draft checkpoints. If the host rejects an operation or the local checkpoint cannot be confirmed, the batch stops; a retained receipt is never silently replayed. Read-only reconciliation checks the saved native ID again after confirmation. Desktop refresh also drops selections whose native payload changed.

Config publication (unreleased): newly created config files are published with an exclusive, same-directory hard link, never by overwriting a file created by another process. Filesystems without a safe no-replace publication method require an explicit existing file or the official CLI. Existing config replacements flush the staged contents and recheck the source before every bounded rename retry. This is still a best-effort external edit check, not a transaction with unrelated editors. Explicit config-mode installs/uninstalls no longer start OpenCode just to inspect its CLI version; diagnostic probes have a shorter timeout.

Native request lifecycle (unreleased): changing the Desktop session, server connection or panel lifetime aborts outstanding native waits and refreshes. Aborting a mutation is not proof the server rejected it; any unresolved receipt remains available for reconciliation. Desktop and TUI share native inbox validation for direct arrays and data envelopes, and explicit matching message-not-found responses are checked against the queue again. Old operations cannot force-refresh a newly selected session.

Bulk cancellation (unreleased): Desktop and TUI freeze the user-confirmed payloads and refresh the native inbox after each 20 processed targets or five seconds, whichever comes first. Newly arrived and changed/protected prompts are not adopted into the selection. The Desktop progress control can stop after the current request; TUI stops on session change. Results distinguish acknowledged requests, skipped entries and unprocessed entries. Acknowledgement is not proof of cancellation, and an uncertain response stops the batch without automatic retry. Only the host can make its final inbox cancellation atomic.

Bulk operation refinements (unreleased): each actual inbox cancellation is preceded by a fresh validated inbox read, in both Desktop and TUI. Cached mismatches can skip work but cannot authorize cancellation. This increases local read-only RPC traffic on large batches, not model calls. The final list/cancel race still belongs to the host. Desktop shows skipped and remaining counts during cancellation. The stop control also rechecks its flag immediately before a native cancellation or publish callback; if no mutation has started, it exits the batch without treating that local withdrawal as a host failure. A saved admission receipt, if already created, stays available for review.

Desktop operation scopes (unreleased): switching session, workspace or server connection releases the old panel's busy/progress controls and aborts its native waits. A delayed dialog or old operation cannot unlock or overwrite the new scope. File imports hold the operation lock while reading, recheck the session before staging, and reject malformed UTF-8 instead of silently substituting replacement characters. TUI file imports also reject malformed UTF-8. This does not cancel a host mutation that was already accepted, and any uncertain receipt remains for review.

Local draft checkpoints (unreleased): Desktop and TUI verify the live store after an ordinary edit, import, delete or reorder before reporting success. Malformed TUI draft values are not interpreted as empty lists; edits reject invalid text arrays. The TUI sort menu uses the list captured before user selection and rejects a concurrent change. These checks confirm the local live snapshot, not asynchronous disk durability or a distributed transaction. Existing oversized lists remain readable and can be reduced.

Keep-draft recovery (unreleased): Desktop/TUI offer an explicit alternative to discarding a matching uncertain first draft. Two missing-ID checks against native queue and history, separated by a user confirmation with a duplicate-execution warning, can clear only the saved receipt while preserving every draft. A found message or uncertain lookup blocks this operation. No native mutation is invoked. A later publish creates a new ID; missing history cannot prove that earlier execution never occurred. Receipt reconciliation and discard now also verify the local live checkpoint before reporting success.

Admission lookup race hardening (unreleased): the shared Desktop/TUI receipt lookup now rechecks both pending inbox and delivered history after an exact not-found response, using a captured receipt identity. Aborted reads cannot report a successful reconciliation after cancellation. Only an exact session/message not-found response counts as missing; other failures stop the operation. This adds one local read-only history request on the missing path, not a model call. A missing result remains advisory, not an atomic guarantee of non-execution.

TUI draft storage boundary (unreleased): both reads and mutations validate the current session's draft/admission map. A malformed saved receipt is not interpreted as an absent reservation. TUI storage callbacks are restricted to the awaited operation and may not apply after it has returned; callbacks recheck the captured session before writing. Old stores without an admissions map remain readable. This confirms local application only, not asynchronous disk durability or cross-process atomicity.

Desktop draft integrity (unreleased): the panel validates its persisted draft array and saved admission before displaying or mutating them. Loading and invalid storage now display unavailable counts rather than an empty list, and disable local draft editing/publishing while keeping native inbox review available. Mutation callbacks validate the live store again, and sparse arrays are rejected by the shared draft snapshot/comparison helpers. English and Turkish error text is included; other locales use the existing English fallback. No corrupt data is overwritten or automatically discarded by this path.

Native queue identity hardening (unreleased): cancellation also protects known dedicated Goal/Loop message-ID namespaces when metadata is missing. Reservation creation, equality, pending acknowledgements and history lookup share one strict saved-receipt identity check, and native request cancellation is rechecked after the response resolves. Invalid or mismatched receipts cannot authorize a local draft checkpoint. These are conservative identity/transport checks, not proof of exactly-once execution.

Unreleased: TUI and Desktop now use the same strict saved-receipt validation as native admission verification. Malformed receipt identities remain preserved as unavailable draft storage; neither surface presents them as a valid reservation. Native requests also recheck the original session after the response, so a completed request from an abandoned session cannot authorize a subsequent local checkpoint in another session. A lost response or changed session never proves that the host did not perform the mutation.

Unreleased TUI degraded mode: invalid local draft/receipt storage is shown as unavailable, not an empty list, without blocking native inbox review or confirmed cancellation. A saved admission hides draft-edit and clear actions until explicitly reconciled; a mismatched receipt cannot offer retry. Delivered history reconciliation now applies the same Goal/Loop/Automation metadata protections as pending inbox verification. No native mutation is initiated by opening the degraded menu.

Unreleased admission UX consistency: Desktop locks draft input/reordering while a saved receipt exists and disables publish/batch controls for mismatched receipts. The banner explains the mismatch rather than suggesting resend; verification of a different session is unavailable, but explicit local receipt resolution remains accessible. Both Desktop and TUI reject mismatched receipts before any publish confirmation. Desktop native selection callbacks recheck the rendered scope and exact pending payload, including after reconnects or refreshes.

Unreleased installer durability: actual file-mode edits acquire a cooperative exclusive `.opencode-queue-manager-config.lock` in the target directory. Concurrent Queue Manager installers cannot replace the same configuration at once. The original-content comparison still guards external edits (the official host CLI and editors do not participate in this lease). A lock left after a crash is not removed automatically: inspect its owner PID and stop/finish any installer before manually removing the stale lock. Successful config publication is not undone or reported as a failed edit solely because lock cleanup failed; a `lockWarning` is returned. Doctor and file-mode installer use the same strict UTF-8, regular-file and 16 MiB read checks. Dry-run/no-op operations do not create locks.

Unreleased installer diagnostics: `doctor` reports the cooperative configuration lock separately (`not-observed`, `recorded`, `invalid`, or `unavailable`) with a bounded observation wait; it never removes a lock or assumes a recorded PID is alive. The config/lock readers verify the opened file and read at most their byte limit plus one, even when a file grows during inspection. A recorded or unreadable lock produces a review instruction before another file-mode installation.

Unreleased installer follow-up: automatic config selection now rechecks the sibling opencode.json/opencode.jsonc under the installer lease and immediately before publication. If another config appears, file-mode editing refuses to proceed unless the user explicitly selected --config. Doctor distinguishes legacy-only configurations and ambiguous multiple Queue Manager registrations. Bounded file reads use small chunks instead of allocating the entire 16 MiB allowance on every comparison. An unrelated editor does not participate in the lease, so these remain conservative snapshot checks, not a global filesystem transaction.

Unreleased native inbox presentation: validated responses are detached snapshots rather than host-owned mutable item objects. Copying must preserve item identity, delivery and cancellation eligibility; an unsafe copy disables mutation. TUI single cancellation explicitly reports a changed/absent selection without sending a cancellation. After an uncertain single or partial cancellation, the native pending view is refreshed on a best-effort basis with uncertainty-specific messaging; no acknowledgement is invented. No new native SDK methods are required.

Unreleased installer follow-up: the native CLI list parser follows OpenCode 2.4.4's `ID VERSION SOURCE` table and matches the exact package source or its pinned spec. `cliListed` reports the observed listing, `cliInventory` distinguishes recognized and unavailable output, and `registrationStatus` distinguishes observed, disabled-in-config, unknown and not-observed states. A positive registration is not proof of GUI/TUI activation. An incomplete version probe no longer silently switches automatic install/uninstall to file mode; use explicit `--method config` for Desktop-only registration. `--json` failures also return a JSON object with a nonzero exit code.

Unreleased installer follow-up: a CLI version probe that exits unsuccessfully no longer silently authorizes a config-mode edit. On Windows, a failed `opencode --version` checks executable discovery before treating the CLI as absent. Explicit `--method config` remains available for Desktop-only use. File-mode inspection distinguishes disappearance during a read from initial absence and reads only the observed size plus one byte; POSIX uses a nonblocking, no-follow open where supported.

Unreleased draft confirmation: repeated-message and file-import actions retain the original draft snapshot through their dialog/read boundaries. If another editor changes the list or a receipt appears, the stale action must be opened again. Desktop and TUI do not append to a changed list using a previously confirmed snapshot.

### Native cancellation identity (current main, unreleased)

OpenCode 2.4.4 exposes each enqueued item's numeric `time.created` in the public Inbox API. Queue Manager's shared Desktop/TUI cancellation helper now retains and compares that timestamp along with the session, message ID and complete payload. A re-enqueued item with the same ID/text but a different creation time is skipped rather than cancelled using an earlier confirmation. Rows with missing or malformed creation times remain inspectable but are not eligible for cancellation. An admission reply with incomplete native identity also cannot confirm a saved receipt; the existing read-only reconciliation path remains available. This is a fresh-snapshot guard, not a server-side atomic compare-and-cancel operation. Changes between the final native read and cancel request, or reuse of all identity fields, remain outside its guarantee. Full host and rebuilt GUI validation remain pending.

Current-main receipt reconciliation: Queue Manager sends text-only drafts. Matching native message IDs, text and the admission marker are required on both pending and delivered lookups; attached files, agent mentions, skill attachments or malformed attachment fields make a receipt ambiguous and leave the draft intact. Goal/GoalX and Automation metadata remain protected. A missing lookup still does not prove that no execution took place. Real Desktop/TUI validation is required before release.
