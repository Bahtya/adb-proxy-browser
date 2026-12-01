// Terminal panel sessions: any number of `adb shell` and SSH (over an adb forward)
// sessions side by side, each with its own id. Nothing electron-specific here; index.js
// relays the 'data' and 'close' events to the renderer.
const { EventEmitter } = require('events');
const { StringDecoder } = require('string_decoder');
const { AdbSocketClient } = require('./adb/socket-client');
const { getLockedAdbEnv } = require('./network-lock');

// Stream chunks are batched into one IPC message per tick of this length.
const FLUSH_MS = 16;
// Idle sessions must not be dropped by a dozing phone or a forgetful NAT.
const SSH_KEEPALIVE_MS = 30000;
// How much of each session's output is kept for the MCP app_terminal_read
const TAIL_CHARS = 16384;

// The usual ssh2 failures, in user terms
function sshErrorMessage(err) {
  const message = err.message || '';
  if (message.includes('ECONNREFUSED')) return 'Connection refused. Make sure sshd is running in Termux (run: sshd)';
  if (message.includes('ETIMEDOUT') || message.includes('Timed out')) return 'Connection timed out. Check that sshd is running in Termux (port 8022)';
  if (message.includes('Authentication')) return 'Authentication failed. Check username and password';
  if (message.includes('Host key')) return 'Host key verification failed';
  return message;
}

class TerminalManager extends EventEmitter {
  constructor(adbManager, spawnFn = null) {
    super();
    this.adbManager = adbManager;
    this._spawn = spawnFn;
    this.sessions = new Map();
    this._nextId = 1;
    // Every SSH session shares one adb forward to the phone's sshd; it goes away
    // with the last one.
    this._sshForward = { localPort: null, remotePort: null, serial: null, users: 0 };
  }

  get count() {
    return this.sessions.size;
  }

  // Live sessions with their recent output, for the MCP app tool
  list() {
    return [...this.sessions.values()].map((s) => ({ id: s.id, mode: s.mode, device: s.device, tail: s.tail || '' }));
  }

  readTail(id, chars = 4000) {
    const session = this.sessions.get(String(id));
    return session ? (session.tail || '').slice(-chars) : null;
  }

  /**
   * Open a session. Resolves with its id once the shell is up; rejects with the
   * reason otherwise (nothing is left behind in that case).
   */
  async create(options = {}) {
    const mode = options.mode === 'ssh' ? 'ssh' : 'adb';
    const device = this.adbManager.getDevice();
    if (!device) {
      throw new Error('No device connected. Please connect your phone and try again.');
    }
    const session = {
      id: `t${this._nextId++}`,
      mode,
      device,
      ended: false,
      decoder: new StringDecoder('utf8'),
      buffer: '',
      flushTimer: null,
      adbProcess: null,
      sshConnection: null,
      sshStream: null,
      usesForward: false
    };
    this.sessions.set(session.id, session);
    try {
      if (mode === 'ssh') {
        await this._openSsh(session, options);
      } else {
        await this._openAdb(session);
      }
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
      let proc = null;
      let settled = false;

      const attachProc = (handle) => {
        proc = handle;
        session.adbProcess = proc;

        proc.stdout.on('data', (chunk) => this._push(session, chunk));
        proc.stderr.on('data', (chunk) => this._push(session, chunk));

        proc.on('spawn', () => {
          if (settled) return;
          settled = true;
          resolve();
        });

        proc.on('error', (err) => {
          const reason = `ADB shell error: ${err.message}`;
          if (!settled) {
            settled = true;
            reject(new Error(`Failed to start adb shell: ${err.message}`));
          }
          this._end(session, reason);
        });

        proc.on('close', (code, signal) => {
          const reason = signal
            ? `ADB shell closed by signal ${signal}`
            : `ADB shell exited${typeof code === 'number' ? ` (${code})` : ''}`;
          if (!settled) {
            settled = true;
            reject(new Error(reason));
          }
          this._end(session, reason);
        });
      };

      if (typeof this._spawn === 'function') {
        attachProc(this._spawn(adbPath, ['-s', session.device.id, 'shell'], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: getLockedAdbEnv(),
          windowsHide: true
        }));
        return;
      }

      new AdbSocketClient().openInteractiveShell(session.device.id).then(attachProc, (err) => {
        if (!settled) {
          settled = true;
          reject(new Error(`Failed to start adb shell: ${err.message}`));
        }
      });
    });
  }

  async _openSsh(session, options) {
    const { username, password, localPort = 8022, remotePort = 8022 } = options;
    await this._acquireForward(session, localPort, remotePort);
    const { Client } = require('ssh2');

    return new Promise((resolve, reject) => {
      const conn = new Client();
      session.sshConnection = conn;
      let settled = false;
      const fail = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      conn.on('ready', () => {
        conn.shell({ term: 'xterm-256color', cols: 80, rows: 24 }, (err, stream) => {
          if (err) {
            fail(new Error(`Failed to create shell: ${err.message}`));
            this._end(session, `SSH shell failed: ${err.message}`);
            return;
          }
          session.sshStream = stream;
          stream.on('data', (chunk) => this._push(session, chunk));
          stream.stderr.on('data', (chunk) => this._push(session, chunk));
          stream.on('close', () => {
            this._end(session, 'SSH stream closed');
            conn.end();
          });
          if (!settled) {
            settled = true;
            resolve();
          }
        });
      });

      conn.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
        finish(prompts.map(() => password));
      });

      conn.on('error', (err) => fail(new Error(sshErrorMessage(err))));

      // Before the shell is up this is the only signal that the handshake was
      // aborted (e.g. close() while connecting); afterwards _end() already ran.
      conn.on('close', () => {
        this._end(session, 'SSH connection closed');
        fail(new Error('Connection closed'));
      });

      conn.connect({
        host: '127.0.0.1',
        port: localPort,
        username,
        password,
        tryKeyboard: true,
        readyTimeout: 15000,
        keepaliveInterval: SSH_KEEPALIVE_MS,
        keepaliveCountMax: 3
      });
    });
  }

  /**
   * Write to a session's shell. Enter reaches us as '\r' from xterm, but piped
   * `adb shell` on Windows wants '\n'.
   */
  write(id, data) {
    const session = this.sessions.get(id);
    if (!session || session.ended) return false;

    if (session.mode === 'adb') {
      const stdin = session.adbProcess && session.adbProcess.stdin;
      if (!stdin || !stdin.writable) return false;
      stdin.write(typeof data === 'string' ? data.replace(/\r(?!\n)/g, '\n') : data);
      return true;
    }
    if (!session.sshStream) return false;
    session.sshStream.write(data);
    return true;
  }

  // Only the SSH shell has a pty to resize.
  resize(id, cols, rows) {
    const session = this.sessions.get(id);
    if (!session || session.ended || !session.sshStream || !session.sshStream.setWindow) return false;
    session.sshStream.setWindow(rows, cols, 480, 640);
    return true;
  }

  async close(id) {
    const session = this.sessions.get(id);
    if (!session) return false;
    // Tell the renderer first so the tab goes away even if the process is slow to die.
    this._end(session, 'Closed');

    if (session.adbProcess) {
      try {
        session.adbProcess.stdin.end();
      } catch (err) {
        // already gone
      }
      try {
        session.adbProcess.kill();
      } catch (err) {
        // already gone
      }
    }
    if (session.sshStream) {
      try {
        session.sshStream.close();
      } catch (err) {
        // already gone
      }
    }
    if (session.sshConnection) {
      try {
        session.sshConnection.end();
      } catch (err) {
        // already gone
      }
    }
    return true;
  }

  async closeAll() {
    await Promise.all([...this.sessions.keys()].map((id) => this.close(id)));
  }

  // Adb forward to the phone's sshd, shared by all SSH sessions.
  async _acquireForward(session, localPort, remotePort) {
    const forward = this._sshForward;
    if (forward.users === 0 || forward.localPort !== localPort || forward.serial !== session.device.id) {
      await this.adbManager.forward(localPort, remotePort, session.device.id);
      forward.localPort = localPort;
      forward.remotePort = remotePort;
      forward.serial = session.device.id;
      forward.users = 0;
    }
    forward.users += 1;
    session.usesForward = true;
  }

  _releaseForward(session) {
    const forward = this._sshForward;
    if (!session.usesForward) return;
    session.usesForward = false;
    forward.users = Math.max(0, forward.users - 1);
    if (forward.users === 0 && forward.localPort !== null) {
      const { localPort, serial } = forward;
      forward.localPort = null;
      forward.serial = null;
      this.adbManager.removeForward(localPort, serial).catch(() => {});
    }
  }

  // Batching: one message per FLUSH_MS however many chunks arrived, decoded across
  // chunk boundaries so a UTF-8 sequence split in two is not mangled.
  _push(session, chunk) {
    session.buffer += session.decoder.write(chunk);
    if (session.flushTimer === null) {
      session.flushTimer = setTimeout(() => this._flush(session), FLUSH_MS);
    }
  }

  _flush(session) {
    if (session.flushTimer !== null) {
      clearTimeout(session.flushTimer);
      session.flushTimer = null;
    }
    if (!session.buffer) return;
    const data = session.buffer;
    session.buffer = '';
    session.tail = ((session.tail || '') + data).slice(-TAIL_CHARS);
    this.emit('data', session.id, data);
  }

  // Idempotent: process 'error' and 'close' (or stream and connection) both lead here.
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
