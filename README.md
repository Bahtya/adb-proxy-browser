<div align="center">

# 🌐 ADB Proxy Browser

**Route your PC traffic through your Android phone's proxy via USB**

*A lightweight Electron browser with built-in ADB tunnel support*

[![GitHub release](https://img.shields.io/github/release/Bahtya/adb-proxy-browser.svg?style=flat-square)](https://github.com/Bahtya/adb-proxy-browser/releases)
[![GitHub stars](https://img.shields.io/github/stars/Bahtya/adb-proxy-browser?style=flat-square&logo=github&color=yellow)](https://github.com/Bahtya/adb-proxy-browser/stargazers)
[![GitHub downloads](https://img.shields.io/github/downloads/Bahtya/adb-proxy-browser/total?style=flat-square&logo=github)](https://github.com/Bahtya/adb-proxy-browser/releases)
[![License](https://img.shields.io/github/license/Bahtya/adb-proxy-browser?style=flat-square)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue?style=flat-square)](https://github.com/Bahtya/adb-proxy-browser/releases)

<img src="https://img.shields.io/badge/Electron-28-47848F?style=flat-square&logo=electron&logoColor=white" alt="Electron"/>
<img src="https://img.shields.io/badge/Node.js-18+-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js"/>

</div>

---

<div align="center">

### ⭐ If this project helps you, please give it a star!

<img src="https://img.shields.io/github/stars/Bahtya/adb-proxy-browser?style=social" alt="GitHub stars"/>

</div>

---

## 📸 Preview

<div align="center">

| Welcome Screen | Browser View | Terminal Panel |
|:--------------:|:------------:|:--------------:|
| ![Welcome Screen](img/WelcomeScreen.png) | ![Browser View](img/BrowserView.png) | ![Terminal Panel](img/TerminalPanel.png) |
| *Device detection & connection* | *Full browser experience* | *SSH to Termux* |

</div>

---

## ✨ Features

<table>
<tr>
<td width="50%">

### 🔌 Automatic Connection
- Connects as soon as an Android device is detected, reconnects on drop
- No external ADB binary required
- Built-in platform tools download (ADB status page)

### 🌍 Built-in Browser
- Chrome-like tabbed interface
- URL suggestions from history, full History page
- Bookmarks support
- Downloads to your Downloads folder with progress, pause/resume, open
- Per-tab zoom (Ctrl+= / Ctrl+- / Ctrl+0, indicator in the address bar)
- DevTools per tab (F12 / Ctrl+Shift+I, or right-click → Developer tools)

</td>
<td width="50%">

### 🔒 Proxy Support
- HTTP & SOCKS5 protocols, or both at once (dual channel: http/https over one, websockets over the other)
- Works with Clash, V2Ray, Shadowsocks
- Local port (`127.0.0.1:7890`) usable by any other app; env-var commands in Settings

### 📊 Statistics
- Requests, bytes up/down, cache hits, errors, per-minute bars, top hosts, tunnel probes and uptime

### 🤖 Agent Control (MCP)
- Built-in MCP server: an AI agent reads and operates the app's pages (tabs, snapshots with refs, clicks, typing, screenshots, evaluate) and the app itself (tunnel, settings, terminals, logs)
- `claude mcp add --transport http adb-proxy-browser http://127.0.0.1:8787/mcp` (enable in Settings; off by default in packaged builds)

### 💻 Terminal Access
- Multiple sessions in tabs (ADB shell or SSH to Termux), kept alive while you switch
- Built-in SSH to Termux
- xterm.js powered terminal

</td>
</tr>
</table>

---

## 🚀 Quick Start

### Prerequisites

| Requirement | Details |
|-------------|---------|
| 📱 **Android Phone** | USB debugging enabled, proxy app running (Clash/V2Ray/etc.) |
| 💻 **PC** | USB drivers installed |
| 🔧 **Proxy App** | "Allow LAN connections" enabled |

### Installation

Download the latest release for your platform:

[![Download Windows](https://img.shields.io/badge/Windows-Download-0078D6?style=for-the-badge&logo=windows)](https://github.com/Bahtya/adb-proxy-browser/releases/latest)
[![Download macOS](https://img.shields.io/badge/macOS-Download-000000?style=for-the-badge&logo=apple)](https://github.com/Bahtya/adb-proxy-browser/releases/latest)
[![Download Linux](https://img.shields.io/badge/Linux-Download-FCC624?style=for-the-badge&logo=linux&logoColor=black)](https://github.com/Bahtya/adb-proxy-browser/releases/latest)

### Usage

```
1. Connect phone via USB
2. Start proxy app on phone (enable "Allow LAN")
3. Launch ADB Proxy Browser
4. The app connects automatically; the status chip opens the ADB status page
   (Connect / Disconnect, tunnel state, settings)
5. Browse the internet through your phone's proxy!
```

---

## 📊 How It Works
### Browser Traffic Flow

```
┌─────────────┐      ┌─────────────┐      ┌─────────────┐      ┌─────────────┐
│   Browser   │ ───▶ │ Local Proxy │ ───▶ │ ADB Tunnel  │ ───▶ │ Phone Proxy │
│   (PC)      │      │  (7890)     │      │  (USB)      │      │  (Clash)    │
└─────────────┘      └─────────────┘      └─────────────┘      └─────────────┘
                                                                      │
                                                                      ▼
                                                               ┌─────────────┐
                                                               │  Internet   │
                                                               └─────────────┘
```

---

### Terminal SSH Flow
```
┌─────────────────┐      ┌─────────────────┐      ┌─────────────────┐
│  Terminal Panel │ ───▶ │   ADB Port      │ ───▶ │     Termux      │
│   (xterm.js)    │      │   Forward       │      │    (sshd)       │
│   Port: 8022    │      │  8022 → 8022    │      │   Port: 8022     │
└─────────────────┘      └─────────────────┘      └─────────────────┘
                                                          │
                                                          ▼
                                                   ┌─────────────────┐
                                                   │  Android Shell   │
                                                   │    (bash/zsh)     │
                                                   └─────────────────┘
```

---

## 🛠️ Advanced Usage

### Using with Other Applications

The app creates a local proxy at `127.0.0.1:7890`. Any application can use it:

<details>
<summary><b>📋 System-wide Proxy (Windows)</b></summary>

```
Settings → Network & Internet → Proxy → Manual proxy setup
- Address: 127.0.0.1
- Port: 7890
```

</details>

<details>
<summary><b>🌐 Browser Extension (Proxy SwitchyOmega)</b></summary>

1. Install [Proxy SwitchyOmega](https://github.com/FelisCatus/SwitchyOmega)
2. Create new profile → Proxy
3. Protocol: SOCKS5 or HTTP
4. Server: `127.0.0.1`, Port: `7890`

</details>

<details>
<summary><b>💻 Command Line Tools</b></summary>

```bash
# curl
curl -x http://127.0.0.1:7890 https://example.com

# git
git config --global http.proxy http://127.0.0.1:7890

# npm
npm config set proxy http://127.0.0.1:7890

# pip
pip install package --proxy http://127.0.0.1:7890
```

</details>

<details>
<summary><b>🐍 Python</b></summary>

```python
import requests

proxies = {
    "http": "socks5://127.0.0.1:7890",
    "https": "socks5://127.0.0.1:7890",
}
response = requests.get("https://example.com", proxies=proxies)
```

</details>

---

## 💻 Terminal (SSH to Termux)

Access your phone's shell directly from the app!

<details>
<summary><b>Setup Termux SSH Server</b></summary>

```bash
# 1. Install Termux from F-Droid (recommended)

# 2. Install OpenSSH
pkg update && pkg install openssh

# 3. Set password
passwd

# 4. Find your username
whoami

# 5. Start SSH server
sshd

# (Optional) Auto-start on launch
echo 'sshd' >> ~/.bashrc
```

</details>

---

## 🔧 Build from Source

```bash
# Clone repository
git clone https://github.com/Bahtya/adb-proxy-browser.git
cd adb-proxy-browser

# Install dependencies
npm install

# Run in development
npm start

# Build for production
npm run build:win    # Windows
npm run build:mac    # macOS
npm run build:linux  # Linux
```

---

## 📈 Project Stats

<div align="center">

| Stats | Badge |
|-------|-------|
| **Stars** | ![Stars](https://img.shields.io/github/stars/Bahtya/adb-proxy-browser?style=flat-square&logo=github) |
| **Forks** | ![Forks](https://img.shields.io/github/forks/Bahtya/adb-proxy-browser?style=flat-square&logo=github) |
| **Issues** | ![Issues](https://img.shields.io/github/issues/Bahtya/adb-proxy-browser?style=flat-square&logo=github) |
| **Downloads** | ![Downloads](https://img.shields.io/github/downloads/Bahtya/adb-proxy-browser/total?style=flat-square&logo=github) |
| **Contributors** | ![Contributors](https://img.shields.io/github/contributors/Bahtya/adb-proxy-browser?style=flat-square&logo=github) |
| **Last Commit** | ![Last Commit](https://img.shields.io/github/last-commit/Bahtya/adb-proxy-browser?style=flat-square&logo=github) |

</div>

---

## 🤝 Contributing

Contributions are welcome! Here's how you can help:

[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square)](https://github.com/Bahtya/adb-proxy-browser/pulls)

1. **Fork** the repository
2. **Create** a feature branch (`git checkout -b feature/amazing-feature`)
3. **Commit** your changes (`git commit -m 'Add amazing feature'`)
4. **Push** to the branch (`git push origin feature/amazing-feature`)
5. **Open** a Pull Request

---

## 📝 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

---

## 🙏 Acknowledgments

- [Electron](https://www.electronjs.org/) - Cross-platform desktop apps
- [adbkit](https://github.com/OpenSTF/adbkit) - Pure JavaScript ADB implementation
- [xterm.js](https://xtermjs.org/) - Terminal emulator
- [ssh2](https://github.com/mscdex/ssh2) - SSH2 client

---

<div align="center">

### ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=Bahtya/adb-proxy-browser&type=Date)](https://star-history.com/#Bahtya/adb-proxy-browser&Date)

**[⬆ Back to Top](#-adb-proxy-browser)**

---

*Made with ❤️ by [Bahtya](https://github.com/Bahtya)*

</div>
