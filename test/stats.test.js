// Run: npm test. Traffic counters for the statistics panel.
const assert = require('assert');
const { Stats, contentLengthOf, minuteOf } = require('../src/main/stats');

const buf = (s) => ({ bytes: Buffer.from(s) });

function countsRequestsBytesHostsAndErrors() {
  const s = new Stats();
  const t0 = 1_700_000_000_000; // any moment
  s.startedAt = t0;
  s.onRequest({ url: 'https://a.example/page', uploadData: [buf('12345')], ts: t0 });
  s.onResponse({ url: 'https://a.example/page', contentLength: 1000, fromCache: false, ts: t0 + 5 });
  s.onRequest({ url: 'https://b.example/x', ts: t0 + 10 });
  s.onResponse({ url: 'https://b.example/x', contentLength: 300, fromCache: true, ts: t0 + 15 });
  s.onRequest({ url: 'https://a.example/missing', ts: t0 + 20 });
  s.onError({ url: 'https://a.example/missing', ts: t0 + 25 });
  s.onRequest({ url: 'wss://sockets.example/live', ts: t0 + 30 }); // no length: 0 bytes
  s.onResponse({ url: 'wss://sockets.example/live', contentLength: 0, fromCache: false, ts: t0 + 30 });

  const snap = s.snapshot(t0 + 40);
  assert.strictEqual(snap.requests, 4);
  assert.strictEqual(snap.bytesUp, 5);
  assert.strictEqual(snap.bytesDown, 1300);
  assert.strictEqual(snap.cacheHits, 1);
  assert.strictEqual(snap.errors, 1);
  assert.deepStrictEqual(snap.hosts.map((h) => h.host), ['a.example', 'b.example', 'sockets.example'], 'sorted by bytes');
  assert.deepStrictEqual(snap.hosts[0], { host: 'a.example', requests: 2, bytes: 1005, errors: 1 });
  assert.deepStrictEqual(snap.thisMinute, { minute: minuteOf(t0), requests: 4, bytesDown: 1300, bytesUp: 5, errors: 1 });
  assert.strictEqual(snap.uptimeMs, 40);
}

function keepsThirtyMinutes() {
  const s = new Stats();
  const t0 = 1_700_000_000_000;
  for (let i = 0; i < 35; i++) s.onRequest({ url: 'https://a.example/', ts: t0 + i * 60000 });
  const snap = s.snapshot(t0 + 34 * 60000);
  assert.strictEqual(snap.minutes.length, 30);
  assert.strictEqual(snap.minutes[0].minute, minuteOf(t0 + 5 * 60000), 'the oldest are dropped');
  assert.strictEqual(snap.minutes[29].requests, 1);
}

function resetsAndTopHosts() {
  const s = new Stats();
  for (let i = 0; i < 12; i++) {
    s.onRequest({ url: `https://h${i}.example/` });
    s.onResponse({ url: `https://h${i}.example/`, contentLength: i * 100 });
  }
  assert.strictEqual(s.snapshot().hosts.length, 8, 'top 8 kept');
  assert.strictEqual(s.snapshot().hosts[0].host, 'h11.example');
  s.reset();
  const snap = s.snapshot();
  assert.strictEqual(snap.requests, 0);
  assert.deepStrictEqual(snap.hosts, []);
  assert.deepStrictEqual(snap.minutes, []);
  assert.deepStrictEqual(snap.thisMinute, { requests: 0, bytesDown: 0, bytesUp: 0, errors: 0 });
}

function readsContentLengthFromEitherHeaderShape() {
  assert.strictEqual(contentLengthOf({ 'content-length': ['2048'] }), 2048);
  assert.strictEqual(contentLengthOf({ 'Content-Length': '9' }), 9);
  assert.strictEqual(contentLengthOf([{ name: 'Content-Length', value: '42' }]), 42);
  assert.strictEqual(contentLengthOf({}), 0);
  assert.strictEqual(contentLengthOf(undefined), 0);
  assert.strictEqual(contentLengthOf([{ name: 'x', value: '1' }]), 0);
}

const tests = { countsRequestsBytesHostsAndErrors, keepsThirtyMinutes, resetsAndTopHosts, readsContentLengthFromEitherHeaderShape };

(async () => {
  for (const [name, fn] of Object.entries(tests)) {
    await fn();
    console.log('ok -', name);
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
