# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build Commands

```bash
npm install          # Install dependencies
npm start            # Run in development mode
npm test             # Unit tests (plain node, no Electron)
# npm start also starts an MCP server on http://127.0.0.1:8787/mcp (packaged builds: Settings → Agent Control, or ADB_PROXY_MCP_PORT)
npm run build        # Build for current platform
npm run build:win    # Build Windows installer
npm run build:mac    # Build macOS installer
npm run build:linux  # Build Linux installer
```

## Release Process

```bash
git tag v1.0.0
git push origin v1.0.0   # Triggers GitHub Actions build & release
```

## Architecture

```
Browser -> adb forward (local 7890) -> Phone Proxy (remote 7890) -> Internet
        optional 2nd channel: adb forward (local 7891, SOCKS5) -> Phone SOCKS5 port (config `socksPort`)
```

**Port Configuration:**
- `localPort` (7890): adb-forwarded local port the browser's proxy points at
- `remotePort` (7890): Phone's Clash/proxy port
- `socksPort` (0 = off): phone's SOCKS5 port; forwarded on `localPort + 1`; Chromium proxy rules `http=,https=` via the main channel and `socks=` (the fallback for ws/wss and other schemes) via SOCKS5

**Data Flow:**
1. Electron session proxy rules point at `localhost:7890` (HTTP or SOCKS5, as configured) for http/https, and at the SOCKS5 channel for everything else when `socksPort` is set
2. `adb forward tcp:7890 tcp:7890` tunnels that port to the phone
3. Phone's proxy (Clash) handles actual network requests

## Key Modules

**Main Process** (`src/main/`)
- `index.js` - Entry point, ConnectionManager orchestrates ADB + browser proxy
- `adb/` - Device detection and port forwarding via pure-JS AOSP Smartsocket protocol (`127.0.0.1:5037`, `socket-client.js`), avoiding runtime `adb.exe` child processes and native USB addons
- `tunnel-probe.js` - Checks the tunnel is alive and the phone's proxy answers
- `config-store.js` - Settings persisted to `<userData>/config.json` (validated)
- `terminal.js` - Terminal sessions (any number of `adb shell` / SSH-over-forward shells, one shared SSH forward); emits `data`/`close`, index.js relays them
- `downloads.js` - Every `will-download` goes to the system Downloads folder; tracked list with pause/resume/cancel/open/show; `changed` events
- Page zoom (`zoomStep`) and DevTools (F12 / Ctrl+Shift+I, detached window) live in index.js: applied on the guest webContents via IPC, and by `before-input-event` for keys pressed inside pages
- `mcp/` - MCP server inside the app (Streamable HTTP, `src/main/mcp/server.js`) with two tools: `browser` (actions on the app's tabs, a port of Magpie's browser extension CDP layer in `cdp.js`/`snapshot.js`/`keys.js`/`human.js`, MIT) and `app` (status/config/connect/adb/terminals/downloads/log_tail/eval_host/screenshot/debug the app itself). Tabs are reached through the renderer's tabManager (`mcp:request` / `mcp:respond` IPC)
- `tray.js` - System tray integration
- `logger.js` - app.log (main-process console, teed, plus renderer warnings/errors relayed) and chromium.log (Chromium internals via --enable-logging); diagnostics for 'no device' also on the status page (ADB diagnostics → `adb:diagnose`)
- `stats.js` - Traffic counters for the statistics panel, fed by the session's webRequest events (requests, bytes by Content-Length, cache hits, errors, per-host, per-minute)

**Renderer** (`src/renderer/`)
- Multi-tab webview browser UI with a connection status chip, downloads panel, history page, statistics page, per-tab zoom indicator and a tabbed terminal panel (one xterm per session, sessions keep running while hidden); `adb-status-page.html` (tunnel state, both routes, clipboard sync state, Connect/Disconnect, ADB download), `stats-page.html`, `history-page.html` and `new-tab-page.html` run in webviews and talk to the host via `console.log` messages

**Tests** (`test/`)
- `npm test`: adb forward/restart logic, tunnel probe, settings store, terminal sessions with a fake adb, download manager with a fake DownloadItem, MCP server + CDP snapshot with a fake debugger, traffic counters, clipboard sync against the fake adb's `cmd clipboard` (node `assert`, no framework)

**Preload** (`src/preload/`)
- IPC bridge between renderer and main process

## IPC Channels

`adb:getDevices`, `adb:download`, `adb:retry`, `connection:connect`, `connection:disconnect`, `connection:getStatus`, `connection:probe`, `config:get`, `config:set`, `app:getVersion`, `terminal:create/write/resize/close` (by session id), `downloads:list/pause/resume/cancel/open/show/remove`, `zoom:apply`, `devtools:toggle`, `history:delete`, `mcp:getStatus`, `mcp:respond` (+ `mcp:status`, `mcp:request` events), `stats:get`, `stats:reset`, `clipboard:getStatus` (+ `clipboard:status` event), `history:*`, `bookmarks:*`, `log:getPath`, `log:openFolder`, `log:clear`, `credentials:save/load/clear`

## Tech Stack

- Electron 28
- Pure-JS ADB Smartsocket protocol (`src/main/adb/socket-client.js`) over `127.0.0.1:5037` for device tracking, forwarding, diagnostics, interactive shell, and clipboard sync (no `adbkit` / `usb` native addon)
- `adb` binary (`windowsHide: true`) used only to bootstrap `adb start-server` when the daemon is not running yet
