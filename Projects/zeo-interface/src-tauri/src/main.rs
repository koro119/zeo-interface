// Prevents an extra console window on Windows in release.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::Engine;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
use tauri::{Emitter, Manager, State};

// Holds the sidecar's stdin so `send_message` can write to it.
struct AgentIo {
    stdin: Mutex<Option<ChildStdin>>,
}

// Keeps the child process alive for the app's lifetime and kills it on shutdown.
struct AgentChild(Mutex<Option<Child>>);

impl Drop for AgentChild {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
            }
        }
    }
}

// Tracks the current text-to-speech process so new speech interrupts old.
// Use an Arc<Mutex<...>> so the inner handle can be cloned and inspected from
// a background thread without moving the Tauri State reference into the
// thread (avoids lifetime issues).
struct TtsChild(std::sync::Arc<std::sync::Mutex<Option<Child>>>);

// Preferred core marker ("claude" or "copilot"). Updated at runtime when the
// sidecar requests a core switch (e.g., Claude usage limit exceeded).
struct PreferredCore(Mutex<String>);

impl Drop for TtsChild {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.0.lock() {
            if let Some(mut child) = guard.take() {
                let _ = child.kill();
            }
        }
    }
}

// Speak text aloud. M2: macOS `say` (zero setup). To upgrade to Piper later,
// swap the command here for the piper binary + a voice model.
#[tauri::command]
fn speak(text: String, tts: State<TtsChild>, app: tauri::AppHandle) -> Result<(), String> {
    let mut guard = tts.0.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
    }
    let clean = text.trim();
    if clean.is_empty() {
        return Ok(());
    }

    // Emit tts://start event
    let _ = app.emit("tts://start", serde_json::json!({}));

    let child = Command::new("say")
        .arg(clean)
        .spawn()
        .map_err(|e| format!("failed to start say: {e}"))?;

    *guard = Some(child);

    // Spawn thread to wait for completion and emit tts://end
    let app_clone = app.clone();
    // Clone the inner Arc so the background thread can observe the child
    // process without requiring the Tauri State reference to be 'static.
    let tts_clone = tts.0.clone();
    std::thread::spawn(move || {
        // Wait for the process to finish
        loop {
            std::thread::sleep(std::time::Duration::from_millis(100));
            if let Ok(mut guard) = tts_clone.lock() {
                let finished = match &mut *guard {
                    Some(child) => child.try_wait().ok().and_then(|s| s).is_some(),
                    None => true,
                };
                if finished {
                    break;
                }
            }
        }
        let _ = app_clone.emit("tts://end", serde_json::json!({}));
    });

    Ok(())
}

#[tauri::command]
fn stop_speaking(tts: State<TtsChild>, app: tauri::AppHandle) -> Result<(), String> {
    let mut guard = tts.0.lock().map_err(|e| e.to_string())?;
    if let Some(mut child) = guard.take() {
        let _ = child.kill();
    }
    // Emit tts://end event when manually stopped
    let _ = app.emit("tts://end", serde_json::json!({}));
    Ok(())
}

// Transcribe a 16 kHz mono WAV (base64) with whisper.cpp. Binary + model are
// configurable via WHISPER_BIN / WHISPER_MODEL env vars.
#[tauri::command]
fn transcribe(audio_b64: String) -> Result<String, String> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(audio_b64.as_bytes())
        .map_err(|e| format!("bad audio data: {e}"))?;

    let wav_path = std::env::temp_dir().join("zeo-stt.wav");
    std::fs::write(&wav_path, &bytes).map_err(|e| e.to_string())?;

    let bin = std::env::var("WHISPER_BIN").unwrap_or_else(|_| "whisper-cli".to_string());
    let model = std::env::var("WHISPER_MODEL").unwrap_or_default();
    if model.is_empty() {
        return Err(
            "no speech model set — install whisper.cpp and set WHISPER_MODEL to a ggml model path"
                .into(),
        );
    }

    let output = Command::new(&bin)
        .args([
            "-m",
            &model,
            "-f",
            wav_path.to_str().unwrap_or_default(),
            "-nt", // no timestamps
            "-np", // no progress prints -> clean stdout
            "-l",
            "en",
        ])
        .output()
        .map_err(|e| format!("could not run '{bin}': {e} — install whisper.cpp (brew install whisper-cpp)"))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("whisper failed: {}", err.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

fn unique_id() -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    format!("{}-{}", now.as_secs(), now.subsec_nanos())
}

// ---------------------------------------------------------------------------
// Vault indexer (Phase A) — scans Zettelkasten/ for live stats + graph data.
// ---------------------------------------------------------------------------

#[derive(serde::Serialize, Clone)]
struct VaultNode {
    id: String,
    title: String,
    words: usize,
    degree: usize,
    moc: bool,
}

#[derive(serde::Serialize, Clone)]
struct VaultLink {
    source: String,
    target: String,
}

#[derive(serde::Serialize, Clone)]
struct VaultStats {
    notes: usize,
    words: usize,
    links: usize,
    mocs: usize,
}

#[derive(serde::Serialize, Clone)]
struct VaultGraph {
    nodes: Vec<VaultNode>,
    links: Vec<VaultLink>,
}

#[derive(serde::Serialize, Clone)]
struct VaultPayload {
    stats: VaultStats,
    graph: VaultGraph,
}

fn zeo_home_dir() -> std::path::PathBuf {
    // src-tauri -> zeo-interface -> Projects -> zeo os (the ZEO base directory).
    std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../../.."))
}

// Recursively collect .md files under `root`, skipping `Templates/` and any
// hidden files/folders (dotfiles, .DS_Store, .obsidian) so the graph only
// reflects real notes.
fn collect_markdown_files(root: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
    let entries = match std::fs::read_dir(root) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            if name == "Templates" {
                continue;
            }
            collect_markdown_files(&path, out);
        } else if path.extension().and_then(|e| e.to_str()) == Some("md") {
            out.push(path);
        }
    }
}

// Tiny frontmatter reader: pulls a `key: value` line out of the leading
// `---` ... `---` block. Good enough for ZEO's own note template; not a
// general YAML parser.
fn read_frontmatter_field<'a>(frontmatter: &'a str, key: &str) -> Option<&'a str> {
    for line in frontmatter.lines() {
        let line = line.trim();
        if let Some(rest) = line.strip_prefix(key) {
            let rest = rest.trim();
            if let Some(value) = rest.strip_prefix(':') {
                return Some(value.trim());
            }
        }
    }
    None
}

fn split_frontmatter(content: &str) -> (Option<&str>, &str) {
    let trimmed = content.trim_start();
    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some(end) = rest.find("\n---") {
            let frontmatter = &rest[..end];
            let body = rest[end + 4..].trim_start_matches('\n');
            return (Some(frontmatter), body);
        }
    }
    (None, content)
}

// Extracts `[[link]]` targets, stripping `|alias` / `#heading` suffixes.
// Empty brackets (`[[ ]]`, used as a "note to write" placeholder) are skipped.
fn extract_wikilinks(body: &str) -> Vec<String> {
    let mut links = Vec::new();
    let mut i = 0;
    while let Some(start) = body[i..].find("[[") {
        let open = i + start + 2;
        match body[open..].find("]]") {
            Some(end_rel) => {
                let raw = &body[open..open + end_rel];
                let target = raw.split(['|', '#']).next().unwrap_or("").trim();
                if !target.is_empty() {
                    links.push(target.to_string());
                }
                i = open + end_rel + 2;
            }
            None => break,
        }
    }
    links
}

struct IndexedNote {
    id: String,
    title: String,
    words: usize,
    moc: bool,
    link_targets: Vec<String>,
}

fn scan_vault(zeo_home: &std::path::Path) -> VaultPayload {
    let root = zeo_home.join("Zettelkasten");
    let mut files = Vec::new();
    collect_markdown_files(&root, &mut files);

    let mut notes: Vec<IndexedNote> = Vec::new();
    let mut total_links = 0usize;

    for path in &files {
        let content = match std::fs::read_to_string(path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        let (frontmatter, body) = split_frontmatter(&content);
        let title = frontmatter
            .and_then(|fm| read_frontmatter_field(fm, "title"))
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                path.file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("untitled")
                    .to_string()
            });
        let is_moc = frontmatter
            .and_then(|fm| read_frontmatter_field(fm, "type"))
            .map(|t| t.eq_ignore_ascii_case("moc"))
            .unwrap_or(false);
        let words = body.split_whitespace().count();
        let link_targets = extract_wikilinks(body);
        total_links += link_targets.len();

        let id = path
            .strip_prefix(&root)
            .unwrap_or(path)
            .with_extension("")
            .to_string_lossy()
            .replace('\\', "/");

        notes.push(IndexedNote {
            id,
            title,
            words,
            moc: is_moc,
            link_targets,
        });
    }

    // Resolve link targets to note ids by matching the target text against
    // either a note's title or its filename stem — ZEO's convention is
    // "descriptive titles as IDs", so link text is the title (CLAUDE.md).
    let mut by_title: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    for note in &notes {
        by_title.insert(note.title.to_lowercase(), note.id.clone());
        if let Some(stem) = note.id.rsplit('/').next() {
            by_title
                .entry(stem.to_lowercase())
                .or_insert_with(|| note.id.clone());
        }
    }

    let mut links = Vec::new();
    let mut degree: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for note in &notes {
        for target in &note.link_targets {
            if let Some(target_id) = by_title.get(&target.to_lowercase()) {
                if *target_id != note.id {
                    links.push(VaultLink {
                        source: note.id.clone(),
                        target: target_id.clone(),
                    });
                    *degree.entry(note.id.clone()).or_insert(0) += 1;
                    *degree.entry(target_id.clone()).or_insert(0) += 1;
                }
            }
        }
    }

    let total_words: usize = notes.iter().map(|n| n.words).sum();
    let moc_count = notes.iter().filter(|n| n.moc).count();
    let note_count = notes.len();

    let nodes = notes
        .into_iter()
        .map(|n| VaultNode {
            degree: *degree.get(&n.id).unwrap_or(&0),
            id: n.id,
            title: n.title,
            words: n.words,
            moc: n.moc,
        })
        .collect();

    VaultPayload {
        stats: VaultStats {
            notes: note_count,
            words: total_words,
            links: total_links,
            mocs: moc_count,
        },
        graph: VaultGraph { nodes, links },
    }
}

#[tauri::command]
fn get_vault_snapshot() -> VaultPayload {
    scan_vault(&zeo_home_dir())
}

// Debounced watcher over Zettelkasten/: on any change, re-scan and push a
// fresh vault://update so the deck's stats + graph stay live.
fn start_vault_watcher(app: tauri::AppHandle) {
    let zeo_home = zeo_home_dir();
    let root = zeo_home.join("Zettelkasten");
    std::thread::spawn(move || {
        use notify_debouncer_mini::notify::RecursiveMode;
        use notify_debouncer_mini::new_debouncer;

        let (tx, rx) = std::sync::mpsc::channel();
        let mut debouncer = match new_debouncer(std::time::Duration::from_millis(400), tx) {
            Ok(d) => d,
            Err(e) => {
                eprintln!("[vault] failed to create watcher: {e}");
                return;
            }
        };
        if let Err(e) = debouncer.watcher().watch(&root, RecursiveMode::Recursive) {
            eprintln!("[vault] failed to watch {}: {e}", root.display());
            return;
        }
        for res in rx {
            if res.is_err() {
                continue;
            }
            let payload = scan_vault(&zeo_home);
            let _ = app.emit("vault://update", payload);
        }
    });
}

#[tauri::command]
fn send_message(text: String, io: State<AgentIo>) -> Result<(), String> {
    let mut guard = io.stdin.lock().map_err(|e| e.to_string())?;
    match guard.as_mut() {
        Some(stdin) => {
            let line = format!(
                "{}\n",
                serde_json::json!({ "type": "user", "id": unique_id(), "text": text })
            );
            stdin.write_all(line.as_bytes()).map_err(|e| e.to_string())?;
            stdin.flush().map_err(|e| e.to_string())?;
            Ok(())
        }
        None => Err("agent sidecar is not running".into()),
    }
}

fn spawn_process(preferred_core: &str) -> std::io::Result<Child> {
    // Dev-time path: run the Node script directly. For production bundling (M4),
    // switch to a Tauri externalBin sidecar so Node is packaged with the app.
    let script = concat!(env!("CARGO_MANIFEST_DIR"), "/../sidecar/agent/index.js");
    // ZEO's base directory (the vault / CLAUDE.md root) is three levels up from
    // src-tauri: src-tauri -> zeo-interface -> Projects -> zeo os.
    let zeo_home = concat!(env!("CARGO_MANIFEST_DIR"), "/../../..");

    let mut cmd = Command::new("node");
    cmd.arg(script).env("ZEO_HOME", zeo_home);
    // If a preferred core is requested, pass it so the sidecar can adapt.
    if preferred_core == "copilot" {
        cmd.env("USE_COPILOT", "1");
    }
    cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.spawn()
}

// ---------------------------------------------------------------------------
// ZEO UI-command channel (Phase B) — the sidecar's SDK tools emit a `ui`
// message over the same stdout protocol; this intercepts it here instead of
// forwarding it as a plain agent://event, since some actions (opening a
// window) need real OS-level work only Rust can do. Every action is still
// re-emitted as ui://event afterward so the main webview can react/log it.
fn handle_ui_message(app: &tauri::AppHandle, payload: &serde_json::Value) {
    let action = payload.get("action").and_then(|a| a.as_str()).unwrap_or("");
    if action == "open_window" {
        let id = payload.get("id").and_then(|v| v.as_str()).unwrap_or("0");
        let title = payload.get("title").and_then(|v| v.as_str()).unwrap_or("ZEO");
        let html = payload.get("html").and_then(|v| v.as_str()).unwrap_or("");
        open_zeo_window(app, id, title, html);
    }
    let _ = app.emit("ui://event", payload.clone());
}

fn open_zeo_window(app: &tauri::AppHandle, id: &str, title: &str, html: &str) {
    let path = std::env::temp_dir().join(format!("zeo-window-{id}.html"));
    if let Err(e) = std::fs::write(&path, html) {
        eprintln!("[ui] failed to write window content for {id}: {e}");
        return;
    }
    let url = match url::Url::from_file_path(&path) {
        Ok(u) => u,
        Err(_) => {
            eprintln!("[ui] failed to build file URL for window content: {}", path.display());
            return;
        }
    };
    let label = format!("zeo-win-{id}");
    if let Err(e) = tauri::WebviewWindowBuilder::new(app, label, tauri::WebviewUrl::External(url))
        .title(title)
        .inner_size(560.0, 680.0)
        .build()
    {
        eprintln!("[ui] failed to open window \"{title}\": {e}");
    }
}

// Sidecar robustness is handled at the source in sidecar/agent/index.js
// (it catches SDK/process failures and stays alive). This is the last-resort
// net in case the Node process dies anyway: detect the dead child via its
// closed stdout, tell the UI, and respawn with capped backoff so a
// persistently broken sidecar (e.g. node missing) doesn't loop forever.
const MAX_RESPAWN_ATTEMPTS: u32 = 3;

fn start_agent(app: tauri::AppHandle, attempt: u32, preferred_core: String) {
    let mut child = match spawn_process(&preferred_core) {
        Ok(c) => c,
        Err(e) => {
            let _ = app.emit(
                "agent://event",
                serde_json::json!({ "type": "error", "text": format!("failed to start ZEO agent sidecar: {e}") }),
            );
            return;
        }
    };

    {
        let io: State<AgentIo> = app.state();
        *io.stdin.lock().unwrap() = child.stdin.take();
    }

    // Forward the sidecar's stdout (newline-delimited JSON) to the webview.
    if let Some(stdout) = child.stdout.take() {
        let handle = app.clone();
        std::thread::spawn(move || {
            let started_at = std::time::Instant::now();
            let reader = BufReader::new(stdout);
            for line in reader.lines().map_while(Result::ok) {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let payload: serde_json::Value = serde_json::from_str(trimmed)
                    .unwrap_or_else(|_| serde_json::json!({ "type": "error", "text": trimmed }));
                if payload.get("type").and_then(|t| t.as_str()) == Some("ui") {
                    handle_ui_message(&handle, &payload);
                } else {
                    // Forward the event to the webview
                    let _ = handle.emit("agent://event", payload.clone());
                    // If the sidecar requests a core switch, perform it here by
                    // updating PreferredCore and respawning the agent with the
                    // new preference so a fallback core can take over.
                    if payload.get("type").and_then(|t| t.as_str()) == Some("core_switch") {
                        let to_core = payload.get("to").and_then(|v| v.as_str()).unwrap_or("copilot");
                        let _ = handle.emit(
                            "agent://event",
                            serde_json::json!({ "type": "tool", "text": format!("core switch requested: {to_core}") }),
                        );
                        // update preferred core state
                        let pc: State<PreferredCore> = handle.state();
                        if let Ok(mut guard) = pc.0.lock() {
                            *guard = to_core.to_string();
                        }
                        // Kill current child and respawn with the new preferred core
                        let ac: State<AgentChild> = handle.state();
                        if let Ok(mut guard) = ac.0.lock() {
                            if let Some(mut running) = guard.take() {
                                let _ = running.kill();
                            }
                        }
                        // Small delay then restart
                        std::thread::sleep(std::time::Duration::from_millis(300));
                        start_agent(handle.clone(), 0, to_core.to_string());
                    }
                }
            }

            // stdout closed => the sidecar process has exited unexpectedly
            // (a clean shutdown doesn't reach this thread — the app quits first).
            {
                let io: State<AgentIo> = handle.state();
                *io.stdin.lock().unwrap() = None;
            }

            // A sidecar that stayed up a while before dying gets a fresh
            // backoff budget rather than inheriting an old crash-loop count.
            let next_attempt = if started_at.elapsed().as_secs() >= 30 { 0 } else { attempt + 1 };

            // Read preferred core from state
            let pc: State<PreferredCore> = handle.state();
            let preferred = (pc.0.lock().map(|g| g.clone())).unwrap_or_else(|_| "claude".to_string());

            if next_attempt <= MAX_RESPAWN_ATTEMPTS {
                let _ = handle.emit(
                    "agent://event",
                    serde_json::json!({ "type": "error", "text": "ZEO agent process stopped unexpectedly — restarting…" }),
                );
                std::thread::sleep(std::time::Duration::from_millis(800));
                start_agent(handle.clone(), next_attempt, preferred);
            } else {
                let _ = handle.emit(
                    "agent://event",
                    serde_json::json!({ "type": "error", "text": "ZEO agent process stopped and could not be restarted automatically — restart the app to reconnect." }),
                );
            }
        });
    }

    // Surface sidecar crashes/logs to the terminal running `tauri dev`.
    if let Some(stderr) = child.stderr.take() {
        std::thread::spawn(move || {
            let reader = BufReader::new(stderr);
            for line in reader.lines().map_while(Result::ok) {
                eprintln!("[agent] {line}");
            }
        });
    }

    let ac: State<AgentChild> = app.state();
    *ac.0.lock().unwrap() = Some(child);
}

fn main() {
    tauri::Builder::default()
        .manage(AgentIo {
            stdin: Mutex::new(None),
        })
        .manage(TtsChild(std::sync::Arc::new(std::sync::Mutex::new(None))))
        .invoke_handler(tauri::generate_handler![
            send_message,
            speak,
            stop_speaking,
            transcribe,
            get_vault_snapshot
        ])
        .manage(AgentChild(Mutex::new(None)))
        .manage(PreferredCore(Mutex::new("claude".to_string())))
        .setup(|app| {
            // Start agent with preferred core from state (initially "claude")
            let pc: State<PreferredCore> = app.state();
            let preferred = (pc.0.lock().map(|g| g.clone())).unwrap_or_else(|_| "claude".to_string());
            start_agent(app.handle().clone(), 0, preferred);
            start_vault_watcher(app.handle().clone());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running ZEO");
}
