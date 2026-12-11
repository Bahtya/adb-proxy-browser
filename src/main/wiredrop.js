// WireDrop (线传): Loopback-only HTTP + SSE server for real-time shared text & images
// between PC (ADB Proxy Browser) and Android phone browser over pure USB ADB reverse
// (`adb reverse tcp:<port> tcp:<port>` -> http://127.0.0.1:<port>/?t=<token>).
// Zero physical NIC traffic, zero idle polling.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { isStrictLoopback, createLockError } = require('./network-lock');
const { generateQrSvg } = require('./qr-svg');

const DEFAULT_WIREDROP_PORT = 7895;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_IMAGES = 40;
const HEARTBEAT_MS = 25000;

const ALLOWED_IMAGE_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
};

function sanitizeLanguage(lang) {
  return lang === 'en' ? 'en' : 'zh';
}

function normalizeMime(rawMime) {
  if (!rawMime || typeof rawMime !== 'string') return null;
  const clean = rawMime.split(';')[0].trim().toLowerCase();
  if (!ALLOWED_IMAGE_MIME[clean]) return null;
  return clean === 'image/jpg' ? 'image/jpeg' : clean;
}

function sanitizeImageName(name, ext) {
  const base = path.basename(String(name || `image.${ext}`)).replace(/[^\w.\-()\u4e00-\u9fa5 ]/g, '_').trim();
  if (!base) return `image.${ext}`;
  return base.slice(0, 80);
}

class WireDropManager extends EventEmitter {
  constructor({ dataDir, adbManager = null, port = DEFAULT_WIREDROP_PORT, host = '127.0.0.1', language = 'zh' } = {}) {
    super();
    if (!isStrictLoopback(host)) {
      throw createLockError(`WireDrop server host "${host}" is prohibited; only 127.0.0.1 is allowed`);
    }
    this.dataDir = dataDir;
    this.imagesDir = dataDir ? path.join(dataDir, 'images') : null;
    this.stateFile = dataDir ? path.join(dataDir, 'pad.json') : null;
    this.adbManager = adbManager;
    this.host = host;
    this.port = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535
      ? Number(port)
      : DEFAULT_WIREDROP_PORT;
    this.language = sanitizeLanguage(language);
    this.token = crypto.randomBytes(12).toString('hex');

    this.server = null;
    this.listening = false;
    this.sseClients = new Set();
    this.reverseActive = false;
    this.reverseDeviceId = null;
    this.reverseError = null;
    this.heartbeatTimer = null;

    this.data = this._loadData();
  }

  _loadData() {
    if (this.dataDir) {
      try {
        fs.mkdirSync(this.imagesDir, { recursive: true });
        if (fs.existsSync(this.stateFile)) {
          const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
          const text = typeof parsed.text === 'string' ? parsed.text : '';
          const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now();
          const images = Array.isArray(parsed.images)
            ? parsed.images.filter((img) => {
              if (!img || !img.id || !normalizeMime(img.mime)) return false;
              const ext = ALLOWED_IMAGE_MIME[normalizeMime(img.mime)];
              return fs.existsSync(path.join(this.imagesDir, `${img.id}.${ext}`));
            })
            : [];
          return { text, updatedAt, images };
        }
      } catch (err) {
        console.warn('[WireDrop] Failed to load state, starting fresh:', err.message);
      }
    }
    return { text: '', updatedAt: Date.now(), images: [] };
  }

  _saveData() {
    if (!this.stateFile) return;
    try {
      fs.mkdirSync(this.imagesDir, { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(this.data, null, 2));
    } catch (err) {
      console.error('[WireDrop] Failed to save state:', err.message);
    }
  }

  _notifyChanged() {
    const state = this.getState();
    this.emit('changed', state);
    this._broadcastSse({
      text: state.text,
      updatedAt: state.updatedAt,
      images: state.images,
      language: state.language
    });
  }

  _broadcastSse(payload) {
    if (this.sseClients.size === 0) return;
    const frame = `event: state\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...this.sseClients]) {
      try {
        res.write(frame);
      } catch (err) {
        this.sseClients.delete(res);
      }
    }
  }

  _closeAllSse() {
    for (const res of [...this.sseClients]) {
      try {
        res.end();
      } catch (err) {}
    }
    this.sseClients.clear();
  }

  getUrl() {
    return `http://${this.host}:${this.port}/?t=${this.token}`;
  }

  getState() {
    const url = this.getUrl();
    let qrSvg = '';
    try {
      qrSvg = generateQrSvg(url);
    } catch (err) {
      console.warn('[WireDrop] QR generation failed:', err.message);
    }
    return {
      text: this.data.text,
      updatedAt: this.data.updatedAt,
      images: this.data.images.map((img) => ({ ...img })),
      port: this.port,
      host: this.host,
      listening: this.listening,
      token: this.token,
      url,
      qrSvg,
      reverseActive: this.reverseActive,
      reverseDeviceId: this.reverseDeviceId,
      reverseError: this.reverseError,
      language: this.language
    };
  }

  setLanguage(lang) {
    const next = sanitizeLanguage(lang);
    if (next === this.language) return false;
    this.language = next;
    this._notifyChanged();
    return true;
  }

  rotateToken() {
    this.token = crypto.randomBytes(12).toString('hex');
    this._closeAllSse();
    this._notifyChanged();
    return this.getState();
  }

  setText(text) {
    const str = typeof text === 'string' ? text : String(text == null ? '' : text);
    if (Buffer.byteLength(str, 'utf8') > MAX_TEXT_BYTES) {
      throw new Error('Text exceeds 2 MB limit');
    }
    if (str === this.data.text) return this.getState();
    this.data.text = str;
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return this.getState();
  }

  addImage({ name, mime, buffer, dataBase64 } = {}) {
    const cleanMime = normalizeMime(mime);
    if (!cleanMime) {
      throw new Error('Unsupported image format (PNG, JPEG, WebP, GIF only)');
    }
    let bin = buffer;
    if (!Buffer.isBuffer(bin)) {
      if (typeof dataBase64 !== 'string' || !dataBase64) {
        throw new Error('Missing image data');
      }
      const stripped = dataBase64.replace(/^data:[^;]+;base64,/, '');
      bin = Buffer.from(stripped, 'base64');
    }
    if (!bin || bin.length === 0) {
      throw new Error('Empty image payload');
    }
    if (bin.length > MAX_IMAGE_BYTES) {
      throw new Error('Image exceeds 15 MB limit');
    }

    const ext = ALLOWED_IMAGE_MIME[cleanMime];
    const id = crypto.randomBytes(8).toString('hex');
    const cleanName = sanitizeImageName(name, ext);
    if (this.imagesDir) {
      fs.mkdirSync(this.imagesDir, { recursive: true });
      fs.writeFileSync(path.join(this.imagesDir, `${id}.${ext}`), bin);
    }

    const entry = {
      id,
      name: cleanName,
      mime: cleanMime,
      size: bin.length,
      createdAt: Date.now()
    };
    this.data.images.unshift(entry);
    while (this.data.images.length > MAX_IMAGES) {
      const removed = this.data.images.pop();
      this._unlinkImageFile(removed);
    }
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return entry;
  }

  _findImage(id) {
    return this.data.images.find((img) => img.id === String(id || '')) || null;
  }

  getImageFilePath(id) {
    const entry = this._findImage(id);
    if (!entry || !this.imagesDir) return null;
    const ext = ALLOWED_IMAGE_MIME[normalizeMime(entry.mime)];
    const filePath = path.join(this.imagesDir, `${entry.id}.${ext}`);
    return fs.existsSync(filePath) ? filePath : null;
  }

  getImageBuffer(id) {
    const entry = this._findImage(id);
    const filePath = this.getImageFilePath(id);
    if (!entry || !filePath) return null;
    return { entry, buffer: fs.readFileSync(filePath) };
  }

  getImageDataUrl(id) {
    const found = this.getImageBuffer(id);
    if (!found) return null;
    return `data:${found.entry.mime};base64,${found.buffer.toString('base64')}`;
  }

  _unlinkImageFile(entry) {
    if (!entry || !this.imagesDir) return;
    const ext = ALLOWED_IMAGE_MIME[normalizeMime(entry.mime)];
    if (!ext) return;
    const filePath = path.join(this.imagesDir, `${entry.id}.${ext}`);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch (err) {}
  }

  deleteImage(id) {
    const idx = this.data.images.findIndex((img) => img.id === String(id || ''));
    if (idx < 0) return false;
    const [removed] = this.data.images.splice(idx, 1);
    this._unlinkImageFile(removed);
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return true;
  }

  clear({ images = false } = {}) {
    this.data.text = '';
    if (images) {
      for (const img of this.data.images) {
        this._unlinkImageFile(img);
      }
      this.data.images = [];
    }
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return this.getState();
  }

  async syncReverse(deviceId = null) {
    if (!this.adbManager || typeof this.adbManager.reverseForward !== 'function') {
      return false;
    }
    const target = deviceId || (this.adbManager.getDevice && this.adbManager.getDevice()?.id) || null;
    if (!target) {
      this.reverseActive = false;
      this.reverseDeviceId = null;
      this.reverseError = null;
      this.emit('changed', this.getState());
      return false;
    }
    try {
      if (this.reverseDeviceId && this.reverseDeviceId !== target) {
        await this.adbManager.removeReverseForward(this.port, this.reverseDeviceId).catch(() => {});
      }
      await this.adbManager.reverseForward(this.port, this.port, target);
      this.reverseActive = true;
      this.reverseDeviceId = target;
      this.reverseError = null;
      this.emit('changed', this.getState());
      console.log(`[WireDrop] USB reverse ready: phone:${this.port} -> 127.0.0.1:${this.port} (${target})`);
      return true;
    } catch (err) {
      this.reverseActive = false;
      this.reverseDeviceId = target;
      this.reverseError = err.message;
      this.emit('changed', this.getState());
      console.warn(`[WireDrop] USB reverse failed (${target}): ${err.message}`);
      return false;
    }
  }

  async clearReverse(deviceId = null) {
    const target = deviceId || this.reverseDeviceId;
    const prevActive = this.reverseActive;
    const prevId = this.reverseDeviceId;
    this.reverseActive = false;
    this.reverseDeviceId = null;
    this.reverseError = null;
    if (target && this.adbManager && typeof this.adbManager.removeReverseForward === 'function') {
      await this.adbManager.removeReverseForward(this.port, target).catch(() => {});
    }
    if (prevActive || prevId) {
      this.emit('changed', this.getState());
    }
  }

  async setPort(nextPort) {
    const parsed = Number(nextPort);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) return false;
    if (parsed === this.port && this.listening) return true;
    const prevDevice = this.reverseActive ? this.reverseDeviceId : null;
    await this.clearReverse();
    await this.stop();
    this.port = parsed;
    await this.start(parsed);
    if (prevDevice) await this.syncReverse(prevDevice);
    return true;
  }

  start(port = this.port) {
    if (this.listening && this.server) return Promise.resolve(this.port);
    this.port = port;
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this._handleRequest(req, res).catch((err) => {
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          }
          res.end(JSON.stringify({ error: err.message || 'Internal error' }));
        });
      });
      this.server = server;
      server.once('error', (err) => {
        this.listening = false;
        this.server = null;
        reject(err);
      });
      server.listen(this.port, this.host, () => {
        this.listening = true;
        this.port = server.address().port;
        this.heartbeatTimer = setInterval(() => {
          for (const res of [...this.sseClients]) {
            try {
              res.write(': ping\n\n');
            } catch (err) {
              this.sseClients.delete(res);
            }
          }
        }, HEARTBEAT_MS);
        this.heartbeatTimer.unref();
        this.emit('changed', this.getState());
        console.log(`[WireDrop] Listening on http://${this.host}:${this.port}/ (loopback only)`);
        resolve(this.port);
      });
    });
  }

  async stop() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this._closeAllSse();
    await this.clearReverse().catch(() => {});
    if (!this.server) {
      this.listening = false;
      return;
    }
    const srv = this.server;
    this.server = null;
    this.listening = false;
    await new Promise((resolve) => {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      srv.close(() => resolve());
    });
  }

  _isAuthorized(req, urlObj) {
    const queryToken = urlObj.searchParams.get('t') || '';
    const headerToken = req.headers['x-wiredrop-token'] || '';
    const candidate = String(queryToken || headerToken);
    if (candidate.length !== this.token.length) return false;
    return crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(this.token));
  }

  _readBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          req.destroy();
          reject(Object.assign(new Error('Payload too large'), { statusCode: 413 }));
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => resolve(Buffer.concat(chunks, total)));
      req.on('error', reject);
    });
  }

  _sendJson(res, status, obj) {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    res.end(JSON.stringify(obj));
  }

  async _handleRequest(req, res) {
    const urlObj = new URL(req.url || '/', `http://${this.host}:${this.port}`);
    if (!this._isAuthorized(req, urlObj)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Unauthorized — scan the latest WireDrop QR code in ADB Proxy Browser.');
      return;
    }

    const pathname = urlObj.pathname;
    if (req.method === 'GET' && pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(this._renderMobileHtml());
      return;
    }

    if (req.method === 'GET' && pathname === '/api/state') {
      this._sendJson(res, 200, {
        text: this.data.text,
        updatedAt: this.data.updatedAt,
        images: this.data.images,
        language: this.language
      });
      return;
    }

    if (req.method === 'PUT' && pathname === '/api/text') {
      let body;
      try {
        body = await this._readBody(req, MAX_TEXT_BYTES + 65536);
      } catch (err) {
        return this._sendJson(res, err.statusCode || 400, { error: err.message });
      }
      let nextText = '';
      try {
        const parsed = JSON.parse(body.toString('utf8'));
        nextText = typeof parsed.text === 'string' ? parsed.text : '';
      } catch {
        return this._sendJson(res, 400, { error: 'Invalid JSON' });
      }
      this.setText(nextText);
      return this._sendJson(res, 200, { ok: true, updatedAt: this.data.updatedAt });
    }

    if (req.method === 'POST' && pathname === '/api/images') {
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      let buf;
      try {
        buf = await this._readBody(req, Math.ceil(MAX_IMAGE_BYTES * 1.4) + 65536);
      } catch (err) {
        return this._sendJson(res, err.statusCode || 400, { error: err.message });
      }
      try {
        if (contentType.includes('application/json')) {
          const parsed = JSON.parse(buf.toString('utf8'));
          const entry = this.addImage({
            name: parsed.name,
            mime: parsed.mime,
            dataBase64: parsed.dataBase64
          });
          return this._sendJson(res, 201, { ok: true, image: entry });
        }
        const rawMime = normalizeMime(contentType);
        if (!rawMime) {
          return this._sendJson(res, 415, { error: 'Unsupported image Content-Type' });
        }
        const headerName = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : '';
        const entry = this.addImage({
          name: headerName || `photo.${ALLOWED_IMAGE_MIME[rawMime]}`,
          mime: rawMime,
          buffer: buf
        });
        return this._sendJson(res, 201, { ok: true, image: entry });
      } catch (err) {
        return this._sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname.startsWith('/api/images/')) {
      const id = pathname.slice('/api/images/'.length);
      const found = this.getImageBuffer(id);
      if (!found) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': found.entry.mime,
        'Content-Length': found.buffer.length,
        'Content-Disposition': `inline; filename="${encodeURIComponent(found.entry.name)}"`,
        'Cache-Control': 'private, max-age=3600'
      });
      res.end(found.buffer);
      return;
    }

    if (req.method === 'DELETE' && pathname.startsWith('/api/images/')) {
      const id = pathname.slice('/api/images/'.length);
      const removed = this.deleteImage(id);
      return this._sendJson(res, removed ? 200 : 404, { ok: removed });
    }

    if (req.method === 'POST' && pathname === '/api/clear') {
      let includeImages = false;
      try {
        const raw = await this._readBody(req, 4096);
        if (raw.length) {
          includeImages = Boolean(JSON.parse(raw.toString('utf8')).images);
        }
      } catch {}
      this.clear({ images: includeImages });
      return this._sendJson(res, 200, { ok: true });
    }

    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive'
      });
      res.write(`event: state\ndata: ${JSON.stringify({
        text: this.data.text,
        updatedAt: this.data.updatedAt,
        images: this.data.images,
        language: this.language
      })}\n\n`);
      this.sseClients.add(res);
      req.on('close', () => this.sseClients.delete(res));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }

  _renderMobileHtml() {
    const initialLang = this.language;
    const tokenJson = JSON.stringify(this.token);
    const initialJson = JSON.stringify({
      text: this.data.text,
      updatedAt: this.data.updatedAt,
      images: this.data.images,
      language: initialLang
    }).replace(/</g, '\\u003c');

    return `<!DOCTYPE html>
<html lang="${initialLang === 'en' ? 'en' : 'zh-CN'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>WireDrop · 线传</title>
  <style>
    :root {
      --bg: #0B0D11; --surface: #141821; --elevated: #1D2330; --border: rgba(255,255,255,0.1);
      --text: #F4F6FA; --text-2: #8E98A8; --accent: #3B82F6; --emerald: #10B981; --rose: #EF4444;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #F4F6F9; --surface: #FFFFFF; --elevated: #EAEFF5; --border: rgba(15,23,42,0.1);
        --text: #0F172A; --text-2: #64748B; --accent: #2563EB; --emerald: #059669; --rose: #DC2626;
      }
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; background: var(--bg); color: var(--text); font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', sans-serif; }
    body { display: flex; flex-direction: column; padding: 14px; gap: 10px; max-width: 720px; margin: 0 auto; }
    .top { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 8px; }
    .brand strong { font-size: 17px; font-weight: 600; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--emerald); box-shadow: 0 0 8px rgba(16,185,129,0.5); transition: background 0.2s, transform 0.2s; }
    .dot.off { background: var(--rose); box-shadow: none; }
    .dot.syncing { transform: scale(1.35); opacity: 0.7; }
    .acts { display: flex; align-items: center; gap: 6px; }
    button { border: 1px solid var(--border); background: var(--surface); color: var(--text); border-radius: 10px; height: 32px; padding: 0 11px; font-size: 12px; font-weight: 500; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; transition: transform 0.14s, background 0.14s, color 0.14s; }
    button:active { transform: scale(0.9); }
    button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.danger { color: var(--rose); }
    button.copied { border-color: var(--emerald); color: var(--emerald); }
    .editor-wrap { flex: 1; min-height: 220px; display: flex; flex-direction: column; }
    textarea { flex: 1; width: 100%; border: none; outline: none; resize: none; background: transparent; color: var(--text); font-family: inherit; font-size: 16px; line-height: 1.7; }
    .gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); gap: 8px; }
    .img-card { position: relative; background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; height: 96px; animation: popIn 0.24s cubic-bezier(0.34,1.56,0.64,1); }
    @keyframes popIn { from { opacity: 0; transform: scale(0.86); } to { opacity: 1; transform: scale(1); } }
    .img-card img { width: 100%; height: 100%; object-fit: cover; display: block; cursor: zoom-in; background: var(--elevated); }
    .img-bar { position: absolute; right: 6px; bottom: 6px; display: flex; gap: 4px; background: rgba(15,18,25,0.72); backdrop-filter: blur(6px); border-radius: 8px; padding: 3px; border: 1px solid rgba(255,255,255,0.14); }
    .img-bar a, .img-bar button { border: none; background: transparent; color: #fff; width: 24px; height: 24px; border-radius: 6px; font-size: 12px; text-decoration: none; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; padding: 0; }
    .lightbox { display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.88); z-index: 99; align-items: center; justify-content: center; padding: 16px; }
    .lightbox.open { display: flex; }
    .lightbox img { max-width: 100%; max-height: 100%; border-radius: 10px; object-fit: contain; }
  </style>
</head>
<body>
  <header class="top">
    <div class="brand">
      <strong id="t-title">线传</strong>
      <span class="dot" id="conn-dot"></span>
    </div>
    <div class="acts">
      <button type="button" id="btn-lang">EN</button>
      <button type="button" id="btn-copy">复制</button>
      <button type="button" class="primary" id="btn-photo">+ 图</button>
      <button type="button" class="danger" id="btn-clear">清空</button>
      <input type="file" id="file-input" accept="image/*" multiple hidden>
    </div>
  </header>

  <section class="editor-wrap">
    <textarea id="pad-text" placeholder="写点什么…"></textarea>
  </section>

  <section class="gallery" id="gallery"></section>

  <div class="lightbox" id="lightbox"><img id="lightbox-img" alt=""></div>

  <script>
    const TOKEN = ${tokenJson};
    let state = ${initialJson};
    let lang = state.language === 'en' ? 'en' : 'zh';
    let lastLocalEditAt = 0;
    let saveTimer = null;

    const I18N = {
      zh: {
        title: '线传', langBtn: 'EN',
        copy: '复制', copied: '✓', photo: '+ 图', uploading: '...', clear: '清空',
        placeholder: '写点什么…'
      },
      en: {
        title: 'WireDrop', langBtn: '中',
        copy: 'Copy', copied: '✓', photo: '+ Photo', uploading: '...', clear: 'Clear',
        placeholder: 'Write something…'
      }
    };

    const $text = document.getElementById('pad-text');
    const $gallery = document.getElementById('gallery');
    const $dot = document.getElementById('conn-dot');
    const $photo = document.getElementById('btn-photo');

    function applyLang() {
      const d = I18N[lang];
      document.getElementById('t-title').textContent = d.title;
      document.getElementById('btn-lang').textContent = d.langBtn;
      document.getElementById('btn-copy').textContent = d.copy;
      $photo.textContent = d.photo;
      document.getElementById('btn-clear').textContent = d.clear;
      $text.placeholder = d.placeholder;
    }

    function api(p, opts = {}) {
      const sep = p.includes('?') ? '&' : '?';
      return fetch(p + sep + 't=' + encodeURIComponent(TOKEN), opts);
    }

    function renderImages() {
      const imgs = state.images || [];
      $gallery.innerHTML = '';
      for (const img of imgs) {
        const src = '/api/images/' + encodeURIComponent(img.id) + '?t=' + encodeURIComponent(TOKEN);
        const card = document.createElement('div');
        card.className = 'img-card';
        const elImg = document.createElement('img');
        elImg.src = src;
        elImg.alt = img.name || 'image';
        elImg.onclick = () => {
          document.getElementById('lightbox-img').src = src;
          document.getElementById('lightbox').classList.add('open');
        };
        const bar = document.createElement('div');
        bar.className = 'img-bar';
        const dl = document.createElement('a');
        dl.href = src;
        dl.download = img.name || 'image';
        dl.textContent = '↓';
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '×';
        del.onclick = () => api('/api/images/' + encodeURIComponent(img.id), { method: 'DELETE' });
        bar.append(dl, del);
        card.append(elImg, bar);
        $gallery.appendChild(card);
      }
    }

    function applyState(next) {
      if (!next) return;
      state = next;
      const recentlyTyping = Date.now() - lastLocalEditAt < 900 && document.activeElement === $text;
      if (!recentlyTyping && typeof next.text === 'string' && $text.value !== next.text) {
        $text.value = next.text;
      }
      renderImages();
    }

    $text.addEventListener('input', () => {
      lastLocalEditAt = Date.now();
      $dot.classList.add('syncing');
      clearTimeout(saveTimer);
      saveTimer = setTimeout(async () => {
        try {
          await api('/api/text', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: $text.value })
          });
        } catch {}
        $dot.classList.remove('syncing');
      }, 320);
    });

    document.getElementById('btn-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText($text.value);
      } catch {
        $text.select();
        document.execCommand('copy');
      }
      const btn = document.getElementById('btn-copy');
      btn.classList.add('copied');
      btn.textContent = I18N[lang].copied;
      setTimeout(() => {
        btn.classList.remove('copied');
        btn.textContent = I18N[lang].copy;
      }, 1100);
    };

    document.getElementById('btn-clear').onclick = () => {
      $text.value = '';
      api('/api/text', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '' })
      });
    };

    $photo.onclick = () => document.getElementById('file-input').click();
    document.getElementById('file-input').addEventListener('change', async (e) => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      $photo.textContent = I18N[lang].uploading;
      for (const file of files) {
        try {
          await api('/api/images', {
            method: 'POST',
            headers: {
              'Content-Type': file.type || 'image/png',
              'X-File-Name': encodeURIComponent(file.name || 'photo.png')
            },
            body: file
          });
        } catch {}
      }
      $photo.textContent = I18N[lang].photo;
    });

    document.getElementById('btn-lang').onclick = () => {
      lang = lang === 'zh' ? 'en' : 'zh';
      applyLang();
    };

    document.getElementById('lightbox').onclick = () => {
      document.getElementById('lightbox').classList.remove('open');
    };

    function connectEvents() {
      const es = new EventSource('/api/events?t=' + encodeURIComponent(TOKEN));
      es.addEventListener('open', () => $dot.classList.remove('off'));
      es.addEventListener('state', (ev) => {
        $dot.classList.remove('off');
        try { applyState(JSON.parse(ev.data)); } catch {}
      });
      es.onerror = () => $dot.classList.add('off');
    }

    $text.value = state.text || '';
    applyLang();
    renderImages();
    connectEvents();
  </script>
</body>
</html>`;
  }
}

module.exports = {
  WireDropManager,
  DEFAULT_WIREDROP_PORT,
  MAX_TEXT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_IMAGES
};
