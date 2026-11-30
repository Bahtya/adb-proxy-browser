<div align="center">

<img src="assets/icon.svg" width="76" alt="ADB Proxy Browser" />

# ADB Proxy Browser

**仅凭一根 USB 线借道手机上网 · 本机网卡零流量，外部网络零感知**

<sub>Zero-NIC Isolated Browser over USB ADB Tunnel</sub>

<p>
  <a href="https://github.com/Bahtya/adb-proxy-browser/releases">
    <img src="https://img.shields.io/badge/release-v1.0.0-10B981?style=flat-square" alt="Release v1.0.0" />
  </a>
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-0EA5E9?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/NIC%20Traffic-0%20B-10B981?style=flat-square" alt="NIC Traffic 0 B" />
  <img src="https://img.shields.io/badge/proxy-127.0.0.1%20Only-1E293B?style=flat-square" alt="127.0.0.1 Only" />
  <img src="https://img.shields.io/badge/license-MIT-64748B?style=flat-square" alt="MIT License" />
</p>

<br />

<img src="img/hero-banner.svg" width="100%" alt="ADB Proxy Browser v1.0 Interface" />

</div>

<br />

## 隐身架构 · 外部无感知

<div align="center">
  <img src="img/zero-nic-architecture.svg" width="100%" alt="Zero-NIC USB ADB Architecture" />
</div>

<br />

<table>
  <tr>
    <td width="50%">
      <b><code>01</code> 本机网卡零报文</b><br />
      <sub>进程级拦截 <code>net</code> / <code>dgram</code> / <code>dns</code>，物理网卡不发一字节、不查一次 DNS。</sub>
    </td>
    <td width="50%">
      <b><code>02</code> 纯物理 USB 隧道</b><br />
      <sub>禁用无线 ADB 与局域网代理，仅允许 USB <code>adb forward</code> 环回映射。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <b><code>03</code> 拔线即刻熔断</b><br />
      <sub>隧道未就绪或拔线瞬间切入 <code>127.0.0.1:9</code> 黑洞并掐断连接，绝不回退本机直连。</sub>
    </td>
    <td width="50%">
      <b><code>04</code> 旁路全量封死</b><br />
      <sub>禁用 WebRTC UDP、QUIC、DoH 与外部唤起，网关与流量审计设备零感知。</sub>
    </td>
  </tr>
</table>

<br />

## 核心体验 · Zen Signal v1.0

<table>
  <tr>
    <td width="50%">
      <b>空间侧栏 &amp; Network Cockpit</b><br />
      <sub>实时三节点拓扑、吞吐波形、延迟探测，支持 Obsidian Dark / Porcelain Light 双主题。</sub>
    </td>
    <td width="50%">
      <b>HTTP + SOCKS5 双通道</b><br />
      <sub>网页与 WebSocket 独立转发，即插即用兼容 Clash / Mihomo / Sing-box / V2Ray。</sub>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <b>内嵌 ADB &amp; Termux 终端</b><br />
      <sub>右侧或底部停靠多会话 <code>xterm.js</code> 终端，USB 直连手机 Shell 与 SSH。</sub>
    </td>
    <td width="50%">
      <b>环回共享 &amp; MCP 驱动</b><br />
      <sub><code>127.0.0.1:7890</code> 可供本机 CLI 复用；内置 <code>127.0.0.1:8787</code> MCP 接口供 AI Agent 操控。</sub>
    </td>
  </tr>
</table>

<br />

## 三步即用 · Quick Start

<div align="center">

[![Download Windows](https://img.shields.io/badge/Windows-Download-0EA5E9?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/Bahtya/adb-proxy-browser/releases/latest)
[![Download macOS](https://img.shields.io/badge/macOS-Download-1E293B?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/Bahtya/adb-proxy-browser/releases/latest)
[![Download Linux](https://img.shields.io/badge/Linux-Download-10B981?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/Bahtya/adb-proxy-browser/releases/latest)

</div>

<table>
  <tr>
    <td width="33.3%" align="center">
      <b><code>Step 1</code> 手机端</b><br />
      <sub>开启 USB 调试，启动代理应用（如 <code>:7890</code>）</sub>
    </td>
    <td width="33.3%" align="center">
      <b><code>Step 2</code> 连接</b><br />
      <sub>用 USB 数据线连接手机与电脑</sub>
    </td>
    <td width="33.3%" align="center">
      <b><code>Step 3</code> 上网</b><br />
      <sub>打开软件自动建链，外部网络全程零感知</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>复用本机环回端口 (curl / git / AI Agent MCP)</b></summary>

```bash
# 让本地终端工具共用同一条 USB ADB 隧道 (127.0.0.1:7890)
export HTTP_PROXY=http://127.0.0.1:7890
export HTTPS_PROXY=http://127.0.0.1:7890

# 接入内置 MCP Server (需在 Settings 中开启，默认仅监听 127.0.0.1:8787)
claude mcp add --transport http adb-proxy-browser http://127.0.0.1:8787/mcp
```

</details>

<details>
<summary><b>从源码运行与构建 (Development &amp; Packaging)</b></summary>

```bash
git clone https://github.com/Bahtya/adb-proxy-browser.git
cd adb-proxy-browser
npm install

npm start            # 本地运行
npm test             # 单元测试（含 Zero-NIC 网络隔离验证）
npm run build:win    # 构建 Windows 安装包（或 build:mac / build:linux）
```

</details>

<br />

<div align="center">

<sub>MIT License · <a href="https://github.com/Bahtya/adb-proxy-browser">GitHub Repository</a> · Built with Electron, adbkit, xterm.js &amp; ssh2</sub>

</div>
