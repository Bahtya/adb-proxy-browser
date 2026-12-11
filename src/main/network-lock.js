// Strict Zero-NIC / ADB-Tunnel-Only Network Lockdown.
// Guarantees that neither Node.js nor Chromium can open direct NIC sockets,
// perform OS DNS lookups, use non-proxied UDP/WebRTC/QUIC, or connect to
// wireless ADB devices. Only 127.0.0.1 loopback (backed by USB ADB forward)
// is permitted.
const net = require('net');
const dgram = require('dgram');
const dns = require('dns');

const STRICT_LOOPBACK_HOST = '127.0.0.1';
// RFC 1700 Discard port on 127.0.0.1: refuses/drops immediately without touching any NIC.
const BLACKHOLE_PROXY_RULES = 'http=127.0.0.1:9;https=127.0.0.1:9;socks=127.0.0.1:9';
const STRICT_PROXY_BYPASS_RULES = '<-loopback>';

const CHROMIUM_LOCKDOWN_SWITCHES = [
  ['host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
  ['force-webrtc-ip-handling-policy', 'disable_non_proxied_udp'],
  ['enforce-webrtc-ip-permission-check', ''],
  ['disable-quic', ''],
  ['disable-background-networking', ''],
  ['disable-component-update', ''],
  ['disable-domain-reliability', ''],
  ['no-pings', ''],
  ['dns-over-https-mode', 'off'],
  ['disable-features', 'DnsOverHttps,NetworkTimeServiceQuerying,OptimizationHints,MediaRouter,DialMediaRouteProvider,WebRtcHideLocalIpsWithMdns,SpareRendererForSitePerProcess,BackForwardCache,AudioServiceOutOfProcess,CalculateNativeWinOcclusion,Translate,AutofillServerCommunication']
];

const ADB_MDNS_LOCKDOWN_ENV = Object.freeze({
  ADB_MDNS: '0',
  ADB_MDNS_OPENSCREEN: '0',
  ADB_MDNS_AUTO_CONNECT: ''
});

function getLockedAdbEnv(baseEnv = process.env) {
  return { ...baseEnv, ...ADB_MDNS_LOCKDOWN_ENV };
}

let processLockInstalled = false;

function createLockError(detail) {
  const err = new Error(`Network lockdown: ${detail}`);
  err.code = 'ERR_NETWORK_LOCKED';
  return err;
}

const isStrictLoopback = (host) => host === STRICT_LOOPBACK_HOST;
const isNetworkAdbSerial = (serial) => Boolean(serial && typeof serial === 'string' && (/^(\[[^\]]+\]|[^:\s]+):\d+$/.test(serial.trim()) || /_adb[.-]|_tcp\b/i.test(serial.trim())));
const FORBIDDEN_ADB_SUBCOMMANDS = new Set(['connect', 'pair', 'tcpip', 'mdns']);

function validateAdbArgs(args = []) {
  const list = Array.isArray(args) ? args.map(String) : [];
  for (let i = 0; i < list.length; i++) {
    const t = list[i];
    if (t === '-a') throw createLockError('adb "-a" (listen on all interfaces) is prohibited');
    if (t === '-H' || (t.startsWith('-H') && t.length > 2)) {
      const host = t === '-H' ? list[++i] : t.slice(2);
      if (!isStrictLoopback(host)) throw createLockError(`adb remote host "${host || ''}" is prohibited; only 127.0.0.1 is allowed`);
      continue;
    }
    if (t === '-s' && i + 1 < list.length) {
      if (isNetworkAdbSerial(list[++i])) throw createLockError(`network/wireless ADB serial "${list[i]}" is prohibited; use USB`);
      continue;
    }
    if (!t.startsWith('-') && FORBIDDEN_ADB_SUBCOMMANDS.has(t.toLowerCase())) {
      throw createLockError(`adb "${t}" is prohibited under USB-only ADB lockdown`);
    }
  }
}

const isValidPort = (p) => Number.isInteger(p) && p >= 1 && p <= 65535;

function buildLockedProxyRules({ connected, proxyType, localPort, socksLocalPort, hasActiveForward } = {}) {
  if (!connected || !hasActiveForward || !isValidPort(localPort)) return BLACKHOLE_PROXY_RULES;
  const main = `${proxyType === 'socks5' ? 'socks5' : 'http'}://${STRICT_LOOPBACK_HOST}:${localPort}`;
  const fallback = isValidPort(socksLocalPort) ? `socks5://${STRICT_LOOPBACK_HOST}:${socksLocalPort}` : main;
  return `http=${main};https=${main};socks=${fallback}`;
}

function isBlockedBrowserTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return true;
  let parsed;
  try { parsed = new URL(rawUrl); } catch { return true; }
  if (['file:', 'data:', 'about:', 'blob:'].includes(parsed.protocol)) return false;
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return true;
  const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '0.0.0.0' || h === '::' || h === '::1' || h.startsWith('127.') || h.endsWith('.localhost');
}

const isIpcPathTarget = (first) => (typeof first === 'string' && first.length > 0 && !/^\d+$/.test(first)) || Boolean(first && typeof first === 'object' && first.path && !first.port);

function installProcessNetworkLock({ netModule = net, dgramModule = dgram, dnsModule = dns } = {}) {
  Object.assign(process.env, ADB_MDNS_LOCKDOWN_ENV);
  const isDefault = netModule === net && dgramModule === dgram && dnsModule === dns;
  if (processLockInstalled && isDefault) return;
  if (isDefault) processLockInstalled = true;

  const failAsync = (fn, err) => process.nextTick(() => fn(err));

  const origConnect = netModule.Socket.prototype.connect;
  netModule.Socket.prototype.connect = function (...args) {
    const norm = Array.isArray(args[0]) ? args[0] : args;
    const first = norm[0];
    if (isIpcPathTarget(first)) return origConnect.apply(this, args);
    const host = (first && typeof first === 'object') ? first.host : (typeof norm[1] === 'string' ? norm[1] : undefined);
    if (!isStrictLoopback(host)) {
      failAsync((e) => this.destroy(e), createLockError(`outbound TCP to "${host || 'unspecified'}" is prohibited (only 127.0.0.1 allowed)`));
      return this;
    }
    return origConnect.apply(this, args);
  };

  const origListen = netModule.Server.prototype.listen;
  netModule.Server.prototype.listen = function (...args) {
    const first = args[0];
    if (isIpcPathTarget(first)) return origListen.apply(this, args);
    if (first && typeof first === 'object') {
      if (first.host !== undefined && !isStrictLoopback(first.host)) throw createLockError(`server bind on "${first.host}" is prohibited (only 127.0.0.1 allowed)`);
      return origListen.apply(this, first.host === undefined ? [{ ...first, host: STRICT_LOOPBACK_HOST }, ...args.slice(1)] : args);
    }
    if (typeof args[1] === 'string') {
      if (!isStrictLoopback(args[1])) throw createLockError(`server bind on "${args[1]}" is prohibited (only 127.0.0.1 allowed)`);
      return origListen.apply(this, args);
    }
    return origListen.apply(this, [first, STRICT_LOOPBACK_HOST, ...args.slice(1)]);
  };

  const origDgramSend = dgramModule.Socket.prototype.send;
  dgramModule.Socket.prototype.send = function (...args) {
    const cb = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : null;
    let address = null;
    if (typeof args[0] !== 'number' && typeof args[1] === 'number') {
      address = typeof args[2] === 'number' && typeof args[3] === 'number'
        ? (typeof args[4] === 'string' ? args[4] : null)
        : (typeof args[2] === 'string' ? args[2] : null);
    }
    if ((address !== null && !isStrictLoopback(address)) || (address === null && typeof args[1] === 'number')) {
      const msg = address !== null ? `outbound UDP to "${address}" is prohibited` : 'outbound UDP without explicit 127.0.0.1 target is prohibited';
      failAsync((e) => (cb ? cb(e) : this.emit('error', e)), createLockError(msg));
      return;
    }
    return origDgramSend.apply(this, args);
  };

  const origDgramConnect = dgramModule.Socket.prototype.connect;
  dgramModule.Socket.prototype.connect = function (port, ...rest) {
    const address = typeof rest[0] === 'string' ? rest[0] : null;
    const cb = typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1] : null;
    if (!isStrictLoopback(address)) {
      failAsync((e) => (cb ? cb(e) : this.emit('error', e)), createLockError(`UDP connect to "${address || 'unspecified'}" is prohibited`));
      return;
    }
    return origDgramConnect.call(this, port, ...rest);
  };

  dnsModule.lookup = function (hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'object' && options !== null ? options : {};
    if (isStrictLoopback(hostname)) {
      return process.nextTick(() => (opts.all ? cb(null, [{ address: STRICT_LOOPBACK_HOST, family: 4 }]) : cb(null, STRICT_LOOPBACK_HOST, 4)));
    }
    failAsync(cb, createLockError(`OS DNS lookup for "${hostname}" is prohibited`));
  };

  const dnsMethods = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'lookupService'];
  for (const m of dnsMethods) {
    if (typeof dnsModule[m] === 'function') {
      dnsModule[m] = (...args) => {
        const cb = args[args.length - 1];
        if (typeof cb === 'function') failAsync(cb, createLockError(`OS DNS ${m} is prohibited`));
      };
    }
  }
  if (dnsModule.promises) {
    dnsModule.promises.lookup = async (hostname, opts) => {
      if (isStrictLoopback(hostname)) return opts && opts.all ? [{ address: STRICT_LOOPBACK_HOST, family: 4 }] : { address: STRICT_LOOPBACK_HOST, family: 4 };
      throw createLockError(`OS DNS lookup for "${hostname}" is prohibited`);
    };
    for (const m of dnsMethods) {
      if (typeof dnsModule.promises[m] === 'function') dnsModule.promises[m] = async () => { throw createLockError(`OS DNS ${m} is prohibited`); };
    }
  }
}

module.exports = {
  STRICT_LOOPBACK_HOST, BLACKHOLE_PROXY_RULES, STRICT_PROXY_BYPASS_RULES,
  CHROMIUM_LOCKDOWN_SWITCHES, ADB_MDNS_LOCKDOWN_ENV, getLockedAdbEnv,
  createLockError, isStrictLoopback, isNetworkAdbSerial, validateAdbArgs,
  buildLockedProxyRules, isBlockedBrowserTargetUrl, installProcessNetworkLock
};
