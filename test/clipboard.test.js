// Run: npm test. Clipboard sync against the fake adb (which plays the phone's
// `cmd clipboard`), with a stand-in for electron's clipboard.
const assert = require('assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ClipboardManager = require('../src/main/clipboard');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipboard-'));
const fixture = path.join(dir, 'fake-adb.js');
fs.writeFileSync(fixture, fs.readFileSync(path.join(__dirname, 'fixtures', 'fake-adb.js'), 'utf8').replace(/^#!.*\n/, `#!${process.execPath}\n`));
fs.chmodSync(fixture, 0o755);
const spawnFn = process.platform === 'win32'
  ? (cmd, args, opts) => (cmd === fixture ? spawn(process.execPath, [fixture, ...args], opts) : spawn(cmd, args, opts))
  : spawn;
const phoneFile = path.join(dir, 'phone-clipboard');
process.env.FAKE_CLIP_FILE = phoneFile;
delete process.env.FAKE_CLIP_UNSUPPORTED;

// the first poll setEnabled() starts must be over before the test drives its own
const idle = (cm) => new Promise((resolve) => {
  const check = () => (cm._polling ? setTimeout(check, 20) : resolve());
  check();
});

const adb = { getDevice: () => ({ id: 'fake-1', type: 'device' }), getAdbPath: () => fixture };
const pc = { text: '', readText() { return this.text; }, writeText(t) { this.text = t; } };

async function bothDirections() {
  const cm = new ClipboardManager(adb, pc, spawnFn);
  const statuses = [];
  cm.on('status', (s) => statuses.push(s));
  pc.text = 'already here';
  cm.setEnabled(true); // snapshots the PC clipboard, starts polling
  cm._stopPolling();   // the test drives the polls
  await idle(cm);

  // PC -> phone: the PC clipboard changed
  pc.text = "it's from the PC";
  await cm._poll();
  assert.strictEqual(fs.readFileSync(phoneFile, 'utf8'), "it's from the PC", 'pushed, quotes intact');
  assert.strictEqual(cm.status.pushes, 1);
  assert.strictEqual(cm.status.error, null);

  // Phone -> PC: the phone clipboard changed
  fs.writeFileSync(phoneFile, 'typed on the phone');
  await cm._poll();
  assert.strictEqual(pc.text, 'typed on the phone');
  assert.strictEqual(cm.status.pulls, 1);

  // Nothing moved on either side: no echo, no traffic
  await cm._poll();
  await cm._poll();
  assert.strictEqual(cm.status.pushes, 1, 'a pulled text is not pushed back');
  assert.strictEqual(cm.status.pulls, 1);
  assert.strictEqual(fs.readFileSync(phoneFile, 'utf8'), 'typed on the phone');

  // Multi-line text survives both ways
  pc.text = 'line one\nline two\n';
  await cm._poll();
  assert.strictEqual(fs.readFileSync(phoneFile, 'utf8'), 'line one\nline two\n');
  fs.writeFileSync(phoneFile, 'phone\nlines');
  await cm._poll();
  assert.strictEqual(pc.text, 'phone\nlines');

  assert.ok(statuses.length >= 2, 'status events are emitted');
  assert.strictEqual(cm.getStatus().enabled, true);
  assert.ok(cm.getStatus().lastPushAt && cm.getStatus().lastPullAt);
  cm.destroy();
}

async function unsupportedPhoneSaysSo() {
  process.env.FAKE_CLIP_UNSUPPORTED = '1';
  const cm = new ClipboardManager(adb, pc, spawnFn);
  cm.setEnabled(true);
  cm._stopPolling();
  await idle(cm);
  pc.text = 'something new';
  await cm._poll();
  assert.ok(/Android 10\+/.test(cm.status.error), 'the reason is in status.error: ' + cm.status.error);
  assert.strictEqual(cm.status.pushes, 0);
  assert.strictEqual(await cm.getPhoneClipboard(), '');
  assert.strictEqual(cm.getStatus().error, cm.status.error);
  cm.destroy();
  delete process.env.FAKE_CLIP_UNSUPPORTED;
}

async function noDeviceIsNotAnError() {
  const cm = new ClipboardManager({ getDevice: () => null, getAdbPath: () => fixture }, pc, spawnFn);
  cm.setEnabled(true);
  cm._stopPolling();
  pc.text = 'x';
  await cm._poll();
  assert.strictEqual(cm.status.pushes, 0);
  assert.ok(cm.status.error, 'but it says why: ' + cm.status.error);
  cm.destroy();
}

const tests = { bothDirections, unsupportedPhoneSaysSo, noDeviceIsNotAnError };

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok -', name);
  }
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
