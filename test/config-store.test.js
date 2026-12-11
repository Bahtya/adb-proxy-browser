// Run: npm test. Settings persistence (<userData>/config.json) and its validation.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createConfigStore, sanitize, DEFAULTS } = require('../src/main/config-store');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'config-store-'));
const file = path.join(dir, 'config.json');
const store = createConfigStore(file);

// No file yet (first launch): defaults, and nothing is written until save()
assert.deepStrictEqual(store.load(), DEFAULTS);
assert.strictEqual(fs.existsSync(file), false);

// Round trip of everything the Settings dialog can set
const saved = { ...DEFAULTS, localPort: 7000, remotePort: 7001, proxyType: 'socks5', deviceId: 'abc', sshPort: 2200, sshRemotePort: 2201, socksPort: 7891, wireDropPort: 7905, language: 'en', theme: 'light', sidebarCollapsed: true, terminalDockPos: 'bottom' };
store.save(saved);
assert.deepStrictEqual(store.load(), saved);

// Garbage never reaches adb or the proxy URL: out-of-range / non-numeric ports,
// unknown proxy type, wrong types for deviceId, wireDropPort, and language
assert.deepStrictEqual(sanitize({ localPort: 99999, remotePort: 'x', sshPort: null, sshRemotePort: 1.5, wireDropPort: 70000, language: 'fr', proxyType: 'ftp', deviceId: 7, socksPort: 70000, theme: 'neon', sidebarCollapsed: 'yes', terminalDockPos: 'left' }), DEFAULTS);
assert.strictEqual(sanitize({ socksPort: 7891 }).socksPort, 7891, 'a SOCKS5 port is kept');
assert.strictEqual(sanitize({ socksPort: 0 }).socksPort, 0, '0 means no second channel');
// numeric strings from a form field are fine
assert.strictEqual(sanitize({ sshPort: '22' }).sshPort, 22);

// A corrupted file means defaults, not a crash on startup
fs.writeFileSync(file, '{not json');
assert.deepStrictEqual(store.load(), DEFAULTS);

// Only known keys are ever written
store.save({ localPort: 1, evil: 'x' });
assert.deepStrictEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), Object.keys(DEFAULTS));

fs.rmSync(dir, { recursive: true, force: true });
console.log('ok - config store');
