const net = require('net');

/**
 * One TCP connection to a forwarded local port answers two questions:
 *  - tunnelAlive: does the adb server still accept on this port? (forward is in place)
 *  - proxyAlive:  does the proxy on the phone answer? adb accepts locally even when
 *    nothing listens on the phone and only closes the socket once the phone refuses,
 *    so a plain connect says nothing about the phone side. One line of proxy protocol
 *    does: HTTP CONNECT gets "HTTP/1.x ###", a SOCKS5 no-auth greeting gets 05 00.
 *
 * proxyReason (only when tunnelAlive && !proxyAlive):
 *   'refused'  closed before any byte: nothing is listening on the phone port
 *   'silent'   accepted, but no reply within timeoutMs
 *   'protocol' got bytes, but not the proxy protocol the user configured
 *
 * @returns {Promise<{tunnelAlive: boolean, proxyAlive: boolean, proxyReason: string|null}>}
 */
function probeTunnel(port, socks5, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let done = false;
    let tunnelAlive = false;
    let proxyAlive = false;
    let proxyReason = null;
    let reply = Buffer.alloc(0);

    const finish = () => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve({ tunnelAlive, proxyAlive, proxyReason });
    };

    const dead = (emptyReason) => {
      if (tunnelAlive && !proxyAlive) proxyReason = reply.length ? 'protocol' : emptyReason;
      finish();
    };

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => {
      tunnelAlive = true;
      socket.write(socks5
        ? Buffer.from([0x05, 0x01, 0x00])
        : 'CONNECT www.gstatic.com:80 HTTP/1.1\r\nHost: www.gstatic.com:80\r\n\r\n');
    });
    socket.on('data', (chunk) => {
      reply = Buffer.concat([reply, chunk]);
      proxyAlive = socks5
        ? reply.length >= 2 && reply[0] === 0x05 && reply[1] === 0x00
        : /^HTTP\/1\.[01] \d{3}/.test(reply.toString('latin1'));
      if (proxyAlive) finish();
    });
    socket.on('end', () => dead('refused'));
    socket.on('error', () => dead('refused'));
    socket.on('timeout', () => dead('silent'));
    socket.on('close', () => finish());
    socket.connect(port, '127.0.0.1');
  });
}

module.exports = { probeTunnel };
