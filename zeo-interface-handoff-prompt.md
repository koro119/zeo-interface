# ZEO Interface — engineering brief

*(Start a Claude Code session in the `zeo os` project root, then paste everything below the line.)*

---

You are a senior engineer taking over the **ZEO interface** — a Tauri v2 desktop app that is the
front-end for ZEO, a personal agentic OS. You are picking up mid-build. Work carefully, test as you
go, and do not relitigate decisions that are already locked.

## 0. Read these first (in order) — do not skip

1. `CLAUDE.md` — ZEO's identity, directory rules, `.trash` deletion rule, gstack usage.
2. `zeo-interface-plan.md` — the app's architecture, stack rationale, milestones, visual theme.
3. `zeo-interface-v2-plan.md` — **the plan for the work you're about to do**, including LOCKED decisions.
4. `Projects/zeo-interface/README.md` — how to install and run.
5. `Projects/zeo-interface/zeo-interface-mockup.html` — open in a browser; this is the visual source of truth for the theme.
6. Skim the code: `Projects/zeo-interface/src/`, `src-tauri/src/main.rs`, `sidecar/agent/index.js`.

Everything below is a summary — the docs above are authoritative. If something conflicts, ask me.

## 1. Current state (what already works)

- App lives in `Projects/zeo-interface/`. Tauri v2 (Rust core) + a webview UI + a Node "agent sidecar".
- **The pipe works end to end:** webview → Rust `send_message` command → Node sidecar → Rust events (`agent://event`) → webview. Don't break this.
- **M1 done:** the sidecar runs the real Claude Agent SDK (`query()`), on the user's **Claude
  subscription** (it deletes `ANTHROPIC_API_KEY` to avoid API billing), with `cwd = ZEO_HOME`,
  `systemPrompt` preset `claude_code`, and `settingSources` so `CLAUDE.md` + gstack load.
- **M2 done:** voice-out via macOS `say` (speaker toggle, interrupts on new message).
- **Theme:** dark blueprint "command deck", neon yellow `#e8ff00` primary, red `#ff342b` for
  alerts only, condensed display type (Anton), monospace labels (JetBrains Mono).

## 2. Known issues / do-not-touch

- **Rate-limit crash (fix in Phase 0):** when the subscription rate-limits, the agent subprocess
  exits with code 1 and takes the turn down. The sidecar must handle SDK errors gracefully.
- **Voice input (M3) is PAUSED — do not work on it.** The webview exposes no `getUserMedia`, so mic
  capture must eventually move to native Rust. Leave the current mic code as-is; it's parked.
- The left-panel vault stats and the center graph are currently **hardcoded placeholders** — that's Phase A.

## 3. Locked decisions (do not change without asking)

- Build **fixes first**, then features, in the phase order below.
- **Artifacts use LIVE self-refresh** — a data bridge back to ZEO, not baked snapshots.
- **Real Approve/Deny flow** replaces `bypassPermissions` in the multi-agent phase.
- **Persist** sheet/artifact layout across restarts.
- Stack is fixed: Tauri v2 + TypeScript Agent SDK sidecar + subscription auth. Local voice only.

## 4. Your job — phases, in order, one at a time

Do **not** start a phase until the previous one builds, runs, and meets its acceptance criteria.

**Phase 0 — Robustness.** Make the sidecar survive agent failures (rate_limit, overloaded, subprocess
exit): catch them, emit a clean `error` to the log, keep the sidecar alive, and recover on the next
message. *Done when:* triggering an error shows a readable message and the app keeps working.

**Phase A — Live vault + real graph.** Add a vault indexer + debounced file watcher in the Rust core
over `ZEO_HOME/Zettelkasten/`. Scan `.md` files: note count, total words, `[[wikilink]]` edges, MOC
count. Emit `vault://update { stats, graph:{nodes,links} }`. Webview: replace the decorative sphere
with a real force-directed graph (node per note, edges = links, size by degree/words), and drive the
left stats + word count from live data. Exclude `Templates/` and operational files. *Done when:*
editing/adding a note in the vault updates the numbers and graph live.

**Phase B — UI-command channel (backbone).** Register custom in-process Agent SDK tools in the sidecar
(`zeo_create_artifact`, `zeo_place_on_sheet`, `zeo_open_window`, `zeo_task_update`, …). When ZEO calls
one, the sidecar performs it and emits a structured `ui://` event; Rust forwards it (and creates windows
where needed). *Done when:* ZEO can, from chat, trigger a visible UI action.

**Phase C — Artifacts (live self-refresh).** ZEO writes themed self-contained HTML artifacts (ship an
artifact theme kit = the OS CSS variables + template so they match). Render in an `<iframe>`. Build the
**data bridge**: artifact JS `postMessage`s a named data request → webview → sidecar → ZEO/tool → data
back. Expose a tight set of named actions (e.g. `recent_emails`, `quote`, `headlines`, `vault_stats`),
not arbitrary tool access. *Done when:* ZEO builds e.g. a todo or stock artifact that refreshes its own data.

**Phase D — Sheets + windows.** Make "SHEET 01 / 07" real: 7 stacked views in one window, prev/next +
`Cmd+1..7`, sheet 1 = command deck. `zeo_place_on_sheet` mounts an artifact on a sheet; `zeo_open_window`
opens it as a closeable window instead. Persist the layout (small manifest) so it survives restart.
*Done when:* "put that on sheet 2" works, sheet nav works, layout persists.

**Phase E — Multi-agent view + approvals.** Track sub-agents from the SDK (parent id) and emit
`task://update [{id,role,status}]`. Build a task-dashboard artifact (cards: coding/reviewing/waiting).
Replace `bypassPermissions` with a real approval bridge: tool needing sign-off → `approval://request` →
Approve/Deny in the UI → resolves the tool. Add a minimized status box on the command deck when a task
runs in the background. *Done when:* a multi-step task shows live sub-agent status and pauses for approvals.

## 5. How to work

- Use **gstack** (installed globally): run `/autoplan` before each phase, implement, then `/review`
  and `/qa`. Follow Think → Plan → Build → Review → Test → Ship.
- **After each phase:** `cd Projects/zeo-interface && npm run dev`, verify the acceptance criteria
  yourself, confirm the Rust compiles cleanly, then commit with a clear message. One commit per phase.
- **Never break the existing message pipe** or the subscription-auth setup.
- Keep everything in the theme (neon yellow primary, red for alerts only, blueprint styling).
- Respect ZEO's rules: deletes go to `.trash/`, stay inside the project/base dir, don't touch the wider home dir.
- If a phase is blocked by an external dependency (e.g. a data artifact needs a Gmail/Drive MCP wired
  into the SDK session), stop and tell me rather than faking it.

## 6. Key files

- `src-tauri/src/main.rs` — Rust core: commands, sidecar spawn, event forwarding, TTS. Add vault indexer, UI events, windows here.
- `src-tauri/tauri.conf.json`, `capabilities/default.json` — window + permission config.
- `sidecar/agent/index.js` — the Agent SDK loop + stdio JSON protocol. Add UI tools, task tracking, approval bridge here.
- `src/index.html`, `src/styles.css`, `src/main.js` — the webview UI. Graph, sheets, artifacts, monitor here.

Start by reading the docs in §0, then propose your Phase 0 plan before writing code.
