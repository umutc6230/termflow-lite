<div align="center">

# TermFlow Lite & TermFlow Agent IDE

**A fast, customizable, cross-platform terminal and Agent IDE built for running AI coding agents in parallel.**

<p>
  <a href="https://www.termflowlite.lol">Website</a> ·
  <a href="#features">Features</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#getting-started">Getting Started</a> ·
  <a href="#keyboard-shortcuts">Shortcuts</a>
</p>

<p>
  <img src="https://img.shields.io/badge/Version-1.34.0-007acc?style=for-the-badge" alt="Version" />
  <img src="https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-2b3137?style=for-the-badge&logo=windows&logoColor=white" alt="Platform" />
  <img src="https://img.shields.io/badge/Electron-39-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/React-18-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-Strict-3178C6?style=for-the-badge&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/License-MIT-2ea44f?style=for-the-badge" alt="License" />
</p>

</div>

---

## Overview

This repository contains the complete source code for both editions built from a single codebase:

- **TermFlow Lite** - A lightweight, fast, customizable developer terminal with tabs, splits, themes, voice input, and AI CLI detection.
- **TermFlow Agent IDE** - A full workspace around your terminals with isolated git worktrees, parallel coding agents, diff review, git checkpoints, automations, multi-agent delegation, and remote control from your phone.

Switch seamlessly between **Agent IDE** and **Lite** layouts anytime with `Ctrl+Shift+I` without restarting live terminal sessions.

---

## Features

- **Parallel Agent Terminals & Git Worktrees:** Run multiple AI coding agents side by side in isolated git worktrees with per-worktree diff counters, branch tracking, and quick switching.
- **Auto-Detection for 15+ Coding CLIs:** Automatically discovers installed tools including Claude Code, Codex, Gemini CLI, OpenCode, Qwen Code, GitHub Copilot CLI, Antigravity, Kimi, Grok, Droid, and Ollama.
- **Custom AI Providers & Local Models:** Connect OpenRouter, DeepSeek, Z.ai, Ollama, or any OpenAI/Anthropic-compatible endpoint. Includes encrypted OS-level secret storage, key status badges (`Key set`, `Uses Memory key`, `No key`, `Local`), and a searchable `ModelPicker`.
- **Built-in Code Review & Git Checkpoints:** Inspect diffs, edit files inline, add line comments, track PR merge readiness/checks, and create or restore lightweight git checkpoints (`refs/termflow/checkpoints/*`).
- **Agent Security & Permission Modes:** Pin per-session security modes (`Safe`, `Workspace`, `Edits`, `Full Access`) without modifying global agent config files.
- **Multi-Agent Orchestration & Memory:** Built-in local MCP servers (`termflow-agents`, `termflow-memory`) for delegating tasks across agents and retaining 30-day session context.
- **Automations & Scheduled Runs:** Schedule recurring agent or shell tasks with built-in templates, pause/resume controls, and inline last-run status and duration summaries.
- **Remote Control from Your Phone:** Pair your phone over Tailscale via QR code to monitor terminals, send messages, view your screen, and control sessions remotely.
- **Voice Input & Rich Themes:** Hold-to-talk voice dictation, 15+ built-in dark/light/high-contrast themes, Windows Terminal/iTerm2/Ghostty theme import, and Mica/Acrylic backdrop support.

---

### Task center

In Agent IDE, enable **Settings > Orchestration**, then open **Delegated > Task center**. Pick a Git project and select **New task**. Choose up to three agents, optionally enter a trusted verification command, and review their results side by side. Each run uses its own checkout of the same commit. Uncommitted edits stay in the original working tree. Verification commands run in a local shell.

- **Inbox** keeps results until you archive or discard them. Accept marks your choice. Copy apply copies a Git command for manual review. A follow-up starts from its successful parent's commit.
- **Conflicts** checks shared paths and compares changed text ranges for completed tasks with a common base. **Timeline** lists task commits. **Cleanup** measures individual worktrees before explicit deletion.
- **Project** stores defaults and limits locally. Only reported costs count. Limits apply to delegated tasks, not interactive terminals or provider bills. Concurrent runs can exceed a limit. The optional backup agent retries once on a recognized quota error using the original request and check in a fresh checkout. Review who receives the prompt before enabling this.
- **Health** lists installed agents, credential availability where known, and permission restrictions. A live test may use provider credits. **Alerts** shows failed tasks, overlapping edits and budget warnings. Three identical failures pause that agent for the project until reset.
- **Settings > Terminal > View previous session** is available in both editions. Session restore must be enabled. Output previews require saved terminal output, and exit codes depend on shell integration.

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/ide-dark.png" alt="TermFlow Agent IDE Dark Theme" />
      <br />
      <sub><strong>Agent IDE - Dark Theme</strong> (Projects, Worktrees, Changes & Run Pane)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/ide-light.png" alt="TermFlow Agent IDE Light Theme" />
      <br />
      <sub><strong>Agent IDE - Light Theme</strong> (Clean high-contrast workspace)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/providers.png" alt="AI Providers with Key Status Badges" />
      <br />
      <sub><strong>AI Providers</strong> (Encrypted OS keyring, key status badges & ModelPicker)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/shortcuts-overlay.png" alt="Quick Keyboard Shortcuts Overlay" />
      <br />
      <sub><strong>Quick Shortcuts Guide</strong> (<code>Ctrl+/</code> instant overlay)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" colspan="2">
      <img src="docs/screenshots/automations.png" alt="Automations Page" width="80%" />
      <br />
      <sub><strong>Automations</strong> (Templates, schedules, and run history)</sub>
    </td>
  </tr>
</table>

---

## Architecture

```mermaid
flowchart LR
  subgraph Main["Electron Main Process (Node.js)"]
    PTY["node-pty Terminal Manager"]
    GIT["Git / Worktree / Checkpoints"]
    SEC["OS Keyring Secret Store"]
    MCP["Local MCP Servers (Memory & Agents)"]
    REM["Remote Hub (WebSocket / Tailscale)"]
  end

  subgraph Renderer["Renderer Process (React + Vite + Zustand)"]
    SHELL["AppShell (Lite / Agent IDE)"]
    XTERM["xterm.js + WebGL"]
    PANELS["Explorer / SCM / Review / Tasks / Automations"]
    SETTINGS["Settings & ModelPicker"]
  end

  subgraph External["External Targets"]
    CLIS["AI Coding CLIs (Claude, Codex, Gemini...)"]
    PHONE["Mobile Web / iOS Companion"]
  end

  SHELL --> XTERM
  SHELL --> PANELS
  SHELL --> SETTINGS
  Renderer <-->|Typed IPC Preload| Main
  PTY <--> CLIS
  REM <--> PHONE
```

---

## Project Structure

```text
termflow-lite/
├── src/
│   ├── main/           # Electron main process, node-pty, git/worktrees, secrets, MCP, remote hub
│   ├── preload/        # Context-isolated typed IPC bridge
│   ├── renderer/       # React UI, xterm.js, Zustand stores, Lite & Agent IDE shells, settings
│   ├── remote/         # Mobile web client served over Tailscale
│   └── shared/         # Shared TypeScript types, IPC channels, profiles, utilities
├── e2e/                # Playwright end-to-end tests (Lite & Agent IDE)
├── docs/               # Specifications, release docs, and screenshots
├── scripts/            # Build, edition switching (Lite vs IDE), and release scripts
└── website/            # Landing page (www.termflowlite.lol)
```

---

## Getting Started

### Prerequisites

- **Node.js** 20+ and **npm**
- **Git** (required for worktrees, diff review, and checkpoints)
- Windows 10/11 or Linux (x64)

### Install & Run in Development

```bash
git clone https://github.com/umutc6230/termflow-lite.git
cd termflow-lite
npm install

# Run TermFlow Lite in dev mode
npm run dev

# Run TermFlow Agent IDE in dev mode
npm run dev:ide
```

### Build & Package

```bash
# Typecheck, unit tests, and production build
npm run verify

# Build Windows installers
npm run package        # TermFlow Lite (dist/)
npm run dist:win:ide   # TermFlow Agent IDE (dist-ide/)

# Build Linux packages (AppImage & deb)
npm run dist:linux
npm run dist:linux:ide
```

---

## Keyboard Shortcuts

Press `Ctrl+/` anywhere in the app to open the interactive shortcuts overlay, or customize bindings in **Settings > Keyboard**.

| Shortcut | Action |
| :--- | :--- |
| `Ctrl+Shift+J` | Quick jump / Search |
| `Ctrl+Shift+I` | Toggle Agent IDE / Lite layout |
| `Ctrl+/` | Open Quick Keyboard Shortcuts overlay |
| `Ctrl+,` | Open Settings |
| `Ctrl+T` / `Ctrl+W` | New tab / Close active tab or pane |
| `Ctrl+\` / `Ctrl+Shift+\` | Split pane vertically / horizontally |
| `Ctrl+Shift+E` | Toggle Explorer / File panel |
| `Ctrl+Shift+G` | Toggle Source Control (Changes) |
| `Ctrl+Shift+A` | Toggle Agents panel |
| `Ctrl+Shift+D` | Toggle Delegated panel (IDE) |
| `Ctrl+Shift+K` | Toggle Checks / Commands |

---

## Security & Data Protection

- **OS-Level Secret Encryption:** Provider API keys and integration tokens are encrypted using the operating system credential service (`safeStorage`) and are never written to `settings.json` in plain text.
- **Process-Scoped Injection:** Secrets are injected only into the environment of the selected provider CLI process and redacted from logs and agent events.
- **Zero Telemetry:** No analytics, tracking, or background data collection. Remote Access listens exclusively on your private Tailscale interface.

See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

---

## Product Owner & License

- **Product Owner:** Umut Çelik - [X / Twitter](https://x.com/umutc6230) · [GitHub](https://github.com/umutc6230)
- **Website:** [https://www.termflowlite.lol](https://www.termflowlite.lol)
- **License:** [MIT](LICENSE)
