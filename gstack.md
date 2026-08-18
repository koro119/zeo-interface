# gstack — ZEO setup & usage notes

Operational reference, not a Zettelkasten note. gstack is Garry Tan's open-source Claude Code
skill pack (`github.com/garrytan/gstack`) — it turns Claude Code into a role-based "virtual
software team": CEO / product review, design review, eng-manager review, QA (real browser
automation), release manager, and doc engineer, all invoked as slash commands. ZEO uses it as
its **single** skill-routing and browsing layer.

## Install

**Requirements:** Claude Code, Git, [Bun](https://bun.sh) v1.0+ (Node.js also needed on Windows).

Global install (paste into Claude Code, or run in a shell):

```
git clone --single-branch --depth 1 https://github.com/garrytan/gstack.git ~/.claude/skills/gstack \
  && cd ~/.claude/skills/gstack && ./setup
```

`./setup` installs the skills to `~/.claude/skills/gstack` (global — available in every project).
For a shared repo, `./setup --team` bootstraps auto-update so collaborators get gstack on their
next session. To update later: `/gstack-upgrade`. To remove: `~/.claude/skills/gstack/bin/gstack-uninstall`.

For ZEO this is a **global** install — one setup, works inside the `zeo os` project and anywhere else.

## The workflow it enforces

**Think → Plan → Build → Review → Test → Ship → Reflect.** Each skill feeds the next: `/office-hours`
writes a design doc that `/plan-ceo-review` reads; `/plan-eng-review` writes a test plan `/qa`
picks up; `/review` catches bugs `/ship` verifies are fixed. Start substantial work at the top,
not by jumping straight to Build.

## Skill catalog (current, grouped by stage)

**Think / Plan**
- `/office-hours` — YC-style forcing questions that reframe the product before you code. Start here.
- `/plan-ceo-review` — product/user-problem review of a plan.
- `/plan-eng-review` — engineering feasibility + writes a test plan.
- `/plan-design-review`, `/design-consultation`, `/design-shotgun` — design planning.
- `/plan-devex-review` — developer-experience review.
- `/autoplan` — one command: runs CEO → design → eng → DX reviews automatically, surfaces only
  the taste decisions for your approval. The fast path for a fully-reviewed plan.

**Build / Review / Test**
- `/design-html`, `/design-review`, `/devex-review` — build + review UI/DX.
- `/review` — code review.
- `/qa`, `/qa-only` — real headless-browser QA (compiled Playwright binary; screenshots, click-through, visual verify).
- `/benchmark` — performance checks.
- `/cso` — security review.
- `/investigate` — debugging; auto-freezes edits to the module under investigation.

**Ship**
- `/ship`, `/land-and-deploy`, `/canary` — release workflow.
- `/setup-deploy`, `/document-release`, `/document-generate` — deploy config + release docs.

**Browsing**
- `/browse` — all web browsing goes through this (Playwright-backed, security allowlist).
- `/connect-chrome`, `/setup-browser-cookies` — browser session setup.

**Safety (complements ZEO's own rules)**
- `/careful` — warns before destructive commands (`rm -rf`, `DROP TABLE`, force-push). Say "be careful" to activate.
- `/freeze` / `/unfreeze` — lock edits to one directory while debugging; `/guard` = `/careful` + `/freeze`.

**Meta**
- `/retro` — weekly retrospective. `/learn` — manage what gstack remembered across sessions.
- `/gstack-upgrade` — self-update. `/codex`, `/pair-agent` — multi-agent helpers.

## How it fits ZEO's rules

- **Single routing layer.** gstack is the *only* skill-discovery system — `superpowers` and
  `find-skills` were removed to avoid parallel "which skill do I use" overhead. Don't reintroduce them.
- **Browsing.** ZEO does all web browsing via `/browse`. Do **not** use `mcp__claude-in-chrome__*`
  or other browser-extension tools in parallel — that's in ZEO's CLAUDE.md.
- **Safety overlap.** gstack's `/guard` / `/careful` reinforce ZEO's own guardrail (never `rm`
  user files; deletions move to `.trash/`). Use `/freeze` to the `zeo os` folder when doing risky work.
- **Token discipline.** Skills load only when invoked (progressive disclosure), so the 30+ skills
  cost almost nothing until used — the recurring cost is CLAUDE.md, not the skill catalog.

## Note on ZEO's CLAUDE.md

The gstack skill list currently referenced in ZEO's setup is slightly stale vs. the live repo —
e.g. `/open-gstack-browser`, `/setup-browser-cookies` naming, and additions like `/connect-chrome`,
`/setup-gbrain`, `/document-generate`, `/plan-devex-review`, `/devex-review`. The catalog above
reflects the current repo. ZEO's CLAUDE.md intentionally keeps only the browsing + workflow rule
rather than the full list, to stay lightweight.

---
*Source: [github.com/garrytan/gstack](https://github.com/garrytan/gstack). Verified 2026-07-03.*
