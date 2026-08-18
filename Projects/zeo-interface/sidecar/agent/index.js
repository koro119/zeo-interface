// ZEO agent sidecar — M1 + Phase B
// -----------------------
// Runs the real Claude Agent SDK. Speaks a newline-delimited JSON protocol over
// stdio with the Tauri Rust core.
//
//   IN  (stdin) : {"type":"user","id":"<uuid>","text":"..."}
//   OUT (stdout): {"type":"status","text":"..."}                  lifecycle
//                 {"type":"assistant","id":"<uuid>","text":"..."}  reply text
//                 {"type":"tool","id":"<uuid>","text":"<tool>"}    tool activity
//                 {"type":"result","id":"<uuid>"}                  turn complete
//                 {"type":"error","id?":"<uuid>","text":"..."}
//                 {"type":"ui","action":"open_window"|"notify",…}  ZEO-driven UI command
//
// Auth: uses your Claude subscription (the Claude Code OAuth login). We delete
// ANTHROPIC_API_KEY from the environment so the SDK never falls back to per-token
// API billing. Remove that line if you deliberately want to use an API key.

// Force subscription billing over any stray API key.
delete process.env.ANTHROPIC_API_KEY;

import readline from "node:readline";
import { z } from "zod";

const fs = await import('node:fs');
const path = await import('node:path');

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

// Conversation history (append-only) so a fallback core can pick up where Claude
// left off. Stored under ZEO_HOME/sidecar_history.jsonl
const historyFile = path.join(ZEO_HOME, 'sidecar_history.jsonl');
function appendHistory(entry) {
  try {
    fs.appendFileSync(historyFile, JSON.stringify(entry) + "\n", { encoding: 'utf8' });
  } catch (e) {
    // best-effort; don't crash the sidecar
    console.error('[sidecar] failed to write history:', e);
  }
}

// Simple token estimator (chars/4) for per-session usage reporting when the
// SDK doesn't expose usage info. This is approximate but helps the UI show
// a running indicator and trigger fallback when a quota-like error appears.
let sessionTokensUsed = 0;
function estimateTokensForText(text) {
  return Math.max(1, Math.floor(String(text || '').length / 4));
}


// Load the SDK lazily so a missing install produces a friendly message
// instead of crashing the sidecar on import.
let query = null;
let tool = null;
let createSdkMcpServer = null;
let loadError = null;
try {
  ({ query, tool, createSdkMcpServer } = await import("@anthropic-ai/claude-agent-sdk"));
} catch (e) {
  loadError = e && e.message ? e.message : String(e);
}

// ---------------------------------------------------------------------------
// ZEO UI-command channel (Phase B backbone) — custom in-process SDK tools ZEO
// can call to drive the interface instead of just printing chat. The tool
// handler performs the action here (writes/builds whatever it needs) and
// emits a structured `ui` message; Rust intercepts it for anything requiring
// OS-level action (opening a window) and forwards it to the webview either
// way so the command deck can react/log it.
//
// Only tools with a real, working effect today are registered — no stubs for
// features (artifacts-on-sheets, task dashboards) that don't exist yet.

let uiSeq = 0;
function nextUiId() {
  uiSeq += 1;
  return "ui-" + Date.now() + "-" + uiSeq;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Wraps an agent-supplied HTML fragment in the same command-deck chrome as
// the main window — blueprint grid background, neon glow, glass panel card,
// Anton/JetBrains Mono/Inter type — so opened windows read as part of the
// same OS, not a generic page. Mirrors src/styles.css's :root + body rules.
// A fuller shared "artifact theme kit" (one CSS file, not duplicated inline)
// lands in Phase C once artifacts render in-app via iframe.
function wrapArtifactHtml(title, bodyHtml) {
  return `<!doctype html><html><head><meta charset="utf-8">
<title>${escapeHtml(title || "ZEO")}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Anton&family=JetBrains+Mono:wght@400;600&family=Inter:wght@400;500;600&display=swap" rel="stylesheet">
<style>
  :root{
    --bg:#08090b;--neon:#e8ff00;--red:#ff342b;--text:#f3f3ef;
    --muted:rgba(255,255,255,0.42);--panel:rgba(255,255,255,0.028);
    --stroke:rgba(255,255,255,0.09);--neon-stroke:rgba(232,255,0,0.4);
    --mono:"JetBrains Mono",ui-monospace,Menlo,monospace;
    --sans:"Inter",-apple-system,system-ui,sans-serif;
    --disp:"Anton","Inter",sans-serif;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{height:100%}
  body{
    font-family:var(--sans);color:var(--text);
    background:
      linear-gradient(rgba(255,255,255,0.022) 1px, transparent 1px) 0 0/44px 44px,
      linear-gradient(90deg, rgba(255,255,255,0.022) 1px, transparent 1px) 0 0/44px 44px,
      radial-gradient(760px 460px at 50% 30%, rgba(232,255,0,0.05), transparent 62%),
      var(--bg);
    -webkit-font-smoothing:antialiased;
    padding:20px;
  }
  .mono{font-family:var(--mono);letter-spacing:.5px}
  .lbl{font-family:var(--mono);font-size:10px;letter-spacing:1.5px;color:var(--muted);text-transform:uppercase}
  .chrome{display:flex;align-items:center;gap:10px;font-size:10px;margin-bottom:16px}
  .chrome .box{border:1px solid var(--stroke);padding:4px 9px;color:var(--text)}
  .chrome .mid{flex:1;height:1px;background:repeating-linear-gradient(90deg,var(--stroke) 0 6px,transparent 6px 12px)}
  .card{background:var(--panel);border:1px solid var(--stroke);border-radius:4px;
    backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);padding:18px}
  h1,h2,h3{font-family:var(--disp);font-weight:400;letter-spacing:-0.3px}
  p,li{line-height:1.5}
  a{color:var(--neon)}
  code,pre{font-family:var(--mono)}
  ::selection{background:rgba(232,255,0,0.25)}
</style>
</head><body>
<div class="chrome"><span class="box mono">${escapeHtml(title || "ZEO")}</span><span class="mid"></span><span class="lbl">zeo artifact</span></div>
<div class="card">${bodyHtml || ""}</div>
</body></html>`;
}

let zeoUiServer = null;
if (createSdkMcpServer && tool) {
  zeoUiServer = createSdkMcpServer({
    name: "zeo_ui",
    version: "0.1.0",
    tools: [
      tool(
        "zeo_open_window",
        "Open a small standalone window in the ZEO desktop app showing HTML content you write. " +
          "Use this for things the user asked to see as their own window (e.g. a quick reference, " +
          "a generated list, a summary). `html` should be a body-content HTML fragment, not a full " +
          "document — ZEO's window chrome (dark theme, fonts) wraps it automatically.",
        { title: z.string().describe("Window title shown in its title bar."), html: z.string().describe("Body HTML fragment to render.") },
        async (args) => {
          const id = nextUiId();
          send({
            type: "ui",
            action: "open_window",
            id,
            title: args.title,
            html: wrapArtifactHtml(args.title, args.html),
          });
          return { content: [{ type: "text", text: `Opened a window titled "${args.title}".` }] };
        }
      ),
      tool(
        "zeo_notify",
        "Post a short status line to ZEO's live activity log on the command deck (visible in the " +
          "main window, no popup). Use level 'alert' sparingly, only for things needing the user's " +
          "attention — it renders in red. Default 'info' otherwise.",
        { message: z.string(), level: z.enum(["info", "alert"]).optional() },
        async (args) => {
          send({
            type: "ui",
            action: "notify",
            id: nextUiId(),
            message: args.message,
            level: args.level || "info",
          });
          return { content: [{ type: "text", text: "Posted to the activity log." }] };
        }
      ),
    ],
  });
}

// ZEO's base directory — the vault / CLAUDE.md root. Set by the Rust core.
const ZEO_HOME = process.env.ZEO_HOME || process.cwd();

// The message id of whatever turn is currently in flight, so a crash that
// bypasses our own try/catch (uncaughtException / unhandledRejection) can
// still close out the UI's pending turn instead of leaving it hanging.
let activeTurnId = null;

// Turn SDK/process failures (rate limits, overload, a crashed Claude Code
// subprocess) into short text worth showing a person, instead of a raw stack.
function friendlyMessage(err) {
  const raw = String(err && err.message ? err.message : err);
  if (/rate.?limit/i.test(raw)) return "ZEO hit a Claude usage/rate limit — switching to Copilot fallback until Claude recovers.";
  if (/overloaded/i.test(raw)) return "Claude's servers are overloaded right now — switching to Copilot fallback until Claude recovers.";
  if (/exited with code/i.test(raw)) return "The ZEO agent process exited unexpectedly (" + raw + ").";
  if (/aborted/i.test(raw)) return "ZEO's turn was interrupted.";
  return raw;
}

async function handleUser(msg) {
  // Append user message to conversation history so a fallback core can resume
  appendHistory({ type: 'user', id: msg.id, text: msg.text, ts: Date.now() });
  sessionTokensUsed += estimateTokensForText(msg.text);
  // Emit a usage update for the UI (approximate)
  send({ type: 'usage', used: sessionTokensUsed, remaining: null });

  if (!query) {
    send({
      type: "error",
      id: msg.id,
      text: "Agent SDK not installed — run `npm install` in sidecar/agent. (" + loadError + ")",
    });
    send({ type: "result", id: msg.id });
    return;
  }

  activeTurnId = msg.id;
  const run = query({
    prompt: msg.text,
    options: {
      cwd: ZEO_HOME,
      systemPrompt: { type: "preset", preset: "claude_code" },
      settingSources: ["user", "project", "local"],
      permissionMode: "bypassPermissions",
      ...(zeoUiServer ? { mcpServers: { zeo_ui: zeoUiServer } } : {}),
    },
  });

  try {
    for await (const m of run) {
      if (m.type === "assistant") {
        if (m.error) {
          send({ type: "error", id: msg.id, text: "agent: " + m.error });
          continue;
        }
        const content = (m.message && m.message.content) || [];
        let assistantText = '';
        for (const block of content) {
          if (block.type === "text" && block.text && block.text.trim()) {
            assistantText += block.text + "\n";
            send({ type: "assistant", id: msg.id, text: block.text });
          } else if (block.type === "tool_use") {
            send({ type: "tool", id: msg.id, text: block.name });
          }
        }
        if (assistantText.trim()) {
          appendHistory({ type: 'assistant', id: msg.id, text: assistantText.trim(), ts: Date.now() });
          sessionTokensUsed += estimateTokensForText(assistantText);
          // Emit usage update after assistant text
          send({ type: 'usage', used: sessionTokensUsed, remaining: null });
        }
      } else if (m.type === "result") {
        if (m.subtype && m.subtype !== "success") {
          send({ type: "error", id: msg.id, text: "turn ended: " + m.subtype });
        }
        send({ type: "result", id: msg.id });
      }
    }
  } catch (e) {
    // SDK/process failure mid-turn (e.g. rate limit killed the Claude Code
    // subprocess). Tear down the generator so we don't leave a zombie
    // subprocess behind, report cleanly, and close the turn so the UI
    // doesn't hang waiting for a "result" that will never come.
    try {
      await run.return();
    } catch {
      /* best-effort cleanup */
    }
    const raw = String(e && e.message ? e.message : e);
    // If this looks like a usage/rate limit, notify the UI and emit a core
    // switch event so the frontend / Rust core can fall back to a Copilot
    // core (if available). We also persist the history so the fallback has
    // context to continue.
    if (/rate.?limit|usage limit|out of tokens|quota/i.test(raw)) {
      send({ type: "error", id: msg.id, text: friendlyMessage(e) });
      send({ type: "core_switch", to: "copilot", reason: raw });
      // write a small marker to history
      appendHistory({ type: 'switch', reason: 'claude_rate_limit', ts: Date.now() });
    } else {
      send({ type: "error", id: msg.id, text: friendlyMessage(e) });
    }
    send({ type: "result", id: msg.id });
  } finally {
    activeTurnId = null;
  }
}

const rl = readline.createInterface({ input: process.stdin });

rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    send({ type: "error", text: "malformed json from core" });
    return;
  }
  if (msg.type === "user") {
    try {
      await handleUser(msg);
    } catch (e) {
      send({ type: "error", id: msg.id, text: String(e && e.message ? e.message : e) });
      send({ type: "result", id: msg.id });
    }
  }
});

process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));

// Last-resort net: if something throws outside handleUser's own try/catch
// (a detached promise deep in the SDK, say), don't let Node's default
// behavior kill the sidecar. Log it, close out whatever turn was in
// flight so the UI isn't left hanging, and keep serving future messages.
function onFatal(source) {
  return (err) => {
    console.error("[sidecar] " + source + ":", err);
    const id = activeTurnId;
    send({ type: "error", id, text: "ZEO hit an internal error: " + friendlyMessage(err) });
    if (id) send({ type: "result", id });
    activeTurnId = null;
  };
}
process.on("uncaughtException", onFatal("uncaughtException"));
process.on("unhandledRejection", onFatal("unhandledRejection"));

send({
  type: "status",
  text: query ? "ZEO agent ready — Claude subscription" : "sidecar up — Agent SDK not installed",
});
