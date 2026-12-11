const { getDeviceManager } = require('./device');
const PortForwarder = require('./forward');
const { AdbSocketClient } = require('./socket-client');
const { validateAdbArgs } = require('../network-lock');

// adbkit is lazy-loaded inside DeviceManager.init() so libusb init does not delay window startup.
class AdbManager {
  constructor() {
    this.client = null;
    this.deviceManager = getDeviceManager();
    this.portForwarder = null;
    this.initialized = false;
    this.serverError = null;
    this.preferredDeviceId = '';
    this.deviceManager.on('server:error', (err) => {
      this.serverError = err;
      console.warn('[ADB] Server error:', err.message);
    });
  }

  async init() {
    if (this.initialized) return;
    try {
      await this.deviceManager.init();
      if (!this.deviceManager.isServerRunning()) {
        console.warn('[ADB] ADB server not available, running in offline mode');
        return;
      }
      this.client = this.deviceManager.client;
      this.portForwarder = new PortForwarder(this.deviceManager.getAdbPath());
      this.initialized = true;
      if (this.client) this.serverError = null;
      console.log('[ADB] Manager initialized successfully');
    } catch (err) {
      console.error('[ADB] Failed to initialize:', err.message);
    }
  }

  async retry() {
    console.log('[ADB] Retrying initialization...');
    this.initialized = false;
    this.serverError = null;
    await this.init();
    return this.initialized;
  }

  isReady() { return this.initialized && this.deviceManager.isServerRunning(); }
  getServerError() { return this.serverError; }
  getDevices() { return this.deviceManager.getDevices(); }
  getFirstDevice() { return this.deviceManager.getFirstDevice(); }
  getDevice() { return (this.preferredDeviceId && this.deviceManager.getDeviceById(this.preferredDeviceId)) || this.getFirstDevice(); }
  getAdbPath() { return this.deviceManager.getAdbPath() || 'adb'; }

  runAdb(args) {
    if (!this.initialized || !this.portForwarder) throw new Error('ADB not ready. Please start ADB server first.');
    validateAdbArgs(args);
    return this.portForwarder._runAdb(args, { allowFailure: true });
  }

  hasActiveForward(deviceId, localPort) {
    return Boolean(this.portForwarder && this.portForwarder.hasActiveForward(deviceId, localPort));
  }

  _requireDevice(deviceId) {
    const dev = deviceId ? this.deviceManager.getDeviceById(deviceId) : this.deviceManager.getFirstDevice();
    if (!dev) throw new Error('No device connected');
    return dev;
  }

  _socketClient(method) {
    const c = this.deviceManager && this.deviceManager.client;
    return (c && typeof c[method] === 'function') ? c : new AdbSocketClient();
  }

  async forward(localPort, remotePort, deviceId = null) {
    if (!this.initialized || !this.portForwarder) throw new Error('ADB not ready. Please start ADB server first.');
    return this.portForwarder.forward(this._requireDevice(deviceId).id, localPort, remotePort);
  }

  async removeForward(localPort, deviceId = null) {
    if (!this.initialized || !this.portForwarder) return false;
    const serial = deviceId || (this.getDevice() && this.getDevice().id);
    return serial ? this.portForwarder.removeForward(serial, localPort) : false;
  }

  async reverseForward(remotePort, localPort, deviceId = null) {
    if (!this.initialized) throw new Error('ADB not ready. Please start ADB server first.');
    return this._socketClient('reverseForward').reverseForward(this._requireDevice(deviceId).id, `tcp:${remotePort}`, `tcp:${localPort}`);
  }

  async removeReverseForward(remotePort, deviceId = null) {
    if (!this.initialized) return false;
    const serial = deviceId || (this.getDevice() && this.getDevice().id);
    return serial ? this._socketClient('killReverse').killReverse(serial, `tcp:${remotePort}`) : false;
  }

  onDevicesUpdated(callback) { this.deviceManager.on('devices:updated', callback); }
  onServerError(callback) { this.deviceManager.on('server:error', callback); }
}

let instance = null;
function getAdbManager() {
  if (!instance) instance = new AdbManager();
  return instance;
}

module.exports = { getAdbManager };
