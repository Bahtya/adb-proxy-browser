const net = require('net');
const { EventEmitter } = require('events');
const { isStrictLoopback, createLockError, validateAdbArgs } = require('../network-lock');

const DEFAULT_ADB_HOST = '127.0.0.1';
const DEFAULT_ADB_PORT = 5037;

function encodeFrame(cmd) {
  const payload = Buffer.from(String(cmd), 'utf8');
  return Buffer.concat([Buffer.from(payload.length.toString(16).padStart(4, '0'), 'ascii'), payload]);
}

function parseDevicesOutput(body) {
  return String(body || '').split(/\r?\n/).map((l) => l.trim())
    .filter((l) => l && !l.startsWith('List of devices attached'))
    .map((l) => { const [id, type] = l.split(/\s+/); return id && type ? { id, type } : null; })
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
    this._onData = (chunk) => { this.chunks.push(chunk); this.bufferedBytes += chunk.length; this._flushWaiter(); };
    this._onEnd = () => { this.ended = true; this._flushWaiter(); };
    this._onClose = () => { this.ended = true; this._flushWaiter(); };
    this._onError = (err) => { this.error = err; this.ended = true; this._flushWaiter(); };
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
      if (head.length <= need) { head.copy(out, offset); offset += head.length; this.chunks.shift(); }
      else { head.copy(out, offset, 0, need); this.chunks[0] = head.subarray(need); offset += need; }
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
    const w = this.waiter;
    if (!w) return;
    if (w.mode === 'exact') {
      if (this.bufferedBytes >= w.n) { this.waiter = null; w.resolve(this._consume(w.n)); }
      else if (this.error) { this.waiter = null; w.reject(this.error); }
      else if (this.ended) { this.waiter = null; w.reject(new Error('ADB socket closed unexpectedly')); }
    } else if (w.mode === 'all' && (this.error || this.ended)) {
      this.waiter = null;
      if (this.error) w.reject(this.error);
      else w.resolve(this._consumeAll());
    }
  }

  readExact(n) {
    if (n === 0) return Promise.resolve(Buffer.alloc(0));
    if (this.bufferedBytes >= n) return Promise.resolve(this._consume(n));
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.reject(new Error('ADB socket closed unexpectedly'));
    return new Promise((resolve, reject) => { this.waiter = { mode: 'exact', n, resolve, reject }; });
  }

  readAll() {
    if (this.error) return Promise.reject(this.error);
    if (this.ended) return Promise.resolve(this._consumeAll());
    return new Promise((resolve, reject) => { this.waiter = { mode: 'all', resolve, reject }; });
  }

  async readLengthPrefixedString() {
    const lenHex = (await this.readExact(4)).toString('ascii');
    const len = parseInt(lenHex, 16);
    if (!Number.isFinite(len) || len < 0) throw new Error(`Invalid ADB frame length: "${lenHex}"`);
    return len === 0 ? '' : (await this.readExact(len)).toString('utf8');
  }

  async readStatus() {
    const status = (await this.readExact(4)).toString('ascii');
    if (status === 'OKAY') return;
    if (status === 'FAIL') throw new Error((await this.readLengthPrefixedString()) || 'ADB command failed');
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
    if (!isStrictLoopback(host)) throw createLockError(`ADB socket host "${host}" is prohibited; only 127.0.0.1 is allowed`);
    this.host = host;
    this.port = port;
  }

  _connect(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const socket = new net.Socket();
      let settled = false;
      let timer = timeoutMs > 0 ? setTimeout(() => {
        if (settled) return;
        settled = true;
        socket.destroy();
        reject(new Error(`ADB socket timed out after ${timeoutMs}ms`));
      }, timeoutMs) : null;
      const done = (fn, arg) => { if (!settled) { settled = true; if (timer) clearTimeout(timer); fn(arg); } };
      socket.once('connect', () => done(() => { socket.setNoDelay(true); resolve(socket); }));
      socket.once('error', (err) => done(() => { socket.destroy(); reject(err); }));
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
        return await Promise.race([task, new Promise((_, reject) => {
          timer = setTimeout(() => { socket.destroy(); reject(new Error(`ADB request timed out after ${timeoutMs}ms`)); }, timeoutMs);
        })]);
      }
      return await task;
    } finally {
      if (timer) clearTimeout(timer);
      if (!socket.destroyed) socket.destroy();
    }
  }

  _send(socket, cmd) {
    return new Promise((resolve, reject) => socket.write(encodeFrame(cmd), (err) => (err ? reject(err) : resolve())));
  }

  _checkTrailingFailure(rest) {
    if (!rest || rest.length < 4 || rest.subarray(0, 4).toString('ascii') !== 'FAIL') return;
    if (rest.length >= 8) {
      const len = parseInt(rest.subarray(4, 8).toString('ascii'), 16);
      const msg = Number.isFinite(len) && len >= 0 ? rest.subarray(8, 8 + len).toString('utf8') : rest.subarray(4).toString('utf8');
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
      return Number.isFinite(num) ? `Android Debug Bridge server protocol v${num}` : `Android Debug Bridge server protocol ${hexVer}`;
    });
  }

  async listDevices({ long = false, timeoutMs = 5000 } = {}) {
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, long ? 'host:devices-l' : 'host:devices');
      await reader.readStatus();
      const body = await reader.readLengthPrefixedString();
      if (!long) return parseDevicesOutput(body);
      const trimmed = body.trimEnd();
      return trimmed ? `List of devices attached\n${trimmed}` : 'List of devices attached';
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
    const emitEnd = () => { if (!ended) { ended = true; tracker.emit('end'); } };
    tracker.end = async () => { if (!ended) { ended = true; socket.destroy(); tracker.emit('end'); } };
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
            } else if (prev.get(d.id) !== d.type) tracker.emit('change', d);
          }
          for (const [id, type] of prev.entries()) if (!next.has(id)) tracker.emit('remove', { id, type });
          prev.clear();
          for (const [id, type] of next.entries()) prev.set(id, type);
        }
      } catch (err) {
        if (!ended) tracker.emit('error', err);
      } finally {
        if (!socket.destroyed) socket.destroy();
        emitEnd();
      }
    })();
    return tracker;
  }

  _simpleCommand(cmd, timeoutMs, validateArgs) {
    if (validateArgs) validateAdbArgs(validateArgs);
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, cmd);
      await reader.readStatus();
      this._checkTrailingFailure(await reader.readAll());
      return true;
    });
  }

  _transportCommand(serial, service, timeoutMs, validateArgs) {
    if (validateArgs) validateAdbArgs(validateArgs);
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host:transport:${serial}`);
      await reader.readStatus();
      await this._send(socket, service);
      await reader.readStatus();
      this._checkTrailingFailure(await reader.readAll());
      return true;
    });
  }

  async listForwards(timeoutMs = 5000) {
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, 'host:list-forward');
      await reader.readStatus();
      return reader.readLengthPrefixedString();
    });
  }

  forward(serial, localEndpoint, remoteEndpoint, timeoutMs = 5000) {
    return this._simpleCommand(`host-serial:${serial}:forward:${localEndpoint};${remoteEndpoint}`, timeoutMs, ['-s', serial, 'forward', localEndpoint, remoteEndpoint]);
  }

  killForward(serial, localEndpoint, timeoutMs = 5000) {
    return this._simpleCommand(`host-serial:${serial}:killforward:${localEndpoint}`, timeoutMs, ['-s', serial, 'forward', '--remove', localEndpoint]);
  }

  reverseForward(serial, remoteEndpoint, localEndpoint, timeoutMs = 5000) {
    return this._transportCommand(serial, `reverse:forward:${remoteEndpoint};${localEndpoint}`, timeoutMs, ['-s', serial, 'reverse']);
  }

  killReverse(serial, remoteEndpoint, timeoutMs = 5000) {
    return this._transportCommand(serial, `reverse:killforward:${remoteEndpoint}`, timeoutMs, ['-s', serial, 'reverse']);
  }

  async execShell(serial, command, timeoutMs = 5000) {
    validateAdbArgs(['-s', serial, 'shell']);
    const trimmed = String(command || '').trim();
    return this._withSocket(timeoutMs, async (socket, reader) => {
      await this._send(socket, `host:transport:${serial}`);
      await reader.readStatus();
      await this._send(socket, trimmed ? `shell:${trimmed}; printf "\\n__ADB_RC__:%d" $?` : 'shell:');
      await reader.readStatus();
      const raw = (await reader.readAll()).toString('utf8');
      const match = trimmed && /\r?\n__ADB_RC__:(\d+)\s*$/.exec(raw);
      return match
        ? { code: Number(match[1]), stdout: raw.slice(0, match.index), stderr: '' }
        : { code: 0, stdout: raw, stderr: '' };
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
        })().then(() => { clearTimeout(timer); resolve(); }, (e) => { clearTimeout(timer); reject(e); });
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
    proc.isPty = true;
    proc.stdin = {
      get writable() { return !socket.destroyed && socket.writable; },
      write: (data) => (!socket.destroyed && socket.writable ? socket.write(data) : false),
      end: () => { if (!socket.destroyed) socket.end(); }
    };
    proc.kill = () => { proc.killed = true; if (!socket.destroyed) socket.destroy(); };
    let closed = false;
    socket.on('data', (chunk) => proc.stdout.emit('data', chunk));
    socket.on('error', (err) => { if (!closed) proc.emit('error', err); });
    socket.on('close', (hadError) => {
      if (closed) return;
      closed = true;
      proc.emit('close', hadError ? 1 : 0, null);
    });
    process.nextTick(() => {
      if (closed) return;
      proc.emit('spawn');
      if (initialBytes.length > 0) proc.stdout.emit('data', initialBytes);
    });
    return proc;
  }
}

module.exports = { AdbSocketClient, encodeFrame, parseDevicesOutput };
