// ZEO webview — M0
// Wires the deck UI to the Rust core: sends messages via the `send_message`
// command and renders `agent://event` events from the Node sidecar.

const logEl = document.getElementById("log");
const inputEl = document.getElementById("input");
const sendEl = document.getElementById("send");
const statusEl = document.getElementById("status");
const statusText = document.getElementById("statusText");
const speakerEl = document.getElementById("speaker");

// --- navigation state -------------------------------------------------------
const SHEETS = [
  { id: 1, name: "command deck", title: "vault" },
  { id: 2, name: "email", title: "inbox" },
  { id: 3, name: "projects", title: "workspace" },
  { id: 4, name: "calendar", title: "schedule" },
  { id: 5, name: "notes", title: "zettelkasten" },
  { id: 6, name: "system", title: "diagnostics" },
  { id: 7, name: "settings", title: "config" }
];
let currentSheet = 0;

function updateSheetIndicator() {
  const sheetIndicator = document.getElementById("sheetIndicator");
  const prevBtn = document.getElementById("prevSheet");
  const nextBtn = document.getElementById("nextSheet");

  if (sheetIndicator) {
    const num = String(currentSheet + 1).padStart(2, "0");
    sheetIndicator.textContent = `sheet ${num} / ${String(SHEETS.length).padStart(2, "0")}`;
  }

  if (prevBtn) prevBtn.disabled = currentSheet === 0;
  if (nextBtn) nextBtn.disabled = currentSheet === SHEETS.length - 1;
}

function navigateToSheet(index) {
  if (index < 0 || index >= SHEETS.length || index === currentSheet) return;
  currentSheet = index;
  updateSheetIndicator();
  size(); // update canvas size/position for new sheet
  addRow("tool", `switched to ${SHEETS[currentSheet].name}`);
}

// --- audio helpers (mic → 16k mono WAV) -------------------------------------
function resampleTo16k(input, inRate) {
  if (inRate === 16000) return input;
  const ratio = inRate / 16000;
  const outLen = Math.floor(input.length / ratio);
  const out = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const idx = i * ratio;
    const i0 = Math.floor(idx);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = idx - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}
function encodeWav16(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buf);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, "RIFF"); view.setUint32(4, 36 + samples.length * 2, true); ws(8, "WAVE");
  ws(12, "fmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  ws(36, "data"); view.setUint32(40, samples.length * 2, true);
  let o = 44;
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Uint8Array(buf);
}
function bytesToB64(bytes) {
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

// Strip markdown / wikilink / url noise so TTS reads clean prose.
function cleanForSpeech(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, " code block ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " link ")
    .replace(/[*_#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function now() {
  const d = new Date();
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}

function addRow(kind, text, { time = now(), html = false } = {}) {
  const row = document.createElement("div");
  row.className = "row " + kind;
  const t = document.createElement("span");
  t.className = "t";
  t.textContent = kind === "err" ? "!!" : time;
  const d = document.createElement("span");
  d.className = "d";
  if (html) d.innerHTML = text;
  else d.textContent = text;
  row.append(t, d);
  logEl.append(row);
  logEl.scrollTop = logEl.scrollHeight;
}

function setStatus(state, label) {
  statusEl.className = "live " + state; // on | off
  statusText.textContent = label;
}

// --- Tauri bridge -----------------------------------------------------------
const tauri = window.__TAURI__;
if (tauri) {
  const { invoke } = tauri.core;
  const { listen } = tauri.event;

  let voiceOut = true;
  function speak(text) {
    if (!voiceOut) return;
    const clean = cleanForSpeech(text);
    if (clean) invoke("speak", { text: clean }).catch(() => {});
  }

  speakerEl.addEventListener("click", () => {
    voiceOut = !voiceOut;
    speakerEl.classList.toggle("on", voiceOut);
    speakerEl.textContent = voiceOut ? "\u{1F50A}" : "\u{1F507}";
    speakerEl.title = "ZEO voice: " + (voiceOut ? "on" : "off");
    if (!voiceOut) invoke("stop_speaking").catch(() => {});
  });

  listen("agent://event", (evt) => {
    const p = evt.payload || {};
    switch (p.type) {
      case "status":
        setStatus("on", "READY");
        addRow("tool", p.text);
        break;
      case "assistant":
        addRow("zeo", "ZEO — " + p.text);
        speak(p.text);
        break;
      case "tool":
        addRow("tool", p.text);
        break;
      case "result":
        break;
      case "error":
        addRow("err", p.text || "agent error");
        break;
      case "usage":
        // Approximate tokens used/remaining reported from sidecar
        const tokensEl = document.getElementById("tokens");
        if (tokensEl) {
          const used = p.used || 0;
          const remaining = p.remaining;
          tokensEl.textContent = remaining ? `tokens: ${used} / ${remaining}` : `tokens: ${used}`;
        }
        break;
      case "core_switch":
        addRow("tool", `core switch requested — switching to ${p.to || 'copilot'}`);
        setStatus("off", `FALLBACK: ${p.to || 'copilot'}`);
        break;
      default:
        addRow("tool", JSON.stringify(p));
    }
  });

  // --- ZEO UI-command channel (Phase B) --------------------------------------
  // ZEO-driven actions (open_window handled natively by Rust; notify lands
  // here since it's just a log line on the deck, no window involved).
  listen("ui://event", (evt) => {
    const p = evt.payload || {};
    if (p.action === "open_window") {
      addRow("tool", "opened window — " + (p.title || "untitled"));
    } else if (p.action === "notify") {
      addRow(p.level === "alert" ? "err" : "tool", p.message || "");
    } else {
      addRow("tool", "ui: " + JSON.stringify(p));
    }
  });

  // --- TTS voice-reactive events ---------------------------------------------
  listen("tts://start", () => {
    isSpeaking = true;
    energyPhase = 0;
  });

  listen("tts://end", () => {
    isSpeaking = false;
  });

  // --- vault stats + graph (Phase A) -----------------------------------------
  function fmtStat(n) {
    n = Math.max(0, Math.floor(n || 0));
    const s = String(n);
    return s.length <= 3 ? s : s.slice(0, -3) + ",<em>" + s.slice(-3) + "</em>";
  }
  function applyVaultPayload(payload) {
    const stats = (payload && payload.stats) || {};
    const graph = (payload && payload.graph) || { nodes: [], links: [] };
    document.getElementById("statNotes").innerHTML = fmtStat(stats.notes);
    document.getElementById("statLinks").innerHTML = fmtStat(stats.links);
    document.getElementById("statMocs").innerHTML = fmtStat(stats.mocs);
    document.getElementById("count").innerHTML = fmtStat(stats.words);
    applyGraph(graph);
  }
  invoke("get_vault_snapshot").then(applyVaultPayload).catch((e) => addRow("err", "vault: " + e));
  listen("vault://update", (evt) => applyVaultPayload(evt.payload));

  async function send() {
    const text = inputEl.value.trim();
    if (!text) return;
    invoke("stop_speaking").catch(() => {}); // interrupt any current speech
    addRow("user", "you — " + text);
    inputEl.value = "";
    try {
      await invoke("send_message", { text });
    } catch (e) {
      addRow("err", String(e));
    }
  }

  sendEl.addEventListener("click", send);
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") send();
  });

  // --- mic capture (M3) -----------------------------------------------------
  const micEl = document.getElementById("mic");
  let recording = false, mediaStream = null, audioCtx = null, procNode = null, srcNode = null, chunks = [];

  async function startRec() {
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        addRow("err", "this webview exposes no microphone API — will switch to native capture");
        return;
      }
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      const name = e && e.name ? e.name : String(e);
      addRow("err", "mic blocked: " + name + (e && e.message ? " — " + e.message : ""));
      return;
    }
    invoke("stop_speaking").catch(() => {}); // don't record ZEO's own voice
    chunks = [];
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    srcNode = audioCtx.createMediaStreamSource(mediaStream);
    procNode = audioCtx.createScriptProcessor(4096, 1, 1);
    procNode.onaudioprocess = (e) => {
      chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    };
    srcNode.connect(procNode);
    procNode.connect(audioCtx.destination);
    recording = true;
    micEl.classList.add("rec");
    setStatus("on", "LISTENING");
  }

  async function stopRec() {
    recording = false;
    micEl.classList.remove("rec");
    if (procNode) procNode.disconnect();
    if (srcNode) srcNode.disconnect();
    if (mediaStream) mediaStream.getTracks().forEach((t) => t.stop());
    const sr = audioCtx ? audioCtx.sampleRate : 48000;
    if (audioCtx) await audioCtx.close();

    let len = 0;
    for (const c of chunks) len += c.length;
    const pcm = new Float32Array(len);
    let off = 0;
    for (const c of chunks) { pcm.set(c, off); off += c.length; }
    if (pcm.length < sr * 0.3) { setStatus("on", "READY"); return; } // too short

    const wav = encodeWav16(resampleTo16k(pcm, sr), 16000);
    setStatus("on", "TRANSCRIBING");
    try {
      const text = await invoke("transcribe", { audioB64: bytesToB64(wav) });
      setStatus("on", "READY");
      const t = (text || "").trim();
      if (t) { inputEl.value = t; send(); }
      else addRow("tool", "(no speech detected)");
    } catch (e) {
      setStatus("on", "READY");
      addRow("err", String(e));
    }
  }

  micEl.addEventListener("click", () => (recording ? stopRec() : startRec()));
} else {
  // Opened outside Tauri (e.g. plain browser preview): UI still renders.
  setStatus("off", "NO CORE");
  addRow("tool", "running without the Tauri core — open via `npm run dev`");
  sendEl.disabled = true;
  document.getElementById("mic").disabled = true;
  speakerEl.disabled = true;
}

// --- navigation controls ----------------------------------------------------
const prevBtn = document.getElementById("prevSheet");
const nextBtn = document.getElementById("nextSheet");

if (prevBtn) {
  prevBtn.addEventListener("click", () => navigateToSheet(currentSheet - 1));
}
if (nextBtn) {
  nextBtn.addEventListener("click", () => navigateToSheet(currentSheet + 1));
}

// Initialize navigation UI
updateSheetIndicator();

// --- keyboard shortcuts -----------------------------------------------------
document.addEventListener("keydown", (e) => {
  // Cmd/Ctrl + [ or ] for sheet navigation
  if ((e.metaKey || e.ctrlKey) && e.key === "[") {
    e.preventDefault();
    navigateToSheet(currentSheet - 1);
  } else if ((e.metaKey || e.ctrlKey) && e.key === "]") {
    e.preventDefault();
    navigateToSheet(currentSheet + 1);
  }
  // Cmd/Ctrl + number (1-7) to jump to specific sheet
  else if ((e.metaKey || e.ctrlKey) && e.key >= "1" && e.key <= "7") {
    e.preventDefault();
    navigateToSheet(parseInt(e.key) - 1);
  }
});

// --- clock ------------------------------------------------------------------
const clk = document.getElementById("clock");
function tick() { clk.textContent = now(); }
tick();
setInterval(tick, 10000);

// --- knowledge graph (force-directed, live from the vault indexer) ---------
// Phase A: replaces the decorative sphere. One node per real Zettelkasten
// note, edges from resolved [[wikilinks]], sized by link degree + word count.
const cv = document.getElementById("graph");
const g = cv.getContext("2d");
let W, H, DPR;

// Sphere rendering parameters
function getSphereParams() {
  // Sheet 1: large centered; Sheets 2–7: small bottom-left
  if (currentSheet === 0) {
    return { cx: W / 2, cy: H / 2, radius: Math.min(W, H) * 0.38, scale: 1.0 };
  } else {
    return { cx: 90, cy: H - 90, radius: 54, scale: 0.38 };
  }
}

function size() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = cv.clientWidth; H = cv.clientHeight;
  cv.width = W * DPR; cv.height = H * DPR;
  g.setTransform(DPR, 0, 0, DPR, 0, 0);
}

let simNodes = []; // { id, title, words, degree, moc, x, y, vx, vy }
let simLinks = []; // { a, b } — indexes into simNodes

// Voice-reactive state
let isSpeaking = false;
let speakingEnergy = 0; // 0-1, simulated amplitude for voice reactivity
let energyPhase = 0; // for randomized pulse cadence

function nodeRadius(n) {
  return Math.max(3, Math.min(15, 3 + n.degree * 2.2 + Math.sqrt(n.words || 0) * 0.18));
}

// Merge fresh graph data into the running simulation, keeping existing
// nodes' positions (matched by id) so the layout doesn't jump on every edit —
// only new/removed notes perturb it.
function applyGraph(graph) {
  const prev = new Map(simNodes.map((n) => [n.id, n]));
  const cx = (W || 300) / 2, cy = (H || 300) / 2;
  simNodes = (graph.nodes || []).map((n) => {
    const old = prev.get(n.id);
    return {
      id: n.id,
      title: n.title,
      words: n.words,
      degree: n.degree,
      moc: !!n.moc,
      x: old ? old.x : cx + (Math.random() - 0.5) * 60,
      y: old ? old.y : cy + (Math.random() - 0.5) * 60,
      vx: old ? old.vx : 0,
      vy: old ? old.vy : 0,
    };
  });
  const index = new Map(simNodes.map((n, i) => [n.id, i]));
  simLinks = (graph.links || [])
    .map((l) => ({ a: index.get(l.source), b: index.get(l.target) }))
    .filter((l) => l.a !== undefined && l.b !== undefined);
}

function step() {
  const n = simNodes.length;
  if (!n) return;
  const { cx, cy, scale } = getSphereParams();

  // Update speaking energy with simulated speech cadence
  if (isSpeaking) {
    energyPhase += 0.08 + Math.random() * 0.04;
    // Randomized pulse envelope to simulate speech cadence
    const envelope = (Math.sin(energyPhase * 0.5) * 0.5 + 0.5) * (0.7 + Math.random() * 0.3);
    speakingEnergy += (envelope - speakingEnergy) * 0.15;
  } else {
    // Ease back to calm
    speakingEnergy *= 0.92;
  }

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = simNodes[i].x - simNodes[j].x, dy = simNodes[i].y - simNodes[j].y;
      const d2 = dx * dx + dy * dy + 0.01, d = Math.sqrt(d2);
      const force = 900 / d2 * (scale || 1);
      const fx = (dx / d) * force, fy = (dy / d) * force;
      simNodes[i].vx += fx; simNodes[i].vy += fy;
      simNodes[j].vx -= fx; simNodes[j].vy -= fy;
    }
  }
  for (const l of simLinks) {
    const a = simNodes[l.a], b = simNodes[l.b];
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.max(1, Math.hypot(dx, dy));
    const force = (d - 90 * (scale || 1)) * 0.02;
    const fx = (dx / d) * force, fy = (dy / d) * force;
    a.vx += fx; a.vy += fy;
    b.vx -= fx; b.vy -= fy;
  }

  // Voice-reactive outward pulse
  if (speakingEnergy > 0.05) {
    const pulseStrength = speakingEnergy * 0.3 * (scale || 1);
    for (const node of simNodes) {
      const dx = node.x - cx, dy = node.y - cy;
      const dist = Math.max(1, Math.hypot(dx, dy));
      node.vx += (dx / dist) * pulseStrength;
      node.vy += (dy / dist) * pulseStrength;
    }
  }

  for (const node of simNodes) {
    node.vx += (cx - node.x) * 0.002;
    node.vy += (cy - node.y) * 0.002;
    node.vx *= 0.85; node.vy *= 0.85;
    node.x += node.vx; node.y += node.vy;
  }
}

function draw() {
  g.clearRect(0, 0, W, H);
  const { cx, cy, radius, scale } = getSphereParams();
  if (!simNodes.length) {
    g.fillStyle = "rgba(255,255,255,0.28)";
    g.font = "10px JetBrains Mono, monospace";
    g.textAlign = "center";
    g.fillText("no notes indexed yet", cx, cy);
    return;
  }
  // Animate sphere breathing and jitter
  let orbScale = 1 + (isSpeaking ? 0.08 * speakingEnergy : 0.02 * Math.sin(performance.now() / 1800));
  let orbJitter = isSpeaking ? (Math.random() - 0.5) * 2.5 * speakingEnergy : 0;
  // Draw orb background
  g.save();
  g.globalAlpha = 0.22 + 0.18 * speakingEnergy;
  g.beginPath();
  g.arc(cx + orbJitter, cy + orbJitter, radius * orbScale, 0, Math.PI * 2);
  g.fillStyle = isSpeaking ? "rgba(232,255,0,0.18)" : "rgba(232,255,0,0.10)";
  g.shadowColor = "#e8ff00";
  g.shadowBlur = isSpeaking ? 38 : 18;
  g.fill();
  g.restore();
  // Draw links
  g.lineWidth = 0.8 * (scale || 1);
  for (const l of simLinks) {
    const a = simNodes[l.a], b = simNodes[l.b];
    g.strokeStyle = isSpeaking ? "rgba(232,255,0,0.28)" : "rgba(232,255,0,0.16)";
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
  }
  // Draw nodes
  for (const node of simNodes) {
    const r = nodeRadius(node) * (scale || 1) * (1 + 0.13 * speakingEnergy);
    g.shadowColor = "rgba(232,255,0,0.65)";
    g.shadowBlur = node.moc ? 16 : 10;
    g.fillStyle = node.moc ? "rgba(255,255,255,0.92)" : "rgba(232,255,0,0.85)";
    g.beginPath(); g.arc(node.x, node.y, r, 0, Math.PI * 2); g.fill();
  }
  g.shadowBlur = 0;
}

function frame() {
  size();
  step();
  draw();
  requestAnimationFrame(frame);
}
frame();
