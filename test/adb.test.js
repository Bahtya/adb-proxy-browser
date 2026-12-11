// Run: npm test   (no framework: node's assert, adb and adbkit stubbed out)
// Covers the ADB reconnect/forward logic and the tunnel probe; see config-store.test.js
// for settings persistence.
const assert = require('assert');
const fs = require('fs');
const { EventEmitter } = require('events');
const path = require('path');

const root = path.join(__dirname, '..');
const PortForwarder = require(path.join(root, 'src/main/adb/forward.js'));
const { getDeviceManager } = require(path.join(root, 'src/main/adb/device.js'));
const { getAdbManager } = require(path.join(root, 'src/main/adb/index.js'));

// Mirrors MAX_RESTART_ATTEMPTS in device.js
const MAX_RESTART_ATTEMPTS = 5;

// H3/M5: forward() takes over the local port from stale forwards instead of failing to bind
async function forwardTakesOverLocalPort() {
  const fw = new PortForwarder('adb');
  let forwards = [];   // what `adb forward --list` would report
  const calls = [];    // every adb invocation
  fw.listForwards = async () => forwards.slice();
  // Fake adb with AOSP semantics: `forward` rebinds an existing local port (any
  // serial) unless --no-rebind; `forward --remove` is per serial.
  fw._runAdb = async (args) => {
    calls.push(args.join(' '));
    const serial = args[1];
    if (args[3] === '--remove') {
      forwards = forwards.filter(f => !(f.serial === serial && f.local === args[4]));
    } else {
      const [local, remote] = [args[3], args[4]];
      forwards = forwards.filter(f => f.local !== local);
      forwards.push({ serial, local, remote });
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  // fresh
  assert.strictEqual(await fw.forward('usb-1', 7890, 7890), true);
  assert.deepStrictEqual(fw.activeForwards.get('usb-1'), [{ localPort: 7890, remotePort: 7890 }]);

  // identical forward left by a previous (crashed) run: reused without touching adb,
  // and since the port is ours it is removed again on disconnect instead of leaking
  const fw2 = new PortForwarder('adb');
  fw2.listForwards = fw.listForwards;
  fw2._runAdb = fw._runAdb;
  calls.length = 0;
  await fw2.forward('usb-1', 7890, 7890);
  assert.deepStrictEqual(calls, [], 'identical forward reused, no adb call');
  await fw2.removeForward('usb-1', 7890);
  assert.deepStrictEqual(forwards, [], 'adopted forward removed on disconnect');

  // same serial, different remote (leaked after a crash + config change): replaced, not rejected
  await fw.forward('usb-1', 7890, 7890);
  calls.length = 0;
  await fw.forward('usb-1', 7890, 7891);
  assert.deepStrictEqual(forwards, [{ serial: 'usb-1', local: 'tcp:7890', remote: 'tcp:7891' }]);
  assert.ok(!calls.some(c => c.includes('--remove')), 'rebind is one adb call, no separate remove');
  assert.strictEqual(fw.activeForwards.get('usb-1')[0].remotePort, 7891);

  // port still bound by another serial (Wi-Fi transport offline, same phone on USB)
  forwards = [{ serial: '192.168.1.5:5555', local: 'tcp:7890', remote: 'tcp:7890' }];
  await fw.forward('usb-1', 7890, 7890);
  assert.deepStrictEqual(forwards, [{ serial: 'usb-1', local: 'tcp:7890', remote: 'tcp:7890' }]);
  assert.strictEqual(fw.activeForwards.has('192.168.1.5:5555'), false);
}

// H2: removeForward with the device already gone must not throw and still targets the old serial
async function removeForwardWithoutDevice() {
  const m = getAdbManager();
  m.portForwarder = new PortForwarder('adb');
  const calls = [];
  m.portForwarder._runAdb = async (args) => { calls.push(args); return { code: 1, stdout: '', stderr: '' }; };
  m.initialized = true;

  assert.strictEqual(await m.removeForward(7890, 'gone-serial'), true);
  assert.deepStrictEqual(calls[0], ['-s', 'gone-serial', 'forward', '--remove', 'tcp:7890']);
  assert.strictEqual(await m.removeForward(7890), false, 'no serial to target');
  m.initialized = false;
  assert.strictEqual(await m.removeForward(7890, 'x'), false, 'not ready is not an error');
  m.initialized = true;
}

// M2: devices:updated only fires when the list actually changes (health-check poll safety)
async function updateDevicesEmitsOnChangeOnly() {
  const dm = getDeviceManager();
  let list = [{ id: 'a', type: 'device' }];
  dm._listDevicesViaAdbBinary = async () => (list === null ? null : list.slice());
  dm.client = null;
  let emits = 0;
  dm.on('devices:updated', () => emits++);

  await dm._updateDevices();                       // '' -> 'a:device'
  await dm._updateDevices();                       // unchanged
  list = null;                                     // adb failed (spawn error / timeout)
  await dm._updateDevices();                       // must keep last known, not announce a phantom unplug
  assert.deepStrictEqual(dm.getDevices(), [{ id: 'a', type: 'device' }]);
  list = [{ id: 'a', type: 'offline' }];
  await dm._updateDevices();                       // state change
  list = [];
  await dm._updateDevices();                       // unplugged

  assert.strictEqual(emits, 3);
  assert.deepStrictEqual(dm.getDevices(), []);
  assert.strictEqual(dm.getFirstDevice(), null);
}

// M1: failed server restarts count toward the cap and the give-up is reported once
async function restartGivesUpOnce() {
  const dm = getDeviceManager();
  dm._startAdbServer = async () => ({ ok: false, message: 'nope' });
  dm.client = null;
  dm.tracker = null;
  dm._serverRunning = false;
  dm._restartAttempts = 0;
  dm._gaveUp = false;
  let errors = 0;
  dm.on('server:error', () => errors++);

  for (let i = 0; i < MAX_RESTART_ATTEMPTS + 2; i++) await dm._handleServerRestart();

  assert.strictEqual(dm._restartAttempts, MAX_RESTART_ATTEMPTS, 'failures must not reset the counter');
  assert.strictEqual(dm._serverRunning, false, 'a failed start is not a recovery');
  assert.strictEqual(errors, 1, 'give-up emitted once, not on every tick');
}

// L3: _startTracking retires the previous tracker; a stale 'end' cannot clear the live one
async function trackingRetiresPrevious() {
  const dm = getDeviceManager();
  dm._trackingPending = null;
  dm.tracker = null;
  const trackers = [];
  dm.client = {
    trackDevices: async () => {
      // resolve on a later tick, like a real socket round trip, so callers can overlap
      await new Promise((resolve) => setImmediate(resolve));
      const t = new EventEmitter();
      t.end = async () => { t.ended = true; t.emit('end'); };
      trackers.push(t);
      return t;
    }
  };

  // Two overlapping starts (retry() twice) must yield a single tracker
  await Promise.all([dm._startTracking(), dm._startTracking()]);
  assert.strictEqual(trackers.length, 1, 'overlapping starts share one tracker');

  const first = dm.tracker;
  await dm._startTracking();

  assert.ok(first.ended, 'old tracker ended');
  assert.strictEqual(dm.tracker, trackers[1]);
  first.emit('end');
  assert.strictEqual(dm.tracker, trackers[1], 'stale end ignored');
  dm.tracker = null;
  dm.client = null;
}

const tests = {
  forwardTakesOverLocalPort,
  extractZipRoundTrip,
  removeForwardWithoutDevice,
  updateDevicesEmitsOnChangeOnly,
  restartGivesUpOnce,
  initRestartsRestartBudget,
  trackingRetiresPrevious,
  probeClassifiesPhoneSide,
  initWithoutAdbkitStaysUsable,
  devicePreference,
  socketClientProtocolRoundTrip
};

// CI fix: extraction uses tar/unzip via execFile, surfaces stderr, and the zip layout
// (top-level platform-tools/) lands where ensureAdbExists() looks.
async function extractZipRoundTrip() {
  const { execFileSync } = require('child_process');
  const { extractZip } = require(path.join(root, 'src/main/adb/download.js'));
  const os = require('os');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'extract-'));
  const layout = path.join(work, 'src', 'platform-tools');
  fs.mkdirSync(layout, { recursive: true });
  fs.writeFileSync(path.join(layout, 'adb'), '#!/bin/sh\n');
  const zipPath = path.join(work, 'platform-tools.zip');
  if (process.platform === 'win32') {
    execFileSync('tar', ['-a', '-cf', zipPath, 'platform-tools'], { cwd: path.join(work, 'src') });
  } else {
    execFileSync('zip', ['-qr', zipPath, 'platform-tools'], { cwd: path.join(work, 'src') });
  }

  // targetDir mirrors the caller: <parent>/platform-tools
  const targetDir = path.join(work, 'out', 'platform-tools');
  await extractZip(zipPath, targetDir);
  assert.ok(fs.existsSync(path.join(targetDir, 'adb')), 'adb lands in targetDir');

  // a failing tool must reject with the tool's stderr, not resolve as Expand-Archive did
  await assert.rejects(() => extractZip(path.join(work, 'missing.zip'), targetDir), /failed:/);
  fs.rmSync(work, { recursive: true, force: true });
}

// Review finding: retry() re-enters init(); a fresh init must restore the restart budget
async function initRestartsRestartBudget() {
  const dm = getDeviceManager();
  // Tracking is stubbed out: where adbkit is installed (CI) a real trackDevices()
  // would linger in _trackingPending and reject into the next test.
  const realStartTracking = dm._startTracking;
  Object.assign(dm, {
    _checkServerRunningWithRetry: async () => true,
    _startHealthCheck() {},
    _updateDevicesWithRetry: async () => [],
    _startTracking() {},
    _restartAttempts: 5,
    _gaveUp: true
  });
  await dm.init();
  dm._startTracking = realStartTracking;
  dm.client = null;
  assert.strictEqual(dm._serverRunning, true);
  assert.strictEqual(dm._restartAttempts, 0, 'init() must reset restart attempts');
  assert.strictEqual(dm._gaveUp, false, 'init() must clear the gave-up flag');
}

// M3: adbkit failed to load (client null) leaves forwarding usable. DeviceManager.init is
// stubbed because whether adbkit loads depends on the native usb addon being built.
async function initWithoutAdbkitStaysUsable() {
  const m = getAdbManager();
  const dm = m.deviceManager;
  const realInit = dm.init;
  dm.init = async () => { dm._serverRunning = true; dm.client = null; };
  m.initialized = false;
  await m.init();
  dm.init = realInit;
  assert.strictEqual(m.client, null);
  assert.strictEqual(m.isReady(), true, 'forwarding must not depend on adbkit');
  assert.ok(m.portForwarder, 'forwarder created from the adb binary path alone');
  m.initialized = false;
}

// Settings: terminal and clipboard sync follow the configured device while it is
// attached, else the first one (the tunnel itself refuses that fallback, see _pickDevice)
async function devicePreference() {
  const m = getAdbManager();
  const dm = m.deviceManager;
  dm.devices = [{ id: 'a', type: 'device' }, { id: 'b', type: 'device' }];
  m.preferredDeviceId = 'b';
  assert.strictEqual(m.getDevice().id, 'b');
  m.preferredDeviceId = 'gone';
  assert.strictEqual(m.getDevice().id, 'a', 'falls back to the first online device');
  m.preferredDeviceId = '';
  assert.strictEqual(m.getDevice().id, 'a');
  dm.devices = [];
  assert.strictEqual(m.getDevice(), null);
  m.preferredDeviceId = 'b';
  assert.strictEqual(await m.removeForward(7890), false, 'no device: nothing to target, no throw');
  m.preferredDeviceId = '';
}

// L1: probeTunnel tells apart alive proxy / nothing listening / silent / wrong protocol / dead port
async function probeClassifiesPhoneSide() {
  const { probeTunnel } = require(path.join(root, 'src/main/tunnel-probe.js'));
  const net = require('net');
  const sockets = new Set();
  const listen = (handler) => new Promise((resolve) => {
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      handler(socket);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const portOf = (server) => server.address().port;

  // HTTP proxy: answers CONNECT with a status line
  const httpServer = await listen((socket) => socket.once('data', () => socket.end('HTTP/1.1 200 Connection established\r\n\r\n')));
  assert.deepStrictEqual(await probeTunnel(portOf(httpServer), false), { tunnelAlive: true, proxyAlive: true, proxyReason: null });
  // ...but it is "wrong protocol" when the user configured SOCKS5
  assert.deepStrictEqual(await probeTunnel(portOf(httpServer), true), { tunnelAlive: true, proxyAlive: false, proxyReason: 'protocol' });

  // SOCKS5: answers the no-auth greeting with 05 00
  const socksServer = await listen((socket) => socket.once('data', (data) => {
    assert.deepStrictEqual([...data], [0x05, 0x01, 0x00], 'SOCKS5 greeting sent');
    socket.end(Buffer.from([0x05, 0x00]));
  }));
  assert.deepStrictEqual(await probeTunnel(portOf(socksServer), true), { tunnelAlive: true, proxyAlive: true, proxyReason: null });

  // adb accepts locally, phone port closed: socket closed without a byte
  const refusedServer = await listen((socket) => socket.destroy());
  assert.deepStrictEqual(await probeTunnel(portOf(refusedServer), false), { tunnelAlive: true, proxyAlive: false, proxyReason: 'refused' });

  // something accepts but never answers
  const silentServer = await listen(() => {});
  assert.deepStrictEqual(await probeTunnel(portOf(silentServer), false, 200), { tunnelAlive: true, proxyAlive: false, proxyReason: 'silent' });

  // nobody listening at all (forward gone)
  const deadServer = await listen(() => {});
  const deadPort = portOf(deadServer);
  await new Promise((resolve) => deadServer.close(resolve));
  assert.deepStrictEqual(await probeTunnel(deadPort, false, 200), { tunnelAlive: false, proxyAlive: false, proxyReason: null });

  // Teardown: destroy lingering connections first; server.close() alone waits for
  // them and, with an otherwise empty loop, Node exits before the callback fires.
  for (const socket of sockets) socket.destroy();
  for (const server of [httpServer, socksServer, refusedServer, silentServer]) server.close();
}

// Protocol round-trip over 127.0.0.1 Smartsocket without spawning adb.exe or loading adbkit/usb
async function socketClientProtocolRoundTrip() {
  const net = require('net');
  const { AdbSocketClient, encodeFrame } = require(path.join(root, 'src/main/adb/socket-client.js'));

  const sockets = new Set();
  const trackFrames = [];
  let trackIdx = 0;

  const writeLenFrame = (socket, str) => {
    const buf = Buffer.from(str, 'utf8');
    socket.write(Buffer.from(buf.length.toString(16).padStart(4, '0'), 'ascii'));
    if (buf.length) socket.write(buf);
  };

  const server = await new Promise((resolve) => {
    const srv = net.createServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));

      let buf = Buffer.alloc(0);
      let state = 'host';
      let selectedSerial = '';

      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 4) {
          if (state === 'interactive') {
            socket.write(buf);
            buf = Buffer.alloc(0);
            return;
          }
          const len = parseInt(buf.subarray(0, 4).toString('ascii'), 16);
          if (!Number.isFinite(len) || buf.length < 4 + len) return;
          const cmd = buf.subarray(4, 4 + len).toString('utf8');
          buf = buf.subarray(4 + len);

          if (cmd === 'host:version') {
            socket.write('OKAY');
            writeLenFrame(socket, '0029');
            socket.end();
          } else if (cmd === 'host:devices') {
            socket.write('OKAY');
            writeLenFrame(socket, 'usb-1\tdevice\n');
            socket.end();
          } else if (cmd === 'host:devices-l') {
            socket.write('OKAY');
            writeLenFrame(socket, 'usb-1 device product:p model:M transport_id:1\n');
            socket.end();
          } else if (cmd === 'host:list-forward') {
            socket.write('OKAY');
            writeLenFrame(socket, 'usb-1 tcp:7890 tcp:7890\n');
            socket.end();
          } else if (cmd.startsWith('host-serial:') && cmd.includes(':forward:')) {
            socket.write('OKAY');
            socket.end('OKAY');
          } else if (cmd.startsWith('host-serial:') && cmd.includes(':killforward:')) {
            socket.write('OKAY');
            socket.end('OKAY');
          } else if (cmd === 'host:track-devices') {
            socket.write('OKAY');
            for (const f of trackFrames) writeLenFrame(socket, f);
            trackIdx = trackFrames.length;
          } else if (cmd.startsWith('host:transport:')) {
            selectedSerial = cmd.slice('host:transport:'.length);
            socket.write('OKAY');
          } else if (cmd === 'reverse:forward:tcp:7895;tcp:7895' || cmd === 'reverse:killforward:tcp:7895') {
            socket.write('OKAY');
            socket.end('OKAY');
          } else if (cmd.startsWith('shell:')) {
            const shellCmd = cmd.slice('shell:'.length);
            socket.write('OKAY');
            if (!shellCmd) {
              state = 'interactive';
              socket.write(`welcome:${selectedSerial}\n`);
            } else if (shellCmd.includes('fail-cmd')) {
              socket.end('bad command\n__ADB_RC__:42\n');
            } else {
              socket.end(`ok:${selectedSerial}:${shellCmd.split(';')[0]}\n__ADB_RC__:0\n`);
            }
          } else {
            socket.write('FAIL');
            writeLenFrame(socket, `unknown cmd: ${cmd}`);
            socket.end();
          }
        }
      };
      socket.on('data', onData);
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv));
  });

  const client = new AdbSocketClient({ host: '127.0.0.1', port: server.address().port });
  assert.strictEqual(encodeFrame('host:version').toString('utf8'), '000chost:version');
  assert.strictEqual(await client.version(), 'Android Debug Bridge server protocol v41');
  assert.deepStrictEqual(await client.listDevices(), [{ id: 'usb-1', type: 'device' }]);
  assert.ok((await client.listDevices({ long: true })).includes('transport_id:1'));
  assert.strictEqual(await client.listForwards(), 'usb-1 tcp:7890 tcp:7890\n');
  assert.strictEqual(await client.forward('usb-1', 'tcp:7890', 'tcp:7890'), true);
  assert.strictEqual(await client.killForward('usb-1', 'tcp:7890'), true);
  assert.strictEqual(await client.reverseForward('usb-1', 'tcp:7895', 'tcp:7895'), true);
  assert.strictEqual(await client.killReverse('usb-1', 'tcp:7895'), true);

  // PortForwarder routes standard commands over socketClient without spawning adb binary
  const fw = new PortForwarder('nonexistent-adb', client);
  const vRes = await fw._runAdb(['version']);
  assert.strictEqual(vRes.stdout, 'Android Debug Bridge server protocol v41');
  const dRes = await fw._runAdb(['devices']);
  assert.ok(dRes.stdout.includes('usb-1\tdevice'));
  const shOk = await fw._runAdb(['-s', 'usb-1', 'shell', 'getprop']);
  assert.strictEqual(shOk.code, 0);
  assert.ok(shOk.stdout.includes('ok:usb-1:getprop'));
  const shFail = await fw._runAdb(['-s', 'usb-1', 'shell', 'fail-cmd'], { allowFailure: true });
  assert.strictEqual(shFail.code, 42);
  assert.strictEqual(shFail.stdout, 'bad command');

  // trackDevices emits add/end cleanly
  trackFrames.push('usb-1\tdevice\n');
  const tracker = await client.trackDevices();
  const added = await new Promise((resolve) => tracker.once('add', resolve));
  assert.deepStrictEqual(added, { id: 'usb-1', type: 'device' });
  const ended = new Promise((resolve) => tracker.once('end', () => resolve(true)));
  await tracker.end();
  assert.strictEqual(await ended, true);
  assert.ok(trackIdx >= 1);

  // openInteractiveShell streams bidirectional data cleanly
  const shellProc = await client.openInteractiveShell('usb-1');
  const got = await new Promise((resolve) => {
    let text = '';
    shellProc.stdout.on('data', (d) => {
      text += d.toString('utf8');
      if (text.includes('echo-back')) resolve(text);
    });
    shellProc.once('spawn', () => shellProc.stdin.write('echo-back'));
  });
  assert.ok(got.includes('welcome:usb-1') && got.includes('echo-back'));
  await new Promise((resolve) => {
    shellProc.once('close', resolve);
    shellProc.kill();
  });

  for (const s of sockets) s.destroy();
  await new Promise((resolve) => server.close(resolve));
}

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok -', name);
  }
})().catch(err => {
  console.error(err);
  process.exit(1);
});
