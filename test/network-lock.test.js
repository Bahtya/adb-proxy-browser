// Run: npm test. Verifies Zero-NIC / ADB-Tunnel-Only network lockdown.
const assert = require('assert');
const dgram = require('dgram');
const dns = require('dns');
const fs = require('fs');
const net = require('net');
const path = require('path');
const {
  BLACKHOLE_PROXY_RULES,
  CHROMIUM_LOCKDOWN_SWITCHES,
  ADB_MDNS_LOCKDOWN_ENV,
  getLockedAdbEnv,
  isStrictLoopback,
  isNetworkAdbSerial,
  validateAdbArgs,
  buildLockedProxyRules,
  isBlockedBrowserTargetUrl,
  installProcessNetworkLock
} = require('../src/main/network-lock');
const { downloadPlatformTools } = require('../src/main/adb/download');
const TerminalManager = require('../src/main/terminal');
const { EventEmitter } = require('events');

installProcessNetworkLock();

async function testValidationHelpers() {
  assert.strictEqual(isStrictLoopback('127.0.0.1'), true);
  assert.strictEqual(isStrictLoopback('localhost'), false);
  assert.strictEqual(isStrictLoopback('0.0.0.0'), false);
  assert.strictEqual(isStrictLoopback('::1'), false);
  assert.strictEqual(isStrictLoopback('8.8.8.8'), false);

  assert.strictEqual(isNetworkAdbSerial('192.168.1.5:5555'), true);
  assert.strictEqual(isNetworkAdbSerial('[fe80::1]:5555'), true);
  assert.strictEqual(isNetworkAdbSerial('adb-123._adb-tls-connect._tcp'), true);
  assert.strictEqual(isNetworkAdbSerial('usb-1'), false);
  assert.strictEqual(isNetworkAdbSerial('3A121FDJG00482'), false);

  assert.throws(() => validateAdbArgs(['connect', '192.168.1.5:5555']), /ERR_NETWORK_LOCKED|prohibited/);
  assert.throws(() => validateAdbArgs(['pair', '192.168.1.5:37111']), /prohibited/);
  assert.throws(() => validateAdbArgs(['tcpip', '5555']), /prohibited/);
  assert.throws(() => validateAdbArgs(['mdns', 'check']), /prohibited/);
  assert.throws(() => validateAdbArgs(['-a', 'nodaemon', 'server']), /prohibited/);
  assert.throws(() => validateAdbArgs(['-H', '192.168.1.2', 'devices']), /prohibited/);
  assert.throws(() => validateAdbArgs(['-s', '192.168.1.5:5555', 'shell']), /prohibited/);
  validateAdbArgs(['-H', '127.0.0.1', '-s', '3A121FDJG00482', 'forward', 'tcp:7890', 'tcp:7890']);
  validateAdbArgs(['devices']);

  assert.strictEqual(
    buildLockedProxyRules({ connected: false, proxyType: 'http', localPort: 7890, hasActiveForward: true }),
    BLACKHOLE_PROXY_RULES
  );
  assert.strictEqual(
    buildLockedProxyRules({ connected: true, proxyType: 'http', localPort: 7890, hasActiveForward: false }),
    BLACKHOLE_PROXY_RULES
  );
  assert.strictEqual(
    buildLockedProxyRules({ connected: true, proxyType: 'http', localPort: 7890, socksLocalPort: 7891, hasActiveForward: true }),
    'http=http://127.0.0.1:7890;https=http://127.0.0.1:7890;socks=socks5://127.0.0.1:7891'
  );

  assert.strictEqual(isBlockedBrowserTargetUrl('http://127.0.0.1:8787/mcp'), true);
  assert.strictEqual(isBlockedBrowserTargetUrl('http://localhost:9222/json'), true);
  assert.strictEqual(isBlockedBrowserTargetUrl('http://[::1]:7890/'), true);
  assert.strictEqual(isBlockedBrowserTargetUrl('http://0.0.0.0:8080/'), true);
  assert.strictEqual(isBlockedBrowserTargetUrl('https://github.com/'), false);
  assert.strictEqual(isBlockedBrowserTargetUrl('file:///app/index.html'), false);
}

async function testTcpAndServerLock() {
  // Non-127.0.0.1 listen must throw immediately
  const badSrv = net.createServer();
  assert.throws(() => badSrv.listen(0, '0.0.0.0'), (err) => err.code === 'ERR_NETWORK_LOCKED');
  assert.throws(() => badSrv.listen({ port: 0, host: '::' }), (err) => err.code === 'ERR_NETWORK_LOCKED');

  // Default listen forces 127.0.0.1
  const srv = net.createServer((s) => s.end('ok'));
  await new Promise((resolve) => srv.listen(0, resolve));
  assert.strictEqual(srv.address().address, '127.0.0.1');

  // Connecting to 127.0.0.1 succeeds
  const got = await new Promise((resolve, reject) => {
    const c = net.connect(srv.address().port, '127.0.0.1');
    let buf = '';
    c.on('data', (d) => { buf += d.toString(); });
    c.on('end', () => resolve(buf));
    c.on('error', reject);
  });
  assert.strictEqual(got, 'ok');
  await new Promise((resolve) => srv.close(resolve));

  // Connecting to WAN / LAN / localhost / omitted host is blocked
  for (const targetHost of ['8.8.8.8', '192.168.1.1', 'example.com', 'localhost', undefined]) {
    const err = await new Promise((resolve) => {
      const s = net.connect({ port: 80, host: targetHost });
      s.on('error', resolve);
      s.on('connect', () => resolve(new Error('should not connect')));
    });
    assert.strictEqual(err.code, 'ERR_NETWORK_LOCKED', `Expected ERR_NETWORK_LOCKED for ${targetHost}`);
  }
}

async function testUdpDnsAndDownloadLock() {
  const udp = dgram.createSocket('udp4');
  const udpErr = await new Promise((resolve) => {
    udp.send(Buffer.from('hi'), 53, '8.8.8.8', resolve);
  });
  assert.strictEqual(udpErr.code, 'ERR_NETWORK_LOCKED');
  await new Promise((resolve) => udp.close(resolve));

  const dnsErr = await new Promise((resolve) => {
    dns.lookup('example.com', (err) => resolve(err));
  });
  assert.strictEqual(dnsErr.code, 'ERR_NETWORK_LOCKED');

  const loopIp = await new Promise((resolve, reject) => {
    dns.lookup('127.0.0.1', (err, addr) => (err ? reject(err) : resolve(addr)));
  });
  assert.strictEqual(loopIp, '127.0.0.1');

  await assert.rejects(() => dns.promises.lookup('example.com'), (err) => err.code === 'ERR_NETWORK_LOCKED');
  await assert.rejects(() => downloadPlatformTools(), (err) => err.code === 'ERR_NETWORK_LOCKED');
}

async function testAdbMdnsEnv() {
  const switchNames = new Set(CHROMIUM_LOCKDOWN_SWITCHES.map(([name]) => name));
  for (const requiredSwitch of ['host-resolver-rules', 'disable-quic', 'disable-background-networking', 'disable-component-update', 'disable-domain-reliability', 'no-pings']) {
    assert.ok(switchNames.has(requiredSwitch), `Missing Chromium lockdown switch: ${requiredSwitch}`);
  }

  assert.deepStrictEqual(ADB_MDNS_LOCKDOWN_ENV, {
    ADB_MDNS: '0',
    ADB_MDNS_OPENSCREEN: '0',
    ADB_MDNS_AUTO_CONNECT: ''
  });

  const merged = getLockedAdbEnv({
    ADB_MDNS: '1',
    ADB_MDNS_OPENSCREEN: '1',
    ADB_MDNS_AUTO_CONNECT: 'foo',
    KEEP: '1'
  });
  assert.strictEqual(merged.ADB_MDNS, '0');
  assert.strictEqual(merged.ADB_MDNS_OPENSCREEN, '0');
  assert.strictEqual(merged.ADB_MDNS_AUTO_CONNECT, '');
  assert.strictEqual(merged.KEEP, '1');

  assert.strictEqual(process.env.ADB_MDNS, '0');
  assert.strictEqual(process.env.ADB_MDNS_OPENSCREEN, '0');
  assert.strictEqual(process.env.ADB_MDNS_AUTO_CONNECT, '');

  const seenEnvs = [];
  const fakeSpawn = (cmd, args, opts) => {
    seenEnvs.push({ cmd, env: opts && opts.env });
    const proc = new EventEmitter();
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.stdin = { writable: true, write() {}, end() {} };
    proc.kill = () => {};
    process.nextTick(() => {
      proc.emit('spawn');
      proc.emit('close', 0);
    });
    return proc;
  };

  const fakeAdb = {
    getDevice: () => ({ id: 'usb-1', type: 'device' }),
    getAdbPath: () => 'adb.exe'
  };

  const tm = new TerminalManager(fakeAdb, fakeSpawn);
  const tid = await tm.create({ mode: 'adb' });
  await tm.close(tid);

  assert.strictEqual(seenEnvs.length, 1);
  for (const call of seenEnvs) {
    assert.ok(call.env, 'spawn must receive env');
    assert.strictEqual(call.env.ADB_MDNS, '0');
    assert.strictEqual(call.env.ADB_MDNS_OPENSCREEN, '0');
    assert.strictEqual(call.env.ADB_MDNS_AUTO_CONNECT, '');
  }
}

async function testWebviewUsesDefaultLockedSession() {
  const appJs = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  assert.strictEqual(/setAttribute\(\s*['"]partition['"]/.test(appJs), false, '<webview> must inherit default session instead of an isolated partition');
}

(async () => {
  await testValidationHelpers();
  await testTcpAndServerLock();
  await testUdpDnsAndDownloadLock();
  await testAdbMdnsEnv();
  await testWebviewUsesDefaultLockedSession();
  console.log('ok - network-lock');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
