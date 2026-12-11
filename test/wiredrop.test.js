// Run: npm test. Verifies offline QR SVG generation + WireDrop loopback HTTP/SSE + image sharing + reverse sync.
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { generateQrMatrix, generateQrSvg } = require('../src/main/qr-svg');
const { WireDropManager } = require('../src/main/wiredrop');

function req(port, method, urlPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

async function testQrEncoder() {
  const m1 = generateQrMatrix('http://127.0.0.1:7895/?t=0123456789abcdef01234567');
  assert.ok(m1.version >= 1 && m1.version <= 6);
  assert.strictEqual(m1.size, m1.version * 4 + 17);
  // Finder pattern corner is dark, dark module (4*v+9, 8) is dark
  assert.strictEqual(m1.modules[0][0], 1);
  assert.strictEqual(m1.modules[0][6], 1);
  assert.strictEqual(m1.modules[4 * m1.version + 9][8], 1);

  const svg = generateQrSvg('http://127.0.0.1:7895/?t=0123456789abcdef01234567');
  assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  assert.ok(svg.includes(`viewBox="0 0 ${m1.size + 8} ${m1.size + 8}"`));
}

async function testWireDropLifecycle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wiredrop-test-'));
  const reverseCalls = [];
  const fakeAdb = {
    async reverseForward(rPort, lPort, serial) {
      reverseCalls.push({ op: 'forward', rPort, lPort, serial });
      return true;
    },
    async removeReverseForward(rPort, serial) {
      reverseCalls.push({ op: 'kill', rPort, serial });
      return true;
    }
  };

  const mgr = new WireDropManager({ dataDir: dir, adbManager: fakeAdb, port: 0, language: 'zh' });
  const port = await mgr.start(0);
  const state0 = mgr.getState();
  assert.strictEqual(state0.listening, true);
  assert.ok(state0.url.includes(`127.0.0.1:${port}/?t=${state0.token}`));
  assert.ok(state0.qrSvg.startsWith('<svg '));

  // Reverse sync + teardown
  assert.strictEqual(await mgr.syncReverse('usb-phone-1'), true);
  assert.strictEqual(mgr.getState().reverseActive, true);
  assert.strictEqual(reverseCalls[0].op, 'forward');

  // Unauthorized blocked
  const unauth = await req(port, 'GET', '/api/state');
  assert.strictEqual(unauth.status, 401);

  // Mobile page served with valid token
  const page = await req(port, 'GET', `/?t=${state0.token}`);
  assert.strictEqual(page.status, 200);
  assert.ok(page.body.toString('utf8').includes('WireDrop'));

  // Open SSE listener and verify PUT /api/text pushes event: state
  const sseText = await new Promise((resolve, reject) => {
    const r = http.get({ host: '127.0.0.1', port, path: `/api/events?t=${state0.token}` }, (res) => {
      assert.strictEqual(res.statusCode, 200);
      let buf = '';
      let sentPut = false;
      res.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (!sentPut && buf.includes('event: state')) {
          sentPut = true;
          req(port, 'PUT', `/api/text?t=${state0.token}`, {
            headers: { 'Content-Type': 'application/json' },
            body: Buffer.from(JSON.stringify({ text: 'hello via USB' }))
          }).catch(reject);
        } else if (buf.includes('hello via USB')) {
          r.destroy();
          resolve(buf);
        }
      });
    });
    r.on('error', (err) => {
      if (err.code !== 'ECONNRESET') reject(err);
    });
  });
  assert.ok(sseText.includes('hello via USB'));

  // Upload PNG image (raw binary) & reject unsupported MIME
  const badMime = await req(port, 'POST', `/api/images?t=${state0.token}`, {
    headers: { 'Content-Type': 'application/octet-stream' },
    body: Buffer.from('nope')
  });
  assert.strictEqual(badMime.status, 415);

  const fakePng = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const up = await req(port, 'POST', `/api/images?t=${state0.token}`, {
    headers: { 'Content-Type': 'image/png', 'X-File-Name': 'shot.png' },
    body: fakePng
  });
  assert.strictEqual(up.status, 201);
  const upJson = JSON.parse(up.body.toString('utf8'));
  assert.strictEqual(upJson.image.name, 'shot.png');

  const fetched = await req(port, 'GET', `/api/images/${upJson.image.id}?t=${state0.token}`);
  assert.strictEqual(fetched.status, 200);
  assert.deepStrictEqual(fetched.body, fakePng);
  assert.ok(mgr.getImageDataUrl(upJson.image.id).startsWith('data:image/png;base64,'));

  // Rotate token invalidates old token
  const rotated = mgr.rotateToken();
  assert.notStrictEqual(rotated.token, state0.token);
  const stale = await req(port, 'GET', `/api/state?t=${state0.token}`);
  assert.strictEqual(stale.status, 401);

  // Persistence check on reload before delete
  const reloaded = new WireDropManager({ dataDir: dir, adbManager: fakeAdb, port: 0 });
  assert.strictEqual(reloaded.getState().text, 'hello via USB');
  assert.strictEqual(reloaded.getState().images.length, 1);

  const del = await req(port, 'DELETE', `/api/images/${upJson.image.id}?t=${rotated.token}`);
  assert.strictEqual(del.status, 200);
  assert.strictEqual(mgr.getState().images.length, 0);

  await mgr.stop();
  assert.ok(reverseCalls.some((c) => c.op === 'kill' && c.serial === 'usb-phone-1'));
  fs.rmSync(dir, { recursive: true, force: true });
}

(async () => {
  await testQrEncoder();
  await testWireDropLifecycle();
  console.log('ok - wiredrop');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
