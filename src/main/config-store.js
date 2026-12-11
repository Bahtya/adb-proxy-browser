// Settings persisted to <userData>/config.json. Everything that reaches adb or the
// proxy URL goes through sanitize(), so a corrupted or hand-edited file cannot push
// a bogus port or proxy type into the app.
const fs = require('fs');

const DEFAULTS = {
  localPort: 7890,
  remotePort: 7890,
  proxyType: 'http',
  deviceId: '',
  sshPort: 8022,
  sshRemotePort: 8022,
  socksPort: 0, // phone's SOCKS5 port for the second channel; 0 = off
  wireDropPort: 7895, // loopback WireDrop HTTP+SSE port reverse-forwarded over USB
  mcpEnabled: false, // the MCP server inside the app (on by default for npm start)
  mcpPort: 8787,
  theme: 'dark',
  language: 'zh',
  sidebarCollapsed: false,
  terminalDockPos: 'right'
};

const PORT_KEYS = ['localPort', 'remotePort', 'sshPort', 'sshRemotePort', 'wireDropPort', 'mcpPort'];

function sanitize(config = {}) {
  const out = { ...DEFAULTS };
  for (const key of PORT_KEYS) {
    const value = Number(config[key]);
    out[key] = Number.isInteger(value) && value >= 1 && value <= 65535 ? value : DEFAULTS[key];
  }
  out.proxyType = config.proxyType === 'socks5' ? 'socks5' : 'http';
  out.deviceId = typeof config.deviceId === 'string' ? config.deviceId : '';
  const socks = Number(config.socksPort);
  out.socksPort = Number.isInteger(socks) && socks >= 0 && socks <= 65535 ? socks : 0;
  out.mcpEnabled = config.mcpEnabled === true;
  out.theme = config.theme === 'light' ? 'light' : 'dark';
  out.language = config.language === 'en' ? 'en' : 'zh';
  out.sidebarCollapsed = config.sidebarCollapsed === true;
  out.terminalDockPos = config.terminalDockPos === 'bottom' ? 'bottom' : 'right';
  return out;
}

function createConfigStore(file) {
  return {
    load() {
      if (!fs.existsSync(file)) return sanitize();
      try {
        return sanitize(JSON.parse(fs.readFileSync(file, 'utf-8')));
      } catch (err) {
        console.error('[Config] Failed to load, using defaults:', err.message);
        return sanitize();
      }
    },
    save(config) {
      try {
        fs.writeFileSync(file, JSON.stringify(sanitize(config), null, 2));
      } catch (err) {
        console.error('[Config] Failed to save:', err.message);
      }
    }
  };
}

module.exports = { createConfigStore, sanitize, DEFAULTS };
