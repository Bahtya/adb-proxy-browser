// Run: npm test. Terminal sessions (src/main/terminal.js) with a fake adb binary.
const assert = require('assert');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const os = require('os');
const path = require('path');
const TerminalManager = require('../src/main/terminal');

// The fixture is spawned directly, so its shebang must point at the node running this
// test ("/usr/bin/env node" is not resolvable everywhere, e.g. Termux).
const fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-adb-'));
const fixture = path.join(fixtureDir, 'fake-adb.js');
fs.writeFileSync(fixture, fs.readFileSync(path.join(__dirname, 'fixtures', 'fake-adb.js'), 'utf8').replace(/^#!.*\n/, `#!${process.execPath}\n`));
fs.chmodSync(fixture, 0o755);
const serial = 'fake-1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(condition, timeout = 8000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (condition()) return;
    await sleep(10);
  }
  throw new Error('waitFor timed out');
}

// AdbManager stand-in: the fixture script plays adb, forwards are recorded.
function managerWith(adb = {}) {
  const spawnFn = process.platform === 'win32'
    ? (cmd, args, opts) => (cmd === fixture ? spawn(process.execPath, [fixture, ...args], opts) : spawn(cmd, args, opts))
    : spawn;
  return new TerminalManager({
    getDevice: () => ({ id: serial, type: 'device' }),
    getAdbPath: () => fixture,
    forward: async () => true,
    removeForward: async () => true,
    ...adb
  }, spawnFn);
}

function collect(tm) {
  const got = new Map();
  const closed = [];
  tm.on('data', (id, data) => got.set(id, (got.get(id) || '') + data));
  tm.on('close', (info) => closed.push(info));
  return { got, closed };
}

// Several shells at once: output never crosses over, Enter reaches the piped
// shell as \n, closeAll() ends every one of them.
async function sessionsKeepSeparateStreams() {
  const tm = managerWith();
  const { got } = collect(tm);
  const a = await tm.create({ mode: 'adb' });
  const b = await tm.create({ mode: 'adb' });
  assert.strictEqual(tm.count, 2);
  await waitFor(() => (got.get(a) || '').includes('fake-adb shell') && (got.get(b) || '').includes('fake-adb shell'));

  tm.write(a, 'one\r');
  tm.write(b, 'two\r');
  await waitFor(() => (got.get(a) || '').includes('echo: one') && (got.get(b) || '').includes('echo: two'));
  assert.ok(!got.get(a).includes('echo: two'), 'a must not see b\'s output');
  assert.ok(!got.get(b).includes('echo: one'), 'b must not see a\'s output');
  assert.ok(got.get(a).endsWith('echo: one\n'), 'xterm Enter (\\r) is written to adb as \\n');
  // the MCP app tool reads a session's recent output from main
  assert.ok(tm.readTail(a, 100).includes('echo: one'), 'readTail has the latest output');
  assert.strictEqual(tm.list().length, 2);
  assert.strictEqual(tm.readTail('nope'), null);

  await tm.closeAll();
  assert.strictEqual(tm.count, 0);
}

// 20k lines through the 16ms batching, into one session only, reassembled in order.
async function largeOutputArrivesIntact() {
  const tm = managerWith();
  const { got } = collect(tm);
  const a = await tm.create({ mode: 'adb' });
  const b = await tm.create({ mode: 'adb' });
  await waitFor(() => (got.get(b) || '').includes('fake-adb shell'));

  const N = 20000;
  tm.write(a, `dump ${N}\r`);
  await waitFor(() => (got.get(a) || '').endsWith('dump done\n'), 15000);

  const lines = got.get(a).split('\n');
  assert.strictEqual(lines[0], `fake-adb shell -s ${serial} shell`);
  assert.strictEqual(lines.length, N + 3, 'banner + N lines + "dump done" + trailing ""');
  for (let i = 0; i < N; i++) {
    assert.ok(lines[i + 1].startsWith(`line ${i} `), `line ${i} in order, got: ${lines[i + 1].slice(0, 20)}`);
  }
  assert.deepStrictEqual(got.get(b).split('\n'), [`fake-adb shell -s ${serial} shell`, ''], 'b saw none of it');

  await tm.closeAll();
}

// A UTF-8 sequence split across stream chunks (and across a flush boundary) must
// arrive whole.
async function splitMultibyteCharSurvives() {
  const tm = managerWith();
  const { got } = collect(tm);
  const a = await tm.create({ mode: 'adb' });
  tm.write(a, 'utf8\r');
  await waitFor(() => (got.get(a) || '').includes('€'));
  assert.ok(!got.get(a).includes('�'), 'no replacement characters');
  await tm.closeAll();
}

async function closeEndsOnlyThatSession() {
  const tm = managerWith();
  const { got, closed } = collect(tm);
  const a = await tm.create({ mode: 'adb' });
  const b = await tm.create({ mode: 'adb' });
  await waitFor(() => (got.get(b) || '').includes('fake-adb shell'));

  await tm.close(a);
  assert.deepStrictEqual(closed, [{ id: a, reason: 'Closed', mode: 'adb' }]);
  assert.strictEqual(tm.count, 1);
  assert.strictEqual(tm.write(a, 'x'), false, 'a closed session takes no input');

  tm.write(b, 'still here\r');
  await waitFor(() => (got.get(b) || '').includes('echo: still here'));
  assert.strictEqual(closed.length, 1);
  await tm.closeAll();
}

// The shell exiting by itself (device gone, `exit`, crash) is reported exactly once
// even though both 'error' and 'close' may fire on the process.
async function shellExitIsReportedOnce() {
  const tm = managerWith();
  const { closed } = collect(tm);
  const a = await tm.create({ mode: 'adb' });
  tm.write(a, 'exit\r');
  await waitFor(() => closed.length === 1);
  assert.strictEqual(closed[0].reason, 'ADB shell exited (0)');
  await sleep(100);
  assert.strictEqual(closed.length, 1);
  assert.strictEqual(tm.count, 0);
}

// Nothing to read and nothing to write for a while: the session simply stays.
async function idleSessionStaysOpen() {
  const tm = managerWith();
  const { got, closed } = collect(tm);
  const a = await tm.create({ mode: 'adb' });
  await sleep(1500);
  assert.strictEqual(closed.length, 0);
  assert.strictEqual(tm.count, 1);
  tm.write(a, 'ping\r');
  await waitFor(() => (got.get(a) || '').includes('echo: ping'));
  await tm.closeAll();
}

// All SSH sessions share one adb forward; it is removed with the last of them.
async function sshSessionsShareOneForward() {
  const calls = [];
  const tm = managerWith({
    forward: async (l, r, s) => { calls.push(['forward', l, r, s]); return true; },
    removeForward: async (l, s) => { calls.push(['remove', l, s]); return true; }
  });
  // No sshd here: a fake transport that echoes what is written to it.
  tm._openSsh = async (session) => {
    await tm._acquireForward(session, 8022, 8022);
    const stream = new EventEmitter();
    stream.setWindow = () => {};
    stream.write = (data) => stream.emit('data', Buffer.from(data));
    stream.on('data', (chunk) => tm._push(session, chunk));
    session.sshStream = stream;
    session.sshConnection = { end() {} };
  };
  const { got } = collect(tm);
  const a = await tm.create({ mode: 'ssh', username: 'u', password: 'p' });
  const b = await tm.create({ mode: 'ssh', username: 'u', password: 'p' });
  assert.strictEqual(calls.filter((c) => c[0] === 'forward').length, 1, 'one forward for both');
  assert.strictEqual(tm.resize(a, 120, 40), true, 'ssh pty resize goes through');

  tm.write(b, 'hi\r');
  await waitFor(() => (got.get(b) || '').includes('hi'));

  await tm.close(a);
  assert.strictEqual(calls.filter((c) => c[0] === 'remove').length, 0, 'forward stays while b uses it');
  await tm.close(b);
  await waitFor(() => calls.filter((c) => c[0] === 'remove').length === 1);
  assert.deepStrictEqual(calls.find((c) => c[0] === 'remove'), ['remove', 8022, serial]);
  assert.strictEqual(tm.count, 0);
}

// A handshake that fails after the forward was set up must not leave it behind.
async function failedSshCreateLeavesNothingBehind() {
  const calls = [];
  const tm = managerWith({
    forward: async () => { calls.push('forward'); return true; },
    removeForward: async () => { calls.push('remove'); return true; }
  });
  tm._openSsh = async (session) => {
    await tm._acquireForward(session, 8022, 8022);
    throw new Error('Connection refused');
  };
  await assert.rejects(() => tm.create({ mode: 'ssh', username: 'u', password: 'p' }), /refused/);
  assert.strictEqual(tm.count, 0);
  await waitFor(() => calls.length === 2);
  assert.deepStrictEqual(calls, ['forward', 'remove']);
}

async function noDeviceRejectsCleanly() {
  const tm = managerWith({ getDevice: () => null });
  await assert.rejects(() => tm.create({ mode: 'adb' }), /No device connected/);
  assert.strictEqual(tm.count, 0);
}

const tests = {
  sessionsKeepSeparateStreams,
  largeOutputArrivesIntact,
  splitMultibyteCharSurvives,
  closeEndsOnlyThatSession,
  shellExitIsReportedOnce,
  idleSessionStaysOpen,
  sshSessionsShareOneForward,
  failedSshCreateLeavesNothingBehind,
  noDeviceRejectsCleanly
};

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok -', name);
  }
  fs.rmSync(fixtureDir, { recursive: true, force: true });
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
