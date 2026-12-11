// Pure-JS AOSP ADB Smartsocket client over 127.0.0.1:5037.
// Replaces adbkit (+ native usb/libusb addon) and runtime adb.exe child-process
// spawns for device listing/tracking, forwarding, shell execution, and interactive
// terminals, eliminating user-mode USB DLL loads and runtime child-process churn.
const net = require('net');
const { EventEmitter } = require('events');
const { isStrictLoopback, createLockError, validateAdbArgs } = require('../network-lock');

const DEFAULT_ADB_HOST = '127.0.0.1';
const DEFAULT_ADB_PORT = 5037;

function encodeFrame(cmd) {
  const payload = Buffer.from(String(cmd), 'utf8');
  const lenHex = payload.length.toString(16).padStart(4, '0');
  return Buffer.concat([Buffer.from(lenHex, 'ascii'), payload]);
}

function parseDevicesOutput(body) {
  return String(body || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('List of devices attached'))
    .map((line) => {
      const parts = line.split(/\s+/);
      if (parts.length < 2) return null;
      return { id: parts[0], type: parts[1] };
    })
    .filter(Boolean);
}

class SocketReader {
  constructor(socket) {
    this.socket = socket;
    this.chunks = [];
    this.bufferedBytes = 0;
    this.ended = false;
    this.error = null;
    this.waiter = null;

    this._onData = (chunk) => {
      this.chunks.push(chunk);
      this.bufferedBytes += chunk.length;
      this._flushWaiter();
    };
    this._onEnd = () => {
      this.ended = true;
      this._flushWaiter();
    };
    this._onClose = () => {
      this.ended = true;
      this._flushWaiter();
    };
    this._onError = (err) => {
      this.error = err;
      this.ended = true;
      this._flushWaiter();
    };

    socket.on('data', this._onData);
    socket.on('end', this._onEnd);
    socket.on('close', this._onClose);
    socket.on('error', this._onError);
  }

  _consume(n) {
    const out = Buffer.allocUnsafe(n);
    let offset = 0;
    while (offset < n && this.chunks.length > 0) {
      const head = this.chunks[0];
      const need = n - offset;
      if (head.length <= need) {
        head.copy(out, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        head.copy(out, offset, 0, need);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.bufferedBytes -= n;
    return out;
  }

  _consumeAll() {
    if (this.bufferedBytes === 0) return Buffer.alloc(0);
    const out = Buffer.concat(this.chunks, this.bufferedBytes);
    this.chunks = [];
    this.bufferedBytes = 0;
    return out;
  }

  _flushWaiter() {
    if (!this.waiter) return;
    const w = this.waiter;
    if (w.mode === 'exact') {
      if (this.bufferedBytes >= w.n) {
        this.waiter = null;
        w.resolve(this._consume(w.n));
      } else if (this.error) {
        this.waiter = null;
        w.reject(this.error);
      } else if (this.ended) {
        this.waiter = null;
        w.reject(new Error('ADB socket closed unexpectedly'));
      }
      return;
    }
    if (w.mode === 'all') {
      if (this.error) {
        this.waiter = null;
        w.reject(this.error);
      } else if (this.ended) {
        this.waiter = null;
        w.resolve(this._consumeAll());
      }
    }
  }

  readExact(n) {
    if (n === 0) return Promise.resolve(Buffer.alloc(0));
    if (this.bufferedBytes >= n) {
      return Promise.resolve(this._consume(n));
    }
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.reject(new Error('ADB socket closed unexpectedly'));

    return new Promise((resolve, reject) => {
      this.waiter = { mode: 'exact', n, resolve, reject };
    });
  }

  readAll() {
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.resolve(this._consumeAll());
    return new Promise((resolve, reject) => {
      this.waiter = { mode: 'all', resolve, reject };
    });
  }

  async readLengthPrefixedString() {
    const lenBuf = await this.readExact(4);
    const len = parseInt(lenBuf.toString('ascii'), 16);
    if (!Number.isFinite(len) || len < 0) {
      throw new Error(`Invalid ADB frame length: "${lenBuf.toString('ascii')}"`);
    }
    if (len === 0) return '';
    const body = await this.readExact(len);
    return body.toString('utf8');
  }

  async readStatus() {
    const statusBuf = await this.readExact(4);
    const status = statusBuf.toString('ascii');
    if (status === 'OKAY') return;
    if (status === 'FAIL') {
      const msg = await this.readLengthPrefixedString();
      throw new Error(msg || 'ADB command failed');
    }
    throw new Error(`Unexpected ADB status: "${status}"`);
  }

  detachRemaining() {
    this.socket.off('data', this._onData);
    this.socket.off('end', this._onEnd);
    this.socket.off('close', this._onClose);
    this.socket.off('error', this._onError);
    return this._consumeAll();
  }
}

class AdbSocketClient {
  constructor({ host = DEFAULT_ADB_HOST, port = DEFAULT_ADB_PORT } = {}) {
    if (!isStrictLoopback(host)) {
      throw createLockError(`ADB socket host "${host}" is prohibited; only 127.0.0.1 is allowed`);
    }
    this.host = host;
    this.port = port;
  }

  _connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      let settled = false;
      let timer = null;

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          socket.destroy();
          reject(new Error(`ADB socket timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }

      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
      };

      socket.once('connect', () => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.setNoDelay(true);
        resolve(socket);
      });

      socket.once('error', (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        reject(err);
      });

      socket.connect(this.port, this.host);
    });
  }

  async _withSocket(timeoutMs, fn) {
    const socket = await this._connect(timeoutMs);
    const reader = new SocketReader(socket);
    let timer = null;
    try {
      const task = fn(socket, reader);
      if (timeoutMs > 0) {
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => {
            socket.destroy();
            reject(new Error(`ADB request timed out after ${timeoutMs}ms`));
          }, timeoutMs);
        });
        return await Promise.race([task, timeoutPromise]);
      }
      return await task;
    } finally {
      if (timer) clearTimeout(timer);
      if (!socket.destroyed) socket.destroy();
    }
  }

  _send(socket, cmd) {
    return new Promise((resolve, reject) => {
      socket.write(encodeFrame(cmd), (err) => (err ? reject(err) : resolve()));
    });
  }

  _checkTrailingFailure(rest) {
    if (!rest || rest.length < 4) return;
    const tag = rest.subarray(0, 4).toString('ascii');
    if (tag !== 'FAIL') return;
    if (rest.length >= 8) {
      const len = parseInt(rest.subarray(4, 8).toString('ascii'), 16);
      const msg = Number.isFinite(len) && len >= 0
        ? rest.subarray(8, 8 + len).toString('utf8')
        : rest.subarray(4).toString('utf8');
      throw new Error(msg || 'ADB command failed');
    }
    throw new Error('ADB command failed');
  }

  async version(timeoutMs = 5000) {
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, 'host:version');
      await reader.readStatus();
      const hexVer = await reader.readLengthPrefixedString();
      const num = parseInt(hexVer, 16);
      return Number.isFinite(num)
        ? `Android Debug Bridge server protocol v${num}`
        : `Android Debug Bridge server protocol ${hexVer}`;
    });
  }

  async listDevices({ long = false, timeoutMs = 5000 } = {}) {
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, long ? 'host:devices-l' : 'host:devices');
      await reader.readStatus();
      const body = await reader.readLengthPrefixedString();
      if (long) {
        const trimmed = body.trimEnd();
        return trimmed ? `List of devices attached\n${trimmed}` : 'List of devices attached';
      }
      return parseDevicesOutput(body);
    });
  }

  async trackDevices() {
    const socket = await this._connect(5000);
    const reader = new SocketReader(socket);
    try {
      await this._send(socket, 'host:track-devices');
      await reader.readStatus();
    } catch (err) {
      socket.destroy();
      throw err;
    }

    const tracker = new EventEmitter();
    const prev = new Map();
    let ended = false;

    const emitEnd = () => {
      if (ended) return;
      ended = true;
      tracker.emit('end');
    };

    tracker.end = async () => {
      if (ended) return;
      ended = true;
      socket.destroy();
      tracker.emit('end');
    };

    (async () => {
      try {
        while (!ended) {
          const body = await reader.readLengthPrefixedString();
          if (ended) break;
          const devices = parseDevicesOutput(body);
          const next = new Map(devices.map((d) => [d.id, d.type]));

          tracker.emit('snapshot', devices);

          for (const d of devices) {
            if (!prev.has(d.id)) {
              tracker.emit('add', d);
            } else if (prev.get(d.id) !== d.type) {
              tracker.emit('change', d);
            }
          }
          for (const [id, type] of prev.entries()) {
            if (!next.has(id)) {
              tracker.emit('remove', { id, type });
            }
          }

          prev.clear();
          for (const [id, type] of next.entries()) {
            prev.set(id, type);
          }
        }
      } catch (err) {
        if (!ended) {
          tracker.emit('error', err);
        }
      } finally {
        if (!socket.destroyed) socket.destroy();
        emitEnd();
      }
    })();

    return tracker;
  }

  async listForwards(timeoutMs = 5000) {
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, 'host:list-forward');
      await reader.readStatus();
      return reader.readLengthPrefixedString();
    });
  }

  async forward(serial, localEndpoint, remoteEndpoint, timeoutMs = 5000) {
    validateAdbArgs(['-s', serial, 'forward', localEndpoint, remoteEndpoint]);
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host-serial:${serial}:forward:${localEndpoint};${remoteEndpoint}`);
      await reader.readStatus();
      const rest = await reader.readAll();
      this._checkTrailingFailure(rest);
      return true;
    });
  }

  async killForward(serial, localEndpoint, timeoutMs = 5000) {
    validateAdbArgs(['-s', serial, 'forward', '--remove', localEndpoint]);
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host-serial:${serial}:killforward:${localEndpoint}`);
      await reader.readStatus();
      const rest = await reader.readAll();
      this._checkTrailingFailure(rest);
      return true;
    });
  }

  async reverseForward(serial, remoteEndpoint, localEndpoint, timeoutMs = 5000) {
    validateAdbArgs(['-s', serial, 'reverse']);
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host:transport:${serial}`);
      await reader.readStatus();
      await this._send(socket, `reverse:forward:${remoteEndpoint};${localEndpoint}`);
      await reader.readStatus();
      const rest = await reader.readAll();
      this._checkTrailingFailure(rest);
      return true;
    });
  }

  async killReverse(serial, remoteEndpoint, timeoutMs = 5000) {
    validateAdbArgs(['-s', serial, 'reverse']);
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host:transport:${serial}`);
      await reader.readStatus();
      await this._send(socket, `reverse:killforward:${remoteEndpoint}`);
      await reader.readStatus();
      const rest = await reader.readAll();
      this._checkTrailingFailure(rest);
      return true;
    });
  }

  async execShell(serial, command, timeoutMs = 5000) {
    validateAdbArgs(['-s', serial, 'shell']);
    const trimmed = String(command || '').trim();
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host:transport:${serial}`);
      await reader.readStatus();
      const shellCmd = trimmed ? `shell:${trimmed}; printf "\\n__ADB_RC__:%d" $?` : 'shell:';
      await this._send(socket, shellCmd);
      await reader.readStatus();
      const raw = (await reader.readAll()).toString('utf8');
      if (!trimmed) {
        return { code: 0, stdout: raw, stderr: '' };
      }
      const match = /\r?\n__ADB_RC__:(\d+)\s*$/.exec(raw);
      if (match) {
        return {
          code: Number(match[1]),
          stdout: raw.slice(0, match.index),
          stderr: ''
        };
      }
      return { code: 0, stdout: raw, stderr: '' };
    });
  }

  async openInteractiveShell(serial, timeoutMs = 8000) {
    validateAdbArgs(['-s', serial, 'shell']);
    const socket = await this._connect(timeoutMs);
    const reader = new SocketReader(socket);

    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('ADB interactive shell handshake timed out')), timeoutMs);
        (async () => {
          await this._send(socket, `host:transport:${serial}`);
          await reader.readStatus();
          await this._send(socket, 'shell:');
          await reader.readStatus();
        })().then(() => {
          clearTimeout(timer);
          resolve();
        }, (err) => {
          clearTimeout(timer);
          reject(err);
        });
      });
    } catch (err) {
      socket.destroy();
      throw err;
    }

    const initialBytes = reader.detachRemaining();
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false;
    proc.stdin = {
      get writable() {
        return !socket.destroyed && socket.writable;
      },
      write(data) {
        if (!socket.destroyed && socket.writable) {
          return socket.write(data);
        }
        return false;
      },
      end() {
        if (!socket.destroyed) socket.end();
      }
    };
    proc.kill = () => {
      proc.killed = true;
      if (!socket.destroyed) socket.destroy();
    };

    let closed = false;
    socket.on('data', (chunk) => proc.stdout.emit('data', chunk));
    socket.on('error', (err) => {
      if (!closed) proc.emit('error', err);
    });
    socket.on('close', (hadError) => {
      if (closed) return;
      closed = true;
      proc.emit('close', hadError ? 1 : 0, null);
    });

    process.nextTick(() => {
      if (closed) return;
      proc.emit('spawn');
      if (initialBytes.length > 0) {
        proc.stdout.emit('data', initialBytes);
      }
    });

    return proc;
  }
}

module.exports = {
  AdbSocketClient,
  encodeFrame,
  parseDevicesOutput
};
