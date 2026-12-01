// Clipboard sync between the PC and the phone, through the adb binary. It used to
// go through adbkit, whose native usb addon does not load in every packaged build,
// and without it both directions were silently dead; the adb binary is what
// everything else already relies on. `cmd clipboard` exists since Android 10 but
// its support varies by build (Android 16 is reported broken); a phone without it
// says so in status.error instead of quietly doing nothing. One that answers with
// nothing (some Android 10 builds) cannot be told from an empty clipboard.
const { EventEmitter } = require('events');
const { AdbSocketClient } = require('./adb/socket-client');
const { getLockedAdbEnv } = require('./network-lock');

const POLL_MS = 2000;
const CMD_TIMEOUT_MS = 5000;
const UNSUPPORTED = 'the phone does not support "cmd clipboard" (Android 10+; support varies by build)';

class ClipboardManager extends EventEmitter {
  constructor(adbManager, clipboard, spawnFn = null) {
    super();
    this.adbManager = adbManager;
    this.clipboard = clipboard; // electron's clipboard, injected for tests
    this._spawn = spawnFn;
    this.enabled = false;
    this.pollInterval = null;
    this.lastPcClipboard = '';
    this.lastPhoneClipboard = '';
    this._polling = false;
    this.status = { error: null, lastPushAt: null, lastPullAt: null, pushes: 0, pulls: 0 };
  }

  /**
   * Enable or disable clipboard sync polling
   */
  setEnabled(enabled) {
    this.enabled = enabled;
    if (enabled) {
      this._startPolling();
    } else {
      this._stopPolling();
    }
    console.log(`[Clipboard] Sync ${enabled ? 'enabled' : 'disabled'}`);
    this._emitStatus();
  }

  getStatus() {
    return { enabled: this.enabled, ...this.status };
  }

  _emitStatus() {
    this.emit('status', this.getStatus());
  }

  _fail(message) {
    const text = String(message).slice(0, 300);
    if (this.status.error !== text) {
      this.status.error = text;
      console.warn('[Clipboard]', text);
      this._emitStatus();
    }
  }

  _ok() {
    if (this.status.error) {
      this.status.error = null;
      this._emitStatus();
    }
  }

  // Runs `adb -s <serial> shell <args>` and answers { code, stdout, stderr }.
  async _shell(args) {
    const device = this.adbManager.getDevice();
    const adbPath = this.adbManager.getAdbPath();
    if (!device) {
      return { code: -1, stdout: '', stderr: 'No device' };
    }
    if (typeof this._spawn !== 'function') {
      try {
        return await new AdbSocketClient().execShell(device.id, args.join(' '), CMD_TIMEOUT_MS);
      } catch (err) {
        return { code: -1, stdout: '', stderr: err.message };
      }
    }
    return new Promise((resolve) => {
      const proc = this._spawn(adbPath, ['-s', device.id, 'shell', ...args], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: getLockedAdbEnv(),
        windowsHide: true
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      proc.stdout.on('data', (data) => { stdout += data.toString(); });
      proc.stderr.on('data', (data) => { stderr += data.toString(); });
      proc.on('error', (err) => finish({ code: -1, stdout: '', stderr: err.message }));
      proc.on('close', (code) => finish({ code, stdout, stderr }));
      const timer = setTimeout(() => {
        proc.kill();
        finish({ code: -1, stdout, stderr: `adb shell timed out after ${CMD_TIMEOUT_MS}ms` });
      }, CMD_TIMEOUT_MS);
    });
  }

  /**
   * Read the phone's clipboard text (`cmd clipboard get-text`).
   * '' when there is none, or when it cannot be read (status.error says why).
   */
  async getPhoneClipboard() {
    const r = await this._shell(['cmd', 'clipboard', 'get-text']);
    if (r.code !== 0) {
      this._fail(/unknown command|not found|unrecognized/i.test(r.stdout + r.stderr) ? UNSUPPORTED : `phone: ${(r.stderr || r.stdout).trim()}`);
      return '';
    }
    const out = r.stdout.replace(/\r?\n$/, '');
    if (/^(Error|Exception|Unknown command)/.test(out)) {
      this._fail(`phone: ${out.slice(0, 200)}`);
      return '';
    }
    return out;
  }

  /**
   * Write text to the phone's clipboard (`cmd clipboard set-text`).
   */
  async setPhoneClipboard(text) {
    const escaped = text.replace(/'/g, "'\\''");
    const r = await this._shell(['cmd', 'clipboard', 'set-text', `'${escaped}'`]);
    if (r.code !== 0) {
      this._fail(/unknown command|not found|unrecognized/i.test(r.stdout + r.stderr) ? UNSUPPORTED : `phone: ${(r.stderr || r.stdout).trim()}`);
      return false;
    }
    return true;
  }

  _startPolling() {
    if (this.pollInterval) return;

    // Snapshot current state so we don't immediately sync on enable
    this.lastPcClipboard = this.clipboard.readText();
    this.lastPhoneClipboard = '';

    this.pollInterval = setInterval(() => this._poll(), POLL_MS);
    console.log('[Clipboard] Polling started');
    this._poll();
  }

  _stopPolling() {
    if (this.pollInterval) {
      clearInterval(this.pollInterval);
      this.pollInterval = null;
      console.log('[Clipboard] Polling stopped');
    }
  }

  async _poll() {
    // Prevent overlapping polls (adb commands can take >1 poll)
    if (this._polling) return;
    this._polling = true;

    try {
      // PC -> Phone: the PC clipboard changed
      const pcText = this.clipboard.readText();
      if (pcText && pcText !== this.lastPcClipboard) {
        this.lastPcClipboard = pcText;
        if (await this.setPhoneClipboard(pcText)) {
          this.lastPhoneClipboard = pcText; // Avoid echo-back
          this.status.lastPushAt = Date.now();
          this.status.pushes += 1;
          this._ok();
          this._emitStatus();
        }
        return;
      }

      // Phone -> PC: the phone clipboard changed
      const phoneText = await this.getPhoneClipboard();
      if (phoneText && phoneText !== this.lastPhoneClipboard && phoneText !== this.lastPcClipboard) {
        this.lastPhoneClipboard = phoneText;
        this.clipboard.writeText(phoneText);
        this.lastPcClipboard = phoneText; // Avoid echo-back
        this.status.lastPullAt = Date.now();
        this.status.pulls += 1;
        this._ok();
        this._emitStatus();
      }
    } catch (err) {
      this._fail(err.message);
    } finally {
      this._polling = false;
    }
  }

  destroy() {
    this._stopPolling();
  }
}

module.exports = ClipboardManager;
