const { spawn } = require('child_process');
const { isNetworkAdbSerial, createLockError, getLockedAdbEnv } = require('../network-lock');

class PortForwarder {
  constructor(adbPath) {
    this.adbPath = adbPath;
    this.activeForwards = new Map(); // deviceId -> [{localPort, remotePort}]
  }

  hasActiveForward(deviceId, localPort) {
    if (!deviceId || !Number.isInteger(localPort)) return false;
    const forwards = this.activeForwards.get(deviceId);
    return Boolean(forwards && forwards.some((f) => f.localPort === localPort));
  }

  _upsertTrackedForward(deviceId, localPort, remotePort) {
    if (!this.activeForwards.has(deviceId)) {
      this.activeForwards.set(deviceId, []);
    }

    const forwards = this.activeForwards.get(deviceId);
    const existingForward = forwards.find(f => f.localPort === localPort);

    if (existingForward) {
      existingForward.remotePort = remotePort;
      return;
    }

    forwards.push({ localPort, remotePort });
  }

  _removeTrackedForward(deviceId, localPort) {
    const forwards = this.activeForwards.get(deviceId);
    if (!forwards) return;

    const nextForwards = forwards.filter(f => f.localPort !== localPort);
    if (nextForwards.length === 0) {
      this.activeForwards.delete(deviceId);
      return;
    }

    this.activeForwards.set(deviceId, nextForwards);
  }

  _runAdb(args, { allowFailure = false } = {}) {
    if (!this.adbPath) {
      return Promise.reject(new Error('ADB binary path is not set'));
    }

    return new Promise((resolve, reject) => {
      const proc = spawn(this.adbPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getLockedAdbEnv()
      });

      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        if (err) {
          reject(err);
          return;
        }
        resolve(value);
      };

      proc.stdout.on('data', (data) => { stdout += data.toString(); });
      proc.stderr.on('data', (data) => { stderr += data.toString(); });
      proc.on('error', (err) => finish(err));
      proc.on('close', (code) => {
        if (code === 0 || allowFailure) {
          finish(null, { code, stdout, stderr });
          return;
        }

        const details = (stderr || stdout || '').trim() || `adb exited with code ${code}`;
        finish(new Error(details));
      });

      const timeout = setTimeout(() => {
        if (!proc.killed) {
          proc.kill();
        }
        finish(new Error(`ADB command timed out: ${args.join(' ')}`));
      }, 10000);
    });
  }

  /**
   * Create a port forward
   * @param {string} deviceId - Device serial number
   * @param {number} localPort - Local port to forward from
   * @param {number} remotePort - Remote port on device to forward to
   */
  async forward(deviceId, localPort, remotePort) {
    if (!this.adbPath) {
      throw new Error('ADB binary path not initialized');
    }
    if (isNetworkAdbSerial(deviceId)) {
      throw createLockError(`Wireless/network ADB device "${deviceId}" is prohibited; connect via USB.`);
    }

    const localEndpoint = `tcp:${localPort}`;
    const remoteEndpoint = `tcp:${remotePort}`;

    try {
      // The local port is one namespace across all devices. An identical forward
      // (e.g. left behind by a crashed run) is reused so live sockets through it
      // survive; anything else on the port is replaced, which `adb forward` does by
      // itself (only --no-rebind makes it fail). Either way the forward is ours
      // now, so a later disconnect removes it instead of stranding it on the server.
      const [existing] = (await this.listForwards()).filter(forward => forward.local === localEndpoint);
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

  /**
   * Remove a port forward
   * @param {string} deviceId - Device serial number
   * @param {number} localPort - Local port that was forwarded
   */
  async removeForward(deviceId, localPort) {
    if (!this.adbPath) {
      throw new Error('ADB binary path not initialized');
    }

    await this._removeForwardOnDevice(deviceId, localPort);
    console.log(`[ADB] Port forward removed: ${deviceId} tcp:${localPort}`);
    return true;
  }

  /**
   * Remove whatever binds a local port on a device. A missing forward is fine: the
   * transport may be gone, which takes the forward with it.
   */
  async _removeForwardOnDevice(deviceId, localPort) {
    try {
      console.log(`[ADB] Removing forward: tcp:${localPort}`);
      await this._runAdb(['-s', deviceId, 'forward', '--remove', `tcp:${localPort}`], {
        allowFailure: true
      });
    } catch (err) {
      console.log(`[ADB] Forward tcp:${localPort} not found or already removed`);
    }

    this._removeTrackedForward(deviceId, localPort);
  }

  /**
   * List all active forwards, every device (the local port is one namespace)
   */
  async listForwards() {
    if (!this.adbPath) {
      throw new Error('ADB binary path not initialized');
    }

    try {
      const { stdout } = await this._runAdb(['forward', '--list']);
      return stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const parts = line.split(/\s+/);
          if (parts.length < 3) return null;
          return {
            serial: parts[0],
            local: parts[1],
            remote: parts[2]
          };
        })
        .filter(Boolean);
    } catch (err) {
      console.error(`[ADB] Failed to list forwards: ${err.message}`);
      throw err;
    }
  }
}

module.exports = PortForwarder;
