const _procStartMs = Date.now();
const { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, session, shell, safeStorage, webContents } = require('electron');
const path = require('path');
const fs = require('fs');
const {
  BLACKHOLE_PROXY_RULES, STRICT_PROXY_BYPASS_RULES, CHROMIUM_LOCKDOWN_SWITCHES,
  buildLockedProxyRules, isBlockedBrowserTargetUrl, installProcessNetworkLock
} = require('./network-lock');

installProcessNetworkLock();

const { getAdbManager } = require('./adb');
const { probeTunnel } = require('./tunnel-probe');
const TrayManager = require('./tray');
const { getLogPath, openLogFolder, clearLogs, chromiumLogFile } = require('./logger');
const { WireDropManager } = require('./wiredrop');
const { DownloadManager } = require('./downloads');
const { createConfigStore, sanitize } = require('./config-store');
const { Stats, contentLengthOf } = require('./stats');

app.disableHardwareAcceleration();
app.commandLine.appendSwitch('enable-logging', 'file');
app.commandLine.appendSwitch('log-file', chromiumLogFile);
for (const [name, val] of [
  ...CHROMIUM_LOCKDOWN_SWITCHES,
  ['in-process-gpu', ''],
  ['disable-gpu-compositing', ''],
  ['renderer-process-limit', '2'],
  ['disk-cache-size', '4194304'],
  ['media-cache-size', '4194304'],
  ['js-flags', '--lite-mode --max-old-space-size=32']
]) {
  if (val) app.commandLine.appendSwitch(name, val);
  else app.commandLine.appendSwitch(name);
}
if (process.env.ADB_PROXY_DEBUG_PORT) {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.ADB_PROXY_DEBUG_PORT);
  app.commandLine.appendSwitch('remote-debugging-address', '127.0.0.1');
}

if (!app.requestSingleInstanceLock()) app.quit();
else app.on('second-instance', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

const PROBE_FAILURES_BEFORE_DISCONNECT = 2;
const PROBE_TIMEOUT_MS = 3000;
const MAX_HISTORY_ITEMS = 1000;
const DEFAULT_BOOKMARKS = [
  { title: 'Google', url: 'https://www.google.com' },
  { title: 'GitHub', url: 'https://github.com' },
  { title: 'YouTube', url: 'https://www.youtube.com' },
  { title: 'Wikipedia', url: 'https://www.wikipedia.org' }
];

let mainWindow = null, connectionManager = null, trayManager = null, terminalManager = null;
let downloadManager = null, wireDropManager = null, mcpServer = null, mcpReady = false, historyCache = null;

const stats = new Stats();
const probeHistory = [];
const userData = app.getPath('userData');
const historyFile = path.join(userData, 'url-history.json');
const bookmarksFile = path.join(userData, 'bookmarks.json');
const credentialsFile = path.join(userData, 'ssh-credentials.json');
const configStore = createConfigStore(path.join(userData, 'config.json'));

class ConnectionManager {
  constructor() {
    this.adbManager = getAdbManager();
    this.connected = false;
    this.currentDevice = null;
    this.activeLocalPort = null;
    this.activeSocksLocalPort = null;
    this.socksError = null;
    this.connectCount = 0;
    this.connectedAt = null;
    this._pending = null;
    this.config = configStore.load();
    this.adbManager.preferredDeviceId = this.config.deviceId;
  }

  _pickDevice() {
    return this.config.deviceId
      ? (this.adbManager.getDeviceById(this.config.deviceId) || null)
      : this.adbManager.getFirstDevice();
  }

  init() { return this.adbManager.init(); }

  async connect(config = {}) {
    if (app.isQuitting) throw new Error('App is quitting');
    if (this._pending) { await this._pending; this._pending = null; }
    if (this.connected) await this.disconnect(true);
    this.config = sanitize({ ...this.config, ...config });
    this.adbManager.preferredDeviceId = this.config.deviceId;
    const device = this._pickDevice();
    if (!device) {
      throw new Error(this.config.deviceId
        ? `Configured device ${this.config.deviceId} is not attached. Pick it again in Settings or set Device to Auto.`
        : 'No device connected. Please connect your Android device and enable USB debugging.');
    }
    await this.adbManager.forward(this.config.localPort, this.config.remotePort, device.id);
    this.activeSocksLocalPort = null;
    this.socksError = null;
    if (this.config.socksPort) {
      const socksLocal = this.socksLocalPort();
      try {
        await this.adbManager.forward(socksLocal, this.config.socksPort, device.id);
        this.activeSocksLocalPort = socksLocal;
      } catch (err) {
        this.socksError = err.message;
        console.error(`[Connection] SOCKS5 channel not available (${err.message}); continuing on the main channel`);
      }
    }
    this.currentDevice = device;
    this.activeLocalPort = this.config.localPort;
    this.connected = true;
    this.connectCount += 1;
    this.connectedAt = Date.now();
    this._syncState();
    if (wireDropManager) wireDropManager.syncReverse(device.id).catch(() => {});
    try { await setBrowserProxy(); }
    catch (err) { await this.disconnect(); throw new Error(`Failed to apply browser proxy: ${err.message}`); }
    return { success: true, device: device.id, ...this.config };
  }

  async disconnect(keepProxy = false) {
    if (!this.connected) return { success: true };
    const { activeLocalPort: lp, activeSocksLocalPort: sp } = this;
    const serial = this.currentDevice ? this.currentDevice.id : null;
    this.connected = false;
    this.currentDevice = null;
    this.activeLocalPort = null;
    this.activeSocksLocalPort = null;
    const cleanup = [this.adbManager.removeForward(lp, serial)];
    if (sp) cleanup.push(this.adbManager.removeForward(sp, serial));
    this._pending = Promise.all(cleanup).catch((err) => console.warn('[Connection] Forward cleanup skipped:', err.message));
    await this._pending;
    if (!keepProxy) {
      try { await setBrowserProxy(); } catch (err) { console.warn('[Connection] Could not reset browser proxy:', err.message); }
    }
    this._syncState();
    return { success: true };
  }

  _syncState() {
    if (app.isQuitting) return;
    if (trayManager) trayManager.updateMenu();
    sendToRenderer('connection:statusChanged', this.getStatus());
  }

  getStatus() {
    return {
      connected: this.connected, device: this.currentDevice, ...this.config,
      socksLocalPort: this.activeSocksLocalPort, socksError: this.socksError || null,
      proxyUrl: this.getProxyUrl(), proxyRules: this.getProxyRules(),
      connectCount: this.connectCount, connectedAt: this.connectedAt
    };
  }

  socksLocalPort() { return this.config.localPort < 65535 ? this.config.localPort + 1 : this.config.localPort - 1; }

  isTunnelActive() {
    return Boolean(this.connected && this.currentDevice && this.activeLocalPort && this.adbManager.hasActiveForward(this.currentDevice.id, this.activeLocalPort));
  }

  getProxyUrl() {
    return `${this.config.proxyType === 'socks5' ? 'socks5' : 'http'}://127.0.0.1:${this.activeLocalPort || this.config.localPort}`;
  }

  getProxyRules() {
    return buildLockedProxyRules({
      connected: this.connected, proxyType: this.config.proxyType,
      localPort: this.activeLocalPort || this.config.localPort, socksLocalPort: this.activeSocksLocalPort,
      hasActiveForward: Boolean(this.currentDevice && this.activeLocalPort && this.adbManager.hasActiveForward(this.currentDevice.id, this.activeLocalPort))
    });
  }

  setConfig(config) {
    this.config = sanitize({ ...this.config, ...config });
    this.adbManager.preferredDeviceId = this.config.deviceId;
    if (wireDropManager) {
      wireDropManager.setLanguage(this.config.language);
      wireDropManager.setPort(this.config.wireDropPort).catch(() => {});
    }
    configStore.save(this.config);
  }

  getConfig() { return { ...this.config }; }
}

const readJson = (file, fb) => { try { if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf-8')); } catch {} return fb; };
const writeJson = (file, data) => { try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); } catch {} };
const loadHistory = () => (historyCache === null ? (historyCache = readJson(historyFile, [])) : historyCache);
const saveHistory = (list) => { historyCache = list; writeJson(historyFile, list); };

function addToHistory(url, title) {
  if (!url || url === 'about:blank') return;
  let host = url;
  try { host = new URL(url).hostname; } catch {}
  const next = [{ url, title: title || host, timestamp: Date.now() }, ...loadHistory().filter((i) => i.url !== url)].slice(0, MAX_HISTORY_ITEMS);
  saveHistory(next);
  return next;
}

function searchHistory(query) {
  const list = loadHistory();
  if (!query) return list.slice(0, 10);
  const q = query.toLowerCase();
  return list.filter((i) => i.url.toLowerCase().includes(q) || (i.title || '').toLowerCase().includes(q)).slice(0, 10);
}

const sendToRenderer = (ch, payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(ch, payload); };

let rendererRequestId = 0;
const rendererPending = new Map();
function requestRenderer(kind, args = {}, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const id = ++rendererRequestId;
    const timer = setTimeout(() => { rendererPending.delete(id); reject(new Error(`the app's renderer did not answer ${kind}`)); }, timeout);
    rendererPending.set(id, { resolve, reject, timer });
    sendToRenderer('mcp:request', { id, kind, args });
  });
}

function getTerminalManager() {
  if (terminalManager) return terminalManager;
  const TerminalManager = require('./terminal');
  terminalManager = new TerminalManager(connectionManager.adbManager);
  terminalManager.on('data', (id, data) => sendToRenderer('terminal:data', { id, data }));
  terminalManager.on('close', (info) => sendToRenderer('terminal:close', info));
  return terminalManager;
}

const mcpWanted = () => Boolean(process.env.ADB_PROXY_MCP_PORT || (connectionManager && connectionManager.getConfig().mcpEnabled));
const mcpPort = () => Number(process.env.ADB_PROXY_MCP_PORT) || (connectionManager && connectionManager.getConfig().mcpPort) || 8787;
let mcpStatus = { enabled: false, listening: false, url: null, error: null };

function ensureMcp() {
  if (mcpReady) return;
  mcpReady = true;
  const { createMcpServer } = require('./mcp/server');
  const browserTools = require('./mcp/tools');
  const appTools = require('./mcp/app');
  require('./mcp/cdp').setWebContentsLookup((id) => webContents.fromId(id));
  browserTools.setTabs({
    list: () => requestRenderer('tabs.list'),
    create: (url, opts) => requestRenderer('tabs.create', { url, active: !opts || opts.active !== false }, 15000),
    select: (id) => requestRenderer('tabs.select', { id }),
    close: (id) => requestRenderer('tabs.close', { id })
  });
  appTools.setContext({
    app, connectionManager: () => connectionManager, terminalManager: () => getTerminalManager(),
    downloadManager: () => downloadManager, probeTunnel, logFile: getLogPath(),
    runAdb: (args) => connectionManager.adbManager.runAdb(args),
    syncMcp: () => setTimeout(() => syncMcpServer(), 200),
    zoom: (id, action) => { const c = webContents.fromId(Number(id)); return c && !c.isDestroyed() ? zoomStep(c, action) : null; },
    devTools: (id) => { const c = id === null ? mainWindow.webContents : webContents.fromId(Number(id)); if (!c || c.isDestroyed()) return false; toggleDevTools(c); return true; },
    hostEval: (script) => mainWindow.webContents.executeJavaScript(/^(async\b\s*)?(function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(String(script).trim()) ? `(${script})()` : String(script), true),
    hostScreenshot: async () => (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isHidden() ? mainWindow.webContents.capturePage() : null)
  });
  mcpServer = createMcpServer({ version: app.getVersion() });
}

async function syncMcpServer() {
  const wanted = mcpWanted();
  mcpStatus = { ...mcpStatus, enabled: wanted, error: null };
  try {
    if (wanted) {
      ensureMcp();
      if (!mcpServer.listening) mcpStatus = { ...mcpStatus, listening: true, url: (await mcpServer.start(mcpPort())) + '/mcp' };
    } else if (mcpServer && mcpServer.listening) {
      await mcpServer.stop();
      mcpStatus = { ...mcpStatus, listening: false, url: null };
    }
  } catch (err) {
    mcpStatus = { ...mcpStatus, listening: false, url: null, error: err.message };
    console.error('[MCP] could not start:', err.message);
  }
  sendToRenderer('mcp:status', mcpStatus);
}

function zoomStep(contents, action) {
  const level = contents.getZoomLevel();
  contents.setZoomLevel(action === 'in' ? level + 0.5 : action === 'out' ? level - 0.5 : 0);
  return contents.getZoomFactor();
}
const toggleDevTools = (c) => (c.isDevToolsOpened() ? c.closeDevTools() : c.openDevTools({ mode: 'detach' }));
const isDevToolsShortcut = (i) => i.key === 'F12' || (i.key.toLowerCase() === 'i' && (process.platform === 'darwin' ? (i.meta && i.alt) : (i.control && i.shift)));

app.on('web-contents-created', (_e, contents) => {
  if (typeof contents.setWebRTCIPHandlingPolicy === 'function') contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  if (contents.getType() !== 'webview') return;
  if (contents.session && contents.session !== session.defaultSession) {
    webviewSessions.add(contents.session);
    setBrowserProxy().catch(() => {});
  }
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (isDevToolsShortcut(input)) { e.preventDefault(); return toggleDevTools(contents); }
    if (!(input.control || input.meta)) return;
    const action = input.key === '=' || input.key === '+' ? 'in' : input.key === '-' ? 'out' : input.key === '0' ? 'reset' : null;
    if (action) { e.preventDefault(); sendToRenderer('zoom:changed', { webContentsId: contents.id, factor: zoomStep(contents, action) }); }
  });
});

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1220, height: 800, minWidth: 880, minHeight: 600, frame: false,
    backgroundColor: '#0B0D11', autoHideMenuBar: true, icon: path.join(__dirname, '../../assets/icon.png'),
    webPreferences: { preload: path.join(__dirname, '../preload/index.js'), nodeIntegration: false, contextIsolation: true, webSecurity: true, webviewTag: true, spellcheck: false, backgroundThrottling: true },
    title: 'ADB Proxy Browser', show: false
  });
  mainWindow.on('maximize', () => sendToRenderer('window:maximizedChanged', true));
  mainWindow.on('unmaximize', () => sendToRenderer('window:maximizedChanged', false));
  mainWindow.webContents.on('console-message', (_e, level, msg, line, src) => { if (level >= 2) console.warn('[renderer]', msg, `(${src}:${line})`); });
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.webContents.on('did-finish-load', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    sendToRenderer('device:changed', connectionManager ? connectionManager.adbManager.getDevices() : []);
    if (connectionManager) sendToRenderer('connection:statusChanged', connectionManager.getStatus());
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  trayManager = new TrayManager(mainWindow, connectionManager);
  trayManager.create();
  mainWindow.on('close', (e) => { if (!app.isQuitting) { e.preventDefault(); mainWindow.hide(); } });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'reject' }));
}

function setupIpc() {
  let probeFailures = 0;
  const handle = (ch, fn) => ipcMain.handle(ch, fn);

  handle('adb:getDevices', () => (connectionManager ? connectionManager.adbManager.getDevices() : []));
  handle('adb:download', async () => ({ success: false, error: 'Direct network downloads are disabled (ADB-only network lock active). Place platform-tools locally or in PATH.' }));
  handle('adb:retry', async () => { try { return { success: await connectionManager.adbManager.retry() }; } catch (err) { return { success: false, error: err.message }; } });
  handle('adb:diagnose', () => require('./adb/diagnose').diagnose(connectionManager.adbManager));

  handle('connection:connect', async (_e, cfg) => { const res = await connectionManager.connect(cfg); probeFailures = 0; return res; });
  handle('connection:disconnect', async () => { const res = await connectionManager.disconnect(); await setBrowserProxy(); return res; });
  handle('connection:getStatus', () => connectionManager.getStatus());
  handle('connection:getStats', () => ({ probeHistory: probeHistory.slice() }));
  handle('connection:probe', async () => {
    const status = connectionManager.getStatus();
    const devices = connectionManager.adbManager.getDevices();
    if (!status.connected) { probeFailures = 0; return { connected: false, tunnelAlive: false, proxyAlive: false, proxyReason: null, devices }; }
    const port = connectionManager.activeLocalPort || status.localPort || 7890;
    const t0 = Date.now();
    const probe = await probeTunnel(port, status.proxyType === 'socks5', PROBE_TIMEOUT_MS);
    const latencyMs = Date.now() - t0;
    probeHistory.push({ at: t0, ms: latencyMs, tunnelAlive: probe.tunnelAlive, proxyAlive: probe.proxyAlive });
    if (probeHistory.length > 60) probeHistory.shift();
    if (connectionManager.activeSocksLocalPort) probe.socksAlive = (await probeTunnel(connectionManager.activeSocksLocalPort, true, PROBE_TIMEOUT_MS)).proxyAlive;
    probeFailures = probe.tunnelAlive ? 0 : probeFailures + 1;
    if (!probe.tunnelAlive && probeFailures >= PROBE_FAILURES_BEFORE_DISCONNECT) { probeFailures = 0; try { await connectionManager.disconnect(true); } catch {} }
    return { connected: connectionManager.connected, ...probe, latencyMs, devices };
  });

  handle('config:get', () => connectionManager.getConfig());
  handle('config:set', (_e, cfg) => { connectionManager.setConfig(cfg); syncMcpServer(); return true; });
  handle('app:getVersion', () => app.getVersion());

  handle('window:minimize', () => mainWindow && !mainWindow.isDestroyed() && mainWindow.minimize());
  handle('window:toggleMaximize', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
    return mainWindow.isMaximized();
  });
  handle('window:close', () => mainWindow && !mainWindow.isDestroyed() && mainWindow.close());
  handle('window:isMaximized', () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));

  handle('history:getAll', () => loadHistory());
  handle('history:add', (_e, url, title) => addToHistory(url, title));
  handle('history:search', (_e, q) => searchHistory(q));
  handle('history:clear', () => { saveHistory([]); return true; });
  handle('history:delete', (_e, url) => { saveHistory(loadHistory().filter((i) => i.url !== url)); return loadHistory(); });
  handle('bookmarks:getAll', () => readJson(bookmarksFile, DEFAULT_BOOKMARKS));
  handle('bookmarks:save', (_e, list) => { writeJson(bookmarksFile, list); return true; });

  handle('zoom:apply', (_e, id, action) => { const c = webContents.fromId(id); return c && !c.isDestroyed() ? zoomStep(c, action) : null; });
  handle('devtools:toggle', (_e, id) => { const c = webContents.fromId(id); if (!c || c.isDestroyed()) return false; toggleDevTools(c); return true; });

  handle('downloads:list', () => downloadManager.list());
  handle('downloads:pause', (_e, id) => downloadManager.pause(id));
  handle('downloads:resume', (_e, id) => downloadManager.resume(id));
  handle('downloads:cancel', (_e, id) => downloadManager.cancel(id));
  handle('downloads:open', (_e, id) => downloadManager.open(id));
  handle('downloads:show', (_e, id) => downloadManager.showInFolder(id));
  handle('downloads:remove', (_e, id, del) => downloadManager.remove(id, del));

  handle('terminal:create', async (_e, opts) => ({ id: await getTerminalManager().create(opts || {}) }));
  handle('terminal:write', (_e, id, data) => getTerminalManager().write(id, data));
  handle('terminal:resize', (_e, id, cols, rows) => getTerminalManager().resize(id, cols, rows));
  handle('terminal:close', (_e, id) => getTerminalManager().close(id));

  handle('log:getPath', () => getLogPath());
  handle('log:openFolder', () => { openLogFolder(); return true; });
  handle('log:clear', () => clearLogs());

  handle('credentials:save', async (_e, data) => {
    if (!safeStorage.isEncryptionAvailable()) return { success: false, error: 'safeStorage not available' };
    try {
      const { username, password } = data || {};
      writeJson(credentialsFile, { username: safeStorage.encryptString(String(username)).toString('base64'), password: safeStorage.encryptString(String(password)).toString('base64') });
      return { success: true };
    } catch (err) { return { success: false, error: err.message }; }
  });
  handle('credentials:load', async () => {
    if (!safeStorage.isEncryptionAvailable()) return null;
    try {
      const d = readJson(credentialsFile, null);
      return d && d.username && d.password ? { username: safeStorage.decryptString(Buffer.from(d.username, 'base64')), password: safeStorage.decryptString(Buffer.from(d.password, 'base64')) } : null;
    } catch { return null; }
  });
  handle('credentials:clear', async () => { try { if (fs.existsSync(credentialsFile)) fs.unlinkSync(credentialsFile); return { success: true }; } catch (err) { return { success: false, error: err.message }; } });

  handle('wiredrop:getState', () => wireDropManager.getState());
  handle('wiredrop:setText', (_e, text) => wireDropManager.setText(text));
  handle('wiredrop:addImage', (_e, payload) => wireDropManager.addImage(payload));
  handle('wiredrop:getImageData', (_e, id) => wireDropManager.getImageDataUrl(id));
  handle('wiredrop:deleteImage', (_e, id) => wireDropManager.deleteImage(id));
  handle('wiredrop:copyImage', (_e, id) => {
    const filePath = wireDropManager.getImageFilePath(id);
    if (!filePath) return false;
    const img = nativeImage.createFromPath(filePath);
    if (img.isEmpty()) return false;
    clipboard.writeImage(img);
    return true;
  });
  handle('wiredrop:saveImage', (_e, id) => {
    const found = wireDropManager.getImageBuffer(id);
    if (!found) return null;
    const dir = app.getPath('downloads');
    const parsed = path.parse(found.entry.name || 'image.png');
    let candidate = path.join(dir, parsed.base), idx = 1;
    while (fs.existsSync(candidate)) candidate = path.join(dir, `${parsed.name} (${idx++})${parsed.ext}`);
    fs.writeFileSync(candidate, found.buffer);
    return { savedPath: candidate, filename: path.basename(candidate) };
  });
  handle('wiredrop:clear', (_e, opts) => wireDropManager.clear(opts || {}));
  handle('wiredrop:rotateToken', () => wireDropManager.rotateToken());
  handle('wiredrop:syncReverse', () => wireDropManager.syncReverse());

  handle('stats:get', () => {
    const s = connectionManager.getStatus(), downloads = downloadManager.list();
    return {
      traffic: stats.snapshot(),
      tunnel: { connected: s.connected, device: s.device ? s.device.id : null, connectCount: s.connectCount, connectedAt: s.connectedAt, localPort: s.localPort, remotePort: s.remotePort, proxyType: s.proxyType, socksPort: s.socksPort, socksLocalPort: s.socksLocalPort, probeHistory: probeHistory.slice() },
      terminals: terminalManager ? terminalManager.list().map((x) => ({ id: x.id, mode: x.mode, bytes: (x.tail || '').length })) : [],
      downloads: { total: downloads.length, active: downloads.filter((d) => d.state === 'progressing' || d.state === 'paused').length, bytes: downloads.reduce((n, d) => n + (d.state === 'completed' ? d.received : 0), 0) },
      wireDrop: { listening: wireDropManager.listening, port: wireDropManager.port, reverseActive: wireDropManager.reverseActive, imageCount: wireDropManager.data.images.length },
      adb: { devices: connectionManager.adbManager.getDevices().length, error: connectionManager.adbManager.getServerError() }
    };
  });
  handle('stats:reset', () => stats.reset());

  handle('mcp:respond', (_e, id, result) => {
    const pending = rendererPending.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    rendererPending.delete(id);
    if (result && result.__error) pending.reject(new Error(result.__error));
    else pending.resolve(result);
  });
  handle('mcp:getStatus', () => mcpStatus);
}

const webviewSessions = new Set();

async function setBrowserProxy() {
  const targets = new Set();
  if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents?.session) targets.add(mainWindow.webContents.session);
  if (session.defaultSession) targets.add(session.defaultSession);
  for (const ws of webviewSessions) targets.add(ws);
  if (!targets.size) return;
  const active = connectionManager && connectionManager.isTunnelActive();
  const rules = active ? connectionManager.getProxyRules() : BLACKHOLE_PROXY_RULES;
  await Promise.all([...targets].map(async (s) => {
    await s.setProxy({ mode: 'fixed_servers', proxyRules: rules, proxyBypassRules: STRICT_PROXY_BYPASS_RULES });
    if (typeof s.closeAllConnections === 'function') await s.closeAllConnections().catch(() => {});
  }));
  console.log(`[Browser] Proxy locked (${active ? 'ADB tunnel' : 'blackhole'}): ${rules}`);
}

app.whenReady().then(async () => {
  setupIpc();
  connectionManager = new ConnectionManager();
  connectionManager.adbManager.onDevicesUpdated((devices) => {
    sendToRenderer('device:changed', devices);
    if (!wireDropManager) return;
    const devId = connectionManager.getConfig().deviceId;
    const target = devId ? devices.find((d) => d.id === devId && d.type === 'device') : (devices.find((d) => d.type === 'device') || null);
    if (target) wireDropManager.syncReverse(target.id).catch(() => {}); else wireDropManager.clearReverse().catch(() => {});
  });

  wireDropManager = new WireDropManager({ dataDir: path.join(userData, 'wiredrop'), adbManager: connectionManager.adbManager, port: connectionManager.getConfig().wireDropPort, language: connectionManager.getConfig().language });
  wireDropManager.on('changed', (st) => sendToRenderer('wiredrop:updated', st));
  wireDropManager.start().catch((err) => console.warn('[WireDrop] Could not start loopback server:', err.message));

  downloadManager = new DownloadManager({ downloadsDir: () => app.getPath('downloads'), openPath: (f) => shell.openPath(f), showItemInFolder: (f) => shell.showItemInFolder(f), removeFile: (f) => fs.promises.unlink(f) });
  downloadManager.on('changed', (list) => sendToRenderer('downloads:changed', list));

  await setBrowserProxy();
  await createWindow();
  try {
    await setBrowserProxy();
    downloadManager.attach(mainWindow.webContents.session);
    const filter = { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] };
    const wr = mainWindow.webContents.session.webRequest;
    wr.onBeforeRequest(filter, (d, cb) => {
      if (!connectionManager.isTunnelActive() || isBlockedBrowserTargetUrl(d.url)) return cb({ cancel: true });
      stats.onRequest(d);
      cb({});
    });
    wr.onResponseStarted(filter, (d) => stats.onResponse({ url: d.url, contentLength: contentLengthOf(d.responseHeaders), fromCache: d.fromCache }));
    wr.onErrorOccurred(filter, (d) => stats.onError(d));
    await syncMcpServer();
  } catch (err) {
    console.error('[App] Optional setup failed:', (err && err.stack) || err);
    sendToRenderer('adb:error', { message: `Part of the app failed to start: ${err.message}` });
  }
  console.log(`[Perf] Startup completed in ${Date.now() - _procStartMs}ms`);
  setTimeout(startAdb, 0);
}).catch((err) => {
  console.error('[App] Startup failed:', (err && err.stack) || err);
  dialog.showErrorBox('ADB Proxy Browser failed to start', String((err && err.message) || err));
});

function startAdb() {
  connectionManager.init().then(() => {
    const adbManager = connectionManager.adbManager;
    if (adbManager.isReady()) {
      sendToRenderer('device:changed', adbManager.getDevices());
      const devId = connectionManager.getConfig().deviceId;
      const target = devId ? adbManager.getDeviceById(devId) : adbManager.getFirstDevice();
      if (target && target.type === 'device' && wireDropManager) wireDropManager.syncReverse(target.id).catch(() => {});
    } else {
      const err = adbManager.getServerError();
      sendToRenderer('adb:error', { message: err ? err.message : 'ADB server not running', help: err ? err.help : 'Please start ADB server manually' });
    }
    adbManager.onServerError((err) => { if (!adbManager.isReady()) sendToRenderer('adb:error', { message: err.message, help: err.help, fatal: err.fatal }); });
  }).catch((err) => sendToRenderer('adb:error', { message: err.message }));
}

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else if (mainWindow) { mainWindow.show(); mainWindow.focus(); }
});

let quitState = 'idle';
app.on('before-quit', async (event) => {
  if (quitState === 'done') return;
  event.preventDefault();
  if (quitState === 'cleaning') return;
  quitState = 'cleaning';
  app.isQuitting = true;
  const cleanups = [connectionManager && connectionManager.disconnect(), terminalManager && terminalManager.closeAll(), wireDropManager && wireDropManager.stop()].filter(Boolean);
  try { await Promise.race([Promise.all(cleanups), new Promise((r) => setTimeout(r, 3000).unref())]); } catch {}
  if (mcpServer) mcpServer.stop();
  quitState = 'done';
  app.quit();
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
