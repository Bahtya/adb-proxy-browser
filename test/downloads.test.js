// Run: npm test. Download manager (src/main/downloads.js) with a fake DownloadItem.
const assert = require('assert');
const { EventEmitter } = require('events');
const path = require('path');
const { DownloadManager, sanitizeFilename, uniquePath } = require('../src/main/downloads');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What Electron hands to 'will-download'
class FakeDownloadItem {
  constructor({ filename = 'file.bin', url = 'https://example.com/file.bin', total = 1000 } = {}) {
    this.filename = filename;
    this.url = url;
    this.total = total;
    this.received = 0;
    this.savePath = null;
    this.paused = false;
    this.resumable = true;
    this.emitter = new EventEmitter();
  }
  getFilename() { return this.filename; }
  getURL() { return this.url; }
  getMimeType() { return 'application/octet-stream'; }
  getTotalBytes() { return this.total; }
  getReceivedBytes() { return this.received; }
  setSavePath(p) { this.savePath = p; }
  pause() { this.paused = true; this.emitter.emit('updated', {}, 'interrupted'); }
  resume() { this.paused = false; this.emitter.emit('updated', {}, 'progressing'); }
  canResume() { return this.resumable; }
  cancel() { this.emitter.emit('done', {}, 'cancelled'); }
  on(event, fn) { this.emitter.on(event, fn); }
  // test helpers
  progress(received) { this.received = received; this.emitter.emit('updated', {}, 'progressing'); }
  finish(state = 'completed') { this.received = this.total; this.emitter.emit('done', {}, state); }
}

function managerWith(overrides = {}) {
  const existing = new Set();
  const opened = [];
  const shown = [];
  const deleted = [];
  const mgr = new DownloadManager({
    downloadsDir: () => path.join('/home/u/Downloads'),
    exists: (p) => existing.has(p),
    openPath: async (p) => { opened.push(p); return ''; },
    showItemInFolder: (p) => shown.push(p),
    removeFile: async (p) => { deleted.push(p); existing.delete(p); },
    ...overrides
  });
  return { mgr, existing, opened, shown, deleted };
}

function sanitizeAndDedupe() {
  assert.strictEqual(sanitizeFilename('a:b/c*d?e"f<g>h|i.pdf'), 'a_b_c_d_e_f_g_h_i.pdf');
  assert.strictEqual(sanitizeFilename('..hidden.pdf'), '_hidden.pdf');
  assert.strictEqual(sanitizeFilename('   '), 'download');
  assert.strictEqual(sanitizeFilename('my report (2).pdf'), 'my report (2).pdf');
  assert.strictEqual(sanitizeFilename('x'.repeat(200) + '.pdf').length, 120);
  const existing = new Set([path.join('/d', 'report.pdf'), path.join('/d', 'report (1).pdf')]);
  assert.strictEqual(uniquePath('/d', 'report.pdf', (p) => existing.has(p)), path.join('/d', 'report (2).pdf'));
  assert.strictEqual(uniquePath('/d', 'new.pdf', (p) => existing.has(p)), path.join('/d', 'new.pdf'));
}

async function savesToDownloadsFolderWithoutDialog() {
  const { mgr, existing } = managerWith();
  existing.add(path.join('/home/u/Downloads', 'report.pdf'));
  const item = new FakeDownloadItem({ filename: 're/port: final.pdf' });
  const changes = [];
  mgr.on('changed', (list) => changes.push(list));
  const id = mgr.begin(item);
  assert.strictEqual(item.savePath, path.join('/home/u/Downloads', 're_port_ final.pdf'), 'sanitized, deduped later by disk state');
  assert.strictEqual(mgr.list()[0].state, 'progressing');
  assert.strictEqual(mgr.list()[0].filename, 're_port_ final.pdf');
  assert.strictEqual(typeof id, 'number');

  item.progress(400);
  assert.strictEqual(mgr.list()[0].received, 400);
  assert.strictEqual(mgr.list()[0].state, 'progressing');

  item.finish('completed');
  assert.strictEqual(mgr.list()[0].state, 'completed');
  assert.strictEqual(mgr.list()[0].received, 1000);
  assert.ok(changes.length >= 2, 'state changes are pushed immediately');
  // records never leak the paused flag or the item
  assert.ok(!('paused' in mgr.list()[0]));
}

async function dedupesAgainstExistingFiles() {
  const { mgr, existing } = managerWith();
  existing.add(path.join('/home/u/Downloads', 'report.pdf'));
  existing.add(path.join('/home/u/Downloads', 'report (1).pdf'));
  const item = new FakeDownloadItem({ filename: 'report.pdf' });
  mgr.begin(item);
  assert.strictEqual(item.savePath, path.join('/home/u/Downloads', 'report (2).pdf'));
}

async function pauseResumeCancel() {
  const { mgr } = managerWith();
  const item = new FakeDownloadItem({ filename: 'a.zip', total: 500 });
  const id = mgr.begin(item);
  assert.strictEqual(mgr.pause(id), true);
  assert.strictEqual(mgr.list()[0].state, 'paused');
  assert.strictEqual(mgr.resume(id), true);
  assert.strictEqual(mgr.list()[0].state, 'progressing');
  item.resumable = false;
  assert.strictEqual(mgr.resume(id), false, 'nothing to resume once the server dropped it');

  assert.strictEqual(mgr.cancel(id), true);
  assert.strictEqual(mgr.list()[0].state, 'cancelled');
  assert.strictEqual(mgr.pause(id), false, 'finished downloads cannot be paused');
}

async function openShowRemove() {
  const { mgr, opened, shown, deleted } = managerWith();
  const item = new FakeDownloadItem({ filename: 'done.txt' });
  const id = mgr.begin(item);
  assert.strictEqual(mgr.showInFolder(id), false, 'not finished yet');
  item.finish('completed');
  await mgr.open(id);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepStrictEqual(opened, [item.savePath]);
  assert.strictEqual(mgr.showInFolder(id), true);
  assert.deepStrictEqual(shown, [item.savePath]);

  assert.strictEqual(await mgr.remove(id, true), true);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepStrictEqual(deleted, [item.savePath], 'deleteFile removes a finished file');
  assert.strictEqual(mgr.list().length, 0);
  assert.strictEqual(await mgr.remove(999), false, 'unknown id is not an error');
}

async function removingARunningDownloadCancelsIt() {
  const { mgr } = managerWith();
  const item = new FakeDownloadItem({ filename: 'big.iso' });
  const id = mgr.begin(item);
  await mgr.remove(id);
  assert.strictEqual(mgr.list().length, 0);
  assert.strictEqual(mgr.cancel(id), false, 'item is gone for good');
}

async function progressUpdatesAreThrottled() {
  const { mgr } = managerWith();
  const item = new FakeDownloadItem({ filename: 'many.bin', total: 100 });
  mgr.begin(item);
  let pushes = 0;
  mgr.on('changed', () => pushes++);
  for (let i = 0; i < 50; i++) item.progress(i);
  await sleep(20);
  assert.ok(pushes <= 2, `byte updates coalesce (got ${pushes})`);
  await sleep(250);
  assert.ok(pushes >= 1, 'but they do arrive');
  item.finish('completed');
  assert.strictEqual(mgr.list()[0].state, 'completed');
}

const tests = {
  sanitizeAndDedupe,
  savesToDownloadsFolderWithoutDialog,
  dedupesAgainstExistingFiles,
  pauseResumeCancel,
  openShowRemove,
  removingARunningDownloadCancelsIt,
  progressUpdatesAreThrottled
};

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok -', name);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
