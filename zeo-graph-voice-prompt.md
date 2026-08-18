# ZEO task — voice-reactive sphere + per-sheet placement

*(Paste below the line into the ZEO / Claude Code session working on `Projects/zeo-interface`.)*

---

Two focused changes to the command-deck knowledge-graph visual. First read: `src/main.js` (the
`#graph` canvas renderer), `src/index.html`, `src/styles.css`, and the `speak` / `stop_speaking`
flow (webview `main.js` + the `speak` command in `src-tauri/src/main.rs`).

## 1. Make the graph a voice-reactive sphere

- The centre knowledge-graph visual should read as a **sphere / orb** that **reacts when ZEO is
  speaking** — think a Siri-style orb. While ZEO talks, the sphere energises: nodes pulse outward,
  links brighten, subtle "breathing" scale + jitter; when idle, it settles into a slow, calm
  rotation.
- **Technical reality — don't fake an FFT.** TTS currently runs through the native macOS `say`
  process, so the webview has no audio waveform to analyse. Drive the reaction from **speaking
  state**, not real audio:
  - Give the webview a `speaking` flag. Cleanest: have the Rust `speak` command emit a
    `tts://start` event and emit `tts://end` when the `say` child process exits (and on
    `stop_speaking`). The webview toggles `speaking` on those events.
  - While `speaking`, animate the sphere with an energy/amplitude value (pulse, brighten, slight
    radius wobble); use a randomised amplitude envelope so it feels like speech cadence. On
    `tts://end`, ease back to calm.
- If true waveform-reactivity is wanted later, that requires routing TTS audio through Web Audio
  (an `AnalyserNode`) instead of native `say` — note it as a follow-up, don't approximate it now.

## 2. Sphere placement depends on the sheet

- The sphere is the **large centrepiece only on Sheet 1** (the command deck), as it is now.
- On **Sheets 2–7**, it must NOT be centred — render a **small-scale version docked in the
  bottom-left corner** (compact orb, same style, reduced size), so the graph stays present and
  ambient while the sheet shows its artifact/dashboard.
- Use **one shared sphere renderer**, parameterised by size + position (centre-large vs
  corner-small) so both are the same code, not a duplicate.
- This depends on the 7-sheet system (Phase D of `zeo-interface-v2-plan.md`). If sheets aren't
  built yet, fold this into Phase D: sheet 1 → full centred sphere; sheets 2–7 → small
  bottom-left sphere plus the sheet's content.

## Acceptance

- On sheet 1 the sphere is centred and visibly pulses/energises while ZEO is speaking, calm when
  idle.
- Switching to any other sheet shows a small sphere pinned bottom-left, using the same renderer.
- `npm run dev` builds and runs; the existing message pipe and theme are unchanged.
