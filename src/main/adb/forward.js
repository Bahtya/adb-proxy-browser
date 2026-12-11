const { spawn } = require('child_process');
const { AdbSocketClient } = require('./socket-client');
const { isNetworkAdbSerial, createLockError, getLockedAdbEnv } = require('../network-lock');

class PortForwarder {
  constructor(adbPath, socketClient = new AdbSocketClient({ host: '127.0.0.1', port: 5037 })) {
    this.adbPath = adbPath;
    this.socketClient = socketClient;
    this.activeForwards = new Map();
  }

  hasActiveForward(deviceId, localPort) {
    const forwards = deviceId && Number.isInteger(localPort) && this.activeForwards.get(deviceId);
    return Boolean(forwards && forwards.some((f) => f.localPort === localPort));
  }

  _upsertTrackedForward(deviceId, localPort, remotePort) {
    if (!this.activeForwards.has(deviceId)) this.activeForwards.set(deviceId, []);
    const forwards = this.activeForwards.get(deviceId);
    const existing = forwards.find((f) => f.localPort === localPort);
    if (existing) existing.remotePort = remotePort;
    else forwards.push({ localPort, remotePort });
  }

  _removeTrackedForward(deviceId, localPort) {
    const forwards = this.activeForwards.get(deviceId);
    if (!forwards) return;
    const next = forwards.filter((f) => f.localPort !== localPort);
    if (next.length === 0) this.activeForwards.delete(deviceId);
    else this.activeForwards.set(deviceId, next);
  }

  async _runAdbViaSocket(args) {
    if (!this.socketClient) return null;
    if (args.length === 1 && args[0] === 'version') return { code: 0, stdout: await this.socketClient.version(), stderr: '' };
    if (args.length === 1 && args[0] === 'devices') {
      const body = (await this.socketClient.listDevices()).map((d) => `${d.id}\t${d.type}`).join('\n');
      return { code: 0, stdout: body ? `List of devices attached\n${body}\n` : 'List of devices attached\n', stderr: '' };
    }
    if (args.length === 2 && args[0] === 'devices' && args[1] === '-l') return { code: 0, stdout: await this.socketClient.listDevices({ long: true }), stderr: '' };
    if (args.length === 2 && args[0] === 'forward' && args[1] === '--list') return { code: 0, stdout: await this.socketClient.listForwards(), stderr: '' };
    if (args[0] === '-s' && args[1]) {
      const serial = args[1];
      if (args[2] === 'forward' && args[3] === '--remove' && args[4] && args.length === 5) {
        await this.socketClient.killForward(serial, args[4]);
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[2] === 'forward' && args[3] && args[4] && !args[3].startsWith('-') && args.length === 5) {
        await this.socketClient.forward(serial, args[3], args[4]);
        return { code: 0, stdout: '', stderr: '' };
      }
      if (args[2] === 'shell') return this.socketClient.execShell(serial, args.slice(3).join(' '));
    }
    return null;
  }

  async _runAdb(args, { allowFailure = false } = {}) {
    try {
      const res = await this._runAdbViaSocket(args);
      if (res) {
        if (res.code !== 0 && !allowFailure) throw new Error((res.stderr || res.stdout || '').trim() || `adb exited with code ${res.code}`);
        return res;
      }
    } catch (err) {
      if (allowFailure) return { code: 1, stdout: '', stderr: err.message };
      throw err;
    }
    if (!this.adbPath) throw new Error('ADB binary path is not set');
    return new Promise((resolve, reject) => {
      const proc = spawn(this.adbPath, args, { stdio: ['ignore', 'pipe', 'pipe'], env: getLockedAdbEnv(), windowsHide: true });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (err, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (err) reject(err);
        else resolve(val);
      };
      proc.stdout.on('data', (d) => { stdout += d.toString(); });
      proc.stderr.on('data', (d) => { stderr += d.toString(); });
      proc.on('error', finish);
      proc.on('close', (code) => {
        if (code === 0 || allowFailure) finish(null, { code, stdout, stderr });
        else finish(new Error((stderr || stdout || '').trim() || `adb exited with code ${code}`));
      });
      const timeout = setTimeout(() => {
        if (!proc.killed) proc.kill();
        finish(new Error(`ADB command timed out: ${args.join(' ')}`));
      }, 10000);
    });
  }

  async forward(deviceId, localPort, remotePort) {
    if (!this.adbPath) throw new Error('ADB binary path not initialized');
    if (isNetworkAdbSerial(deviceId)) throw createLockError(`Wireless/network ADB device "${deviceId}" is prohibited; connect via USB.`);
    const localEndpoint = `tcp:${localPort}`;
    const remoteEndpoint = `tcp:${remotePort}`;
    try {
      const [existing] = (await this.listForwards()).filter((f) => f.local === localEndpoint);
      if (existing) {
        if (existing.serial === deviceId && existing.remote === remoteEndpoint) {
          this._upsertTrackedForward(deviceId, localPort, remotePort);
          console.log(`[ADB] Port forward already exists, reusing: ${deviceId} ${localEndpoint} -> ${remoteEndpoint}`);
          return true;
        }
        console.warn(`[ADB] Replacing forward ${existing.serial} ${existing.local} -> ${existing.remote} with ${deviceId} ${localEndpoint} -> ${remoteEndpoint}`);
      }
      await this._runAdb(['-s', deviceId, 'forward', localEndpoint, remoteEndpoint]);
      this._upsertTrackedForward(deviceId, localPort, remotePort);
      console.log(`[ADB] Port forward created: ${deviceId} tcp:${localPort} -> tcp:${remotePort}`);
      return true;
    } catch (err) {
      console.error(`[ADB] Failed to create port forward: ${err.message}`);
      throw err;
    }
  }

  async removeForward(deviceId, localPort) {
    if (!this.adbPath) throw new Error('ADB binary path not initialized');
    await this._removeForwardOnDevice(deviceId, localPort);
    console.log(`[ADB] Port forward removed: ${deviceId} tcp:${localPort}`);
    return true;
  }

  async _removeForwardOnDevice(deviceId, localPort) {
    try {
      console.log(`[ADB] Removing forward: tcp:${localPort}`);
      await this._runAdb(['-s', deviceId, 'forward', '--remove', `tcp:${localPort}`], { allowFailure: true });
    } catch {
      console.log(`[ADB] Forward tcp:${localPort} not found or already removed`);
    }
    this._removeTrackedForward(deviceId, localPort);
  }

  async listForwards() {
    if (!this.adbPath) throw new Error('ADB binary path not initialized');
    try {
      const { stdout } = await this._runAdb(['forward', '--list']);
      return stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
        const [serial, local, remote] = line.split(/\s+/);
        return serial && local && remote ? { serial, local, remote } : null;
      }).filter(Boolean);
    } catch (err) {
      console.error(`[ADB] Failed to list forwards: ${err.message}`);
      throw err;
    }
  }
}

module.exports = PortForwarder;
