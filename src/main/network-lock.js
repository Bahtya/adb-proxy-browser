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
  ['disable-features', 'DnsOverHttps,NetworkTimeServiceQuerying,OptimizationHints,MediaRouter,DialMediaRouteProvider,WebRtcHideLocalIpsWithMdns']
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

function isStrictLoopback(host) {
  return host === STRICT_LOOPBACK_HOST;
}

function isNetworkAdbSerial(serial) {
  if (!serial || typeof serial !== 'string') return false;
  const s = serial.trim();
  if (/^(\[[^\]]+\]|[^:\s]+):\d+$/.test(s)) return true;
  if (/_adb[.-]|_tcp\b/i.test(s)) return true;
  return false;
}

const FORBIDDEN_ADB_SUBCOMMANDS = new Set(['connect', 'pair', 'tcpip', 'mdns']);

function validateAdbArgs(args = []) {
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  for (let i = 0; i < list.length; i++) {
    const token = list[i];
    if (token === '-a') {
      throw createLockError('adb "-a" (listen on all interfaces) is prohibited');
    }
    if (token === '-H') {
      const host = list[i + 1];
      if (!isStrictLoopback(host)) {
        throw createLockError(`adb remote host "${host || ''}" is prohibited; only 127.0.0.1 is allowed`);
      }
      i += 1;
      continue;
    }
    if (token.startsWith('-H') && token.length > 2) {
      const host = token.slice(2);
      if (!isStrictLoopback(host)) {
        throw createLockError(`adb remote host "${host}" is prohibited; only 127.0.0.1 is allowed`);
      }
      continue;
    }
    if (token === '-s' && i + 1 < list.length) {
      if (isNetworkAdbSerial(list[i + 1])) {
        throw createLockError(`network/wireless ADB serial "${list[i + 1]}" is prohibited; use USB`);
      }
      i += 1;
      continue;
    }
    if (!token.startsWith('-') && FORBIDDEN_ADB_SUBCOMMANDS.has(token.toLowerCase())) {
      throw createLockError(`adb "${token}" is prohibited under USB-only ADB lockdown`);
    }
  }
}

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function buildLockedProxyRules({ connected, proxyType, localPort, socksLocalPort, hasActiveForward } = {}) {
  if (!connected || !hasActiveForward || !isValidPort(localPort)) {
    return BLACKHOLE_PROXY_RULES;
  }
  const scheme = proxyType === 'socks5' ? 'socks5' : 'http';
  const main = `${scheme}://${STRICT_LOOPBACK_HOST}:${localPort}`;
  const fallback = isValidPort(socksLocalPort)
    ? `socks5://${STRICT_LOOPBACK_HOST}:${socksLocalPort}`
    : main;
  return `http=${main};https=${main};socks=${fallback}`;
}

function isBlockedBrowserTargetUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return true;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return true;
  }
  if (parsed.protocol === 'file:' || parsed.protocol === 'data:' || parsed.protocol === 'about:' || parsed.protocol === 'blob:') {
    return false;
  }
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) {
    return true;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.startsWith('127.') ||
    host.endsWith('.localhost')
  ) {
    return true;
  }
  return false;
}

function isIpcPathTarget(first) {
  if (typeof first === 'string' && first.length > 0 && !/^\d+$/.test(first)) return true;
  if (first && typeof first === 'object' && first.path && !first.port) return true;
  return false;
}

function installProcessNetworkLock({ netModule = net, dgramModule = dgram, dnsModule = dns } = {}) {
  Object.assign(process.env, ADB_MDNS_LOCKDOWN_ENV);
  if (processLockInstalled && netModule === net && dgramModule === dgram && dnsModule === dns) {
    return;
  }
  if (netModule === net && dgramModule === dgram && dnsModule === dns) {
    processLockInstalled = true;
  }

  // 1. TCP outbound connections: only IPC pipes or strict 127.0.0.1
  const origConnect = netModule.Socket.prototype.connect;
  netModule.Socket.prototype.connect = function (...args) {
    const normalized = Array.isArray(args[0]) ? args[0] : args;
    const first = normalized[0];
    if (isIpcPathTarget(first)) {
      return origConnect.apply(this, args);
    }
    const host = (first && typeof first === 'object')
      ? first.host
      : (typeof normalized[1] === 'string' ? normalized[1] : undefined);
    if (!isStrictLoopback(host)) {
      const err = createLockError(`outbound TCP to "${host || 'unspecified'}" is prohibited (only 127.0.0.1 allowed)`);
      process.nextTick(() => this.destroy(err));
      return this;
    }
    return origConnect.apply(this, args);
  };

  // 2. TCP server binds: only IPC pipes or strict 127.0.0.1
  const origListen = netModule.Server.prototype.listen;
  netModule.Server.prototype.listen = function (...args) {
    const first = args[0];
    if (isIpcPathTarget(first)) {
      return origListen.apply(this, args);
    }
    if (first && typeof first === 'object') {
      if (first.host !== undefined && !isStrictLoopback(first.host)) {
        throw createLockError(`server bind on "${first.host}" is prohibited (only 127.0.0.1 allowed)`);
      }
      if (first.host === undefined) {
        const nextArgs = [{ ...first, host: STRICT_LOOPBACK_HOST }, ...args.slice(1)];
        return origListen.apply(this, nextArgs);
      }
      return origListen.apply(this, args);
    }
    if (typeof args[1] === 'string') {
      if (!isStrictLoopback(args[1])) {
        throw createLockError(`server bind on "${args[1]}" is prohibited (only 127.0.0.1 allowed)`);
      }
      return origListen.apply(this, args);
    }
    const nextArgs = [first, STRICT_LOOPBACK_HOST, ...args.slice(1)];
    return origListen.apply(this, nextArgs);
  };

  // 3. UDP sockets: block non-127.0.0.1 sends & connects
  const origDgramSend = dgramModule.Socket.prototype.send;
  dgramModule.Socket.prototype.send = function (...args) {
    let address = null;
    let callback = null;
    if (typeof args[args.length - 1] === 'function') callback = args[args.length - 1];
    // send(msg, [offset, length,] port [, address] [, callback])
    if (typeof args[0] === 'number') {
      // invalid, let original handle
    } else if (typeof args[1] === 'number' && typeof args[2] === 'number' && typeof args[3] === 'number') {
      address = typeof args[4] === 'string' ? args[4] : null;
    } else if (typeof args[1] === 'number') {
      address = typeof args[2] === 'string' ? args[2] : null;
    }
    if (address !== null && !isStrictLoopback(address)) {
      const err = createLockError(`outbound UDP to "${address}" is prohibited`);
      if (callback) process.nextTick(() => callback(err));
      else process.nextTick(() => this.emit('error', err));
      return;
    }
    if (address === null && typeof args[1] === 'number') {
      const err = createLockError('outbound UDP without explicit 127.0.0.1 target is prohibited');
      if (callback) process.nextTick(() => callback(err));
      else process.nextTick(() => this.emit('error', err));
      return;
    }
    return origDgramSend.apply(this, args);
  };

  const origDgramConnect = dgramModule.Socket.prototype.connect;
  dgramModule.Socket.prototype.connect = function (port, ...rest) {
    const address = typeof rest[0] === 'string' ? rest[0] : null;
    const cb = typeof rest[rest.length - 1] === 'function' ? rest[rest.length - 1] : null;
    if (!isStrictLoopback(address)) {
      const err = createLockError(`UDP connect to "${address || 'unspecified'}" is prohibited`);
      if (cb) process.nextTick(() => cb(err));
      else process.nextTick(() => this.emit('error', err));
      return;
    }
    return origDgramConnect.call(this, port, ...rest);
  };

  // 4. Node DNS: block OS DNS lookups (only literal 127.0.0.1 resolves locally)
  dnsModule.lookup = function (hostname, options, callback) {
    const cb = typeof options === 'function' ? options : callback;
    const opts = typeof options === 'object' && options !== null ? options : {};
    if (isStrictLoopback(hostname)) {
      if (opts.all) {
        process.nextTick(() => cb(null, [{ address: STRICT_LOOPBACK_HOST, family: 4 }]));
      } else {
        process.nextTick(() => cb(null, STRICT_LOOPBACK_HOST, 4));
      }
      return;
    }
    process.nextTick(() => cb(createLockError(`OS DNS lookup for "${hostname}" is prohibited`)));
  };

  for (const method of ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'lookupService']) {
    if (typeof dnsModule[method] === 'function') {
      dnsModule[method] = function (...args) {
        const cb = args[args.length - 1];
        if (typeof cb === 'function') {
          process.nextTick(() => cb(createLockError(`OS DNS ${method} is prohibited`)));
        }
      };
    }
  }

  if (dnsModule.promises) {
    dnsModule.promises.lookup = async (hostname, opts) => {
      if (isStrictLoopback(hostname)) {
        return opts && opts.all ? [{ address: STRICT_LOOPBACK_HOST, family: 4 }] : { address: STRICT_LOOPBACK_HOST, family: 4 };
      }
      throw createLockError(`OS DNS lookup for "${hostname}" is prohibited`);
    };
    for (const method of ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'lookupService']) {
      if (typeof dnsModule.promises[method] === 'function') {
        dnsModule.promises[method] = async () => {
          throw createLockError(`OS DNS ${method} is prohibited`);
        };
      }
    }
  }
}

module.exports = {
  STRICT_LOOPBACK_HOST,
  BLACKHOLE_PROXY_RULES,
  STRICT_PROXY_BYPASS_RULES,
  CHROMIUM_LOCKDOWN_SWITCHES,
  ADB_MDNS_LOCKDOWN_ENV,
  getLockedAdbEnv,
  createLockError,
  isStrictLoopback,
  isNetworkAdbSerial,
  validateAdbArgs,
  buildLockedProxyRules,
  isBlockedBrowserTargetUrl,
  installProcessNetworkLock
};
