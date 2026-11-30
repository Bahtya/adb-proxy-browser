// Browser downloads. Electron's default is a save dialog per file; this routes every
// download to the system Downloads folder instead and keeps a list the renderer shows
// (progress, pause/resume/cancel, open, show in folder). Nothing electron-specific
// here beyond the DownloadItem API the session hands us in 'will-download'.
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const CHANGE_THROTTLE_MS = 200;

// Windows forbids these in file names; leading dots hide the file on Unix
function sanitizeFilename(name) {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/^\.+/, '_')
    .trim();
  return (cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned) || 'download';
}

// "report.pdf", then "report (1).pdf", "report (2).pdf", ...
function uniquePath(dir, name, exists) {
  const ext = path.extname(name);
  const base = path.basename(name, ext);
  let candidate = path.join(dir, name);
  for (let i = 1; exists(candidate); i++) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
  }
  return candidate;
}

class DownloadManager extends EventEmitter {
  constructor({ downloadsDir, exists = fs.existsSync, openPath, showItemInFolder, removeFile }) {
    super();
    this.downloadsDir = downloadsDir;
    this.exists = exists;
    this.openPath = openPath;
    this.showItemInFolder = showItemInFolder;
    this.removeFile = removeFile;
    this.items = new Map();   // id -> record shown to the renderer
    this._live = new Map();   // id -> DownloadItem while it is still running
    this._nextId = 1;
    this._changeTimer = null;
  }

  attach(session) {
    session.on('will-download', (event, item) => this.begin(item));
  }

  begin(item) {
    const savePath = uniquePath(this.downloadsDir(), sanitizeFilename(item.getFilename()), this.exists);
    item.setSavePath(savePath); // skips the save dialog

    const record = {
      id: this._nextId++,
      url: item.getURL(),
      filename: path.basename(savePath),
      path: savePath,
      mimeType: item.getMimeType(),
      state: 'progressing',   // progressing | paused | completed | cancelled | interrupted
      received: 0,
      total: item.getTotalBytes(),
      startedAt: Date.now(),
      endedAt: null,
      paused: false
    };
    this.items.set(record.id, record);
    this._live.set(record.id, item);

    item.on('updated', (event, state) => {
      record.received = item.getReceivedBytes();
      record.total = item.getTotalBytes() || record.total;
      record.state = state === 'interrupted' ? 'interrupted' : (record.paused ? 'paused' : 'progressing');
      this.changed(false);
    });
    item.on('done', (event, state) => {
      record.state = state;   // completed | cancelled | interrupted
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
    return [...this.items.values()]
      .sort((a, b) => b.id - a.id)
      .map((record) => {
        const { paused, ...rest } = record;
        return rest;
      });
  }

  pause(id) {
    const item = this._live.get(id);
    const record = this.items.get(id);
    if (!item || !record) return false;
    item.pause();
    record.paused = true;
    record.state = 'paused';
    this.changed(true);
    return true;
  }

  resume(id) {
    const item = this._live.get(id);
    const record = this.items.get(id);
    if (!item || !record || !item.canResume()) return false;
    item.resume();
    record.paused = false;
    record.state = 'progressing';
    this.changed(true);
    return true;
  }

  cancel(id) {
    const item = this._live.get(id);
    if (!item) return false;
    item.cancel(); // 'done' with 'cancelled' follows
    return true;
  }

  async open(id) {
    const record = this.items.get(id);
    if (!record || record.state !== 'completed') return false;
    await this.openPath(record.path);
    return true;
  }

  showInFolder(id) {
    const record = this.items.get(id);
    if (!record || record.state !== 'completed') return false;
    this.showItemInFolder(record.path);
    return true;
  }

  // Drop from the list; with deleteFile also remove a finished file from disk.
  async remove(id, deleteFile = false) {
    const record = this.items.get(id);
    if (!record) return false;
    if (this._live.has(id)) this.cancel(id);
    this.items.delete(id);
    this._live.delete(id);
    if (deleteFile && record.state === 'completed') {
      try {
        await this.removeFile(record.path);
      } catch (err) {
        console.warn('[Downloads] Could not delete', record.path, err.message);
      }
    }
    this.changed(true);
    return true;
  }

  // Byte counters change many times a second; only state changes are pushed at once.
  changed(immediate) {
    if (this._changeTimer) {
      clearTimeout(this._changeTimer);
      this._changeTimer = null;
    }
    if (immediate) {
      this.emit('changed', this.list());
      return;
    }
    this._changeTimer = setTimeout(() => {
      this._changeTimer = null;
      this.emit('changed', this.list());
    }, CHANGE_THROTTLE_MS);
  }
}

module.exports = { DownloadManager, sanitizeFilename, uniquePath };
