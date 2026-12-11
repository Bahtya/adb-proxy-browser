const HOSTS_KEPT = 8;
const MINUTES_KEPT = 30;
const minuteOf = (ts) => Math.floor(ts / 60000) * 60000;

class Stats {
  constructor() { this.reset(); }

  reset() {
    Object.assign(this, { startedAt: Date.now(), requests: 0, cacheHits: 0, errors: 0, bytesDown: 0, bytesUp: 0, hosts: new Map(), minutes: new Map() });
  }

  _host(url) { try { return new URL(url).host || 'other'; } catch { return 'other'; } }

  _minute(ts) {
    const key = minuteOf(ts);
    let m = this.minutes.get(key);
    if (!m) {
      m = { requests: 0, bytesDown: 0, bytesUp: 0, errors: 0 };
      this.minutes.set(key, m);
      if (this.minutes.size > MINUTES_KEPT) this.minutes.delete(Math.min(...this.minutes.keys()));
    }
    return m;
  }

  onRequest({ url, uploadData, ts = Date.now() }) {
    const up = (uploadData || []).reduce((n, part) => n + ((part.bytes && part.bytes.length) || 0), 0);
    const key = this._host(url);
    const host = this.hosts.get(key) || { requests: 0, bytes: 0, errors: 0 };
    this.requests += 1; this.bytesUp += up;
    host.requests += 1; host.bytes += up;
    this.hosts.set(key, host);
    const m = this._minute(ts);
    m.requests += 1; m.bytesUp += up;
  }

  onResponse({ url, contentLength, fromCache, ts = Date.now() }) {
    const down = Number(contentLength) || 0;
    this.bytesDown += down;
    if (fromCache) this.cacheHits += 1;
    const host = this.hosts.get(this._host(url));
    if (host) host.bytes += down;
    this._minute(ts).bytesDown += down;
  }

  onError({ url, ts = Date.now() }) {
    this.errors += 1;
    const host = this.hosts.get(this._host(url));
    if (host) host.errors += 1;
    this._minute(ts).errors += 1;
  }

  snapshot(now = Date.now()) {
    const minutes = [...this.minutes.entries()].sort((a, b) => a[0] - b[0]).map(([minute, m]) => ({ minute, ...m }));
    const last = minutes[minutes.length - 1];
    const hosts = [...this.hosts.entries()].map(([host, h]) => ({ host, ...h })).sort((a, b) => b.bytes - a.bytes).slice(0, HOSTS_KEPT);
    return {
      startedAt: this.startedAt, uptimeMs: now - this.startedAt,
      requests: this.requests, cacheHits: this.cacheHits, errors: this.errors, bytesDown: this.bytesDown, bytesUp: this.bytesUp,
      thisMinute: last && last.minute === minuteOf(now) ? last : { requests: 0, bytesDown: 0, bytesUp: 0, errors: 0 },
      minutes, hosts
    };
  }
}

function contentLengthOf(headers) {
  if (!headers) return 0;
  let value;
  if (Array.isArray(headers)) value = (headers.find((x) => String(x.name).toLowerCase() === 'content-length') || {}).value;
  else {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-length');
    value = key && (Array.isArray(headers[key]) ? headers[key][0] : headers[key]);
  }
  return Number(value) || 0;
}

module.exports = { Stats, contentLengthOf, minuteOf };
