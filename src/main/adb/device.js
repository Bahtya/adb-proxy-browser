const EventEmitter = require('events');
const net = require('net');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { getBundledAdbPath } = require('./download');
const { AdbSocketClient } = require('./socket-client');
const { isNetworkAdbSerial, getLockedAdbEnv } = require('../network-lock');

const ADB_SERVER_PORT = 5037;
const HEALTH_CHECK_INTERVAL = 5000;
const INITIAL_DEVICE_RETRY_COUNT = 6;
const INITIAL_DEVICE_RETRY_DELAY_MS = 500;
const SERVER_CHECK_RETRY_COUNT = 3;
const SERVER_CHECK_RETRY_DELAY_MS = 250;
const MAX_RESTART_ATTEMPTS = 5;

const ADB_PATHS = {
  win32: [
    getBundledAdbPath(),
    path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    'C:\\Program Files\\Android\\Android Studio\\platform-tools\\adb.exe',
    'C:\\Android\\platform-tools\\adb.exe'
  ],
  darwin: [
    getBundledAdbPath(),
    '/usr/local/bin/adb',
    '/opt/homebrew/bin/adb',
    path.join(process.env.HOME || '', 'Library', 'Android', 'sdk', 'platform-tools', 'adb')
  ],
  linux: [
    getBundledAdbPath(),
    '/usr/bin/adb',
    '/usr/local/bin/adb',
    path.join(process.env.HOME || '', 'Android', 'Sdk', 'platform-tools', 'adb'),
    path.join(process.env.HOME || '', 'Android/Sdk', 'platform-tools', 'adb')
  ]
};

function findAdbPath() {
  for (const adbPath of ADB_PATHS[process.platform] || []) {
    if (adbPath && fs.existsSync(adbPath)) {
      console.log(`[ADB] Found adb at: ${adbPath}`);
      return adbPath;
    }
  }
  console.warn('[ADB] ADB not found in known locations, using system PATH');
  return 'adb';
}

class DeviceManager extends EventEmitter {
  constructor() {
    super();
    this.client = null;
    this.devices = [];
    this.tracker = null;
    this._adbPath = null;
    this._serverRunning = false;
    this._healthCheckInterval = null;
    this._reconnecting = false;
    this._ticking = false;
    this._restartAttempts = 0;
    this._gaveUp = false;
    this._devicesSig = '';
    this._trackingPending = null;
  }

  async init() {
    this._adbPath = findAdbPath();
    if (!(await this._checkServerRunningWithRetry())) {
      console.log('[ADB] ADB server not running, starting...');
      const startResult = await this._startAdbServer();
      if (!startResult.ok) {
        this.emit('server:error', {
          message: startResult.message || 'Failed to start ADB server',
          help: startResult.help || 'Please install Android Platform Tools or start ADB manually.'
        });
        return;
      }
    } else {
      console.log('[ADB] ADB server already running');
    }
    this._serverRunning = true;
    this._restartAttempts = 0;
    this._gaveUp = false;
    this._startHealthCheck();
    await this._updateDevicesWithRetry(INITIAL_DEVICE_RETRY_COUNT, INITIAL_DEVICE_RETRY_DELAY_MS);
    this.client = new AdbSocketClient({ host: '127.0.0.1', port: ADB_SERVER_PORT });
    Promise.resolve(this._startTracking()).catch((err) => console.error('[ADB] Background tracking failed:', err.message));
    console.log('[ADB] Device manager initialized');
  }

  _checkServerRunning() {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const done = (ok) => { clearTimeout(timeout); resolve(ok); };
      const timeout = setTimeout(() => { socket.destroy(); done(false); }, 1000);
      socket.connect(ADB_SERVER_PORT, '127.0.0.1', () => { socket.end(); done(true); });
      socket.on('error', () => done(false));
    });
  }

  async _checkServerRunningWithRetry(attempts = SERVER_CHECK_RETRY_COUNT, delayMs = SERVER_CHECK_RETRY_DELAY_MS) {
    for (let i = 1; i <= attempts; i++) {
      if (await this._checkServerRunning()) return true;
      if (i < attempts) await new Promise((r) => setTimeout(r, delayMs));
    }
    return false;
  }

  async _startAdbServer() {
    return new Promise((resolve) => {
      console.log(`[ADB] Starting server with: ${this._adbPath} start-server`);
      const proc = spawn(this._adbPath, ['start-server'], { stdio: ['ignore', 'pipe', 'pipe'], env: getLockedAdbEnv(), windowsHide: true });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (res) => { if (!settled) { settled = true; clearTimeout(timeout); resolve(res); } };

      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('close', async (code) => {
        if (code === 0) { console.log('[ADB] Server started successfully'); return finish({ ok: true }); }
        if (await this._checkServerRunningWithRetry()) {
          console.warn(`[ADB] start-server exited with code ${code}, but server is reachable`);
          return finish({ ok: true });
        }
        const details = (stderr || stdout || '').trim();
        const message = details ? `Failed to start ADB server (${details})` : `Failed to start ADB server (exit code ${code})`;
        console.error(`[ADB] ${message}`);
        finish({ ok: false, message, help: 'Run "adb start-server" to verify ADB works, or install Android Platform Tools.' });
      });
      proc.on('error', (err) => {
        console.error(`[ADB] Failed to spawn adb: ${err.message}`);
        const missing = err.code === 'ENOENT';
        finish({
          ok: false,
          message: missing ? 'ADB binary not found. Please install Android Platform Tools.' : `Failed to launch ADB: ${err.message}`,
          help: missing ? 'Use "Auto Download" in the app or install Android Platform Tools manually.' : 'Please verify adb executable is accessible and retry.'
        });
      });
      const timeout = setTimeout(async () => {
        if (!proc.killed) { proc.kill(); console.log('[ADB] Server start timed out'); }
        if (await this._checkServerRunningWithRetry()) {
          console.warn('[ADB] start-server timed out, but server is reachable');
          return finish({ ok: true });
        }
        finish({ ok: false, message: 'Failed to start ADB server (timeout)', help: 'Please check whether adb can start from terminal via "adb start-server".' });
      }, 10000);
    });
  }

  _startHealthCheck() {
    if (this._healthCheckInterval) clearInterval(this._healthCheckInterval);
    this._healthCheckInterval = setInterval(async () => {
      if (this._ticking) return;
      this._ticking = true;
      try {
        const isRunning = (this._serverRunning && this.tracker) ? true : await this._checkServerRunningWithRetry();
        if (!isRunning) {
          if (this._serverRunning) { console.log('[ADB] Server died, attempting restart...'); this._serverRunning = false; }
          await this._handleServerRestart();
        } else if (!this._serverRunning) {
          console.log('[ADB] Server recovered');
          this._serverRunning = true;
          this._restartAttempts = 0;
          this._gaveUp = false;
        }
        if (this._serverRunning && !this.tracker) await this._updateDevices();
      } finally {
        this._ticking = false;
      }
    }, HEALTH_CHECK_INTERVAL);
    console.log('[ADB] Health check started');
  }

  _stopHealthCheck() {
    if (this._healthCheckInterval) { clearInterval(this._healthCheckInterval); this._healthCheckInterval = null; }
  }

  async _handleServerRestart() {
    if (this._reconnecting) return;
    if (this._restartAttempts >= MAX_RESTART_ATTEMPTS) {
      if (!this._gaveUp) {
        this._gaveUp = true;
        console.warn(`[ADB] Server restart gave up after ${MAX_RESTART_ATTEMPTS} attempts; stopping retries`);
        this.emit('server:error', {
          message: `ADB server restart failed repeatedly (after ${MAX_RESTART_ATTEMPTS} attempts).`,
          help: 'Please start the ADB server manually, e.g. run "adb start-server" from a terminal, then reconnect.'
        });
      }
      return;
    }
    this._restartAttempts += 1;
    this._reconnecting = true;
    try {
      const started = await this._startAdbServer();
      if (!started.ok) console.error('[ADB] Server restart attempt failed:', started.message);
      else {
        this._serverRunning = true;
        this._restartAttempts = 0;
        this._gaveUp = false;
        if (this.client) await this._startTracking();
      }
    } catch (err) {
      console.error('[ADB] Restart failed:', err.message);
    }
    this._reconnecting = false;
  }

  _startTracking() {
    if (!this._trackingPending) {
      this._trackingPending = this._startTrackingOnce().finally(() => { this._trackingPending = null; });
    }
    return this._trackingPending;
  }

  async _startTrackingOnce() {
    if (!this.client) return;
    if (this.tracker) {
      try { await this.tracker.end(); } catch {}
      this.tracker = null;
    }
    const tracker = await this.client.trackDevices();
    this.tracker = tracker;
    let receivedSnapshot = false;
    tracker.on('snapshot', (devices) => { receivedSnapshot = true; this._applyRawDevices(devices); });
    tracker.on('add', (d) => { console.log(`[ADB] Device connected: ${d.id} (${d.type})`); if (!receivedSnapshot) this._updateDevices(); });
    tracker.on('remove', (d) => { console.log(`[ADB] Device disconnected: ${d.id}`); if (!receivedSnapshot) this._updateDevices(); });
    tracker.on('change', (d) => { console.log(`[ADB] Device changed: ${d.id} (${d.type})`); if (!receivedSnapshot) this._updateDevices(); });
    tracker.on('end', () => { console.log('[ADB] Device tracking ended'); if (this.tracker === tracker) this.tracker = null; });
    tracker.on('error', (err) => console.error('[ADB] Tracker error:', err.message));
    console.log('[ADB] Device tracking started');
  }

  async _updateDevicesWithRetry(maxAttempts, delayMs) {
    for (let i = 1; i <= maxAttempts; i++) {
      await this._updateDevices();
      if (this.devices.length > 0 || i === maxAttempts) return this.devices;
      console.log(`[ADB] No devices yet, retrying device list (${i}/${maxAttempts})...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
    return this.devices;
  }

  _applyRawDevices(rawDevices) {
    const devices = (rawDevices || []).filter((d) => {
      if (isNetworkAdbSerial(d.id)) {
        console.warn(`[ADB] Ignoring network/wireless ADB device under USB-only lock: ${d.id}`);
        return false;
      }
      return true;
    });
    const sig = devices.map((d) => `${d.id}:${d.type}`).join(',');
    if (sig !== this._devicesSig) {
      this._devicesSig = sig;
      this.devices = devices;
      this.emit('devices:updated', this.devices);
    }
    return this.devices;
  }

  async _updateDevices() {
    let devices = await this._listDevicesViaAdbBinary();
    if (devices === null || (devices.length === 0 && this.client)) {
      if (!this.client) return this.devices;
      try { devices = await this.client.listDevices(); } catch (err) {
        console.error('[ADB] Failed to list devices via ADB socket:', err.message);
        return this.devices;
      }
    }
    return this._applyRawDevices(devices);
  }

  async _listDevicesViaAdbBinary() {
    try {
      const client = (this.client && typeof this.client.listDevices === 'function')
        ? this.client
        : new AdbSocketClient({ host: '127.0.0.1', port: ADB_SERVER_PORT });
      const list = await client.listDevices();
      return Array.isArray(list) ? list : null;
    } catch { return null; }
  }

  _parseAdbDevicesOutput(output) {
    return output.split(/\r?\n/).map((l) => l.trim())
      .filter((l) => l && !l.startsWith('List of devices attached'))
      .map((l) => { const [id, type] = l.split(/\s+/); return id && type ? { id, type } : null; })
      .filter(Boolean);
  }

  isServerRunning() { return this._serverRunning; }
  getDevices() { return this.devices; }
  getAdbPath() { return this._adbPath; }
  getFirstDevice() { return this.devices.find((d) => d.type === 'device') || this.devices[0] || null; }
  getDeviceById(id) { return this.devices.find((d) => d.id === id) || null; }
}

let instance = null;
function getDeviceManager() {
  if (!instance) instance = new DeviceManager();
  return instance;
}

module.exports = { getDeviceManager };
