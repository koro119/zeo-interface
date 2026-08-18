# ZEO Interface — M0 skeleton

The Tauri desktop shell for ZEO. This milestone (M0) proves the plumbing end to end:
the app boots into the command-deck theme, the Rust core spawns the Node agent sidecar,
and messages flow **webview → Rust → sidecar → Rust → webview**. The sidecar just echoes
for now; wiring the real Claude Agent SDK is M1.

See `../../zeo-interface-plan.md` for the full architecture and milestone plan.

## What works in M0

- Themed window (dark blueprint command deck, neon yellow + red).
- Rotating knowledge-graph sphere (visual placeholder for the vault).
- Live activity log fed by real events from the sidecar.
- Text input → `send_message` command → sidecar → echoed reply back in the log.
- Status indicator flips to `READY` once the sidecar reports in.

Left-column stats are static sample values in M0; they get wired to real vault data later.

## Prerequisites

- **Node.js 20+** (`node` must be on your PATH — the Rust core spawns it).
- **Rust** via [rustup](https://rustup.rs).
- **Tauri v2 system deps** — on macOS that's just the Xcode Command Line Tools
  (`xcode-select --install`). See https://v2.tauri.app/start/prerequisites/.

## Run (dev)

```bash
cd Projects/zeo-interface
npm install                       # Tauri CLI
cd sidecar/agent && npm install   # Claude Agent SDK (M1)
cd ../..
npm run dev                       # = tauri dev
```

First launch compiles the Rust core (a few minutes); later launches are fast. You should see
the ZEO window open, the status flip to `ZEO agent ready — Claude subscription`, then typing a
message runs the real agent — it thinks, uses tools, and follows your `CLAUDE.md` + gstack.

Auth uses your Claude subscription (the Claude Code OAuth login). The sidecar deletes
`ANTHROPIC_API_KEY` from its environment so it never silently falls back to per-token API
billing — if you *want* API-key billing, remove that line at the top of
`sidecar/agent/index.js`.

M1 runs tools without an interactive approval prompt (`permissionMode: "bypassPermissions"`),
since there's no prompt UI yet — ZEO's own CLAUDE.md guardrails still apply (deletes go to
`.trash`, stay in the base dir). A per-tool approval panel in the webview is a good later add.

## Layout

```
zeo-interface/
├── package.json          # Tauri CLI + scripts
├── src/                  # webview UI (index.html, styles.css, main.js)
├── src-tauri/            # Rust core
│   ├── Cargo.toml
│   ├── tauri.conf.json   # window + withGlobalTauri
│   ├── capabilities/     # webview permissions
│   └── src/main.rs       # spawns sidecar, send_message command, event forwarding
└── sidecar/agent/        # Node: JSON stdio protocol (M0 echo → M1 Agent SDK)
```

## Voice (M2 + M3)

**Voice-out (M2) — works out of the box.** ZEO speaks its replies using macOS `say` (no
install). The 🔊 button in the composer toggles voice on/off; sending a new message interrupts
whatever it's saying. To upgrade to nicer voices later, swap `say` for Piper in the `speak`
command in `src-tauri/src/main.rs`.

**Voice-in (M3) — needs whisper.cpp + a model.** Click the 🎤 button to record, click again to
stop; ZEO transcribes locally with whisper.cpp and sends the text. One-time setup:

```bash
brew install whisper-cpp          # provides the `whisper-cli` binary

# download a model (base.en is a good speed/accuracy balance, ~142 MB)
mkdir -p ~/.whisper
curl -L -o ~/.whisper/ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
```

Then point ZEO at the model before launching (add to your shell profile to make it stick):

```bash
export WHISPER_MODEL="$HOME/.whisper/ggml-base.en.bin"
# export WHISPER_BIN=whisper-cli   # only if the binary isn't named whisper-cli
npm run dev
```

macOS will ask for microphone permission the first time you record (declared in
`src-tauri/Info.plist` / `Info.dev.plist`). If `WHISPER_MODEL` isn't set, the mic button still
records but transcription returns a clear "no speech model set" message instead of crashing.

## Next milestones

- **M1 ✓** — Agent SDK `query()` loop, on your Claude subscription, loading CLAUDE.md + gstack.
- **M2 ✓** — voice-out via macOS `say` (speaker toggle, interrupt on new message).
- **M3 ✓** — mic capture → local whisper.cpp → auto-sent transcript.
- **M4** — package for distribution: switch the dev-time `node` spawn to a Tauri
  `externalBin` sidecar so Node ships inside the app, enable bundling. Optional voice upgrade
  to Piper; a per-tool permission panel; barge-in (stop TTS the moment you start talking).

## Note on the dev sidecar

M0 spawns `node sidecar/agent/index.js` directly from Rust (simple, no packaging). For a
shippable app, M4 moves this to Tauri's [externalBin sidecar](https://v2.tauri.app/develop/sidecar/)
so the app doesn't depend on the user having Node installed.
