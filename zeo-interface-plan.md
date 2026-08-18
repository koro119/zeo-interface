# ZEO Interface — Build Plan (Phase 5)

The Jarvis-style voice + text shell that wraps ZEO. This is the architecture and milestone
plan; no code yet. It's a *separate application* from the CLAUDE.md/gstack config — that config
defines ZEO's behavior; this app is a front-end that talks to it.

---

## 1. Scope

**Goal:** a desktop app that opens into ZEO and supports both typed and spoken interaction —
you talk or type, ZEO acts (using the same agent, tools, and CLAUDE.md rules already built), and
replies come back as text and optionally speech.

**Explicitly *not* in scope:** reimplementing agent logic. The app is a thin shell. All the
thinking, tool use, file ops, email, and vault work happen through the **Claude Agent SDK**,
which runs the exact Claude Code harness ZEO is already configured on. The UI never calls the
model directly for agent work — it drives the SDK.

**v1 target:** a working *text* loop in a real desktop window — type a message, watch ZEO stream
a response, see tool activity. Voice is layered on top once that loop is solid. Trying to build
voice and the shell simultaneously is the main way this phase stalls.

---

## 2. Stack decisions

These were left to me; here's each call and why.

**Shell: Tauri.** Rust core + the OS's built-in webview, so the app is small and light and nothing
ships a bundled browser. Two consequences to design around. First, because the Agent SDK is
JavaScript and Tauri's core is Rust, the SDK runs as a **Node sidecar** — a small Node process Tauri
launches at startup and talks to over stdio (or a local socket). That's the one bit of extra plumbing
vs. Electron. Second — and this is where Tauri pays off here — the local voice binaries (`whisper.cpp`,
Piper) are exactly the kind of native sidecar Tauri is built to spawn and manage, so the voice layer is
clean. Net: slightly more wiring for the agent, less for voice, and a much lighter app.

**Agent layer: Claude Agent SDK (TypeScript), in a Node sidecar.** `query()` returns an async
iterator, so streaming is native — the sidecar `for await`s over messages and forwards each chunk to
the Rust core, which emits it to the webview. Branch on message type (assistant text, tool_use,
tool_result, result). Enable partial-message streaming for token-by-token output. MCP servers (your
Gmail, Drive, Microsoft 365 once approved) attach in the agent config and their tools appear
automatically — same connectors ZEO already uses. Auth uses your **Claude subscription** (decided), so
no per-token billing.

**STT: local Whisper (`whisper.cpp`).** Free, private, no per-use cost, fully offline. `whisper.cpp`
is a fast C++ port of OpenAI's open Whisper model that runs on your machine; the `base` or `small`
English model is a good accuracy/speed balance for a personal tool. It bundles as a native binary the
Electron main process spawns, or via Node bindings. Higher first-token latency than a cloud API, but
zero cost and nothing leaves your machine. (Cheap alternative for very early testing: the browser's
built-in Web Speech API — but it's unreliable in Electron and routes through Google, so Whisper is the
real answer.)

**TTS: Piper, with macOS `say` as the zero-setup placeholder.** Both free. For milestones M2 onward,
start with macOS's built-in `say` command — instant, no install, robotic but functional — so the voice
loop works on day one. Then swap in **Piper** (`rhasspy/piper`), a free local neural TTS with genuinely
good voices and low latency, bundled as a binary like Whisper. No API, no key, no bill.

**Cost note:** the agent brain runs through the Agent SDK on your **existing Claude subscription** (the
same Pro auth Claude Code already uses), and both voice models are free and local. So this whole app
adds **no new recurring cost** — the reason we dropped the paid voice vendor.

**Summary:** Tauri (Rust core + system webview) + TypeScript Agent SDK in a Node sidecar (on your
Claude subscription) + local Whisper (STT) + Piper/`say` (TTS). Lightweight app, all-local voice,
zero new spend.

---

## 2a. Visual theme

**Dark command deck, blueprint chrome, neon yellow + red.** Not a plain chat window — a data-rich
command center on a near-black base (`#08090b`) with a faint technical grid, corner registration marks,
and monospace annotation labels (`ZEO OS 2.0`, `REV 2.0`, `FIG.01`, `SHEET 01 / 07`) that give it an
engineering-blueprint feel. A heavy condensed display wordmark (`/ZEO`, Anton), monospace for labels
(JetBrains Mono), clean sans for body (Inter). Surfaces are subtle dark glass (light blur, thin 1px
borders).

Layout is a three-column deck: **vault stats** (notes, links, MOCs, sparklines) · a **live knowledge-graph
sphere** as the centerpiece (rotating neon particle network = the Zettelkasten) with a hero metric under
it · a **live activity log** of ZEO's actions. Accent rules: **neon yellow `#e8ff00`** is the primary —
wordmark, graph glow, key numbers, active borders, the listening indicator — used enough to define the
look but not wash it. **Red `#ff342b`** is reserved strictly for alerts/markers (the REV triangle, a
flagged alert row). The chat/voice loop lives inside or alongside this deck rather than being the whole UI.

Reference: `zeo-interface-mockup.html`. Relies on modern CSS (grid, `backdrop-filter`, canvas) — well
supported by the system webview Tauri uses.

## 3. Architecture

```mermaid
flowchart TB
    subgraph WebView["Webview (UI — system browser)"]
        UI[Chat window: text input, transcript, mic button, audio out]
        MIC[Mic capture → PCM]
        SPK[Audio playback]
    end
    subgraph Core["Tauri core (Rust)"]
        CMD[Commands + events bridge]
        CFG[Config / auth]
    end
    subgraph Sidecars["Sidecar processes"]
        AGENT[Node: Agent SDK query loop]
        STT[whisper.cpp local STT]
        TTS[Piper / say local TTS]
    end
    UI -- typed text (invoke) --> CMD
    MIC -- audio frames --> CMD
    CMD -- spawn/pipe --> AGENT
    CMD -- spawn/pipe --> STT
    CMD -- spawn/pipe --> TTS
    STT -- transcript --> AGENT
    AGENT -- reply chunks --> CMD
    CMD -- events --> UI
    AGENT -- reply text --> TTS
    TTS -- audio --> SPK
    AGENT <-- tools/MCP --> EXT[(Files, Gmail, Drive, gstack skills)]
```

**Why this split:** Tauri keeps the **webview** (the UI) sandboxed with no system access, and routes
everything privileged through the **Rust core**, which spawns and supervises the sidecars (the Node
agent, Whisper, Piper) and holds config/auth. The UI never talks to the model or the filesystem
directly — it calls Rust `commands` and listens for Rust `events`. Any secrets live in the Rust core,
never in the webview.

---

## 4. Interaction loops

**Text path (v1):** user types → webview `invoke`s a Rust command → Rust forwards to the Node agent
sidecar → `query()` streams messages → each assistant chunk goes back through Rust as an event → UI
appends to transcript; tool_use/tool_result render as collapsible "ZEO is doing X" activity rows.
Final `result` message closes the turn.

**Voice path (v2):** mic button → webview captures PCM → frames to Rust → Whisper sidecar transcribes →
transcript feeds the same agent entry point as typed text → reply text streams to both the UI *and* the
TTS sidecar → audio plays back in the webview. Voice and text converge on one agent entry point, so the
whole agent layer is identical for both.

---

## 5. Module breakdown

- **`src-tauri/` (Rust core)** — defines the `commands` the UI can call and the `events` it emits;
  spawns and supervises the sidecars; holds config/auth; enforces that the webview has no direct
  system access.
- **`sidecar/agent/` (Node)** — wraps the Agent SDK: starts sessions, runs `query()`, maps SDK message
  types to events, sets the working directory (the `zeo os` folder) so CLAUDE.md + gstack load.
- **`whisper.cpp` binary (sidecar)** — spawned on mic-start, transcribes audio → text.
- **`piper` binary (or `say`) (sidecar)** — turns reply text into spoken audio.
- **`src/` (webview UI)** — the chat interface (transcript, input box, mic toggle, activity rows, audio
  playback). Plain web stack; framework choice (React/Svelte/vanilla) is a renderer detail, not load-bearing.

---

## 6. Milestones

- **M0 — Skeleton.** Tauri app boots into a window, Rust↔webview commands/events working, Node agent
  sidecar spawns and pings back. Empty chat UI.
- **M1 — Text loop.** Type → agent sidecar streams reply → rendered with tool activity. This is a usable ZEO GUI on its own.
- **M2 — Voice out.** Pipe replies through ElevenLabs TTS; ZEO speaks its answers. Text still the input.
- **M3 — Voice in.** Mic capture → Scribe streaming STT → feeds the text loop. Full spoken round-trip.
- **M4 — Polish.** Push-to-talk vs wake behavior, interrupt/barge-in (stop TTS when you speak), transcript
  history, error/reconnect handling, packaging into a launchable app.

Each milestone is independently useful; M1 alone gives you a desktop ZEO even if voice never ships.

---

## 7. Open questions & risks

- **Node sidecar bridging.** The main Tauri-specific work: reliably spawning the Node agent process,
  streaming messages Rust↔Node, and handling its lifecycle (crash/restart, shutdown with the app). This
  is the piece Electron wouldn't have needed — budget a little extra time for M0.
- **Anthropic auth for the SDK.** Decided: runs on your **Claude subscription** (like Claude Code), so no
  per-token billing. Just confirm the sidecar picks up that auth at startup.
- **Local model footprint.** Whisper + Piper binaries and model files add a few hundred MB and need some
  CPU/RAM. Fine on a modern Mac; just not zero. First-response latency will be higher than a cloud API —
  the price of free + private.
- **Rust in the mix.** Tauri's core is Rust. You won't write much (mostly command/event glue and sidecar
  spawning), but there's a small learning/setup curve vs. an all-JavaScript Electron app.
- **Barge-in complexity.** Letting you interrupt ZEO mid-sentence (stop TTS the moment you start talking)
  is the fiddliest voice-UX piece. Deferred to M4 deliberately; don't let it block earlier milestones.
- **"Opens straight into ZEO."** The spec wants launching the app to *be* ZEO. With this design that's
  the default — the window boots directly into the chat loop, no terminal step. The earlier terminal
  alias idea becomes optional.
- **Wake word / always-listening?** Not decided. v1 assumes push-to-talk (hold or click mic). Always-on
  wake-word listening is a bigger privacy + engineering commitment — flag for later.
- **Secrets handling.** Any Anthropic API key (if you don't use subscription auth) lives in main-process
  config only — never shipped to the renderer, never logged. With local voice models there are no other
  keys to manage, which is one more reason the free stack is simpler.

---

## 8. Suggested directory layout

Built as its own project under ZEO's `Projects/` folder, per CLAUDE.md rules:

```
Projects/zeo-interface/
├── package.json
├── src/                 # webview UI (chat interface)
├── src-tauri/           # Rust core
│   ├── src/main.rs      # commands, events, sidecar spawning
│   ├── tauri.conf.json  # app config, sidecar/binary registration
│   └── Cargo.toml
├── sidecar/
│   └── agent/           # Node process: Agent SDK integration
├── bin/                 # bundled whisper.cpp + piper binaries + models
└── README.md
```

---

*Stack verified 2026-07-03. Tauri (tauri.app); Claude Agent SDK docs (code.claude.com/docs/en/agent-sdk);
whisper.cpp (github.com/ggerganov/whisper.cpp) and Piper (github.com/rhasspy/piper) — both free/local.*
