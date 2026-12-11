const { getDeviceManager } = require('./device');
const PortForwarder = require('./forward');
const { AdbSocketClient } = require('./socket-client');
const { validateAdbArgs } = require('../network-lock');
// adbkit is NOT required at module load time. It is lazy-loaded inside init()
// because adbkit transitively pulls in the 'usb' native addon (libusb), which
// on Windows takes 15-20 seconds to initialize (USB device enumeration + AV scan
// of the .node binary). Deferring this require to first use means the Electron
// window can appear in ~600ms while ADB loads in the background.

class AdbManager {
  constructor() {
    this.client = null;
    this.deviceManager = getDeviceManager();
    this.portForwarder = null;
    this.initialized = false;
    this.serverError = null;
    // Serial configured in Settings; kept current by ConnectionManager.
    this.preferredDeviceId = '';

    this.deviceManager.on('server:error', (err) => {
      this.serverError = err;
      console.warn('[ADB] Server error:', err.message);
    });
  }

  /**
   * Initialize ADB manager
   */
  async init() {
    if (this.initialized) return;

    try {
      // This will check if ADB server is running before loading adbkit
      await this.deviceManager.init();

      if (!this.deviceManager.isServerRunning()) {
        console.warn('[ADB] ADB server not available, running in offline mode');
        return;
      }

      // client is null when adbkit failed to load; forwarding only needs the adb
      // binary, so stay usable and just lose live tracking / clipboard. Keep the
      // stored 'ADB kit error' so the UI can say so instead of looking fully healthy.
      this.client = this.deviceManager.client;

      this.portForwarder = new PortForwarder(this.deviceManager.getAdbPath());

      this.initialized = true;
      if (this.client) this.serverError = null;
      console.log('[ADB] Manager initialized successfully');
    } catch (err) {
      console.error('[ADB] Failed to initialize:', err.message);
      // Don't throw - allow app to continue in offline mode
    }
  }

  /**
   * Retry initialization after user starts ADB server
   */
  async retry() {
    console.log('[ADB] Retrying initialization...');
    this.initialized = false;
    this.serverError = null;
    await this.init();
    return this.initialized;
  }

  /**
   * Check if ADB is ready
   */
  isReady() {
    return this.initialized && this.deviceManager.isServerRunning();
  }

  /**
   * Get server error if any
   */
  getServerError() {
    return this.serverError;
  }

  /**
   * Get connected devices
   */
  getDevices() {
    return this.deviceManager.getDevices();
  }

  /**
   * Get first connected device
   */
  getFirstDevice() {
    return this.deviceManager.getFirstDevice();
  }

  /**
   * The configured device while it is attached, else the first one. For terminal and
   * clipboard sync, which have no reason to refuse a fallback (unlike the tunnel,
   * see ConnectionManager._pickDevice).
   */
  getDevice() {
    return (this.preferredDeviceId && this.deviceManager.getDeviceById(this.preferredDeviceId))
      || this.getFirstDevice();
  }

  getAdbPath() {
    return this.deviceManager.getAdbPath() || 'adb';
  }

  /**
   * Run adb with arbitrary arguments (for the MCP app tool); never throws on a
   * non-zero exit, the caller gets { code, stdout, stderr }.
   */
  runAdb(args) {
    if (!this.initialized || !this.portForwarder) {
      throw new Error('ADB not ready. Please start ADB server first.');
    }
    validateAdbArgs(args);
    return this.portForwarder._runAdb(args, { allowFailure: true });
  }

  hasActiveForward(deviceId, localPort) {
    return Boolean(this.portForwarder && this.portForwarder.hasActiveForward(deviceId, localPort));
  }

  /**
   * Create port forward
   */
  async forward(localPort, remotePort, deviceId = null) {
    if (!this.initialized || !this.portForwarder) {
      throw new Error('ADB not ready. Please start ADB server first.');
    }

    const device = deviceId
      ? this.deviceManager.getDeviceById(deviceId)
      : this.deviceManager.getFirstDevice();

    if (!device) {
      throw new Error('No device connected');
    }

    return this.portForwarder.forward(device.id, localPort, remotePort);
  }

  /**
   * Remove port forward
   */
  async removeForward(localPort, deviceId = null) {
    if (!this.initialized || !this.portForwarder) return false;

    // Use the serial we were given even if the device is gone: the forward may
    // still be listed, and tracking has to be cleared either way.
    const device = deviceId ? null : this.getDevice();
    const serial = deviceId || (device && device.id);
    if (!serial) return false;

    return this.portForwarder.removeForward(serial, localPort);
  }

  /**
   * Reverse-forward a TCP port from phone back to PC (127.0.0.1) over USB
   */
  async reverseForward(remotePort, localPort, deviceId = null) {
    if (!this.initialized) {
      throw new Error('ADB not ready. Please start ADB server first.');
    }
    const device = deviceId
      ? this.deviceManager.getDeviceById(deviceId)
      : this.deviceManager.getFirstDevice();
    if (!device) {
      throw new Error('No device connected');
    }
    const client = (this.deviceManager && this.deviceManager.client && typeof this.deviceManager.client.reverseForward === 'function')
      ? this.deviceManager.client
      : new AdbSocketClient();
    return client.reverseForward(device.id, `tcp:${remotePort}`, `tcp:${localPort}`);
  }

  async removeReverseForward(remotePort, deviceId = null) {
    if (!this.initialized) return false;
    const device = deviceId ? null : this.getDevice();
    const serial = deviceId || (device && device.id);
    if (!serial) return false;
    const client = (this.deviceManager && this.deviceManager.client && typeof this.deviceManager.client.killReverse === 'function')
      ? this.deviceManager.client
      : new AdbSocketClient();
    return client.killReverse(serial, `tcp:${remotePort}`);
  }

  /**
   * Subscribe to device events
   */
  onDevicesUpdated(callback) {
    this.deviceManager.on('devices:updated', callback);
  }

  onServerError(callback) {
    this.deviceManager.on('server:error', callback);
  }
}

// Singleton instance
let instance = null;

function getAdbManager() {
  if (!instance) {
    instance = new AdbManager();
  }
  return instance;
}

module.exports = {
  getAdbManager
};
