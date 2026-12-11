const { EventEmitter } = require('events');
const { StringDecoder } = require('string_decoder');
const { AdbSocketClient } = require('./adb/socket-client');
const { getLockedAdbEnv } = require('./network-lock');

const FLUSH_MS = 16;
const SSH_KEEPALIVE_MS = 30000;
const TAIL_CHARS = 16384;

function sshErrorMessage(err) {
  const m = err.message || '';
  if (m.includes('ECONNREFUSED')) return 'Connection refused. Make sure sshd is running in Termux (run: sshd)';
  if (m.includes('ETIMEDOUT') || m.includes('Timed out')) return 'Connection timed out. Check that sshd is running in Termux (port 8022)';
  if (m.includes('Authentication')) return 'Authentication failed. Check username and password';
  if (m.includes('Host key')) return 'Host key verification failed';
  return m;
}

class TerminalManager extends EventEmitter {
  constructor(adbManager, spawnFn = null) {
    super();
    this.adbManager = adbManager;
    this._spawn = spawnFn;
    this.sessions = new Map();
    this._nextId = 1;
    this._sshForward = { localPort: null, remotePort: null, serial: null, users: 0 };
  }

  get count() { return this.sessions.size; }

  list() {
    return [...this.sessions.values()].map((s) => ({ id: s.id, mode: s.mode, device: s.device, tail: s.tail || '' }));
  }

  readTail(id, chars = 4000) {
    const s = this.sessions.get(String(id));
    return s ? (s.tail || '').slice(-chars) : null;
  }

  async create(options = {}) {
    const mode = options.mode === 'ssh' ? 'ssh' : 'adb';
    const device = this.adbManager.getDevice();
    if (!device) throw new Error('No device connected. Please connect your phone and try again.');
    const session = {
      id: `t${this._nextId++}`, mode, device, ended: false,
      decoder: new StringDecoder('utf8'), buffer: '', flushTimer: null,
      adbProcess: null, sshConnection: null, sshStream: null, usesForward: false
    };
    this.sessions.set(session.id, session);
    try {
      if (mode === 'ssh') await this._openSsh(session, options);
      else await this._openAdb(session);
    } catch (err) {
      this._releaseForward(session);
      this.sessions.delete(session.id);
      throw err;
    }
    return session.id;
  }

  _openAdb(session) {
    const adbPath = this.adbManager.getAdbPath();
    return new Promise((resolve, reject) => {
      let settled = false;
      const attachProc = (proc) => {
        session.adbProcess = proc;
        proc.stdout.on('data', (c) => this._push(session, c));
        proc.stderr.on('data', (c) => this._push(session, c));
        proc.on('spawn', () => { if (!settled) { settled = true; resolve(); } });
        proc.on('error', (err) => {
          if (!settled) { settled = true; reject(new Error(`Failed to start adb shell: ${err.message}`)); }
          this._end(session, `ADB shell error: ${err.message}`);
        });
        proc.on('close', (code, signal) => {
          const reason = signal ? `ADB shell closed by signal ${signal}` : `ADB shell exited${typeof code === 'number' ? ` (${code})` : ''}`;
          if (!settled) { settled = true; reject(new Error(reason)); }
          this._end(session, reason);
        });
      };
      if (typeof this._spawn === 'function') {
        return attachProc(this._spawn(adbPath, ['-s', session.device.id, 'shell'], {
          stdio: ['pipe', 'pipe', 'pipe'], env: getLockedAdbEnv(), windowsHide: true
        }));
      }
      new AdbSocketClient().openInteractiveShell(session.device.id).then(attachProc, (err) => {
        if (!settled) { settled = true; reject(new Error(`Failed to start adb shell: ${err.message}`)); }
      });
    });
  }

  async _openSsh(session, { username, password, localPort = 8022, remotePort = 8022 }) {
    await this._acquireForward(session, localPort, remotePort);
    const { Client } = require('ssh2');
    return new Promise((resolve, reject) => {
      const conn = new Client();
      session.sshConnection = conn;
      let settled = false;
      const fail = (err) => { if (!settled) { settled = true; reject(err); } };
      conn.on('ready', () => {
        conn.shell({ term: 'xterm-256color', cols: 80, rows: 24 }, (err, stream) => {
          if (err) {
            fail(new Error(`Failed to create shell: ${err.message}`));
            return this._end(session, `SSH shell failed: ${err.message}`);
          }
          session.sshStream = stream;
          stream.on('data', (c) => this._push(session, c));
          stream.stderr.on('data', (c) => this._push(session, c));
          stream.on('close', () => { this._end(session, 'SSH stream closed'); conn.end(); });
          if (!settled) { settled = true; resolve(); }
        });
      });
      conn.on('keyboard-interactive', (_n, _i, _l, prompts, finish) => finish(prompts.map(() => password)));
      conn.on('error', (err) => fail(new Error(sshErrorMessage(err))));
      conn.on('close', () => { this._end(session, 'SSH connection closed'); fail(new Error('Connection closed')); });
      conn.connect({ host: '127.0.0.1', port: localPort, username, password, tryKeyboard: true, readyTimeout: 15000, keepaliveInterval: SSH_KEEPALIVE_MS, keepaliveCountMax: 3 });
    });
  }

  write(id, data) {
    const s = this.sessions.get(id);
    if (!s || s.ended) return false;
    if (s.mode === 'adb') {
      const stdin = s.adbProcess && s.adbProcess.stdin;
      if (!stdin || !stdin.writable) return false;
      stdin.write(!s.adbProcess.isPty && typeof data === 'string' ? data.replace(/\r(?!\n)/g, '\n') : data);
      return true;
    }
    if (!s.sshStream) return false;
    s.sshStream.write(data);
    return true;
  }

  resize(id, cols, rows) {
    const s = this.sessions.get(id);
    if (!s || s.ended || !s.sshStream || !s.sshStream.setWindow) return false;
    s.sshStream.setWindow(rows, cols, 480, 640);
    return true;
  }

  async close(id) {
    const s = this.sessions.get(id);
    if (!s) return false;
    this._end(s, 'Closed');
    const safe = (fn) => { try { fn(); } catch {} };
    if (s.adbProcess) { safe(() => s.adbProcess.stdin.end()); safe(() => s.adbProcess.kill()); }
    if (s.sshStream) safe(() => s.sshStream.close());
    if (s.sshConnection) safe(() => s.sshConnection.end());
    return true;
  }

  async closeAll() { await Promise.all([...this.sessions.keys()].map((id) => this.close(id))); }

  async _acquireForward(session, localPort, remotePort) {
    const f = this._sshForward;
    if (f.users === 0 || f.localPort !== localPort || f.serial !== session.device.id) {
      await this.adbManager.forward(localPort, remotePort, session.device.id);
      Object.assign(f, { localPort, remotePort, serial: session.device.id, users: 0 });
    }
    f.users += 1;
    session.usesForward = true;
  }

  _releaseForward(session) {
    const f = this._sshForward;
    if (!session.usesForward) return;
    session.usesForward = false;
    f.users = Math.max(0, f.users - 1);
    if (f.users === 0 && f.localPort !== null) {
      const { localPort, serial } = f;
      f.localPort = null;
      f.serial = null;
      this.adbManager.removeForward(localPort, serial).catch(() => {});
    }
  }

  _push(session, chunk) {
    session.buffer += session.decoder.write(chunk);
    if (session.flushTimer === null) session.flushTimer = setTimeout(() => this._flush(session), FLUSH_MS);
  }

  _flush(session) {
    if (session.flushTimer !== null) { clearTimeout(session.flushTimer); session.flushTimer = null; }
    if (!session.buffer) return;
    const data = session.buffer;
    session.buffer = '';
    session.tail = ((session.tail || '') + data).slice(-TAIL_CHARS);
    this.emit('data', session.id, data);
  }

  _end(session, reason) {
    if (session.ended) return;
    session.ended = true;
    this._flush(session);
    this.sessions.delete(session.id);
    this._releaseForward(session);
    this.emit('close', { id: session.id, reason, mode: session.mode });
  }
}

module.exports = TerminalManager;
