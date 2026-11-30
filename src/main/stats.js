// Traffic counters for the statistics panel, fed from the session's webRequest
// events. Bytes are what the headers say (content-length, upload bodies); a
// response without a length counts as 0 bytes. Pure counting, no electron here.
const HOSTS_KEPT = 8;
const MINUTES_KEPT = 30;

function minuteOf(ts) {
  return Math.floor(ts / 60000) * 60000;
}

class Stats {
  constructor() {
    this.reset();
  }

  reset() {
    this.startedAt = Date.now();
    this.requests = 0;
    this.cacheHits = 0;
    this.errors = 0;
    this.bytesDown = 0;
    this.bytesUp = 0;
    this.hosts = new Map(); // host -> { requests, bytes, errors }
    this.minutes = new Map(); // minute -> { requests, bytesDown, bytesUp, errors }
  }

  _host(url) {
    try {
      return new URL(url).host || 'other';
    } catch {
      return 'other';
    }
  }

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

  // onBeforeRequest: a request went out; uploadData carries its body, if any
  onRequest({ url, uploadData, ts = Date.now() }) {
    const up = (uploadData || []).reduce((n, part) => n + ((part.bytes && part.bytes.length) || 0), 0);
    this.requests += 1;
    this.bytesUp += up;
    const host = this.hosts.get(this._host(url)) || { requests: 0, bytes: 0, errors: 0 };
    host.requests += 1;
    host.bytes += up;
    this.hosts.set(this._host(url), host);
    const m = this._minute(ts);
    m.requests += 1;
    m.bytesUp += up;
  }

  // onResponseStarted: headers in; contentLength is what the server announced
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
    const minutes = [...this.minutes.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([minute, m]) => ({ minute, ...m }));
    const last = minutes[minutes.length - 1];
    const hosts = [...this.hosts.entries()]
      .map(([host, h]) => ({ host, ...h }))
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, HOSTS_KEPT);
    return {
      startedAt: this.startedAt,
      uptimeMs: now - this.startedAt,
      requests: this.requests,
      cacheHits: this.cacheHits,
      errors: this.errors,
      bytesDown: this.bytesDown,
      bytesUp: this.bytesUp,
      thisMinute: last && last.minute === minuteOf(now) ? last : { requests: 0, bytesDown: 0, bytesUp: 0, errors: 0 },
      minutes,
      hosts
    };
  }
}

// contentLength reads a response's Content-Length out of webRequest's headers
// (an object of lower-cased names to arrays, or an array of {name, value}).
function contentLengthOf(headers) {
  if (!headers) return 0;
  let value;
  if (Array.isArray(headers)) {
    const h = headers.find((x) => String(x.name).toLowerCase() === 'content-length');
    value = h && h.value;
  } else {
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-length');
    value = key && (Array.isArray(headers[key]) ? headers[key][0] : headers[key]);
  }
  return Number(value) || 0;
}

module.exports = { Stats, contentLengthOf, minuteOf };
