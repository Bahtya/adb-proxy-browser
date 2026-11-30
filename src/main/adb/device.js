// Device manager using binary adb for server management + adbkit for device communication
const EventEmitter = require('events');
const net = require('net');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const { getBundledAdbPath } = require('./download');

const ADB_SERVER_PORT = 5037;
const HEALTH_CHECK_INTERVAL = 5000;
const INITIAL_DEVICE_RETRY_COUNT = 6;
const INITIAL_DEVICE_RETRY_DELAY_MS = 500;
const BACKGROUND_DEVICE_REFRESH_COUNT = 15;
const BACKGROUND_DEVICE_REFRESH_DELAY_MS = 2000;
const SERVER_CHECK_RETRY_COUNT = 3;
const SERVER_CHECK_RETRY_DELAY_MS = 250;
const MAX_RESTART_ATTEMPTS = 5;

// Platform-specific adb binary paths
const ADB_PATHS = {
  win32: [
    getBundledAdbPath(),
    path.join(process.env.LOCALAPPDATA || '', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    path.join(process.env.USERPROFILE || '', 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    'C:\\Program Files\\Android\\Android Studio\\platform-tools\\adb.exe',
    'C:\\Android\\platform-tools\\adb.exe',
  ],
  darwin: [
    getBundledAdbPath(),
    '/usr/local/bin/adb',
    '/opt/homebrew/bin/adb',
    path.join(process.env.HOME || '', 'Library', 'Android', 'sdk', 'platform-tools', 'adb'),
  ],
  linux: [
    getBundledAdbPath(),
    '/usr/bin/adb',
    '/usr/local/bin/adb',
    path.join(process.env.HOME || '', 'Android', 'Sdk', 'platform-tools', 'adb'),
    path.join(process.env.HOME || '', 'Android/Sdk', 'platform-tools', 'adb'),
  ]
};

/**
 * Find adb binary in system paths
 */
function findAdbPath() {
  const platform = process.platform;
  const paths = ADB_PATHS[platform] || [];

  for (const adbPath of paths) {
    if (adbPath && fs.existsSync(adbPath)) {
      console.log(`[ADB] Found adb at: ${adbPath}`);
      return adbPath;
    }
  }

  // Fallback to 'adb' in PATH
  console.warn('[ADB] ADB not found in known locations, using system PATH');
  return 'adb';
}

/**
 * Device Manager class
 * Manages ADB server lifecycle and device tracking
 */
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
    this._backgroundRefreshTimeout = null;
    this._backgroundRefreshRemaining = 0;
  }

  /**
   * Initialize device manager
   */
  async init() {
    this._adbPath = findAdbPath();

    // Check if ADB server is already running
    const isRunning = await this._checkServerRunningWithRetry();

    if (!isRunning) {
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
    // Fresh budget whether this is first init or retry() after a death
    this._restartAttempts = 0;
    this._gaveUp = false;
    this._startHealthCheck();

    // Prime the device list via `adb devices` before loading adbkit.
    // adbkit pulls in the usb native addon on Windows, which can block the
    // main process for a long time in packaged builds. The binary query is
    // enough to surface an already-connected device to the UI immediately.
    await this._updateDevicesWithRetry(INITIAL_DEVICE_RETRY_COUNT, INITIAL_DEVICE_RETRY_DELAY_MS);
    this._scheduleBackgroundRefreshes();

    // Initialize adbkit client
    try {
      // Prefer adbkit from package.json; keep compatibility with devicefarmer fork if present.
      let adbkit;
      try {
        adbkit = require('adbkit');
      } catch (errPrimary) {
        const missingPrimary = errPrimary && errPrimary.code === 'MODULE_NOT_FOUND';
        if (!missingPrimary) throw errPrimary;
        try {
          const fallback = require('@devicefarmer/adbkit');
          adbkit = fallback.default || fallback;
        } catch (errFallback) {
          throw new Error(
            `Unable to load ADB library. Tried "adbkit" and "@devicefarmer/adbkit". ${errPrimary.message}`
          );
        }
      }
      this.client = adbkit.createClient({
        bin: this._adbPath,
        host: '127.0.0.1',
        port: ADB_SERVER_PORT
      });

      // Start adbkit tracking in the background so a slow tracker does not
      // block packaged-app startup or initial device visibility.
      this._startTracking().catch((trackingErr) => {
        console.error('[ADB] Background tracking failed:', trackingErr.message);
      });
      console.log('[ADB] Device manager initialized');
    } catch (err) {
      console.error('[ADB] Failed to initialize adbkit:', err.message);
      this.emit('server:error', { message: `ADB kit error: ${err.message}` });
    }
  }

  /**
   * Check if ADB server is running by connecting to port 5037
   */
  async _checkServerRunning() {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      const timeout = setTimeout(() => {
        socket.destroy();
        resolve(false);
      }, 1000);

      socket.connect(ADB_SERVER_PORT, '127.0.0.1', () => {
        clearTimeout(timeout);
        socket.end();
        resolve(true);
      });

      socket.on('error', () => {
        clearTimeout(timeout);
        resolve(false);
      });
    });
  }

  async _checkServerRunningWithRetry(attempts = SERVER_CHECK_RETRY_COUNT, delayMs = SERVER_CHECK_RETRY_DELAY_MS) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const running = await this._checkServerRunning();
      if (running) {
        return true;
      }

      if (attempt < attempts) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    return false;
  }

  /**
   * Start ADB server using binary adb
   */
  async _startAdbServer() {
    return new Promise((resolve) => {
      console.log(`[ADB] Starting server with: ${this._adbPath} start-server`);

      const proc = spawn(this._adbPath, ['start-server'], {
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(result);
      };

      proc.stdout.on('data', (data) => { stdout += data.toString(); });
      proc.stderr.on('data', (data) => { stderr += data.toString(); });

      proc.on('close', async (code) => {
        if (code === 0) {
          console.log('[ADB] Server started successfully');
          finish({ ok: true });
        } else {
          // Some adb variants return non-zero while server is actually up.
          const running = await this._checkServerRunningWithRetry();
          if (running) {
            console.warn(`[ADB] start-server exited with code ${code}, but server is reachable`);
            finish({ ok: true });
            return;
          }

          const details = (stderr || stdout || '').trim();
          const message = details
            ? `Failed to start ADB server (${details})`
            : `Failed to start ADB server (exit code ${code})`;
          console.error(`[ADB] ${message}`);
          finish({
            ok: false,
            message,
            help: 'Run "adb start-server" to verify ADB works, or install Android Platform Tools.'
          });
        }
      });

      proc.on('error', (err) => {
        console.error(`[ADB] Failed to spawn adb: ${err.message}`);
        const isMissingAdb = err.code === 'ENOENT';
        finish({
          ok: false,
          message: isMissingAdb
            ? 'ADB binary not found. Please install Android Platform Tools.'
            : `Failed to launch ADB: ${err.message}`,
          help: isMissingAdb
            ? 'Use "Auto Download" in the app or install Android Platform Tools manually.'
            : 'Please verify adb executable is accessible and retry.'
        });
      });

      // Timeout after 10 seconds
      const timeout = setTimeout(async () => {
        if (!proc.killed) {
          proc.kill();
          console.log('[ADB] Server start timed out');
        }

        const running = await this._checkServerRunningWithRetry();
        if (running) {
          console.warn('[ADB] start-server timed out, but server is reachable');
          finish({ ok: true });
          return;
        }

        finish({
          ok: false,
          message: 'Failed to start ADB server (timeout)',
          help: 'Please check whether adb can start from terminal via "adb start-server".'
        });
      }, 10000);
    });
  }

  /**
   * Start periodic health check
   */
  _startHealthCheck() {
    if (this._healthCheckInterval) {
      clearInterval(this._healthCheckInterval);
    }

    this._healthCheckInterval = setInterval(async () => {
      // A slow tick (server check ~4s + `adb devices` up to 5s) must not overlap the next one.
      if (this._ticking) return;
      this._ticking = true;
      try {
        const isRunning = await this._checkServerRunningWithRetry();

        if (!isRunning) {
          if (this._serverRunning) {
            console.log('[ADB] Server died, attempting restart...');
            this._serverRunning = false;
            this.emit('server:dead');
          }
          // Retry on every tick while dead (bounded by MAX_RESTART_ATTEMPTS), not
          // only on the death edge: a failed start has to be followed by another try.
          await this._handleServerRestart();
        } else if (!this._serverRunning) {
          console.log('[ADB] Server recovered');
          this._serverRunning = true;
          this._restartAttempts = 0;
          this._gaveUp = false;
          this.emit('server:started');
        }

        // No tracker (adbkit failed to load, or it ended): poll so the device
        // list still follows plug/unplug instead of freezing at startup.
        if (this._serverRunning && !this.tracker) {
          await this._updateDevices();
        }
      } finally {
        this._ticking = false;
      }
    }, HEALTH_CHECK_INTERVAL);

    console.log('[ADB] Health check started');
  }

  /**
   * Stop health check
   */
  _stopHealthCheck() {
    if (this._healthCheckInterval) {
      clearInterval(this._healthCheckInterval);
      this._healthCheckInterval = null;
    }
  }

  /**
   * Handle ADB server restart
   */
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
      // Restart server. _startAdbServer resolves {ok, message, help}, so a
      // failed start must not count as recovered or the attempt cap never hits.
      const started = await this._startAdbServer();
      if (!started.ok) {
        console.error('[ADB] Server restart attempt failed:', started.message);
      } else {
        this._serverRunning = true;
        this._restartAttempts = 0;
        this._gaveUp = false;

        // Reinitialize tracking (_startTracking retires the stale tracker first)
        if (this.client) {
          await this._startTracking();
          this.emit('server:restarted');
        }
      }
    } catch (err) {
      console.error('[ADB] Restart failed:', err.message);
    }

    this._reconnecting = false;
  }

  /**
   * Start device tracking via adbkit
   */
  // Serialized: two overlapping starts (retry() twice, init vs. health restart)
  // must not both pass the null check while trackDevices() is pending and leak a tracker.
  _startTracking() {
    if (!this._trackingPending) {
      this._trackingPending = this._startTrackingOnce().finally(() => {
        this._trackingPending = null;
      });
    }
    return this._trackingPending;
  }

  async _startTrackingOnce() {
    if (!this.client) return;

    // Retire a previous tracker (retry(), server restart) so two never run at once.
    if (this.tracker) {
      try {
        await this.tracker.end();
      } catch (e) {
        // Ignore
      }
      this.tracker = null;
    }

    const tracker = await this.client.trackDevices();
    this.tracker = tracker;

    tracker.on('add', (device) => {
      console.log(`[ADB] Device connected: ${device.id} (${device.type})`);
      this._updateDevices();
      this.emit('device:connected', device);
    });

    tracker.on('remove', (device) => {
      console.log(`[ADB] Device disconnected: ${device.id}`);
      this._updateDevices();
      this.emit('device:disconnected', device);
    });

    tracker.on('change', (device) => {
      console.log(`[ADB] Device changed: ${device.id} (${device.type})`);
      this._updateDevices();
      this.emit('device:changed', device);
    });

    tracker.on('end', () => {
      console.log('[ADB] Device tracking ended');
      // A retired tracker's 'end' must not clear its replacement.
      if (this.tracker === tracker) this.tracker = null;
    });

    tracker.on('error', (err) => {
      console.error('[ADB] Tracker error:', err.message);
    });

    console.log('[ADB] Device tracking started');
  }

  async _updateDevicesWithRetry(maxAttempts, delayMs) {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this._updateDevices();

      if (this.devices.length > 0 || attempt === maxAttempts) {
        return this.devices;
      }

      console.log(`[ADB] No devices yet, retrying device list (${attempt}/${maxAttempts})...`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    return this.devices;
  }

  /**
   * Update device list
   */
  async _updateDevices() {
    let devices = await this._listDevicesViaAdbBinary();
    // null = adb could not be asked, [] = adb says nothing is attached. Without a
    // client there is no second opinion, so keep the last known list rather than
    // announcing a phantom unplug (which resets state and churns reconnects).
    if (devices === null || (devices.length === 0 && this.client)) {
      if (!this.client) return this.devices;
      try {
        devices = await this.client.listDevices();
      } catch (err) {
        console.error('[ADB] Failed to list devices via adbkit:', err.message);
        return this.devices;
      }
    }

    // Announce only on change: the health-check poll calls this every few seconds.
    const sig = devices.map(d => `${d.id}:${d.type}`).join(',');
    if (sig !== this._devicesSig) {
      this._devicesSig = sig;
      this.devices = devices;
      this.emit('devices:updated', this.devices);
    }
    return this.devices;
  }

  // Resolves the parsed list, or null when adb could not be asked (spawn error,
  // non-zero exit, timeout). Null must not be mistaken for "no devices attached".
  async _listDevicesViaAdbBinary() {
    if (!this._adbPath) return null;

    return new Promise((resolve) => {
      const proc = spawn(this._adbPath, ['devices'], {
        stdio: ['ignore', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (devices) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(devices);
      };

      proc.stdout.on('data', (data) => { stdout += data.toString(); });
      proc.stderr.on('data', (data) => { stderr += data.toString(); });

      proc.on('error', (err) => {
        console.error('[ADB] Failed to run "adb devices":', err.message);
        finish(null);
      });

      proc.on('close', (code) => {
        if (code !== 0 && stderr.trim()) {
          console.error(`[ADB] "adb devices" exited with code ${code}: ${stderr.trim()}`);
          finish(null);
          return;
        }

        finish(this._parseAdbDevicesOutput(stdout));
      });

      const timeout = setTimeout(() => {
        if (!proc.killed) {
          proc.kill();
        }
        console.warn('[ADB] "adb devices" timed out');
        finish(null);
      }, 5000);
    });
  }

  _parseAdbDevicesOutput(output) {
    return output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('List of devices attached'))
      .map((line) => {
        const parts = line.split(/\s+/);
        if (parts.length < 2) return null;
        return {
          id: parts[0],
          type: parts[1]
        };
      })
      .filter(Boolean);
  }

  _scheduleBackgroundRefreshes() {
    if (this.devices.length > 0 || this._backgroundRefreshTimeout) {
      return;
    }

    this._backgroundRefreshRemaining = BACKGROUND_DEVICE_REFRESH_COUNT;
    const tick = async () => {
      this._backgroundRefreshTimeout = null;

      if (this.devices.length > 0 || this._backgroundRefreshRemaining <= 0) {
        return;
      }

      this._backgroundRefreshRemaining -= 1;
      await this._updateDevices();

      if (this.devices.length === 0 && this._backgroundRefreshRemaining > 0) {
        this._backgroundRefreshTimeout = setTimeout(tick, BACKGROUND_DEVICE_REFRESH_DELAY_MS);
      }
    };

    this._backgroundRefreshTimeout = setTimeout(tick, BACKGROUND_DEVICE_REFRESH_DELAY_MS);
  }

  /**
   * Check if ADB server is running
   */
  isServerRunning() {
    return this._serverRunning;
  }

  /**
   * Get all connected devices
   */
  getDevices() {
    return this.devices;
  }

  getAdbPath() {
    return this._adbPath;
  }

  /**
   * Get first connected device
   */
  getFirstDevice() {
    return this.devices.find(d => d.type === 'device') || this.devices[0] || null;
  }

  /**
   * Get device by ID
   */
  getDeviceById(id) {
    return this.devices.find(d => d.id === id) || null;
  }

  /**
   * Close device manager
   */
  async close() {
    this._stopHealthCheck();

    if (this._backgroundRefreshTimeout) {
      clearTimeout(this._backgroundRefreshTimeout);
      this._backgroundRefreshTimeout = null;
      this._backgroundRefreshRemaining = 0;
    }

    if (this.tracker) {
      try {
        await this.tracker.end();
      } catch (e) {
        // Ignore
      }
      this.tracker = null;
    }

    this.client = null;
    this.devices = [];
    this._devicesSig = '';
    this._serverRunning = false;

    console.log('[ADB] Device manager closed');
  }
}

// Singleton instance
let instance = null;

function getDeviceManager() {
  if (!instance) {
    instance = new DeviceManager();
  }
  return instance;
}

module.exports = {
  getDeviceManager
};
