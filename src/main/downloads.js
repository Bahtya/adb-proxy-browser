const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const CHANGE_THROTTLE_MS = 200;

function sanitizeFilename(name) {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').trim();
  return (cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned) || 'download';
}

function uniquePath(dir, name, exists) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  for (let i = 1; exists(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}

class DownloadManager extends EventEmitter {
  constructor({ downloadsDir, exists = fs.existsSync, openPath, showItemInFolder, removeFile }) {
    super();
    Object.assign(this, { downloadsDir, exists, openPath, showItemInFolder, removeFile });
    this.items = new Map();
    this._live = new Map();
    this._nextId = 1;
    this._changeTimer = null;
  }

  attach(session) { session.on('will-download', (_e, item) => this.begin(item)); }

  begin(item) {
    const savePath = uniquePath(this.downloadsDir(), sanitizeFilename(item.getFilename()), this.exists);
    item.setSavePath(savePath);
    const record = {
      id: this._nextId++, url: item.getURL(), filename: path.basename(savePath), path: savePath,
      mimeType: item.getMimeType(), state: 'progressing', received: 0, total: item.getTotalBytes(),
      startedAt: Date.now(), endedAt: null, paused: false
    };
    this.items.set(record.id, record);
    this._live.set(record.id, item);
    item.on('updated', (_e, state) => {
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes() || record.total;
      record.state = state === 'interrupted' ? 'interrupted' : (record.paused ? 'paused' : 'progressing');
      this.changed(false);
    });
    item.on('done', (_e, state) => {
      record.state = state;
      record.received = item.getReceivedBytes();
      record.endedAt = Date.now();
      record.paused = false;
      this._live.delete(record.id);
      this.changed(true);
    });
    this.changed(true);
    return record.id;
  }

  list() {
    return [...this.items.values()].sort((a, b) => b.id - a.id).map(({ paused, ...rest }) => rest);
  }

  pause(id) {
    const item = this._live.get(id), record = this.items.get(id);
    if (!item || !record) return false;
    item.pause(); record.paused = true; record.state = 'paused'; this.changed(true);
    return true;
  }

  resume(id) {
    const item = this._live.get(id), record = this.items.get(id);
    if (!item || !record || !item.canResume()) return false;
    item.resume(); record.paused = false; record.state = 'progressing'; this.changed(true);
    return true;
  }

  cancel(id) {
    const item = this._live.get(id);
    if (!item) return false;
    item.cancel();
    return true;
  }

  async open(id) {
    const r = this.items.get(id);
    if (!r || r.state !== 'completed') return false;
    await this.openPath(r.path);
    return true;
  }

  showInFolder(id) {
    const r = this.items.get(id);
    if (!r || r.state !== 'completed') return false;
    this.showItemInFolder(r.path);
    return true;
  }

  async remove(id, deleteFile = false) {
    const r = this.items.get(id);
    if (!r) return false;
    if (this._live.has(id)) this.cancel(id);
    this.items.delete(id);
    this._live.delete(id);
    if (deleteFile && r.state === 'completed') {
      try { await this.removeFile(r.path); } catch (err) { console.warn('[Downloads] Could not delete', r.path, err.message); }
    }
    this.changed(true);
    return true;
  }

  changed(immediate) {
    if (this._changeTimer) { clearTimeout(this._changeTimer); this._changeTimer = null; }
    if (immediate) return this.emit('changed', this.list());
    this._changeTimer = setTimeout(() => { this._changeTimer = null; this.emit('changed', this.list()); }, CHANGE_THROTTLE_MS);
  }
}

module.exports = { DownloadManager, sanitizeFilename, uniquePath };
