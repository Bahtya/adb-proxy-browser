// WireDrop (线传): Loopback-only HTTP + SSE server for real-time shared text & images over USB ADB reverse.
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
const ALLOWED_MIME = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };

const sanitizeLang = (l) => (l === 'en' ? 'en' : 'zh');
function normalizeMime(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const clean = raw.split(';')[0].trim().toLowerCase();
  return ALLOWED_MIME[clean] ? (clean === 'image/jpg' ? 'image/jpeg' : clean) : null;
}
function sanitizeImageName(name, ext) {
  return path.basename(String(name || `image.${ext}`)).replace(/[^\w.\-()\u4e00-\u9fa5 ]/g, '_').trim().slice(0, 80) || `image.${ext}`;
}

class WireDropManager extends EventEmitter {
  constructor({ dataDir, adbManager = null, port = DEFAULT_WIREDROP_PORT, host = '127.0.0.1', language = 'zh' } = {}) {
    super();
    if (!isStrictLoopback(host)) throw createLockError(`WireDrop server host "${host}" is prohibited; only 127.0.0.1 is allowed`);
    this.dataDir = dataDir;
    this.imagesDir = dataDir ? path.join(dataDir, 'images') : null;
    this.stateFile = dataDir ? path.join(dataDir, 'pad.json') : null;
    this.adbManager = adbManager;
    this.host = host;
    this.port = Number.isInteger(Number(port)) && Number(port) >= 1 && Number(port) <= 65535 ? Number(port) : DEFAULT_WIREDROP_PORT;
    this.language = sanitizeLang(language);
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
          const images = Array.isArray(parsed.images) ? parsed.images.filter((img) => {
            const mime = img && img.id && normalizeMime(img.mime);
            return mime && fs.existsSync(path.join(this.imagesDir, `${img.id}.${ALLOWED_MIME[mime]}`));
          }) : [];
          return { text: typeof parsed.text === 'string' ? parsed.text : '', updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(), images };
        }
      } catch {}
    }
    return { text: '', updatedAt: Date.now(), images: [] };
  }

  _saveData() {
    if (!this.stateFile) return;
    try {
      fs.mkdirSync(this.imagesDir, { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(this.data, null, 2));
    } catch {}
  }

  _notifyChanged() {
    const state = this.getState();
    this.emit('changed', state);
    if (this.sseClients.size === 0) return;
    const frame = `event: state\ndata: ${JSON.stringify({ text: state.text, updatedAt: state.updatedAt, images: state.images, language: state.language })}\n\n`;
    for (const res of [...this.sseClients]) {
      try { res.write(frame); } catch { this.sseClients.delete(res); }
    }
  }

  _closeAllSse() {
    for (const res of [...this.sseClients]) { try { res.end(); } catch {} }
    this.sseClients.clear();
  }

  getUrl() {
    return `http://${this.host}:${this.port}/?t=${this.token}`;
  }

  getState() {
    const url = this.getUrl();
    let qrSvg = '';
    try { qrSvg = generateQrSvg(url); } catch {}
    return {
      text: this.data.text, updatedAt: this.data.updatedAt, images: this.data.images.map((i) => ({ ...i })),
      port: this.port, host: this.host, listening: this.listening, token: this.token, url, qrSvg,
      reverseActive: this.reverseActive, reverseDeviceId: this.reverseDeviceId, reverseError: this.reverseError, language: this.language
    };
  }

  setLanguage(lang) {
    const next = sanitizeLang(lang);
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
    if (Buffer.byteLength(str, 'utf8') > MAX_TEXT_BYTES) throw new Error('Text exceeds 2 MB limit');
    if (str === this.data.text) return this.getState();
    this.data.text = str;
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return this.getState();
  }

  addImage({ name, mime, buffer, dataBase64 } = {}) {
    const cleanMime = normalizeMime(mime);
    if (!cleanMime) throw new Error('Unsupported image format (PNG, JPEG, WebP, GIF only)');
    let bin = buffer;
    if (!Buffer.isBuffer(bin)) {
      if (typeof dataBase64 !== 'string' || !dataBase64) throw new Error('Missing image data');
      bin = Buffer.from(dataBase64.replace(/^data:[^;]+;base64,/, ''), 'base64');
    }
    if (!bin || bin.length === 0) throw new Error('Empty image payload');
    if (bin.length > MAX_IMAGE_BYTES) throw new Error('Image exceeds 15 MB limit');

    const ext = ALLOWED_MIME[cleanMime];
    const id = crypto.randomBytes(8).toString('hex');
    if (this.imagesDir) {
      fs.mkdirSync(this.imagesDir, { recursive: true });
      fs.writeFileSync(path.join(this.imagesDir, `${id}.${ext}`), bin);
    }
    const entry = { id, name: sanitizeImageName(name, ext), mime: cleanMime, size: bin.length, createdAt: Date.now() };
    this.data.images.unshift(entry);
    while (this.data.images.length > MAX_IMAGES) this._unlinkImage(this.data.images.pop());
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return entry;
  }

  _findImage(id) {
    return this.data.images.find((i) => i.id === String(id || '')) || null;
  }

  getImageFilePath(id) {
    const entry = this._findImage(id);
    if (!entry || !this.imagesDir) return null;
    const p = path.join(this.imagesDir, `${entry.id}.${ALLOWED_MIME[normalizeMime(entry.mime)]}`);
    return fs.existsSync(p) ? p : null;
  }

  getImageBuffer(id) {
    const entry = this._findImage(id);
    const p = this.getImageFilePath(id);
    return entry && p ? { entry, buffer: fs.readFileSync(p) } : null;
  }

  getImageDataUrl(id) {
    const found = this.getImageBuffer(id);
    return found ? `data:${found.entry.mime};base64,${found.buffer.toString('base64')}` : null;
  }

  _unlinkImage(entry) {
    if (!entry || !this.imagesDir) return;
    const ext = ALLOWED_MIME[normalizeMime(entry.mime)];
    if (!ext) return;
    try { fs.unlinkSync(path.join(this.imagesDir, `${entry.id}.${ext}`)); } catch {}
  }

  deleteImage(id) {
    const idx = this.data.images.findIndex((i) => i.id === String(id || ''));
    if (idx < 0) return false;
    this._unlinkImage(this.data.images.splice(idx, 1)[0]);
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return true;
  }

  clear({ images = false } = {}) {
    this.data.text = '';
    if (images) {
      for (const img of this.data.images) this._unlinkImage(img);
      this.data.images = [];
    }
    this.data.updatedAt = Date.now();
    this._saveData();
    this._notifyChanged();
    return this.getState();
  }

  async syncReverse(deviceId = null) {
    if (!this.adbManager || typeof this.adbManager.reverseForward !== 'function') return false;
    const target = deviceId || (this.adbManager.getDevice && this.adbManager.getDevice()?.id) || null;
    if (!target) {
      this.reverseActive = false; this.reverseDeviceId = null; this.reverseError = null;
      this.emit('changed', this.getState());
      return false;
    }
    try {
      if (this.reverseDeviceId && this.reverseDeviceId !== target) {
        await this.adbManager.removeReverseForward(this.port, this.reverseDeviceId).catch(() => {});
      }
      await this.adbManager.reverseForward(this.port, this.port, target);
      this.reverseActive = true; this.reverseDeviceId = target; this.reverseError = null;
      this.emit('changed', this.getState());
      console.log(`[WireDrop] USB reverse ready: phone:${this.port} -> 127.0.0.1:${this.port} (${target})`);
      return true;
    } catch (err) {
      this.reverseActive = false; this.reverseDeviceId = target; this.reverseError = err.message;
      this.emit('changed', this.getState());
      return false;
    }
  }

  async clearReverse(deviceId = null) {
    const target = deviceId || this.reverseDeviceId;
    const hadState = this.reverseActive || this.reverseDeviceId;
    this.reverseActive = false; this.reverseDeviceId = null; this.reverseError = null;
    if (target && this.adbManager && typeof this.adbManager.removeReverseForward === 'function') {
      await this.adbManager.removeReverseForward(this.port, target).catch(() => {});
    }
    if (hadState) this.emit('changed', this.getState());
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
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ error: err.message || 'Internal error' }));
        });
      });
      this.server = server;
      server.once('error', (err) => { this.listening = false; this.server = null; reject(err); });
      server.listen(this.port, this.host, () => {
        this.listening = true;
        this.port = server.address().port;
        this.heartbeatTimer = setInterval(() => {
          for (const res of [...this.sseClients]) { try { res.write(': ping\n\n'); } catch { this.sseClients.delete(res); } }
        }, HEARTBEAT_MS);
        this.heartbeatTimer.unref();
        this.emit('changed', this.getState());
        console.log(`[WireDrop] Listening on http://${this.host}:${this.port}/ (loopback only)`);
        resolve(this.port);
      });
    });
  }

  async stop() {
    if (this.heartbeatTimer) { clearInterval(this.heartbeatTimer); this.heartbeatTimer = null; }
    this._closeAllSse();
    await this.clearReverse().catch(() => {});
    if (!this.server) { this.listening = false; return; }
    const srv = this.server;
    this.server = null;
    this.listening = false;
    await new Promise((resolve) => {
      if (typeof srv.closeAllConnections === 'function') srv.closeAllConnections();
      srv.close(() => resolve());
    });
  }

  _isAuthorized(req, urlObj) {
    const candidate = String(urlObj.searchParams.get('t') || req.headers['x-wiredrop-token'] || '');
    return candidate.length === this.token.length && crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(this.token));
  }

  _readBody(req, maxBytes) {
    return new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (c) => {
        total += c.length;
        if (total > maxBytes) { req.destroy(); reject(Object.assign(new Error('Payload too large'), { statusCode: 413 })); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks, total)));
      req.on('error', reject);
    });
  }

  _sendJson(res, status, obj) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(obj));
  }

  async _handleRequest(req, res) {
    const urlObj = new URL(req.url || '/', `http://${this.host}:${this.port}`);
    if (!this._isAuthorized(req, urlObj)) {
      res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end('Unauthorized');
    }
    const p = urlObj.pathname;
    if (req.method === 'GET' && p === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(this._renderMobileHtml());
    }
    if (req.method === 'GET' && p === '/api/state') {
      return this._sendJson(res, 200, { text: this.data.text, updatedAt: this.data.updatedAt, images: this.data.images, language: this.language });
    }
    if (req.method === 'PUT' && p === '/api/text') {
      try {
        const body = await this._readBody(req, MAX_TEXT_BYTES + 65536);
        const parsed = JSON.parse(body.toString('utf8'));
        this.setText(typeof parsed.text === 'string' ? parsed.text : '');
        return this._sendJson(res, 200, { ok: true, updatedAt: this.data.updatedAt });
      } catch (err) {
        return this._sendJson(res, err.statusCode || 400, { error: err.message });
      }
    }
    if (req.method === 'POST' && p === '/api/images') {
      const ct = String(req.headers['content-type'] || '').toLowerCase();
      try {
        const buf = await this._readBody(req, Math.ceil(MAX_IMAGE_BYTES * 1.4) + 65536);
        if (ct.includes('application/json')) {
          const parsed = JSON.parse(buf.toString('utf8'));
          return this._sendJson(res, 201, { ok: true, image: this.addImage(parsed) });
        }
        const mime = normalizeMime(ct);
        if (!mime) return this._sendJson(res, 415, { error: 'Unsupported image Content-Type' });
        const name = req.headers['x-file-name'] ? decodeURIComponent(String(req.headers['x-file-name'])) : `photo.${ALLOWED_MIME[mime]}`;
        return this._sendJson(res, 201, { ok: true, image: this.addImage({ name, mime, buffer: buf }) });
      } catch (err) {
        return this._sendJson(res, err.statusCode || 400, { error: err.message });
      }
    }
    if (req.method === 'GET' && p.startsWith('/api/images/')) {
      const found = this.getImageBuffer(p.slice('/api/images/'.length));
      if (!found) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, {
        'Content-Type': found.entry.mime, 'Content-Length': found.buffer.length,
        'Content-Disposition': `inline; filename="${encodeURIComponent(found.entry.name)}"`, 'Cache-Control': 'private, max-age=3600'
      });
      return res.end(found.buffer);
    }
    if (req.method === 'DELETE' && p.startsWith('/api/images/')) {
      return this._sendJson(res, 200, { ok: this.deleteImage(p.slice('/api/images/'.length)) });
    }
    if (req.method === 'POST' && p === '/api/clear') {
      let images = false;
      try { const raw = await this._readBody(req, 4096); if (raw.length) images = Boolean(JSON.parse(raw.toString('utf8')).images); } catch {}
      this.clear({ images });
      return this._sendJson(res, 200, { ok: true });
    }
    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify({ text: this.data.text, updatedAt: this.data.updatedAt, images: this.data.images, language: this.language })}\n\n`);
      this.sseClients.add(res);
      req.on('close', () => this.sseClients.delete(res));
      return;
    }
    res.writeHead(404);
    res.end('Not found');
  }

  _renderMobileHtml() {
    const initialLang = this.language;
    const tokenJson = JSON.stringify(this.token);
    const initialJson = JSON.stringify({ text: this.data.text, updatedAt: this.data.updatedAt, images: this.data.images, language: initialLang }).replace(/</g, '\\u003c');
    return `<!DOCTYPE html><html lang="${initialLang === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><title>WireDrop · 线传</title><style>
:root{--bg:#0B0D11;--sf:#141821;--el:#1D2330;--bd:rgba(255,255,255,.1);--tx:#F4F6FA;--t2:#8E98A8;--ac:#3B82F6;--em:#10B981;--rs:#EF4444}
@media(prefers-color-scheme:light){:root{--bg:#F4F6F9;--sf:#FFF;--el:#EAEFF5;--bd:rgba(15,23,42,.1);--tx:#0F172A;--t2:#64748B;--ac:#2563EB;--em:#059669;--rs:#DC2626}}
*{box-sizing:border-box;margin:0;padding:0}html,body{height:100%;background:var(--bg);color:var(--tx);font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC',sans-serif}
body{display:flex;flex-direction:column;padding:14px;gap:10px;max-width:720px;margin:0 auto}
.top,.brand,.acts{display:flex;align-items:center;gap:8px}.top{justify-content:space-between;flex-wrap:wrap}.brand strong{font-size:17px;font-weight:600}
.dot{width:8px;height:8px;border-radius:50%;background:var(--em);box-shadow:0 0 8px rgba(16,185,129,.5);transition:.2s}.dot.off{background:var(--rs);box-shadow:none}.dot.syncing{transform:scale(1.35);opacity:.7}
button{border:1px solid var(--bd);background:var(--sf);color:var(--tx);border-radius:10px;height:32px;padding:0 11px;font-size:12px;font-weight:500;cursor:pointer;transition:.14s}
button:active{transform:scale(.9)}button.primary{background:var(--ac);border-color:var(--ac);color:#fff}button.danger{color:var(--rs)}button.copied{border-color:var(--em);color:var(--em)}
textarea{flex:1;min-height:220px;width:100%;border:none;outline:none;resize:none;background:transparent;color:var(--tx);font:inherit;font-size:16px;line-height:1.7}
.gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:8px}
.img-card{position:relative;background:var(--sf);border:1px solid var(--bd);border-radius:12px;overflow:hidden;height:96px;animation:pop .24s cubic-bezier(.34,1.56,.64,1)}
@keyframes pop{from{opacity:0;transform:scale(.86)}to{opacity:1;transform:scale(1)}}
.img-card img{width:100%;height:100%;object-fit:cover;display:block;cursor:zoom-in;background:var(--el)}
.img-bar{position:absolute;right:6px;bottom:6px;display:flex;gap:4px;background:rgba(15,18,25,.72);backdrop-filter:blur(6px);border-radius:8px;padding:3px;border:1px solid rgba(255,255,255,.14)}
.img-bar a,.img-bar button{border:none;background:transparent;color:#fff;width:24px;height:24px;border-radius:6px;font-size:12px;text-decoration:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.lightbox{display:none;position:fixed;inset:0;background:rgba(0,0,0,.88);z-index:99;align-items:center;justify-content:center;padding:16px}.lightbox.open{display:flex}
.lightbox img{max-width:100%;max-height:100%;border-radius:10px;object-fit:contain}
</style></head><body>
<header class="top"><div class="brand"><strong id="t-title">线传</strong><span class="dot" id="conn-dot"></span></div>
<div class="acts"><button type="button" id="btn-lang">EN</button><button type="button" id="btn-copy">复制</button><button type="button" class="primary" id="btn-photo">+ 图</button><button type="button" class="danger" id="btn-clear">清空</button><input type="file" id="file-input" accept="image/*" multiple hidden></div></header>
<textarea id="pad-text" placeholder="写点什么…"></textarea><section class="gallery" id="gallery"></section><div class="lightbox" id="lightbox"><img id="lightbox-img" alt=""></div>
<script>
const TOKEN=${tokenJson};let state=${initialJson},lang=state.language==='en'?'en':'zh',lastLocalEditAt=0,saveTimer=null;
const I18N={zh:{title:'线传',langBtn:'EN',copy:'复制',copied:'✓',photo:'+ 图',uploading:'...',clear:'清空',placeholder:'写点什么…'},en:{title:'WireDrop',langBtn:'中',copy:'Copy',copied:'✓',photo:'+ Photo',uploading:'...',clear:'Clear',placeholder:'Write something…'}};
const $t=document.getElementById('pad-text'),$g=document.getElementById('gallery'),$d=document.getElementById('conn-dot'),$p=document.getElementById('btn-photo');
function applyLang(){const d=I18N[lang];document.getElementById('t-title').textContent=d.title;document.getElementById('btn-lang').textContent=d.langBtn;document.getElementById('btn-copy').textContent=d.copy;$p.textContent=d.photo;document.getElementById('btn-clear').textContent=d.clear;$t.placeholder=d.placeholder;}
const api=(p,o={})=>fetch(p+(p.includes('?')?'&':'?')+'t='+encodeURIComponent(TOKEN),o);
function renderImages(){$g.innerHTML='';for(const img of(state.images||[])){const src='/api/images/'+encodeURIComponent(img.id)+'?t='+encodeURIComponent(TOKEN);const c=document.createElement('div');c.className='img-card';const im=document.createElement('img');im.src=src;im.alt=img.name||'image';im.onclick=()=>{document.getElementById('lightbox-img').src=src;document.getElementById('lightbox').classList.add('open');};const b=document.createElement('div');b.className='img-bar';const dl=document.createElement('a');dl.href=src;dl.download=img.name||'image';dl.textContent='↓';const del=document.createElement('button');del.type='button';del.textContent='×';del.onclick=()=>api('/api/images/'+encodeURIComponent(img.id),{method:'DELETE'});b.append(dl,del);c.append(im,b);$g.appendChild(c);}}
function applyState(n){if(!n)return;state=n;if(!(Date.now()-lastLocalEditAt<900&&document.activeElement===$t)&&typeof n.text==='string'&&$t.value!==n.text)$t.value=n.text;renderImages();}
$t.addEventListener('input',()=>{lastLocalEditAt=Date.now();$d.classList.add('syncing');clearTimeout(saveTimer);saveTimer=setTimeout(async()=>{try{await api('/api/text',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:$t.value})});}catch{}$d.classList.remove('syncing');},320);});
document.getElementById('btn-copy').onclick=async()=>{try{await navigator.clipboard.writeText($t.value);}catch{$t.select();document.execCommand('copy');}const b=document.getElementById('btn-copy');b.classList.add('copied');b.textContent=I18N[lang].copied;setTimeout(()=>{b.classList.remove('copied');b.textContent=I18N[lang].copy;},1100);};
document.getElementById('btn-clear').onclick=()=>{$t.value='';api('/api/text',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify({text:''})});};
$p.onclick=()=>document.getElementById('file-input').click();
document.getElementById('file-input').addEventListener('change',async(e)=>{const fs=Array.from(e.target.files||[]);e.target.value='';if(!fs.length)return;$p.textContent=I18N[lang].uploading;for(const f of fs){try{await api('/api/images',{method:'POST',headers:{'Content-Type':f.type||'image/png','X-File-Name':encodeURIComponent(f.name||'photo.png')},body:f});}catch{}}$p.textContent=I18N[lang].photo;});
document.getElementById('btn-lang').onclick=()=>{lang=lang==='zh'?'en':'zh';applyLang();};
document.getElementById('lightbox').onclick=()=>document.getElementById('lightbox').classList.remove('open');
const es=new EventSource('/api/events?t='+encodeURIComponent(TOKEN));es.addEventListener('open',()=>$d.classList.remove('off'));es.addEventListener('state',(ev)=>{$d.classList.remove('off');try{applyState(JSON.parse(ev.data));}catch{}});es.onerror=()=>$d.classList.add('off');
$t.value=state.text||'';applyLang();renderImages();
</script></body></html>`;
  }
}

module.exports = { WireDropManager, DEFAULT_WIREDROP_PORT, MAX_TEXT_BYTES, MAX_IMAGE_BYTES, MAX_IMAGES };
