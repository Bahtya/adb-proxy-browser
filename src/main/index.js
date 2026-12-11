// PERF: process start time, captured before any require() so the perf marks below
// measure the true cost of native module loading (adbkit -> usb/libusb).
const _procStartMs = Date.now();

const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, session, shell, safeStorage, webContents } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const {
  BLACKHOLE_PROXY_RULES,
  STRICT_PROXY_BYPASS_RULES,
  CHROMIUM_LOCKDOWN_SWITCHES,
  buildLockedProxyRules,
  isBlockedBrowserTargetUrl,
  installProcessNetworkLock
} = require('./network-lock');

// Lock Node.js sockets/DNS/UDP to 127.0.0.1 immediately before any network-capable modules load.
installProcessNetworkLock();
// adbkit (and its usb/libusb native addon, slow to load on Windows) is required
// lazily inside DeviceManager.init(); ssh2 likewise inside TerminalManager._openSsh(). Requiring
// either here would put their native deps on the startup path before the window shows.
const { getAdbManager } = require('./adb');
const { probeTunnel } = require('./tunnel-probe');
const TrayManager = require('./tray');
const { getLogPath, openLogFolder, clearLogs, chromiumLogFile } = require('./logger');
const { WireDropManager } = require('./wiredrop');
const TerminalManager = require('./terminal');
const { DownloadManager } = require('./downloads');
const { createConfigStore, sanitize } = require('./config-store');
const { Stats, contentLengthOf } = require('./stats');
// The MCP server inside the app (browser + app tools over Streamable HTTP)
const { createMcpServer } = require('./mcp/server');
const browserTools = require('./mcp/tools');
const appTools = require('./mcp/app');
const cdp = require('./mcp/cdp');

// Chromium's own file logging: every console.log/error from the main process lands
// in <userData>/logs/app.log (truncated per launch). Must be set before app ready.
app.commandLine.appendSwitch('enable-logging', 'file');
// Chromium internals go to their own file; app.log is written by logger.js
app.commandLine.appendSwitch('log-file', chromiumLogFile);

// Chromium zero-NIC lockdown: disable OS DNS, QUIC, WebRTC non-proxied UDP, DoH, and background networking.
for (const [switchName, switchVal] of CHROMIUM_LOCKDOWN_SWITCHES) {
  if (switchVal) app.commandLine.appendSwitch(switchName, switchVal);
  else app.commandLine.appendSwitch(switchName);
}

// Remote debugging (DevTools/MCP) so UI issues can be inspected. Always on for
// `npm start`; packaged builds opt in with ADB_PROXY_DEBUG_PORT=9222, since any
// local process could otherwise attach and drive the renderer.
const debugPort = app.isPackaged ? process.env.ADB_PROXY_DEBUG_PORT : '9222';
if (debugPort) {
  app.commandLine.appendSwitch('remote-debugging-port', debugPort);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}

// Single Instance Lock
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  // Another instance is already running, quit this one
  console.log('[App] Another instance is already running, quitting...');
  app.quit();
} else {
  // This is the first instance
  app.on('second-instance', (event, commandLine, workingDirectory) => {
    // Someone tried to run a second instance, focus our window instead
    console.log('[App] Second instance detected, focusing main window...');
    if (mainWindow) {
      if (mainWindow.isMinimized()) {
        mainWindow.restore();
      }
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

// Consecutive failed tunnel probes before the forward is torn down and auto-reconnect kicks in.
const PROBE_FAILURES_BEFORE_DISCONNECT = 2;
// Covers the phone-side round trip (USB + proxy dial), not just the local accept.
const PROBE_TIMEOUT_MS = 3000;

// Connection Manager - Simplified (direct ADB tunnel, no internal proxy)
class ConnectionManager {
  constructor() {
    this.adbManager = getAdbManager();
    this.connected = false;
    this.currentDevice = null;
    // Port that is actually forwarded; config.localPort may change while connected.
    this.activeLocalPort = null;
    this.activeSocksLocalPort = null;
    this.socksError = null;
    this.connectCount = 0;
    this.connectedAt = null;
    // In-flight forward removal, so connect() can wait for a teardown that is still
    // talking to adb instead of interleaving with it.
    this._pending = null;

    // Configuration (persisted via configStore, see config-store.js)
    // localPort: Local port for browser to connect (same as phone's proxy port)
    // remotePort: Port on phone where Clash is listening
    // deviceId: serial to use; empty = first online device
    this.config = configStore.load();
    this.adbManager.preferredDeviceId = this.config.deviceId;
  }

  // A configured serial is used only while it is attached (even if offline, so its
  // error surfaces instead of silently routing through another device); '' = first online.
  _pickDevice() {
    if (this.config.deviceId) {
      return this.adbManager.getDeviceById(this.config.deviceId) || null;
    }
    return this.adbManager.getFirstDevice();
  }

  /**
   * Initialize connection manager
   */
  async init() {
    await this.adbManager.init();
  }

  /**
   * Connect to device - Simple ADB forward only
   */
  async connect(config = {}) {
    // before-quit's cleanup is async; a renderer auto-reconnect in that window
    // would recreate the forward after it was removed and leak it on the adb server.
    if (app.isQuitting) {
      throw new Error('App is quitting');
    }

    // Let a teardown that is still talking to adb finish, so it cannot remove the
    // forward we are about to (re)create.
    if (this._pending) {
      await this._pending;
      this._pending = null;
    }

    // Keep the proxy while reconnecting: flipping to direct for the duration of
    // the adb spawns would send traffic around the phone (fail open).
    if (this.connected) {
      await this.disconnect(true);
    }

    // Merge config (not persisted: connecting is not a settings change)
    this.config = sanitize({ ...this.config, ...config });
    this.adbManager.preferredDeviceId = this.config.deviceId;

    // Check for device
    const device = this._pickDevice();
    if (!device) {
      throw new Error(this.config.deviceId
        ? `Configured device ${this.config.deviceId} is not attached. Pick it again in Settings or set Device to Auto.`
        : 'No device connected. Please connect your Android device and enable USB debugging.');
    }

    // Create ADB port forward (direct tunnel to phone's proxy), plus the SOCKS5
    // channel when a phone SOCKS port is set (dual channel)
    await this.adbManager.forward(
      this.config.localPort,
      this.config.remotePort,
      device.id
    );
    this.activeSocksLocalPort = null;
    this.socksError = null;
    if (this.config.socksPort) {
      const socksLocalPort = this.socksLocalPort();
      try {
        await this.adbManager.forward(socksLocalPort, this.config.socksPort, device.id);
        this.activeSocksLocalPort = socksLocalPort;
      } catch (err) {
        // The optional channel must not take the tunnel down with it (its local port
        // may simply be in use): the main channel carries everything until the next
        // reconnect, and the status says why.
        this.socksError = err.message;
        console.error(`[Connection] SOCKS5 channel not available (${err.message}); continuing on the main channel`);
      }
    }

    this.currentDevice = device;
    this.activeLocalPort = this.config.localPort;
    this.connected = true;
    this.connectCount += 1;
    this.connectedAt = Date.now();
    console.log(`[Connection] Connected to ${device.id}`);
    console.log(`[Connection] Tunnel: localhost:${this.config.localPort} -> phone:${this.config.remotePort} (${this.config.proxyType})`);
    if (this.activeSocksLocalPort) console.log(`[Connection] SOCKS5 channel: localhost:${this.activeSocksLocalPort} -> phone:${this.config.socksPort}`);

    // Same path for IPC and tray: the browser proxy follows the connection state.
    this._syncState();
    if (wireDropManager) {
      wireDropManager.syncReverse(device.id).catch(() => {});
    }
    try {
      await setBrowserProxy();
    } catch (err) {
      // Without the browser proxy the tunnel is useless and traffic would go
      // direct: roll back rather than report a connected-but-bypassed state.
      console.error('[Connection] Failed to apply browser proxy, rolling back:', err.message);
      await this.disconnect();
      throw new Error(`Failed to apply browser proxy: ${err.message}`);
    }

    return {
      success: true,
      device: device.id,
      ...this.config
    };
  }

  /**
   * Disconnect and remove forward. Never throws: the device may already be gone.
   * @param {boolean} keepProxy - auto-reconnect keeps the (dead) proxy so pages fail
   *   closed instead of silently going direct while the tunnel is rebuilt.
   */
  async disconnect(keepProxy = false) {
    if (!this.connected) return { success: true };

    // Clear state before the adb spawn (up to 10s): a connect() arriving meanwhile
    // must see us as disconnected and wait on _pending rather than interleave.
    const localPort = this.activeLocalPort;
    const socksLocalPort = this.activeSocksLocalPort;
    const serial = this.currentDevice ? this.currentDevice.id : null;
    this.connected = false;
    this.currentDevice = null;
    this.activeLocalPort = null;
    this.activeSocksLocalPort = null;

    const cleanup = [this.adbManager.removeForward(localPort, serial)];
    if (socksLocalPort) cleanup.push(this.adbManager.removeForward(socksLocalPort, serial));
    this._pending = Promise.all(cleanup).catch((err) => {
      console.warn('[Connection] Forward cleanup skipped:', err.message);
    });
    await this._pending;

    if (!keepProxy) {
      try {
        await setBrowserProxy();
      } catch (err) {
        console.warn('[Connection] Could not reset browser proxy:', err.message);
      }
    }
    this._syncState();
    console.log('[Connection] Disconnected');

    return { success: true };
  }

  // Push the new state to renderer and tray; every connect/disconnect path goes through here.
  _syncState() {
    // Nothing to notify once the window and tray are on their way out.
    if (app.isQuitting) return;
    if (trayManager) trayManager.updateMenu();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('connection:statusChanged', this.getStatus());
    }
  }

  /**
   * Get connection status
   */
  getStatus() {
    return {
      connected: this.connected,
      device: this.currentDevice,
      ...this.config,
      socksLocalPort: this.activeSocksLocalPort,
      socksError: this.socksError || null,
      proxyUrl: this.getProxyUrl(),
      proxyRules: this.getProxyRules(),
      connectCount: this.connectCount,
      connectedAt: this.connectedAt
    };
  }

  // The SOCKS5 channel is forwarded next to the main one
  socksLocalPort() {
    const port = this.config.localPort;
    return port < 65535 ? port + 1 : port - 1;
  }

  isTunnelActive() {
    return Boolean(
      this.connected &&
      this.currentDevice &&
      this.activeLocalPort &&
      this.adbManager.hasActiveForward(this.currentDevice.id, this.activeLocalPort)
    );
  }

  /**
   * Proxy URL of the main channel (127.0.0.1 only)
   */
  getProxyUrl() {
    const port = this.activeLocalPort || this.config.localPort;
    if (this.config.proxyType === 'socks5') {
      return `socks5://127.0.0.1:${port}`;
    }
    return `http://127.0.0.1:${port}`;
  }

  /**
   * Chromium proxy rules: 127.0.0.1 ADB-forwarded port only; blackhole when tunnel is down.
   */
  getProxyRules() {
    return buildLockedProxyRules({
      connected: this.connected,
      proxyType: this.config.proxyType,
      localPort: this.activeLocalPort || this.config.localPort,
      socksLocalPort: this.activeSocksLocalPort,
      hasActiveForward: Boolean(this.currentDevice && this.activeLocalPort && this.adbManager.hasActiveForward(this.currentDevice.id, this.activeLocalPort))
    });
  }

  /**
   * Update config (merged, validated, persisted)
   */
  setConfig(config) {
    this.config = sanitize({ ...this.config, ...config });
    this.adbManager.preferredDeviceId = this.config.deviceId;
    if (wireDropManager) {
      wireDropManager.setLanguage(this.config.language);
      wireDropManager.setPort(this.config.wireDropPort).catch(() => {});
    }
    configStore.save(this.config);
  }

  /**
   * Get config
   */
  getConfig() {
    return { ...this.config };
  }
}

// Main application
let mainWindow = null;
let connectionManager = null;
let trayManager = null;
let terminalManager = null;
let downloadManager = null;
let mcpServer = null;
const stats = new Stats();
// Last probes, for the statistics panel
const probeHistory = [];
let wireDropManager = null;

// History management
const historyFile = path.join(app.getPath('userData'), 'url-history.json');
const MAX_HISTORY_ITEMS = 1000; // the History page shows all of it
let historyCache = null;

// Bookmarks management
const bookmarksFile = path.join(app.getPath('userData'), 'bookmarks.json');

// SSH credentials management
const credentialsFile = path.join(app.getPath('userData'), 'ssh-credentials.json');
// Settings (ports, device, proxy type, WireDrop, language)
const configStore = createConfigStore(path.join(app.getPath('userData'), 'config.json'));
const DEFAULT_BOOKMARKS = [
  { title: 'Google', url: 'https://www.google.com' },
  { title: 'GitHub', url: 'https://github.com' },
  { title: 'YouTube', url: 'https://www.youtube.com' },
  { title: 'Wikipedia', url: 'https://www.wikipedia.org' }
];

function loadBookmarks() {
  try {
    if (fs.existsSync(bookmarksFile)) {
      const data = fs.readFileSync(bookmarksFile, 'utf-8');
      return JSON.parse(data);
    }
  } catch (err) {
    console.error('[Bookmarks] Failed to load:', err.message);
  }
  return DEFAULT_BOOKMARKS;
}

function saveBookmarks(bookmarks) {
  try {
    fs.writeFileSync(bookmarksFile, JSON.stringify(bookmarks, null, 2));
  } catch (err) {
    console.error('[Bookmarks] Failed to save:', err.message);
  }
}

function loadHistory() {
  if (historyCache !== null) {
    return historyCache;
  }
  try {
    if (fs.existsSync(historyFile)) {
      const data = fs.readFileSync(historyFile, 'utf-8');
      historyCache = JSON.parse(data);
      return historyCache;
    }
  } catch (err) {
    console.error('[History] Failed to load:', err.message);
  }
  historyCache = [];
  return historyCache;
}

function saveHistory(history) {
  try {
    fs.writeFileSync(historyFile, JSON.stringify(history, null, 2));
    historyCache = history;
  } catch (err) {
    console.error('[History] Failed to save:', err.message);
  }
}

function addToHistory(url, title) {
  if (!url || url === 'about:blank') return;

  const history = loadHistory();

  // Remove existing entry with same URL
  const filtered = history.filter(item => item.url !== url);

  // Add to front
  filtered.unshift({
    url,
    title: title || extractTitle(url),
    timestamp: Date.now()
  });

  // Limit size
  const limited = filtered.slice(0, MAX_HISTORY_ITEMS);
  saveHistory(limited);

  return limited;
}

function extractTitle(url) {
  try {
    const urlObj = new URL(url);
    return urlObj.hostname;
  } catch {
    return url;
  }
}

function searchHistory(query) {
  const history = loadHistory();
  if (!query) return history.slice(0, 10);

  const lowerQuery = query.toLowerCase();
  return history.filter(item => {
    const urlMatch = item.url.toLowerCase().includes(lowerQuery);
    const titleMatch = item.title.toLowerCase().includes(lowerQuery);
    return urlMatch || titleMatch;
  }).slice(0, 10);
}

function clearHistory() {
  saveHistory([]);
}

function deleteHistory(url) {
  saveHistory(loadHistory().filter((item) => item.url !== url));
  return loadHistory();
}

// ---- MCP: the agent's way into this app and its pages (see mcp/) ----
// One way to the renderer, for every module-level function that needs it
function sendToRenderer(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

// Requests to the renderer, whose tabManager owns the tabs; one answer per id.
let rendererRequestId = 0;
const rendererPending = new Map();
function requestRenderer(kind, args = {}, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const id = ++rendererRequestId;
    const timer = setTimeout(() => {
      rendererPending.delete(id);
      reject(new Error(`the app's renderer did not answer ${kind}`));
    }, timeout);
    rendererPending.set(id, { resolve, reject, timer });
    sendToRenderer('mcp:request', { id, kind, args });
  });
}

// Off in packaged builds until turned on in Settings (any local process could
// otherwise drive the browser and run JavaScript in pages); on for npm start
// or with ADB_PROXY_MCP_PORT=<port>.
function mcpWanted() {
  if (process.env.ADB_PROXY_MCP_PORT) return true;
  if (!app.isPackaged) return true;
  return !!connectionManager.getConfig().mcpEnabled;
}
function mcpPort() {
  return Number(process.env.ADB_PROXY_MCP_PORT) || connectionManager.getConfig().mcpPort || 8787;
}

let mcpStatus = { enabled: false, listening: false, url: null, error: null };
async function syncMcpServer() {
  const wanted = mcpWanted();
  mcpStatus = { ...mcpStatus, enabled: wanted, error: null };
  try {
    if (wanted && !mcpServer.listening) {
      const origin = await mcpServer.start(mcpPort());
      mcpStatus = { ...mcpStatus, listening: true, url: origin + '/mcp' };
      console.log('[MCP] listening on ' + mcpStatus.url);
    } else if (!wanted && mcpServer.listening) {
      await mcpServer.stop();
      mcpStatus = { ...mcpStatus, listening: false, url: null };
      console.log('[MCP] stopped');
    }
  } catch (err) {
    mcpStatus = { ...mcpStatus, listening: false, url: null, error: err.message };
    console.error('[MCP] could not start:', err.message);
  }
  sendToRenderer('mcp:status', mcpStatus);
}

function setupMcp() {
  cdp.setWebContentsLookup((id) => webContents.fromId(id));
  browserTools.setTabs({
    list: () => requestRenderer('tabs.list'),
    create: (url, opts) => requestRenderer('tabs.create', { url, active: !opts || opts.active !== false }, 15000),
    select: (id) => requestRenderer('tabs.select', { id }),
    close: (id) => requestRenderer('tabs.close', { id })
  });
  appTools.setContext({
    app,
    connectionManager: () => connectionManager,
    terminalManager: () => terminalManager,
    downloadManager: () => downloadManager,
    probeTunnel,
    logFile: getLogPath(),
    runAdb: (args) => connectionManager.adbManager.runAdb(args),
    syncMcp: () => setTimeout(() => syncMcpServer(), 200),
    zoom: (id, action) => {
      const contents = webContents.fromId(Number(id));
      return contents && !contents.isDestroyed() ? zoomStep(contents, action) : null;
    },
    devTools: (id) => {
      const contents = id === null ? mainWindow.webContents : webContents.fromId(Number(id));
      if (!contents || contents.isDestroyed()) return false;
      toggleDevTools(contents);
      return true;
    },
    hostEval: (script) => {
      const fn = /^(async\b\s*)?(function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(String(script).trim());
      return mainWindow.webContents.executeJavaScript(fn ? `(${script})()` : String(script), true);
    },
    hostScreenshot: async () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isHidden()) return null;
      return mainWindow.webContents.capturePage();
    }
  });
  mcpServer = createMcpServer({ version: app.getVersion() });
  ipcMain.handle('mcp:respond', (event, id, result) => {
    const pending = rendererPending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    rendererPending.delete(id);
    if (result && result.__error) pending.reject(new Error(result.__error));
    else pending.resolve(result);
  });
  ipcMain.handle('mcp:getStatus', () => mcpStatus);
}

// Page zoom works on the guest webContents; the <webview> tag has no zoom API of its own.
function zoomStep(contents, action) {
  const level = contents.getZoomLevel();
  contents.setZoomLevel(action === 'in' ? level + 0.5 : action === 'out' ? level - 0.5 : 0);
  return contents.getZoomFactor();
}

// DevTools for a page live on its guest webContents; they open in their own window.
function toggleDevTools(contents) {
  if (contents.isDevToolsOpened()) {
    contents.closeDevTools();
  } else {
    contents.openDevTools({ mode: 'detach' });
  }
}

function isDevToolsShortcut(input) {
  if (input.key === 'F12') return true;
  if (input.key.toLowerCase() !== 'i') return false;
  return process.platform === 'darwin' ? (input.meta && input.alt) : (input.control && input.shift);
}

// Keys pressed while a page has the focus: the host renderer never sees them (they
// go to the guest), so zoom (Ctrl+= / Ctrl+- / Ctrl+0) and DevTools (F12,
// Ctrl+Shift+I) are handled here. preventDefault also keeps the default menu's
// own accelerators from firing a second time. There is no F12 in that menu, which
// is why it did nothing before.
app.on('web-contents-created', (event, contents) => {
  if (typeof contents.setWebRTCIPHandlingPolicy === 'function') {
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  }
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (isDevToolsShortcut(input)) {
      event.preventDefault();
      toggleDevTools(contents);
      return;
    }
    if (!(input.control || input.meta)) return;
    const action = input.key === '=' || input.key === '+' ? 'in'
      : input.key === '-' ? 'out'
      : input.key === '0' ? 'reset' : null;
    if (!action) return;
    event.preventDefault();
    const factor = zoomStep(contents, action);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('zoom:changed', { webContentsId: contents.id, factor });
    }
  });
});

async function createWindow() {
  perf.mark('createWindow() - creating BrowserWindow');
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    frame: false,
    backgroundColor: '#0B0D11',
    autoHideMenuBar: true,
    icon: path.join(__dirname, '../../assets/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      webviewTag: true
    },
    title: 'ADB Proxy Browser',
    show: false
  });
  mainWindow.on('maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window:maximizedChanged', true);
  });
  mainWindow.on('unmaximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window:maximizedChanged', false);
  });
  perf.mark('createWindow() - BrowserWindow created');

  // The renderer's warnings and errors go into app.log through us
  mainWindow.webContents.on('console-message', (event, level, message, line, sourceId) => {
    if (level >= 2) console.warn('[renderer]', message, '(' + sourceId + ':' + line + ')');
  });

  // Load the renderer
  perf.mark('createWindow() - loading index.html');
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  // Push device state to renderer after it loads
  // ADB init runs in background, so device list may be empty initially
  // When ADB is ready, it will push updates via the init() callback
  mainWindow.webContents.on('did-finish-load', () => {
    perf.mark('createWindow() - did-finish-load event');
    if (!mainWindow || mainWindow.isDestroyed()) return;
    // Push current state immediately (may be empty if ADB not ready)
    const devices = connectionManager ? connectionManager.adbManager.getDevices() : [];
    mainWindow.webContents.send('device:changed', devices);
    if (connectionManager) {
      mainWindow.webContents.send('connection:statusChanged', connectionManager.getStatus());
    }
  });

  // Show window when ready
  mainWindow.once('ready-to-show', () => {
    perf.mark('createWindow() - ready-to-show, calling mainWindow.show()');
    mainWindow.show();
    perf.mark('*** WINDOW VISIBLE TO USER ***');
  });

  // Create tray
  trayManager = new TrayManager(mainWindow, connectionManager);
  trayManager.create();
  perf.mark('createWindow() - tray created');

  // Handle window close
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });

  // Reject new windows in host document (never hand off unproxied URLs to external OS browser).
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'reject' }));
}

function setupIpc() {
  // ADB: Get devices
  ipcMain.handle('adb:getDevices', () => {
    if (!connectionManager || !connectionManager.adbManager) {
      return [];
    }
    return connectionManager.adbManager.getDevices();
  });

  // Connection: Connect
  ipcMain.handle('connection:connect', async (event, config) => {
    try {
      const result = await connectionManager.connect(config);
      // A fresh tunnel starts with a clean probe record; a carried-over miss must
      // not make the next single miss tear it down.
      probeFailures = 0;
      return result;
    } catch (err) {
      console.error('[IPC] Connect error:', err.message);
      throw err;
    }
  });

  // Connection: Disconnect
  ipcMain.handle('connection:disconnect', async () => {
    try {
      const result = await connectionManager.disconnect();
      // An explicit disconnect always means "browse direct", even when main had
      // already torn the tunnel down (e.g. after a drop with the proxy kept).
      await setBrowserProxy();
      return result;
    } catch (err) {
      console.error('[IPC] Disconnect error:', err.message);
      throw err;
    }
  });

  // Connection: Get status
  ipcMain.handle('connection:getStatus', () => {
    return connectionManager.getStatus();
  });

  // Config: Get
  ipcMain.handle('config:get', () => {
    return connectionManager.getConfig();
  });

  // Config: Set
  ipcMain.handle('config:set', (event, config) => {
    connectionManager.setConfig(config);
    syncMcpServer(); // the MCP server follows the setting
    return true;
  });

  // App: Get running version
  ipcMain.handle('app:getVersion', () => {
    return app.getVersion();
  });

  // Window controls (frameless shell)
  ipcMain.handle('window:minimize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.minimize();
  });
  ipcMain.handle('window:toggleMaximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  ipcMain.handle('window:close', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close();
  });
  ipcMain.handle('window:isMaximized', () => (
    mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false
  ));

  // Online platform-tools download disabled under Zero-NIC ADB lockdown
  ipcMain.handle('adb:download', async () => {
    return {
      success: false,
      error: 'Direct network downloads are disabled (ADB-only network lock active). Place platform-tools locally or in PATH.'
    };
  });

  // ADB: Retry initialization
  ipcMain.handle('adb:retry', async () => {
    try {
      const success = await connectionManager.adbManager.retry();
      return { success };
    } catch (err) {
      return { success: false, error: err.message };
    }
  });

  // History: Get all
  ipcMain.handle('history:getAll', () => {
    return loadHistory();
  });

  // History: Add
  ipcMain.handle('history:add', (event, url, title) => {
    return addToHistory(url, title);
  });

  // History: Search
  ipcMain.handle('history:search', (event, query) => {
    return searchHistory(query);
  });

  // History: Clear
  ipcMain.handle('history:clear', () => {
    clearHistory();
    return true;
  });

  // History: delete one entry, returns the updated list
  ipcMain.handle('history:delete', (event, url) => {
    return deleteHistory(url);
  });

  // Zoom: apply to a guest webContents, returns the resulting zoom factor
  ipcMain.handle('zoom:apply', (event, webContentsId, action) => {
    const contents = webContents.fromId(webContentsId);
    if (!contents || contents.isDestroyed()) return null;
    return zoomStep(contents, action);
  });

  // DevTools for a tab, opened by the host when its own chrome has the focus
  ipcMain.handle('devtools:toggle', (event, webContentsId) => {
    const contents = webContents.fromId(webContentsId);
    if (!contents || contents.isDestroyed()) return false;
    toggleDevTools(contents);
    return true;
  });

  // Downloads (see downloads.js)
  ipcMain.handle('downloads:list', () => downloadManager.list());
  ipcMain.handle('downloads:pause', (event, id) => downloadManager.pause(id));
  ipcMain.handle('downloads:resume', (event, id) => downloadManager.resume(id));
  ipcMain.handle('downloads:cancel', (event, id) => downloadManager.cancel(id));
  ipcMain.handle('downloads:open', (event, id) => downloadManager.open(id));
  ipcMain.handle('downloads:show', (event, id) => downloadManager.showInFolder(id));
  ipcMain.handle('downloads:remove', (event, id, deleteFile) => downloadManager.remove(id, deleteFile));

  // Bookmarks: Get all
  ipcMain.handle('bookmarks:getAll', () => {
    return loadBookmarks();
  });

  // Bookmarks: Save
  ipcMain.handle('bookmarks:save', (event, bookmarks) => {
    saveBookmarks(bookmarks);
    return true;
  });

  // Probe: is the tunnel still alive and is the proxy on the phone answering?
  // (see tunnel-probe.js). Only the tunnel part drives reconnects: rebuilding the
  // forward cannot revive Clash, a dead proxy is just reported.
  let probeFailures = 0;
  ipcMain.handle('connection:probe', async () => {
    const status = connectionManager.getStatus();
    // Always return current device list and connected flag
    const devices = connectionManager.adbManager.getDevices();

    if (!status.connected) {
      probeFailures = 0;
      return { connected: false, tunnelAlive: false, proxyAlive: false, proxyReason: null, devices };
    }

    const port = connectionManager.activeLocalPort || status.localPort || 7890;
    const probeStarted = Date.now();
    const probe = await probeTunnel(port, status.proxyType === 'socks5', PROBE_TIMEOUT_MS);
    const latencyMs = Date.now() - probeStarted;
    probeHistory.push({ at: probeStarted, ms: latencyMs, tunnelAlive: probe.tunnelAlive, proxyAlive: probe.proxyAlive });
    if (probeHistory.length > 60) probeHistory.shift();
    if (connectionManager.activeSocksLocalPort) {
      probe.socksAlive = (await probeTunnel(connectionManager.activeSocksLocalPort, true, PROBE_TIMEOUT_MS)).proxyAlive;
    }

    // ponytail: a localhost connect that stalls once is not a dead tunnel
    // (adb server hiccup); two in a row is. Tearing down kills every live
    // socket through the forward, so do not do it on a single miss.
    probeFailures = probe.tunnelAlive ? 0 : probeFailures + 1;
    if (!probe.tunnelAlive && probeFailures >= PROBE_FAILURES_BEFORE_DISCONNECT) {
      probeFailures = 0;
      // Run a full disconnect so the adb forward is removed and connection state
      // stays consistent. Proxy stays pointing at the dead port until the renderer
      // reconnects (fail closed, no direct leak).
      try {
        await connectionManager.disconnect(true);
      } catch (err) {
        console.error('[Connection] Probe-triggered disconnect failed:', err.message);
      }
    }
    return { connected: connectionManager.connected, ...probe, latencyMs, devices };
  });

  // Terminal sessions (see terminal.js)
  ipcMain.handle('terminal:create', async (event, options) => {
    if (!terminalManager) {
      throw new Error('Terminal not initialized yet. Please wait.');
    }
    try {
      return { id: await terminalManager.create(options || {}) };
    } catch (err) {
      console.error('[IPC] Terminal create error:', err.message);
      throw err;
    }
  });

  ipcMain.handle('terminal:write', (event, id, data) => terminalManager.write(id, data));

  ipcMain.handle('terminal:resize', (event, id, cols, rows) => terminalManager.resize(id, cols, rows));

  ipcMain.handle('terminal:close', (event, id) => terminalManager.close(id));

  // Log: Get log path
  ipcMain.handle('log:getPath', () => getLogPath());
  ipcMain.handle('adb:diagnose', () => require('./adb/diagnose').diagnose(connectionManager.adbManager));

  // Log: Open log folder
  ipcMain.handle('log:openFolder', () => {
    openLogFolder();
    return true;
  });

  // Log: Clear logs
  ipcMain.handle('log:clear', () => clearLogs());

  // Credentials: Save (encrypts username + password with safeStorage to base64 JSON)
  ipcMain.handle('credentials:save', async (event, data) => {
    if (!safeStorage.isEncryptionAvailable()) {
      return { success: false, error: 'safeStorage not available' };
    }
    try {
      const { username, password } = data || {};
      const payload = {
        username: safeStorage.encryptString(String(username)).toString('base64'),
        password: safeStorage.encryptString(String(password)).toString('base64')
      };
      fs.writeFileSync(credentialsFile, JSON.stringify(payload, null, 2));
      return { success: true };
    } catch (err) {
      console.error('[Credentials] Failed to save:', err.message);
      return { success: false, error: err.message };
    }
  });

  // Credentials: Load (decrypts and returns {username,password} or null)
  ipcMain.handle('credentials:load', async () => {
    if (!safeStorage.isEncryptionAvailable()) {
      return null;
    }
    try {
      if (!fs.existsSync(credentialsFile)) {
        return null;
      }
      const data = JSON.parse(fs.readFileSync(credentialsFile, 'utf-8'));
      if (!data || !data.username || !data.password) {
        return null;
      }
      return {
        username: safeStorage.decryptString(Buffer.from(data.username, 'base64')),
        password: safeStorage.decryptString(Buffer.from(data.password, 'base64'))
      };
    } catch (err) {
      console.error('[Credentials] Failed to load:', err.message);
      return null;
    }
  });

  // Credentials: Clear (deletes the credentials file)
  ipcMain.handle('credentials:clear', async () => {
    try {
      if (fs.existsSync(credentialsFile)) {
        fs.unlinkSync(credentialsFile);
      }
      return { success: true };
    } catch (err) {
      console.error('[Credentials] Failed to clear:', err.message);
      return { success: false, error: err.message };
    }
  });
}

// Enforce 127.0.0.1 ADB proxy when tunnel is active, otherwise lock into blackhole (never 'direct')
async function setBrowserProxy() {
  const targetSession = (mainWindow && !mainWindow.isDestroyed())
    ? mainWindow.webContents.session
    : session.defaultSession;
  if (!targetSession) return;

  const active = connectionManager && connectionManager.isTunnelActive();
  const rules = active ? connectionManager.getProxyRules() : BLACKHOLE_PROXY_RULES;
  await targetSession.setProxy({
    mode: 'fixed_servers',
    proxyRules: rules,
    proxyBypassRules: STRICT_PROXY_BYPASS_RULES
  });
  if (typeof targetSession.closeAllConnections === 'function') {
    await targetSession.closeAllConnections().catch(() => {});
  }
  console.log(`[Browser] Proxy locked (${active ? 'ADB tunnel' : 'blackhole'}): ${rules}`);
}

// Performance timing helper.
// IMPORTANT: start is pinned to _procStartMs (captured at the very first line of
// this file, before any require() calls). This means all perf marks now show
// time elapsed from TRUE process start, not from after native modules loaded.
// Previously, perf.start = Date.now() here meant it was already ~19s into
// startup by the time it was assigned (all that time was spent in require('adbkit')
// loading the usb/libusb native addon). Every "+68ms" mark was actually
// "+19068ms" from process launch.
const perf = {
  start: _procStartMs,
  marks: [],
  mark(label) {
    const elapsed = Date.now() - this.start;
    const prev = this.marks.length > 0 ? this.marks[this.marks.length - 1].elapsed : 0;
    const delta = elapsed - prev;
    this.marks.push({ label, elapsed, delta });
    console.log('[Perf]', `+${elapsed}ms (${delta}ms) - ${label}`);
    return elapsed;
  },
  summary() {
    const total = Date.now() - this.start;
    const lines = this.marks.map(m => `  +${String(m.elapsed).padStart(5)}ms (${String(m.delta).padStart(4)}ms) ${m.label}`);
    const text = `Startup completed in ${total}ms (from process launch)\n${lines.join('\n')}`;
    console.log('[Perf]', text);
    return { total, marks: this.marks };
  }
};

// App lifecycle
app.whenReady().then(async () => {
  perf.mark('app.whenReady() triggered');

  // Setup IPC handlers first (before window creation)
  setupIpc();
  perf.mark('setupIpc() complete');

  // Create connection manager (sync, fast)
  connectionManager = new ConnectionManager();
  perf.mark('ConnectionManager created');

  connectionManager.adbManager.onDevicesUpdated((devices) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('device:changed', devices);
    }
    if (wireDropManager) {
      const target = connectionManager.getConfig().deviceId
        ? devices.find((d) => d.id === connectionManager.getConfig().deviceId && d.type === 'device')
        : (devices.find((d) => d.type === 'device') || null);
      if (target) {
        wireDropManager.syncReverse(target.id).catch(() => {});
      } else {
        wireDropManager.clearReverse().catch(() => {});
      }
    }
  });

  terminalManager = new TerminalManager(connectionManager.adbManager);
  terminalManager.on('data', (id, data) => sendToRenderer('terminal:data', { id, data }));
  terminalManager.on('close', (info) => sendToRenderer('terminal:close', info));
  perf.mark('TerminalManager created');

  wireDropManager = new WireDropManager({
    dataDir: path.join(app.getPath('userData'), 'wiredrop'),
    adbManager: connectionManager.adbManager,
    port: connectionManager.getConfig().wireDropPort,
    language: connectionManager.getConfig().language
  });
  wireDropManager.on('changed', (state) => sendToRenderer('wiredrop:updated', state));
  ipcMain.handle('wiredrop:getState', () => wireDropManager.getState());
  ipcMain.handle('wiredrop:setText', (event, text) => wireDropManager.setText(text));
  ipcMain.handle('wiredrop:addImage', (event, payload) => wireDropManager.addImage(payload));
  ipcMain.handle('wiredrop:getImageData', (event, id) => wireDropManager.getImageDataUrl(id));
  ipcMain.handle('wiredrop:deleteImage', (event, id) => wireDropManager.deleteImage(id));
  ipcMain.handle('wiredrop:copyImage', (event, id) => {
    const filePath = wireDropManager.getImageFilePath(id);
    if (!filePath) return false;
    const img = nativeImage.createFromPath(filePath);
    if (img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  });
  ipcMain.handle('wiredrop:saveImage', (event, id) => {
    const found = wireDropManager.getImageBuffer(id);
    if (!found) return null;
    const dir = app.getPath('downloads');
    const parsed = path.parse(found.entry.name || 'image.png');
    let candidate = path.join(dir, parsed.base);
    let idx = 1;
    while (fs.existsSync(candidate)) {
      candidate = path.join(dir, `${parsed.name} (${idx++})${parsed.ext}`);
    }
    fs.writeFileSync(candidate, found.buffer);
    return { savedPath: candidate, filename: path.basename(candidate) };
  });
  ipcMain.handle('wiredrop:clear', (event, opts) => wireDropManager.clear(opts || {}));
  ipcMain.handle('wiredrop:rotateToken', () => wireDropManager.rotateToken());
  ipcMain.handle('wiredrop:syncReverse', () => wireDropManager.syncReverse());
  ipcMain.handle('connection:getStats', () => ({ probeHistory: probeHistory.slice() }));

  // The statistics panel (stats-page.html) reads this every couple of seconds
  ipcMain.handle('stats:get', () => {
    const status = connectionManager.getStatus();
    const downloads = downloadManager.list();
    return {
      traffic: stats.snapshot(),
      tunnel: {
        connected: status.connected, device: status.device ? status.device.id : null,
        connectCount: status.connectCount, connectedAt: status.connectedAt,
        localPort: status.localPort, remotePort: status.remotePort, proxyType: status.proxyType,
        socksPort: status.socksPort, socksLocalPort: status.socksLocalPort,
        probeHistory: probeHistory.slice()
      },
      terminals: terminalManager.list().map((s) => ({ id: s.id, mode: s.mode, bytes: (s.tail || '').length })),
      downloads: { total: downloads.length, active: downloads.filter((d) => d.state === 'progressing' || d.state === 'paused').length, bytes: downloads.reduce((n, d) => n + (d.state === 'completed' ? d.received : 0), 0) },
      wireDrop: {
        listening: wireDropManager.listening,
        port: wireDropManager.port,
        reverseActive: wireDropManager.reverseActive,
        imageCount: wireDropManager.data.images.length
      },
      adb: { devices: connectionManager.adbManager.getDevices().length, error: connectionManager.adbManager.getServerError() }
    };
  });
  ipcMain.handle('stats:reset', () => stats.reset());
  wireDropManager.start().catch((err) => {
    console.warn('[WireDrop] Could not start loopback server:', err.message);
  });
  perf.mark('WireDropManager created');

  // Downloads go to the system Downloads folder; the list lives in the renderer
  downloadManager = new DownloadManager({
    downloadsDir: () => app.getPath('downloads'),
    openPath: (file) => shell.openPath(file),
    showItemInFolder: (file) => shell.showItemInFolder(file),
    removeFile: (file) => fs.promises.unlink(file)
  });
  downloadManager.on('changed', (list) => sendToRenderer('downloads:changed', list));
  perf.mark('DownloadManager created');

  // Lock browser session proxy before creating window so no startup request can go direct
  await setBrowserProxy();

  // Create window immediately (don't wait for ADB)
  const windowStart = Date.now();
  await createWindow();
  try {
    await setBrowserProxy();
    // Every download in this session (webviews included) goes through the manager
    downloadManager.attach(mainWindow.webContents.session);
    // ...and every request through the lockdown guard + traffic counters
    const requests = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
    const webRequest = mainWindow.webContents.session.webRequest;
    webRequest.onBeforeRequest(requests, (details, callback) => {
      if (!connectionManager.isTunnelActive() || isBlockedBrowserTargetUrl(details.url)) {
        callback({ cancel: true });
        return;
      }
      stats.onRequest(details);
      callback({});
    });
    webRequest.onResponseStarted(requests, (details) => {
      stats.onResponse({ url: details.url, contentLength: contentLengthOf(details.responseHeaders), fromCache: details.fromCache });
    });
    webRequest.onErrorOccurred(requests, (details) => stats.onError(details));
    setupMcp();
    await syncMcpServer();
  } catch (err) {
    console.error('[App] Optional setup failed (proxy lock, downloads, stats or MCP):', (err && err.stack) || err);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('adb:error', { message: `Part of the app failed to start: ${err.message}` });
    }
  }
  perf.mark(`createWindow() complete (${Date.now() - windowStart}ms)`);
  perf.summary(); // Log sync startup summary (window visible)

  // Initialize ADB on the next event-loop turn so renderer load/show events are
  // not delayed by Windows usb/libusb initialization inside adbkit.
  setTimeout(startAdb, 0);
}).catch((err) => {
  // Shown, not just logged: a startup that died silently looked like "no device"
  console.error('[App] Startup failed:', (err && err.stack) || err);
  dialog.showErrorBox('ADB Proxy Browser failed to start', String((err && err.message) || err));
});

// ADB init, with its outcome pushed to the renderer
function startAdb() {
  const adbStart = Date.now();
  connectionManager.init().then(() => {
    const adbManager = connectionManager.adbManager;
    if (adbManager.isReady()) {
      perf.mark(`ADB init complete (${Date.now() - adbStart}ms)`);
      perf.summary(); // Log full startup summary (ADB ready)
      // Push device list to renderer once ADB is ready
      if (mainWindow && !mainWindow.isDestroyed()) {
        const devices = adbManager.getDevices();
        mainWindow.webContents.send('device:changed', devices);
      }
      if (wireDropManager) {
        const target = connectionManager.getConfig().deviceId
          ? adbManager.getDeviceById(connectionManager.getConfig().deviceId)
          : adbManager.getFirstDevice();
        if (target && target.type === 'device') {
          wireDropManager.syncReverse(target.id).catch(() => {});
        }
      }
    } else {
      // ADB server not running - inform renderer
      const serverError = adbManager.getServerError();
      const msg = serverError ? serverError.message : 'ADB server not running';
      perf.mark(`ADB init skipped (${Date.now() - adbStart}ms): ${msg}`);
      perf.summary();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('adb:error', {
          message: msg,
          help: serverError ? serverError.help : 'Please start ADB server manually'
        });
      }
    }

    // Startup errors were just pushed; from now on only a restart that gave up
    // (server still down) is worth interrupting the user for.
    adbManager.onServerError((err) => {
      if (adbManager.isReady() || !mainWindow || mainWindow.isDestroyed()) return;
      mainWindow.webContents.send('adb:error', { message: err.message, help: err.help, fatal: err.fatal });
    });
  }).catch(err => {
    perf.mark(`ADB init FAILED (${Date.now() - adbStart}ms): ${err.message}`);
    perf.summary(); // Log full startup summary (ADB failed)
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('adb:error', { message: err.message });
    }
  });
}

app.on('activate', () => {
  // macOS: Re-create window when dock icon is clicked
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  } else if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
});

// Hold quitting until the forward is removed, otherwise it outlives the app on the
// adb server. Bounded: a `forward --remove` slower than 3s is abandoned (the forward
// is adopted and cleaned up on the next run). A second quit request during cleanup
// is swallowed; the first one re-issues app.quit() when done.
let quitState = 'idle';
app.on('before-quit', async (event) => {
  if (quitState === 'done') return;
  event.preventDefault();
  if (quitState === 'cleaning') return;
  quitState = 'cleaning';
  app.isQuitting = true;
  if (connectionManager && terminalManager) {
    try {
      const cleanups = [connectionManager.disconnect(), terminalManager.closeAll()];
      if (wireDropManager) cleanups.push(wireDropManager.stop());
      await Promise.race([
        Promise.all(cleanups),
        new Promise((resolve) => setTimeout(resolve, 3000).unref())
      ]);
    } catch (err) {
      console.error('[App] Cleanup failed:', err.message);
    }
  } else if (wireDropManager) {
    await wireDropManager.stop().catch(() => {});
  }
  if (mcpServer) mcpServer.stop();
  quitState = 'done';
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
