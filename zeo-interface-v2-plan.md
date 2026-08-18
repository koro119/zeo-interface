# ZEO Interface — v2 plan (fixes + artifacts + multi-agent)

Planning doc. **No code changes yet** — this is for review. Covers two fixes (live vault data,
real knowledge graph) and three features (artifacts, sheets/windows, multi-agent task view),
plus one robustness fix surfaced by the last run.

---

## The unifying idea

Most of what's requested needs one capability the app doesn't have yet: **ZEO being able to
drive the UI**, not just print chat. "Make a todo list and put it on sheet 2" means the agent
must issue a structured command the interface understands.

The backbone for that is a small set of **ZEO UI tools** — custom in-process tools we register
with the Agent SDK (it supports this). When ZEO calls e.g. `zeo_create_artifact` or
`zeo_place_on_sheet`, the sidecar runs it (writes a file, emits an event) and the webview reacts.
Features 3, 4 and the sheet system all ride on this one channel. Build it once, reuse everywhere.

The two fixes ride on a second new piece: a **vault indexer + file watcher** in the Rust core
that scans your Zettelkasten and pushes live stats + real graph data to the UI.

So: two new foundations (UI-command channel, vault indexer), then the features stack on top.

---

## Fix 1 + 2 — live vault data & real knowledge graph

**Now:** the left stats (1,204 / 3,918 / 27 / 12 / 135,000) are hardcoded placeholders, and the
center graph is a decorative 140-point sphere unrelated to your notes.

**Plan:** a vault indexer in the Rust core.
- On startup and whenever files change (a debounced filesystem watcher on `Zettelkasten/`), scan
  every `.md`: count notes, sum words, extract `[[wikilinks]]` to build edges, count MOCs.
- Emit a `vault://update` event carrying `{ stats, graph: { nodes, links } }`.
- The webview replaces the sphere with a **real force-directed graph**: one node per note, edges
  from wikilinks, node size by word count or link degree, neon theme. Stats update live.

**Consequences to expect (honest):**
- Your real vault is small right now (a handful of notes), so the numbers and the graph will be
  *small and accurate* — the "135,000 words / dense sphere" was always fake. Fix 1 and Fix 2 are
  really the same fix: make everything reflect the real vault, so word count and node count agree
  automatically.
- Scope: only `Zettelkasten/` notes count as graph nodes — operational files (CLAUDE.md, plan
  docs, gstack.md) and `Templates/` are excluded so the graph stays clean.
- Large-vault performance (thousands of notes) needs a capped/worker-based layout later; fine now.

---

## Feature 3 — ZEO creates artifacts

**Goal:** ZEO can generate any mini-app/artifact (stock view, news, recent emails, todo list, …)
in the OS theme, then either pin it to a sheet or pop it into its own window.

**How an artifact is made:**
- ZEO calls a `zeo_create_artifact` tool with a title + self-contained themed HTML. The sidecar
  writes it to `artifacts/<id>.html` and registers it. We give ZEO an **artifact theme kit**
  (the OS's CSS variables + base styles) and a template so generated artifacts match the
  neon-blueprint look automatically.
- Rendering options: **in a sheet** (an `<iframe>` in that sheet's content area — clean
  isolation) or **in its own window** (Rust opens a closeable `WebviewWindow` on the file).

**Data — DECIDED: live self-refresh.**
- Artifacts get a **data bridge**: the artifact's JS can call back to ZEO to fetch fresh data on
  demand (e.g. a stock view that refreshes, an inbox that re-pulls). Mechanism: the artifact
  `postMessage`s a request → the host webview forwards it to the sidecar → ZEO/tool returns data →
  back to the artifact. (Same shape as the Cowork `callMcpTool` bridge.)
- We expose a tight, safe request surface to artifacts (named data actions like `recent_emails`,
  `quote`, `headlines`, `vault_stats`) rather than letting artifact JS run arbitrary tools.
- **Dependency:** data-backed artifacts need their source available to the sidecar — the Gmail/Drive
  connectors are attached in the desktop app and must be made available to the Agent SDK session;
  stock/news use ZEO's browsing. Real setup, not free; the bridge is the bigger lift than snapshot
  would've been, but gives genuinely live artifacts.

---

## Feature 3b — the 7 sheets + windows

**Goal:** "SHEET 01 / 07" becomes real. Sheet 1 = command deck; sheets 2–7 = slots you can fill
with artifacts. Or, if you don't want it on a sheet, it opens as a separate closeable window.

**Plan:**
- **Sheet switching is mostly frontend** — 7 stacked views in the one window, prev/next arrows +
  number in the footer, plus keyboard (`←/→`, or `Cmd+1..7`). (This clarifies your note about
  "changing the Rust app": the *switching* itself is UI; Rust changes are for opening separate
  **windows**, receiving the agent's "place on sheet 2" directive, and saving the layout.)
- `zeo_place_on_sheet({ artifact, sheet })` mounts an artifact on a sheet; `zeo_open_window`
  opens it standalone.
- **Persistence:** a small manifest so your sheet layout + artifacts survive a restart
  (recommended — otherwise the deck resets every launch).

---

## Feature 4 — multi-agent task view

**Goal:** for complex jobs (plan → build → deploy → manage), ZEO runs sub-agents; show a live
dashboard of what each is doing (reviewing, coding, waiting for approval) with interactive
approvals, and a small status box on the command deck when a task is running in the background.

**Plan (biggest phase, depends on the UI channel):**
- **Track sub-agents.** The Agent SDK spawns sub-agents; their messages carry a parent id. The
  sidecar watches these and maintains a live list — `[{ id, role, status }]` — emitted as
  `task://update`.
- **Task dashboard artifact:** a built-in special artifact showing each sub-agent as a card
  (coding / reviewing / waiting), auto-updating.
- **Approval bridge (important):** this is where we finally replace the current
  `bypassPermissions` with a real approval flow. When a sub-agent's tool needs sign-off, the
  sidecar pauses that tool, emits an `approval://request`, the dashboard shows Approve / Deny,
  and your choice resolves it. This powers the "waiting for approval" cards **and** makes ZEO
  safer (it stops auto-running everything).
- **Minimized monitor:** when a task runs and you switch back to the command deck, a small
  floating card (corner of the deck) shows quick status + click-to-jump to the task sheet.

---

## Robustness fix (from the last run)

`rate_limit` made the agent subprocess exit with code 1 — a hard crash mid-turn. Fix: the sidecar
should catch SDK-level failures (rate_limit, overloaded, process exit), report them cleanly in the
log, keep itself alive, and restart the agent session on the next message instead of dying. Small
but it directly bit you. Worth doing early.

---

## Proposed build order

1. **Robustness fix** — graceful agent-error handling (quick, unblocks daily use).
2. **Phase A — live vault** — indexer + watcher + real graph (fixes 1 & 2).
3. **Phase B — UI-command channel** — the ZEO UI tools backbone.
4. **Phase C — artifacts (snapshot)** — creation + theme kit + render in a window.
5. **Phase D — sheets + windows** — 7-sheet nav, place-on-sheet, persistence.
6. **Phase E — multi-agent view** — sub-agent tracking, task dashboard, real approval flow,
   minimized monitor.

Each phase is independently shippable and builds on the last.

---

## Decisions — LOCKED

1. **Order:** fixes first — robustness fix + live vault/graph, then UI-tools backbone, then
   artifacts, sheets, multi-agent. ✓
2. **Artifact data:** live self-refresh — artifacts pull fresh data via a bridge back to ZEO. ✓
   (Bigger build than snapshot, but genuinely live artifacts.)
3. **Approvals:** yes — replace `bypassPermissions` with a real Approve/Deny flow in Phase E. ✓
4. **Persistence:** yes — sheet/artifact layout survives restart (small manifest). ✓
