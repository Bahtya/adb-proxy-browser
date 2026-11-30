# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build Commands

```bash
npm install          # Install dependencies
npm start            # Run in development mode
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
```

**Port Configuration:**
- `localPort` (7890): adb-forwarded local port the browser's proxy points at
- `remotePort` (7890): Phone's Clash/proxy port

**Data Flow:**
1. Electron session proxy points at `localhost:7890` (HTTP or SOCKS5, as configured)
2. `adb forward tcp:7890 tcp:7890` tunnels that port to the phone
3. Phone's proxy (Clash) handles actual network requests

## Key Modules

**Main Process** (`src/main/`)
- `index.js` - Entry point, ConnectionManager orchestrates ADB + browser proxy
- `adb/` - Device detection and port forwarding (adb binary + adbkit for tracking/clipboard)
- `tunnel-probe.js` - Checks the tunnel is alive and the phone's proxy answers
- `tray.js` - System tray integration

**Renderer** (`src/renderer/`)
- Multi-tab webview browser UI with device/connection status and terminal

**Preload** (`src/preload/`)
- IPC bridge between renderer and main process

## IPC Channels

`adb:getDevices`, `adb:download`, `adb:retry`, `connection:connect`, `connection:disconnect`, `connection:getStatus`, `connection:probe`, `config:get`, `config:set`, `terminal:*`, `history:*`, `bookmarks:*`, `log:getPath`, `log:openFolder`, `log:clear`

## Tech Stack

- Electron 28
- adbkit (device tracking + shell), usb (adbkit's libusb binding)
- adb binary via `child_process` (server start, forward, device list)
