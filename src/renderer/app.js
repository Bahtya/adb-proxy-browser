const $ = (id) => document.getElementById(id);
const el = Object.fromEntries([
  'app-frame', 'main-content', 'btn-sidebar-toggle', 'connection-status', 'sb-device-name', 'sb-device-sub',
  'btn-bridge-power', 'pinned-tiles', 'tab-list', 'btn-new-tab', 'btn-back', 'btn-forward', 'btn-refresh', 'btn-home',
  'top-route-chip', 'top-route-label', 'url-bar', 'url-input', 'url-suggestions', 'zoom-indicator', 'btn-bookmark-star',
  'btn-win-min', 'btn-win-max', 'btn-win-close', 'btn-terminal', 'terminal-active-dot', 'btn-wiredrop',
  'btn-downloads', 'downloads-badge', 'btn-history', 'btn-settings', 'downloads-panel', 'downloads-list',
  'btn-clear-downloads', 'history-panel', 'history-search-input', 'history-pop-list', 'btn-clear-history-pop',
  'btn-open-history-tab', 'settings-modal', 'btn-close-settings', 'btn-cancel-settings', 'btn-save-settings',
  'settings-proxy-port', 'settings-remote-port', 'settings-proxy-type', 'app-version-chip', 'about-version',
  'browser-container', 'browser-wrapper', 'internal-view', 'progress-bar', 'find-bar', 'find-input', 'find-count',
  'find-prev', 'find-next', 'find-close', 'terminal-panel', 'terminal-container', 'terminal-tabs',
  'btn-terminal-add-adb', 'btn-terminal-add-ssh', 'btn-terminal-dock-flip', 'btn-close-terminal',
  'terminal-resize-handle', 'toast'
].map((id) => [id.replace(/-([a-z])/g, (_, c) => c.toUpperCase()), $(id)]));
Object.assign(el, { btnWireDrop: $('btn-wiredrop') });

const i18n = window.APB_I18N;
const views = window.APB_VIEWS;
const tr = (k) => (i18n ? i18n.t(k) : k);
const escapeHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const formatBytes = (b) => { if (!b || b < 0) return '0 B'; const u = ['B', 'KB', 'MB', 'GB']; let i = 0; while (b >= 1024 && i < 3) { b /= 1024; i++; } return `${i === 0 ? b : b.toFixed(1)} ${u[i]}`; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const webContentsIdOf = (wv) => { try { return wv && typeof wv.getWebContentsId === 'function' ? wv.getWebContentsId() : null; } catch { return null; } };
const pulseClass = (node, cls, ms) => { if (!node) return; node.classList.remove(cls); void node.offsetWidth; node.classList.add(cls); setTimeout(() => node.classList.remove(cls), ms); };

const INTERNAL_META = {
  newtab: { display: 'adb://newtab', titleKey: 'new_tab_title' },
  wiredrop: { displayKey: 'url_locked_label', titleKey: 'tab_wiredrop', locked: true },
  'adb-status': { display: 'adb://network', titleKey: 'tab_network' },
  history: { display: 'adb://history', titleKey: 'tab_history' },
  stats: { display: 'adb://stats', titleKey: 'tab_stats' }
};

let state = {
  connected: false, tunnelAlive: false, proxyAlive: false, proxyReason: null, latencyMs: null,
  manuallyDisconnected: false, activeTunnelConfig: null, devices: [], bookmarks: [], adbError: null, adbDownload: null,
  downloads: [], downloadsOpen: false, historyOpen: false, envShell: 'powershell',
  mcp: { enabled: false, listening: false, url: null, error: null },
  wireDrop: { text: '', images: [], port: 7895, url: '', qrSvg: '', reverseActive: false, language: 'zh' },
  autoConnecting: false, probeInFlight: false, terminalStatus: 'disconnected',
  config: {
    localPort: 7890, remotePort: 7890, proxyType: 'http', deviceId: '', sshPort: 8022, sshRemotePort: 8022,
    socksPort: 0, wireDropPort: 7895, mcpEnabled: false, mcpPort: 8787, theme: 'dark', language: 'zh',
    sidebarCollapsed: false, terminalDockPos: 'right'
  }
};

let toastTimer = null;
function showToast(msg, tone = 'success') {
  if (!el.toast) return;
  el.toast.textContent = msg;
  el.toast.className = 'toast' + (tone === 'muted' ? ' is-muted' : tone === 'error' ? ' is-error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.add('hidden'), 2200);
}

function triggerDownloadCatch(endX, endY) {
  pulseClass(el.btnDownloads, 'dock-catch-bounce', 520);
  if (el.downloadsBadge && !el.downloadsBadge.classList.contains('hidden')) pulseClass(el.downloadsBadge, 'badge-pop', 450);
  if (typeof endX === 'number' && typeof endY === 'number') {
    const r = document.createElement('div');
    r.className = 'dock-ripple'; r.style.left = `${endX}px`; r.style.top = `${endY}px`;
    document.body.appendChild(r); setTimeout(() => r.remove(), 600);
  }
}

function animateFlyToDownloads({ startX, startY, thumbDataUrl } = {}) {
  const rect = el.btnDownloads && el.btnDownloads.getBoundingClientRect();
  if (!rect || (!rect.width && !rect.height)) return;
  const endX = rect.left + rect.width / 2, endY = rect.top + rect.height / 2;
  if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return triggerDownloadCatch(endX, endY);
  const vr = (el.browserContainer || document.body).getBoundingClientRect();
  const sx = typeof startX === 'number' ? startX : vr.left + vr.width * 0.5;
  const sy = typeof startY === 'number' ? startY : vr.top + Math.min(110, vr.height * 0.25);
  const orb = document.createElement('div');
  if (thumbDataUrl) {
    orb.className = 'fly-orb has-thumb';
    const img = document.createElement('img'); img.src = thumbDataUrl; img.alt = ''; orb.appendChild(img);
  } else {
    orb.className = 'fly-orb';
    orb.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M12 4v11"/><polyline points="7 11 12 16 17 11"/><path d="M5 20h14"/></svg>';
  }
  document.body.appendChild(orb);
  const cpX = (sx + endX) * 0.5 + 42, cpY = Math.min(sy, endY) - 110, dur = 560, t0 = performance.now();
  (function step(now) {
    const raw = Math.min(1, (now - t0) / dur);
    const t = raw < 0.5 ? 4 * raw * raw * raw : 1 - Math.pow(-2 * raw + 2, 3) / 2, inv = 1 - t;
    const x = inv * inv * sx + 2 * inv * t * cpX + t * t * endX, y = inv * inv * sy + 2 * inv * t * cpY + t * t * endY;
    const sc = raw < 0.35 ? 1 + 0.16 * (raw / 0.35) : 1.16 - 0.76 * ((raw - 0.35) / 0.65);
    orb.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0) scale(${sc.toFixed(3)})`;
    orb.style.opacity = (raw > 0.85 ? Math.max(0, 1 - (raw - 0.85) / 0.15) : 1).toFixed(3);
    if (raw < 1) requestAnimationFrame(step); else { orb.remove(); triggerDownloadCatch(endX, endY); }
  })(t0);
}

let xtermLoading = null;
function loadXterm() {
  if (window.Terminal && window.FitAddon) return Promise.resolve();
  if (xtermLoading) return xtermLoading;
  const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'lib/xterm.css'; document.head.appendChild(css);
  const load = (src) => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error(src)); document.head.appendChild(s); });
  xtermLoading = load('lib/xterm.js').then(() => load('lib/addon-fit.js'));
  return xtermLoading;
}

class TerminalSession {
  constructor(key, mode) {
    this.key = key; this.id = null; this.mode = mode === 'ssh' ? 'ssh' : 'adb';
    this.connecting = true; this.connected = false; this.closed = false; this.disposed = false;
    this.stage = 'connecting'; this.stageHint = ''; this.index = 0; this.localAdbInput = ''; this.adbPromptVisible = false; this.adbTimer = null;
    this.wrapper = document.createElement('div'); this.wrapper.className = 'terminal-session';
    const Term = window.Terminal.Terminal || window.Terminal, Fit = window.FitAddon.FitAddon || window.FitAddon;
    this.terminal = new Term({ theme: { background: '#10131A', foreground: '#E5E7EB', cursor: '#60A5FA' }, fontFamily: '"Cascadia Code", Consolas, monospace', fontSize: 13, lineHeight: 1.25, cursorBlink: true, scrollback: 2000 });
    this.fitAddon = new Fit(); this.terminal.loadAddon(this.fitAddon); this.terminal.open(this.wrapper);
    this.terminal.onData((data) => { if (!this.connected) return; if (this.mode === 'adb') this.handleAdbInput(data); window.electronAPI.terminalWrite(this.id, data).catch(() => {}); });
    this.terminal.onResize(({ cols, rows }) => { if (this.connected) window.electronAPI.terminalResize(this.id, cols, rows).catch(() => {}); });
  }
  get title() { return `${this.mode === 'ssh' ? 'SSH' : 'ADB'} ${this.index || ''}`.trim(); }
  setStage(st, hint = '') { this.stage = st; this.stageHint = hint; terminalPanel.renderTabs(); }
  prompt() { if (this.connected && this.mode === 'adb' && !this.adbPromptVisible) { this.terminal.write('\x1b[38;2;96;165;250m>\x1b[0m '); this.adbPromptVisible = true; this.setStage('ready'); } }
  schedulePrompt(d = 220) { if (this.mode === 'adb' && this.connected) { clearTimeout(this.adbTimer); this.adbTimer = setTimeout(() => { if (this.connected && !this.localAdbInput) this.prompt(); }, d); } }
  handleAdbInput(data) {
    for (const ch of data) {
      if (ch === '\r') { this.terminal.write('\r\n'); const has = this.localAdbInput.trim().length > 0; this.localAdbInput = ''; this.adbPromptVisible = false; this.setStage(has ? 'running' : 'ready'); if (!has) this.schedulePrompt(120); }
      else if (ch === '\u007f') { if (this.localAdbInput.length) { this.localAdbInput = this.localAdbInput.slice(0, -1); this.terminal.write('\b \b'); } this.setStage(this.localAdbInput ? 'typing' : 'ready'); }
      else if (ch === '\u0003') { this.localAdbInput = ''; this.adbPromptVisible = false; this.terminal.write('^C\r\n'); this.setStage('ready'); this.schedulePrompt(120); }
      else if (ch >= ' ' && ch !== '\x7f') { if (!this.adbPromptVisible) this.prompt(); this.localAdbInput += ch; this.terminal.write(ch); this.setStage('typing'); }
    }
  }
  handleData(data) {
    if (this.mode === 'adb') { clearTimeout(this.adbTimer); this.adbPromptVisible = false; if (data && data.trim()) this.setStage('output'); this.terminal.write(data); this.schedulePrompt(); }
    else this.terminal.write(data);
  }
  dispose() { this.disposed = true; this.connected = false; clearTimeout(this.adbTimer); this.terminal.dispose(); this.wrapper.remove(); }
}

class TerminalPanel {
  constructor() {
    this.sessions = new Map(); this.byId = new Map(); this.activeKey = null;
    this.index = { adb: 0, ssh: 0 }; this.mode = localStorage.getItem('terminal_mode') === 'ssh' ? 'ssh' : 'adb';
    this.credentials = null; this.promptNextSsh = true; this.listening = false; this.isOpen = false;
    this.pendingData = new Map(); this._cnt = 0;
  }
  get active() { return this.activeKey ? this.sessions.get(this.activeKey) || null : null; }
  hasLiveSession() { for (const s of this.sessions.values()) if (s.connected || s.connecting) return true; return false; }
  async toggle() { if (this.isOpen) this.hide(); else await this.open(); }
  async open() {
    this.isOpen = true; el.terminalPanel.classList.remove('hidden'); el.terminalResizeHandle.classList.remove('hidden');
    el.btnTerminal.classList.add('active'); el.terminalActiveDot?.classList.remove('hidden');
    if (!this.listening) {
      this.listening = true;
      window.electronAPI.onTerminalData(({ id, data }) => { const s = this.byId.get(id); if (s) s.handleData(data); else (this.pendingData.get(id) || this.pendingData.set(id, []).get(id)).push(data); });
      window.electronAPI.onTerminalClose(({ id, reason }) => { const s = this.byId.get(id); if (s) this.markClosed(s, reason); else this.pendingData.delete(id); });
      el.terminalContainer.addEventListener('click', () => this.active?.terminal.focus());
      window.addEventListener('resize', () => this.fitActive());
    }
    if (this.sessions.size === 0) await this.create(this.mode);
    setTimeout(() => { this.fitActive(); this.active?.terminal.focus(); resizeWebviewsToContainer(); }, 60);
  }
  hide() {
    this.isOpen = false; el.terminalPanel.classList.add('hidden'); el.terminalResizeHandle.classList.add('hidden');
    el.btnTerminal.classList.remove('active'); el.terminalActiveDot?.classList.add('hidden');
    setTimeout(() => resizeWebviewsToContainer(), 40);
  }
  async create(mode) {
    mode = mode === 'ssh' ? 'ssh' : 'adb'; this.mode = mode;
    try { localStorage.setItem('terminal_mode', mode); } catch {}
    try { await loadXterm(); } catch { showToast('Terminal failed to load', 'error'); return null; }
    const key = `s${++this._cnt}`, s = new TerminalSession(key, mode); s.index = ++this.index[mode];
    this.sessions.set(key, s); el.terminalContainer.appendChild(s.wrapper); this.switchTo(key);
    try {
      let creds = null;
      if (mode === 'ssh') {
        s.setStage('credentials');
        creds = (!this.promptNextSsh && this.credentials) ? this.credentials : await this.promptCredentials();
        this.promptNextSsh = !creds; this.credentials = creds;
        if (s.disposed) return s;
        if (!creds) { this.markClosed(s, 'Cancelled'); return s; }
      }
      const { id } = await window.electronAPI.terminalCreate(mode === 'ssh'
        ? { mode: 'ssh', username: creds.username, password: creds.password, localPort: parseInt(state.config.sshPort, 10) || 8022, remotePort: parseInt(state.config.sshRemotePort, 10) || 8022 }
        : { mode: 'adb' });
      if (s.disposed) { window.electronAPI.terminalClose(id).catch(() => {}); return s; }
      s.id = id; s.connecting = false; s.connected = true; this.byId.set(id, s);
      const buf = this.pendingData.get(id); if (buf) { this.pendingData.delete(id); buf.forEach((d) => s.handleData(d)); }
      s.terminal.write(`\x1b[32m${s.title} connected\x1b[0m\r\n`);
      if (mode === 'adb') s.prompt(); else s.setStage('ready');
    } catch (err) {
      s.connecting = false; s.terminal.write(`\r\n\x1b[31m${err.message}\x1b[0m\r\n`);
      this.markClosed(s, err.message); if (mode === 'ssh') this.promptNextSsh = true;
    }
    this.fitActive(); this.syncState(); return s;
  }
  markClosed(s, reason) {
    if (s.closed) return;
    s.closed = true; s.connecting = false; s.connected = false; clearTimeout(s.adbTimer);
    s.terminal.write(`\r\n\x1b[33m[${s.title} closed${reason ? `: ${reason}` : ''}]\x1b[0m\r\n`);
    s.setStage('error', reason || ''); this.syncState();
  }
  async close(key) {
    const s = this.sessions.get(key); if (!s) return;
    if (s.id && !s.closed) await window.electronAPI.terminalClose(s.id).catch(() => {});
    this.sessions.delete(key); if (s.id) this.byId.delete(s.id); s.dispose();
    if (this.activeKey === key) {
      this.activeKey = null;
      const rest = [...this.sessions.keys()];
      if (rest.length) this.switchTo(rest[rest.length - 1]); else if (this.isOpen) this.create(this.mode);
    }
    this.renderTabs(); this.syncState();
  }
  switchTo(key) {
    const t = this.sessions.get(key); if (!t) return;
    this.sessions.forEach((s) => s.wrapper.classList.toggle('active', s.key === key));
    this.activeKey = key; this.renderTabs(); this.fitActive(); t.terminal.focus();
  }
  fitActive() { try { if (this.isOpen && this.active) { this.active.fitAddon.fit(); this.active.terminal.refresh(0, this.active.terminal.rows - 1); } } catch {} }
  renderTabs() {
    if (!el.terminalTabs) return;
    el.terminalTabs.innerHTML = '';
    for (const s of this.sessions.values()) {
      const tab = document.createElement('div');
      tab.className = `terminal-tab${s.key === this.activeKey ? ' active' : ''}${s.closed ? ' closed' : ''}`;
      tab.innerHTML = `<span class="term-tab-dot is-${s.closed ? 'error' : s.stage}"></span><span>${escapeHtml(s.title)}</span><span class="terminal-tab-close">×</span>`;
      tab.querySelector('.terminal-tab-close').onclick = (e) => { e.stopPropagation(); this.close(s.key); };
      tab.onclick = () => this.switchTo(s.key);
      el.terminalTabs.appendChild(tab);
    }
  }
  syncState() {
    const a = this.active;
    state.terminalStatus = !a ? 'disconnected' : a.connecting ? 'connecting' : a.connected ? 'connected' : (a.closed && a.stageHint ? 'error' : 'disconnected');
  }
  async promptCredentials() {
    const saved = await window.electronAPI.loadCredentials().catch(() => null);
    return new Promise((resolve) => {
      const m = document.createElement('div'); m.className = 'modal active';
      m.innerHTML = `<div class="ssh-login-box"><h3>${escapeHtml(tr('ssh_login'))}</h3><p>127.0.0.1:${parseInt(state.config.sshPort, 10) || 8022}</p><label>${escapeHtml(tr('ssh_username'))}<input type="text" id="ssh-u" value="${escapeHtml(saved?.username || '')}" placeholder="u0_a291"></label><label>${escapeHtml(tr('ssh_password'))}<input type="password" id="ssh-p" value="${escapeHtml(saved?.password || '')}"></label><label class="ssh-remember-label"><input type="checkbox" id="ssh-r" ${saved ? 'checked' : ''}>${escapeHtml(tr('ssh_remember'))}</label><div class="ssh-login-actions"><button type="button" class="btn-ghost" id="ssh-c">${escapeHtml(tr('cancel'))}</button><button type="button" class="ssh-login-btn" id="ssh-ok">${escapeHtml(tr('ssh_connect'))}</button></div><p>${escapeHtml(tr('ssh_hint'))}</p></div>`;
      (el.appFrame || document.body).appendChild(m);
      const u = m.querySelector('#ssh-u'), p = m.querySelector('#ssh-p'), r = m.querySelector('#ssh-r');
      m.querySelector('#ssh-c').onclick = () => { m.remove(); resolve(null); };
      m.querySelector('#ssh-ok').onclick = async () => {
        const username = u.value.trim(), password = p.value;
        await (r.checked ? window.electronAPI.saveCredentials({ username, password }) : window.electronAPI.clearCredentials()).catch(() => {});
        m.remove(); resolve({ username, password });
      };
      p.onkeydown = (e) => { if (e.key === 'Enter') m.querySelector('#ssh-ok').click(); };
      u.focus();
    });
  }
}

const isLockedAppTab = (tab) => Boolean(tab && tab.internal && INTERNAL_META[tab.internal] && INTERNAL_META[tab.internal].locked);

function syncUrlBarLock(tab) {
  const locked = isLockedAppTab(tab);
  el.urlBar?.classList.toggle('is-locked', locked);
  if (el.urlInput) { el.urlInput.readOnly = locked; if (locked) { el.urlInput.value = tr('url_locked_label'); hideSuggestions(); } }
  if (el.btnBookmarkStar && locked) el.btnBookmarkStar.classList.add('hidden');
}

function resizeWebviewsToContainer() {
  if (!el.browserContainer) return;
  const w = el.browserContainer.clientWidth, h = el.browserContainer.clientHeight;
  if (w > 0 && h > 0) document.querySelectorAll('webview').forEach((wv) => { wv.style.width = `${w}px`; wv.style.height = `${h}px`; });
}

class TabManager {
  constructor() { this.tabs = new Map(); this.activeTabId = null; this.counter = 0; }
  getActiveTab() { return this.tabs.get(this.activeTabId) || null; }
  getActiveWebview() { const t = this.getActiveTab(); return (t && t.webview) || null; }

  _attachWebview(tab, url) {
    const wv = document.createElement('webview');
    wv.setAttribute('partition', 'persist:main'); wv.setAttribute('allowpopups', '');
    wv.addEventListener('new-window', (e) => { e.preventDefault(); if (e.url) this.createTab(e.url); });
    wv.addEventListener('page-title-updated', (e) => { if (!tab.internal) this.updateTabTitle(tab.id, e.title); });
    wv.addEventListener('page-favicon-updated', (e) => { if (!tab.internal && e.favicons?.length) this.updateTabFavicon(tab.id, e.favicons[0]); });
    wv.addEventListener('did-start-loading', () => { tab.isLoading = true; if (tab.id === this.activeTabId) el.progressBar.classList.add('indeterminate'); });
    wv.addEventListener('did-stop-loading', () => {
      tab.isLoading = false;
      if (tab.id === this.activeTabId) { el.progressBar.classList.remove('indeterminate'); el.progressBar.style.width = '0'; this.updateNavButtons(); }
    });
    wv.addEventListener('did-navigate', (e) => {
      tab.url = e.url; tab.hibernated = false;
      if (tab.id === this.activeTabId) { el.urlInput.value = e.url; this.updateNavButtons(); updateBookmarkStar(); }
      window.electronAPI.addHistory(e.url, wv.getTitle() || e.url).catch(() => {});
    });
    wv.addEventListener('did-navigate-in-page', (e) => {
      if (e.isMainFrame) { tab.url = e.url; if (tab.id === this.activeTabId) { el.urlInput.value = e.url; this.updateNavButtons(); updateBookmarkStar(); } }
    });
    wv.addEventListener('did-fail-load', (e) => {
      if (e.errorCode === -3) return;
      const tunnelUp = !!(state.connected && state.tunnelAlive), isLocked = !tunnelUp || e.errorCode === -20 || e.errorCode === -130;
      const heading = (tunnelUp && e.errorCode === -130) ? tr('err_proxy_down_title') : isLocked ? tr('err_locked_title') : tr('err_load_title');
      const desc = (tunnelUp && e.errorCode === -130) ? tr('err_proxy_down_desc') : isLocked ? tr('err_locked_desc') : escapeHtml(e.errorDescription || 'Failed to load');
      const btn = isLocked ? `<button onclick="console.log('__OPEN_NETWORK__')">${escapeHtml(tr('err_open_cockpit'))}</button>` : `<button onclick="location.reload()">${escapeHtml(tr('err_retry'))}</button>`;
      const dark = state.config.theme !== 'light';
      const html = `<html><body style="font-family:sans-serif;background:${dark ? '#11141B' : '#F7F9FC'};color:${dark ? '#F4F6FA' : '#0F172A'};display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center"><h2 style="color:${isLocked ? '#F59E0B' : '#EF4444'}">${heading}</h2><p style="max-width:380px;opacity:.75;line-height:1.6">${desc}</p>${btn}</body></html>`;
      try { wv.executeJavaScript(`document.open();document.write(${JSON.stringify(html)});document.close();`).catch(() => {}); } catch {}
    });
    wv.addEventListener('console-message', (e) => { if (e.message === '__OPEN_NETWORK__') openInternalPage('adb-status'); });
    wv.addEventListener('context-menu', (e) => {
      e.preventDefault();
      const { x, y, linkURL, srcURL, selectionText } = e.params;
      showContextMenu({ x, y, url: linkURL || srcURL, selectionText, webview: wv, type: (linkURL || srcURL) ? 'link' : selectionText ? 'selection' : 'page' });
    });
    wv.addEventListener('found-in-page', (e) => { el.findCount.textContent = e.result.matches > 0 ? `${e.result.activeMatchOrdinal}/${e.result.matches}` : '0/0'; });
    const c = el.browserContainer;
    wv.style.cssText = `position:absolute;top:0;left:0;width:${c.clientWidth || window.innerWidth}px;height:${c.clientHeight || window.innerHeight - 60}px;display:block;z-index:5;`;
    c.insertBefore(wv, $('progress-bar-container'));
    tab.webview = wv; tab.internal = null; tab.hibernated = false; tab.url = url; wv.src = url;
    this._enforceWebviewLimit();
  }

  _destroyWebview(tab) {
    if (!tab || !tab.webview) return;
    try { tab.webview.remove(); } catch {}
    tab.webview = null;
    window.electronAPI.clearMemoryCache?.();
  }

  _enforceWebviewLimit() {
    const live = [...this.tabs.values()].filter((t) => t.webview && t.id !== this.activeTabId).sort((a, b) => a.lastActiveAt - b.lastActiveAt);
    while (live.length > 2) this.hibernateTab(live.shift().id);
  }

  hibernateTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab || !tab.webview || tab.id === this.activeTabId || tab.internal) return;
    try { tab.url = tab.webview.getURL() || tab.url; } catch {}
    this._destroyWebview(tab); tab.hibernated = true; tab.element.classList.add('hibernated');
  }

  createTab(target = null, { active = true } = {}) {
    const id = `tab-${++this.counter}`;
    const internalKey = (!target || target === 'about:blank') ? 'newtab' : (INTERNAL_META[target] ? target : null);
    const initialTitle = internalKey ? tr(INTERNAL_META[internalKey].titleKey) : target;
    const item = document.createElement('div');
    item.className = 'tab-item'; item.dataset.tabId = id;
    item.innerHTML = `<span class="tab-dot" style="width:6px;height:6px;border-radius:50%;background:var(--zf-accent);flex-shrink:0"></span><span class="tab-title">${escapeHtml(initialTitle)}</span><button class="tab-close" type="button">×</button>`;
    item.onclick = (e) => { if (!e.target.classList.contains('tab-close')) this.switchTab(id); };
    item.querySelector('.tab-close').onclick = (e) => { e.stopPropagation(); this.closeTab(id); };
    el.tabList.appendChild(item);
    const tab = { id, element: item, internal: internalKey, url: target || 'about:blank', title: initialTitle, webview: null, hibernated: false, lastActiveAt: Date.now(), zoomFactor: 1 };
    this.tabs.set(id, tab);
    if (!internalKey && target) this._attachWebview(tab, target);
    if (active) this.switchTab(id);
    return id;
  }

  closeTab(tabId) {
    const tab = this.tabs.get(tabId); if (!tab) return;
    this._destroyWebview(tab); tab.element.remove(); this.tabs.delete(tabId);
    if (this.tabs.size === 0) { this.activeTabId = null; this.createTab(); return; }
    if (this.activeTabId === tabId) { const keys = [...this.tabs.keys()]; this.switchTab(keys[keys.length - 1]); }
  }

  switchTab(tabId) {
    const tab = this.tabs.get(tabId); if (!tab) return;
    tab.lastActiveAt = Date.now(); this.activeTabId = tabId; el.browserWrapper.style.display = 'block';
    this.tabs.forEach((t) => {
      t.element.classList.toggle('active', t.id === tabId);
      if (t.webview) { t.webview.style.display = t.id === tabId ? 'block' : 'none'; t.webview.style.zIndex = t.id === tabId ? '5' : '1'; }
    });
    if (tab.internal) {
      el.internalView.classList.remove('hidden'); views.render(tab.internal, el.internalView, viewCtx());
      const m = INTERNAL_META[tab.internal]; el.urlInput.value = m.displayKey ? tr(m.displayKey) : m.display;
    } else {
      el.internalView.classList.add('hidden');
      if (tab.hibernated || !tab.webview) { tab.element.classList.remove('hibernated'); this._attachWebview(tab, tab.url); }
      el.urlInput.value = tab.url;
    }
    this.updateNavButtons(); updateZoomIndicator(); updateBookmarkStar(); syncUrlBarLock(tab);
  }

  navigate(url) {
    const tab = this.getActiveTab(); if (!tab) return;
    if (INTERNAL_META[url] || url === 'about:blank') {
      const k = url === 'about:blank' ? 'newtab' : url;
      this._destroyWebview(tab); tab.internal = k; tab.url = url; tab.hibernated = false;
      this.updateTabTitle(tab.id, tr(INTERNAL_META[k].titleKey));
      if (tab.id === this.activeTabId) this.switchTab(tab.id);
      return;
    }
    tab.internal = null; tab.hibernated = false; el.internalView.classList.add('hidden');
    if (tab.webview) { tab.url = url; tab.webview.src = url; } else this._attachWebview(tab, url);
    if (tab.id === this.activeTabId) { el.urlInput.value = url; syncUrlBarLock(tab); }
  }

  goBack() { const t = this.getActiveTab(); if (t && !isLockedAppTab(t) && t.webview?.canGoBack()) t.webview.goBack(); }
  goForward() { const t = this.getActiveTab(); if (t && !isLockedAppTab(t) && t.webview?.canGoForward()) t.webview.goForward(); }
  refresh() { const t = this.getActiveTab(); if (!t) return; if (t.internal) views.render(t.internal, el.internalView, viewCtx()); else t.webview?.reload(); }
  updateNavButtons() { const t = this.getActiveTab(), locked = isLockedAppTab(t); el.btnBack.disabled = locked || !(t?.webview?.canGoBack()); el.btnForward.disabled = locked || !(t?.webview?.canGoForward()); }
  updateTabTitle(id, title) { const t = this.tabs.get(id); if (!t) return; t.title = title || 'Untitled'; const n = t.element.querySelector('.tab-title'); if (n) { n.textContent = t.title; n.title = t.title; } }
  updateTabFavicon(id, src) {
    const t = this.tabs.get(id); if (!t) return;
    let img = t.element.querySelector('.tab-favicon');
    if (!img) { img = document.createElement('img'); img.className = 'tab-favicon'; const d = t.element.querySelector('.tab-dot'); if (d) d.replaceWith(img); else t.element.prepend(img); }
    img.src = src;
  }
}

const tabManager = new TabManager();
const terminalPanel = new TerminalPanel();
let selectedSuggestionIndex = -1, currentSuggestions = [];

const viewCtx = () => ({
  state, tr, i18n, showToast, navigate: (u) => navigate(u), openInternal: (k) => openInternalPage(k),
  openTerminal: () => { if (!terminalPanel.isOpen) terminalPanel.open(); },
  copyEnv: () => navigator.clipboard.writeText(buildEnvCommands().combined).then(() => showToast(tr('toast_env_copied'))).catch(() => {}),
  saveBookmarks: () => window.electronAPI.saveBookmarks(state.bookmarks).catch(() => {}),
  toggleConnection, persistConfig, showAdbHelp, flyToDownloads: animateFlyToDownloads
});

function syncActiveInternalView(target = null, data = null) {
  const tab = tabManager.getActiveTab();
  if (tab && tab.internal && (!target || tab.internal === target)) views.sync(tab.internal, el.internalView, data);
}

function openInternalPage(pageKey) {
  const existing = [...tabManager.tabs.values()].find((t) => t.internal === pageKey);
  if (existing) return tabManager.switchTab(existing.id);
  const active = tabManager.getActiveTab();
  if (active && active.internal === 'newtab') return tabManager.navigate(pageKey);
  tabManager.createTab(pageKey);
}

function processUrl(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const routes = { 'adb://newtab': 'about:blank', 'adb://network': 'adb-status', 'adb://tunnel': 'adb-status', 'adb://wiredrop': 'wiredrop', 'adb://pad': 'wiredrop', 'adb://stats': 'stats', 'adb://history': 'history' };
  if (routes[s]) return routes[s];
  if (s.startsWith('http://') || s.startsWith('https://')) return s;
  if (/^(localhost|\d+\.\d+\.\d+\.\d+|[\w-]+\.[\w.-]+)/i.test(s)) return `${(s.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(s)) ? 'http://' : 'https://'}${s}`;
  return `https://www.google.com/search?q=${encodeURIComponent(s)}`;
}

function navigate(url) {
  if (!url) url = processUrl(el.urlInput.value);
  if (!url) return;
  hideSuggestions();
  if (INTERNAL_META[url] || url === 'about:blank') {
    if (url === 'about:blank') { if (isLockedAppTab(tabManager.getActiveTab())) tabManager.createTab(); else tabManager.navigate('about:blank'); }
    else openInternalPage(url);
    return;
  }
  if (isLockedAppTab(tabManager.getActiveTab()) || tabManager.tabs.size === 0) tabManager.createTab(url); else tabManager.navigate(url);
}

function updateBookmarkStar() {
  const tab = tabManager.getActiveTab(), hide = !tab || !!tab.internal || !tab.url || tab.url === 'about:blank';
  el.btnBookmarkStar.classList.toggle('hidden', hide);
  el.btnBookmarkStar.classList.toggle('is-bookmarked', !hide && state.bookmarks.some((b) => b.url === tab.url));
}

async function toggleActiveBookmark() {
  const tab = tabManager.getActiveTab();
  if (!tab || tab.internal || !tab.url) return;
  const idx = state.bookmarks.findIndex((b) => b.url === tab.url);
  if (idx >= 0) { state.bookmarks.splice(idx, 1); showToast(tr('toast_unbookmarked'), 'muted'); }
  else { state.bookmarks.push({ title: tab.title || tab.url, url: tab.url }); showToast(tr('toast_bookmarked')); pulseClass(el.btnBookmarkStar, 'just-starred', 550); }
  await window.electronAPI.saveBookmarks(state.bookmarks).catch(() => {});
  updateBookmarkStar();
}

function updateZoomIndicator() {
  const t = tabManager.getActiveTab(), pct = t ? Math.round((t.zoomFactor || 1) * 100) : 100;
  el.zoomIndicator.textContent = `${pct}%`; el.zoomIndicator.classList.toggle('hidden', !t || t.internal || pct === 100);
}
function zoomActive(action) {
  const t = tabManager.getActiveTab(), id = t && webContentsIdOf(t.webview);
  if (id) window.electronAPI.zoomApply(id, action).then((f) => { if (f) { t.zoomFactor = f; updateZoomIndicator(); } }).catch(() => {});
}

function toggleHistoryPopover(force) {
  state.historyOpen = typeof force === 'boolean' ? force : !state.historyOpen;
  if (state.historyOpen && state.downloadsOpen) toggleDownloads(false);
  el.historyPanel.classList.toggle('hidden', !state.historyOpen); el.btnHistory.classList.toggle('active', state.historyOpen);
  if (state.historyOpen) { renderHistoryPopover(); el.historySearchInput.focus(); }
}
async function renderHistoryPopover() {
  const list = await window.electronAPI.searchHistory((el.historySearchInput.value || '').trim()).catch(() => []);
  el.historyPopList.innerHTML = '';
  if (!list.length) { el.historyPopList.innerHTML = `<div class="downloads-empty">${escapeHtml(tr('no_matching_history'))}</div>`; return; }
  for (const item of list.slice(0, 12)) {
    const row = document.createElement('div'); row.className = 'history-pop-item';
    const time = item.timestamp ? new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    row.innerHTML = `<span class="history-pop-title">${escapeHtml(item.title || item.url)}</span><span class="history-pop-time">${escapeHtml(time)}</span>`;
    row.onclick = () => { toggleHistoryPopover(false); navigate(item.url); };
    el.historyPopList.appendChild(row);
  }
}

function toggleDownloads(force) {
  state.downloadsOpen = typeof force === 'boolean' ? force : !state.downloadsOpen;
  if (state.downloadsOpen && state.historyOpen) toggleHistoryPopover(false);
  el.downloadsPanel.classList.toggle('hidden', !state.downloadsOpen);
  renderDownloads();
}
function renderDownloads() {
  const list = state.downloads, running = list.filter((d) => d.state === 'progressing' || d.state === 'paused').length;
  el.downloadsBadge.textContent = String(running); el.downloadsBadge.classList.toggle('hidden', running === 0);
  el.btnDownloads.classList.toggle('active', state.downloadsOpen);
  if (!state.downloadsOpen) return;
  el.downloadsList.innerHTML = list.length ? '' : `<div class="downloads-empty">${escapeHtml(tr('no_downloads'))}</div>`;
  for (const item of list) {
    const live = item.state === 'progressing' || item.state === 'paused', pct = item.total ? Math.min(100, Math.round((item.received / item.total) * 100)) : null;
    const row = document.createElement('div'); row.className = 'download-item';
    const size = `${formatBytes(item.received)}${item.total ? ` / ${formatBytes(item.total)}` : ''}`;
    const metaText = item.state === 'completed' ? formatBytes(item.received) : item.state === 'cancelled' ? 'Cancelled' : item.state === 'interrupted' ? 'Failed' : `${size}${pct !== null ? ` · ${pct}%` : ''}`;
    row.innerHTML = `<div class="download-main"><div class="download-name${item.state === 'completed' ? ' done' : ''}">${escapeHtml(item.filename)}</div><div class="download-meta">${escapeHtml(metaText)}</div></div><div class="download-actions"></div>${live && pct !== null ? `<div class="download-progress"><span style="width:${pct}%"></span></div>` : ''}`;
    if (item.state === 'completed') row.querySelector('.download-name').onclick = () => window.electronAPI.openDownload(item.id).catch(() => {});
    const acts = row.querySelector('.download-actions');
    const addBtn = (svg, fn) => { const b = document.createElement('button'); b.className = 'download-btn'; b.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2">${svg}</svg>`; b.onclick = fn; acts.appendChild(b); };
    if (item.state === 'progressing') addBtn('<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>', () => window.electronAPI.pauseDownload(item.id));
    if (item.state === 'paused') addBtn('<polygon points="5 3 19 12 5 21 5 3"/>', () => window.electronAPI.resumeDownload(item.id));
    if (live) addBtn('<path d="M18 6 6 18M6 6l12 12"/>', () => window.electronAPI.cancelDownload(item.id));
    else {
      if (item.state === 'completed') addBtn('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', () => window.electronAPI.showDownload(item.id));
      addBtn('<path d="M18 6 6 18M6 6l12 12"/>', () => window.electronAPI.removeDownload(item.id, false));
    }
    el.downloadsList.appendChild(row);
  }
}

async function showSuggestions(items) {
  currentSuggestions = items || []; selectedSuggestionIndex = -1; el.urlSuggestions.innerHTML = '';
  currentSuggestions.forEach((item, i) => {
    const div = document.createElement('div'); div.className = 'url-suggestion-item';
    div.innerHTML = `<span class="url-suggestion-text">${escapeHtml(item.title || item.url)}</span><span class="url-suggestion-url">${escapeHtml(item.url)}</span>`;
    div.onmousedown = (e) => { e.preventDefault(); navigate(item.url); };
    div.onmouseenter = () => { selectedSuggestionIndex = i; };
    el.urlSuggestions.appendChild(div);
  });
}
function hideSuggestions() { el.urlSuggestions.innerHTML = ''; currentSuggestions = []; selectedSuggestionIndex = -1; }

function showContextMenu({ x, y, url, selectionText, webview, type }) {
  $('context-menu')?.remove();
  const menu = document.createElement('div'); menu.id = 'context-menu'; menu.className = 'context-menu';
  let html = type === 'link' ? '<div class="menu-item" data-a="new">Open link in new tab</div><div class="menu-item" data-a="copy">Copy link</div><div class="menu-divider"></div>'
    : type === 'selection' ? '<div class="menu-item" data-a="copy">Copy</div><div class="menu-divider"></div>' : '';
  menu.innerHTML = html + '<div class="menu-item" data-a="back">Back</div><div class="menu-item" data-a="fwd">Forward</div><div class="menu-item" data-a="reload">Reload</div><div class="menu-divider"></div><div class="menu-item" data-a="dev">DevTools</div>';
  menu.style.left = `${Math.min(x, window.innerWidth - 190)}px`; menu.style.top = `${Math.min(y, window.innerHeight - 220)}px`;
  (el.appFrame || document.body).appendChild(menu);
  menu.onclick = (e) => {
    const a = e.target.dataset.a;
    if (a === 'new') tabManager.createTab(url);
    else if (a === 'copy') navigator.clipboard.writeText(url || selectionText);
    else if (a === 'back') webview.goBack();
    else if (a === 'fwd') webview.goForward();
    else if (a === 'reload') webview.reload();
    else if (a === 'dev') { const id = webContentsIdOf(webview); if (id) window.electronAPI.toggleDevTools(id).catch(() => {}); }
    menu.remove();
  };
  setTimeout(() => document.addEventListener('click', function rm(e) { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', rm); } }), 0);
}

let wasBridgeOnline = false;
function updateConnectionUI() {
  const indicator = el.connectionStatus.querySelector('.status-indicator');
  const device = state.devices.find((d) => d.id === state.config.deviceId) || state.devices[0];
  const tunnelUp = state.connected && state.tunnelAlive, port = state.config.localPort || 7890, online = !!(tunnelUp && !state.proxyReason);
  let tone = 'disconnected', capCls = '', routeCls = '', routeText = tr('adb_lock'), sub = tr('nic_locked');
  if (online) { tone = 'connected'; capCls = routeCls = 'is-online'; routeText = `:${port}`; sub = `${typeof state.latencyMs === 'number' ? state.latencyMs + ' ms · ' : ''}:${port}`; }
  else if (tunnelUp) { tone = 'error'; capCls = routeCls = 'is-error'; routeText = sub = tr('proxy_down'); }
  else if (state.autoConnecting || (state.devices.length > 0 && state.probeInFlight)) { tone = 'connecting'; capCls = routeCls = 'is-connecting'; routeText = sub = tr('connecting'); }
  else if (device) { tone = 'connecting'; capCls = 'is-connecting'; sub = tr('ready'); }
  indicator.className = `status-indicator ${tone}`;
  el.connectionStatus.className = `connection-status bridge-capsule no-drag ${capCls}`;
  if (online && !wasBridgeOnline) pulseClass(el.connectionStatus, 'just-connected', 600);
  wasBridgeOnline = online;
  el.sbDeviceName.textContent = device ? device.id : tr('no_device'); el.sbDeviceSub.textContent = sub;
  el.topRouteChip.className = `route-chip ${routeCls}`; el.topRouteLabel.textContent = routeText;
  syncActiveInternalView('adb-status'); syncActiveInternalView('newtab');
}

async function autoConnect() {
  if (state.autoConnecting || state.connected || state.devices.length === 0 || state.manuallyDisconnected) return;
  state.autoConnecting = true; updateConnectionUI();
  for (let attempt = 1; state.devices.length > 0 && !state.connected; attempt++) {
    try {
      await window.electronAPI.connect({ localPort: state.config.localPort, remotePort: state.config.remotePort, proxyType: state.config.proxyType, deviceId: state.config.deviceId || '' });
      state.connected = state.tunnelAlive = true; state.activeTunnelConfig = { ...state.config };
    } catch { updateConnectionUI(); await sleep(Math.min(2000 * 2 ** Math.min(attempt - 1, 4), 30000)); }
  }
  state.autoConnecting = false; updateConnectionUI();
}

async function toggleConnection() {
  if (!state.connected) {
    state.manuallyDisconnected = false;
    if (state.devices.length === 0) { await window.electronAPI.disconnect().catch(() => {}); showToast(tr('toast_no_usb'), 'muted'); }
    return autoConnect();
  }
  await window.electronAPI.disconnect().catch(() => {});
  state.connected = state.tunnelAlive = false; state.latencyMs = null; state.manuallyDisconnected = true;
  showToast(tr('toast_disconnected'), 'muted'); updateConnectionUI();
}

function applyTheme(theme) {
  const t = state.config.theme = theme === 'light' ? 'light' : 'dark';
  document.body.setAttribute('data-theme', t); el.appFrame.setAttribute('data-theme', t);
  document.querySelectorAll('.theme-pick-card').forEach((c) => c.classList.toggle('active', c.dataset.themePick === t));
}

function applyLanguage(lang) {
  const l = state.config.language = lang === 'en' ? 'en' : 'zh';
  i18n.setLang(l); i18n.applyDom(document, l);
  if ($('settings-language')) $('settings-language').value = l;
  tabManager.tabs.forEach((tab, id) => { if (tab.internal) tabManager.updateTabTitle(id, tr(INTERNAL_META[tab.internal].titleKey)); });
  const cur = tabManager.getActiveTab();
  if (cur?.internal) views.render(cur.internal, el.internalView, viewCtx());
  syncUrlBarLock(cur); updateConnectionUI();
}

function applySidebarCollapsed(c) {
  state.config.sidebarCollapsed = !!c; el.appFrame.classList.toggle('sidebar-collapsed', !!c);
  if ($('settings-compact-sidebar')) $('settings-compact-sidebar').checked = !!c;
  setTimeout(resizeWebviewsToContainer, 200);
}

function applyTerminalDockOrientation(pos) {
  const bottom = pos === 'bottom'; state.config.terminalDockPos = bottom ? 'bottom' : 'right';
  el.mainContent.classList.toggle('terminal-dock-bottom', bottom);
  if (bottom) { el.terminalPanel.style.removeProperty('width'); el.terminalPanel.style.removeProperty('min-width'); el.terminalPanel.style.setProperty('height', '250px', 'important'); }
  else { el.terminalPanel.style.removeProperty('height'); el.terminalPanel.style.setProperty('width', '390px', 'important'); el.terminalPanel.style.setProperty('min-width', '390px', 'important'); }
  setTimeout(() => { terminalPanel.fitActive(); resizeWebviewsToContainer(); }, 40);
}

async function persistConfig() {
  try { await window.electronAPI.setConfig(state.config); } catch { showToast(tr('toast_settings_failed'), 'error'); return; }
  const a = state.activeTunnelConfig;
  if (state.connected && a && (a.localPort !== state.config.localPort || a.remotePort !== state.config.remotePort || (a.socksPort || 0) !== (state.config.socksPort || 0) || a.proxyType !== state.config.proxyType || (a.deviceId || '') !== (state.config.deviceId || ''))) {
    state.manuallyDisconnected = state.connected = state.tunnelAlive = false; autoConnect();
  }
  syncActiveInternalView('adb-status');
}

function buildEnvCommands() {
  const p = state.config.localPort || 7890, proxyUrl = `${state.config.proxyType === 'socks5' ? 'socks5' : 'http'}://127.0.0.1:${p}`;
  const socksAll = state.config.socksPort > 0 ? `socks5://127.0.0.1:${p < 65535 ? p + 1 : p - 1}` : proxyUrl;
  return state.envShell === 'bash'
    ? { http: `export HTTP_PROXY="${proxyUrl}"`, https: `export HTTPS_PROXY="${proxyUrl}"`, all: `export ALL_PROXY="${socksAll}"`, combined: `export HTTP_PROXY="${proxyUrl}"\nexport HTTPS_PROXY="${proxyUrl}"\nexport ALL_PROXY="${socksAll}"` }
    : { http: `$env:HTTP_PROXY = "${proxyUrl}"`, https: `$env:HTTPS_PROXY = "${proxyUrl}"`, all: `$env:ALL_PROXY = "${socksAll}"`, combined: `$env:HTTP_PROXY = "${proxyUrl}"\n$env:HTTPS_PROXY = "${proxyUrl}"\n$env:ALL_PROXY = "${socksAll}"` };
}

function showAdbHelp() {
  const m = document.createElement('div'); m.className = 'modal active';
  m.innerHTML = '<div class="modal-content" style="padding:20px;gap:10px"><h3>Install ADB (Offline)</h3><p style="font-size:12px;color:var(--zf-text-2)">Place Android platform-tools in <code>bundled-tools/platform-tools</code> or add <code>adb</code> to PATH.</p><button class="btn-primary" type="button">OK</button></div>';
  m.querySelector('button').onclick = () => m.remove(); (el.appFrame || document.body).appendChild(m);
}

function openSettings() {
  el.settingsProxyPort.value = state.config.localPort; el.settingsRemotePort.value = state.config.remotePort; el.settingsProxyType.value = state.config.proxyType;
  $('settings-socks-port').value = state.config.socksPort || 0; $('settings-ssh-port').value = state.config.sshPort || 8022;
  $('settings-ssh-remote-port').value = state.config.sshRemotePort || 8022; $('settings-wiredrop-port').value = state.config.wireDropPort || 7895;
  $('settings-language').value = state.config.language || 'zh'; $('settings-mcp-enabled').checked = !!state.config.mcpEnabled;
  $('settings-mcp-port').value = state.config.mcpPort || 8787; $('settings-compact-sidebar').checked = !!state.config.sidebarCollapsed;
  $('settings-terminal-dock').value = state.config.terminalDockPos || 'right';
  $('settings-device').innerHTML = `<option value="">${escapeHtml(tr('device_auto'))}</option>` + state.devices.map((d) => `<option value="${escapeHtml(d.id)}"${d.id === state.config.deviceId ? ' selected' : ''}>${escapeHtml(d.id)}</option>`).join('');
  $('settings-mcp-url').value = state.mcp?.url || '';
  $('settings-mcp-status').textContent = state.mcp?.error ? `Error: ${state.mcp.error}` : state.mcp?.listening ? 'Listening' : state.mcp?.enabled ? 'Starting...' : 'Disabled';
  window.electronAPI.getLogPath().then((p) => { $('settings-log-path').value = p; }).catch(() => {});
  const cmds = buildEnvCommands();
  const bindCopy = (id, text) => { const b = $(id); if (b) b.onclick = () => navigator.clipboard.writeText(text).then(() => { $('env-preview-code').textContent = text; $('env-preview').classList.add('visible'); b.classList.add('copied'); setTimeout(() => b.classList.remove('copied'), 1200); }).catch(() => {}); };
  bindCopy('copy-env-http', cmds.http); bindCopy('copy-env-https', cmds.https); bindCopy('copy-env-all', cmds.all); bindCopy('copy-env-all-combined', cmds.combined);
  $('btn-copy-mcp').onclick = () => { if (state.mcp?.url) navigator.clipboard.writeText(state.mcp.url).then(() => showToast(tr('toast_mcp_copied'))).catch(() => {}); };
  $('btn-open-log-folder').onclick = () => window.electronAPI.openLogFolder().catch(() => {});
  $('btn-clear-logs').onclick = async () => { if (await window.electronAPI.clearLogs().catch(() => false)) showToast(tr('toast_logs_cleared'), 'muted'); };
  el.settingsModal.classList.add('active');
}

async function handleMcpTabRequest(kind, args) {
  const byWc = (id) => [...tabManager.tabs.values()].find((t) => webContentsIdOf(t.webview) === id) || null;
  if (kind === 'tabs.list') return [...tabManager.tabs.values()].map((t) => ({ id: webContentsIdOf(t.webview), url: t.url, title: t.title, active: tabManager.activeTabId === t.id })).filter((t) => t.id);
  if (kind === 'tabs.create') {
    const prev = tabManager.activeTabId, id = tabManager.createTab(args.url && args.url !== 'about:blank' ? args.url : undefined, { active: args.active !== false }), tab = tabManager.tabs.get(id);
    if (tab.webview) await new Promise((r) => { tab.webview.addEventListener('did-attach', r, { once: true }); setTimeout(r, 3000); });
    if (args.active === false && prev && tabManager.tabs.has(prev)) tabManager.switchTab(prev);
    return { id: webContentsIdOf(tab.webview), url: tab.url, title: tab.title };
  }
  if (kind === 'tabs.select') { const t = byWc(args.id); if (!t) return false; tabManager.switchTab(t.id); return true; }
  if (kind === 'tabs.close') { const t = byWc(args.id); if (!t) return false; tabManager.closeTab(t.id); return true; }
  throw new Error(`unknown request ${kind}`);
}

function setupEventListeners() {
  el.btnSidebarToggle.onclick = () => { applySidebarCollapsed(!state.config.sidebarCollapsed); persistConfig(); };
  el.btnWinMin.onclick = () => window.electronAPI.windowMinimize();
  el.btnWinMax.onclick = () => window.electronAPI.windowToggleMaximize();
  el.btnWinClose.onclick = () => window.electronAPI.windowClose();
  el.btnBack.onclick = () => tabManager.goBack();
  el.btnForward.onclick = () => tabManager.goForward();
  el.btnRefresh.onclick = () => { pulseClass(el.btnRefresh, 'spin-once', 500); tabManager.refresh(); };
  el.btnHome.onclick = () => { if (isLockedAppTab(tabManager.getActiveTab())) tabManager.createTab(); else tabManager.navigate('about:blank'); };
  el.btnBookmarkStar.onclick = toggleActiveBookmark;
  el.topRouteChip.onclick = () => openInternalPage('adb-status');
  el.pinnedTiles?.querySelectorAll('.pin-tile').forEach((b) => { b.onclick = () => b.dataset.pinUrl && navigate(b.dataset.pinUrl); });
  el.urlInput.addEventListener('keydown', (e) => {
    if (isLockedAppTab(tabManager.getActiveTab())) return e.preventDefault();
    if (e.key === 'Enter') { e.preventDefault(); navigate(selectedSuggestionIndex >= 0 && currentSuggestions[selectedSuggestionIndex] ? currentSuggestions[selectedSuggestionIndex].url : null); }
    else if (e.key === 'Escape') hideSuggestions();
  });
  el.urlInput.addEventListener('input', async () => {
    if (isLockedAppTab(tabManager.getActiveTab())) return hideSuggestions();
    const q = el.urlInput.value.trim();
    if (q) showSuggestions(await window.electronAPI.searchHistory(q).catch(() => [])); else hideSuggestions();
  });
  el.urlInput.addEventListener('focus', () => { if (!isLockedAppTab(tabManager.getActiveTab())) el.urlInput.select(); });
  el.urlInput.addEventListener('blur', () => setTimeout(hideSuggestions, 180));
  el.btnNewTab.onclick = () => tabManager.createTab();
  el.connectionStatus.onclick = (e) => { if (!e.target.closest('#btn-bridge-power')) openInternalPage('adb-status'); };
  el.btnBridgePower.onclick = (e) => { e.stopPropagation(); toggleConnection(); };
  el.btnTerminal.onclick = () => terminalPanel.toggle();
  el.btnWireDrop.onclick = () => openInternalPage('wiredrop');
  el.btnDownloads.onclick = () => toggleDownloads();
  el.btnClearDownloads.onclick = async () => { for (const d of state.downloads.filter((x) => x.state !== 'progressing' && x.state !== 'paused')) await window.electronAPI.removeDownload(d.id, false).catch(() => {}); };
  el.btnHistory.onclick = () => toggleHistoryPopover();
  el.historySearchInput.oninput = renderHistoryPopover;
  el.btnClearHistoryPop.onclick = async () => { await window.electronAPI.clearHistory().catch(() => {}); renderHistoryPopover(); syncActiveInternalView('history', []); showToast(tr('toast_logs_cleared'), 'muted'); };
  el.btnOpenHistoryTab.onclick = () => { toggleHistoryPopover(false); openInternalPage('history'); };
  el.btnSettings.onclick = openSettings;
  el.zoomIndicator.onclick = () => zoomActive('reset');
  document.addEventListener('click', (e) => {
    if (state.downloadsOpen && !el.downloadsPanel.contains(e.target) && !el.btnDownloads.contains(e.target)) toggleDownloads(false);
    if (state.historyOpen && !el.historyPanel.contains(e.target) && !el.btnHistory.contains(e.target)) toggleHistoryPopover(false);
  });
  el.btnCloseSettings.onclick = el.btnCancelSettings.onclick = () => el.settingsModal.classList.remove('active');
  el.settingsModal.onclick = (e) => { if (e.target === el.settingsModal) el.settingsModal.classList.remove('active'); };
  el.btnSaveSettings.onclick = async () => {
    Object.assign(state.config, {
      localPort: parseInt(el.settingsProxyPort.value, 10) || 7890, remotePort: parseInt(el.settingsRemotePort.value, 10) || 7890,
      proxyType: el.settingsProxyType.value, socksPort: Math.max(0, parseInt($('settings-socks-port').value, 10) || 0),
      deviceId: $('settings-device').value, sshPort: parseInt($('settings-ssh-port').value, 10) || 8022,
      sshRemotePort: parseInt($('settings-ssh-remote-port').value, 10) || 8022, wireDropPort: parseInt($('settings-wiredrop-port').value, 10) || 7895,
      mcpEnabled: $('settings-mcp-enabled').checked, mcpPort: parseInt($('settings-mcp-port').value, 10) || 8787
    });
    applyLanguage($('settings-language').value); applySidebarCollapsed($('settings-compact-sidebar').checked); applyTerminalDockOrientation($('settings-terminal-dock').value);
    await persistConfig(); el.settingsModal.classList.remove('active'); showToast(tr('toast_settings_saved'));
  };
  document.querySelectorAll('.settings-nav-btn').forEach((b) => {
    b.onclick = () => {
      document.querySelectorAll('.settings-nav-btn').forEach((x) => x.classList.toggle('active', x === b));
      document.querySelectorAll('.settings-pane').forEach((p) => p.classList.toggle('hidden', p.id !== `spane-${b.dataset.settingsTab}`));
    };
  });
  document.querySelectorAll('.theme-pick-card').forEach((c) => { c.onclick = () => applyTheme(c.dataset.themePick); });
  $('settings-language').onchange = (e) => applyLanguage(e.target.value);
  document.querySelectorAll('[data-env-shell]').forEach((b) => {
    b.onclick = () => { state.envShell = b.dataset.envShell; document.querySelectorAll('[data-env-shell]').forEach((x) => x.classList.toggle('active', x === b)); openSettings(); };
  });
  $('btn-clear-ssh-creds').onclick = async () => { await window.electronAPI.clearCredentials().catch(() => {}); terminalPanel.credentials = null; terminalPanel.promptNextSsh = true; showToast(tr('toast_ssh_cleared'), 'muted'); };
  el.btnCloseTerminal.onclick = () => terminalPanel.hide();
  el.btnTerminalAddAdb.onclick = () => terminalPanel.create('adb');
  el.btnTerminalAddSsh.onclick = () => terminalPanel.create('ssh');
  el.btnTerminalDockFlip.onclick = () => { applyTerminalDockOrientation(state.config.terminalDockPos === 'bottom' ? 'right' : 'bottom'); persistConfig(); };
  let resizing = false, startCoord = 0, startSize = 0;
  el.terminalResizeHandle.onmousedown = (e) => {
    resizing = true; const bot = state.config.terminalDockPos === 'bottom';
    startCoord = bot ? e.clientY : e.clientX; startSize = bot ? el.terminalPanel.offsetHeight : el.terminalPanel.offsetWidth;
    el.terminalResizeHandle.classList.add('dragging'); e.preventDefault();
  };
  document.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    if (state.config.terminalDockPos === 'bottom') el.terminalPanel.style.setProperty('height', `${Math.max(150, Math.min(window.innerHeight * 0.55, startSize - (e.clientY - startCoord)))}px`, 'important');
    else { const w = Math.max(260, Math.min(window.innerWidth * 0.7, startSize - (e.clientX - startCoord))); el.terminalPanel.style.setProperty('width', `${w}px`, 'important'); el.terminalPanel.style.setProperty('min-width', `${w}px`, 'important'); }
    terminalPanel.fitActive(); resizeWebviewsToContainer();
  });
  document.addEventListener('mouseup', () => { if (resizing) { resizing = false; el.terminalResizeHandle.classList.remove('dragging'); } });
  el.findInput.oninput = () => { const wv = tabManager.getActiveWebview(); if (wv && el.findInput.value) wv.findInPage(el.findInput.value); else el.findCount.textContent = ''; };
  el.findNext.onclick = () => { const wv = tabManager.getActiveWebview(); if (wv && el.findInput.value) wv.findInPage(el.findInput.value); };
  el.findPrev.onclick = () => { const wv = tabManager.getActiveWebview(); if (wv && el.findInput.value) wv.findInPage(el.findInput.value, { forward: false, findNext: true }); };
  el.findClose.onclick = () => { el.findBar.classList.remove('active'); el.findInput.value = ''; el.findCount.textContent = ''; tabManager.getActiveWebview()?.stopFindInPage('clearSelection'); };
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); el.findBar.classList.add('active'); el.findInput.focus(); el.findInput.select(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 't') { e.preventDefault(); tabManager.createTab(); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'w') { e.preventDefault(); tabManager.closeTab(tabManager.activeTabId); }
    if ((e.ctrlKey || e.metaKey) && e.key === 'l') { e.preventDefault(); if (!isLockedAppTab(tabManager.getActiveTab())) { el.urlInput.focus(); el.urlInput.select(); } }
    if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key === 'r')) { e.preventDefault(); tabManager.refresh(); }
    if ((e.ctrlKey || e.metaKey) && ['=', '+', '-', '0'].includes(e.key)) { e.preventDefault(); zoomActive(e.key === '-' ? 'out' : e.key === '0' ? 'reset' : 'in'); }
    if (e.key === 'Escape' && el.findBar.classList.contains('active')) el.findClose.click();
  });
}

async function init() {
  window.electronAPI.getAppVersion().then((v) => { el.appVersionChip.textContent = el.aboutVersion.textContent = `v${v}`; }).catch(() => {});
  window.electronAPI.onDeviceChanged((devices) => { state.devices = devices || []; updateDeviceUI(); });
  window.electronAPI.onConnectionStatusChanged?.(() => {});
  window.electronAPI.onStatusChanged?.((s) => { state.connected = state.tunnelAlive = !!s.connected; if (!s.connected) state.latencyMs = null; updateConnectionUI(); });
  window.electronAPI.onAdbError((err) => { state.adbError = err; updateConnectionUI(); });
  window.electronAPI.onMcpStatus((s) => { state.mcp = s || state.mcp; syncActiveInternalView('adb-status'); });
  window.electronAPI.onMcpRequest(async ({ id, kind, args }) => {
    try { window.electronAPI.mcpRespond(id, await handleMcpTabRequest(kind, args || {})); }
    catch (err) { window.electronAPI.mcpRespond(id, { __error: String(err?.message || err) }); }
  });
  window.electronAPI.onWireDropUpdated((d) => { state.wireDrop = d || state.wireDrop; syncActiveInternalView('wiredrop'); syncActiveInternalView('adb-status'); });
  window.electronAPI.onZoomChanged(({ webContentsId, factor }) => {
    tabManager.tabs.forEach((t) => { if (webContentsIdOf(t.webview) === webContentsId) { t.zoomFactor = factor; if (t.id === tabManager.activeTabId) updateZoomIndicator(); } });
  });
  window.electronAPI.onAdbDownloadProgress((d) => { state.adbDownload = typeof d.progress === 'number' ? d.progress : 0; syncActiveInternalView('adb-status'); });
  let dlReady = false; const seenDl = new Set();
  window.electronAPI.onDownloadsChanged((list) => {
    const items = list || [];
    if (dlReady) { if (items.some((i) => i?.id && !seenDl.has(i.id) && seenDl.add(i.id))) animateFlyToDownloads(); }
    else items.forEach((i) => i?.id && seenDl.add(i.id));
    state.downloads = items; renderDownloads();
  });
  try {
    const [cfg, bms, devs, st, wd, mcp, dls] = await Promise.all([
      window.electronAPI.getConfig(), window.electronAPI.getBookmarks().catch(() => []), window.electronAPI.getDevices().catch(() => []),
      window.electronAPI.getStatus().catch(() => ({ connected: false })), window.electronAPI.wireDropGetState().catch(() => state.wireDrop),
      window.electronAPI.getMcpStatus().catch(() => state.mcp), window.electronAPI.getDownloads().catch(() => [])
    ]);
    state.config = { ...state.config, ...cfg }; state.bookmarks = Array.isArray(bms) ? bms : []; state.devices = devs || [];
    state.connected = state.tunnelAlive = !!st.connected; state.wireDrop = wd || state.wireDrop; state.mcp = mcp || state.mcp;
    state.downloads = dls || []; dls.forEach((i) => i?.id && seenDl.add(i.id)); dlReady = true;
    applyTheme(state.config.theme); applyLanguage(state.config.language);
    applySidebarCollapsed(state.config.sidebarCollapsed); applyTerminalDockOrientation(state.config.terminalDockPos);
    renderDownloads(); updateDeviceUI();
  } catch (err) { console.error('[Init]', err); }
  setupEventListeners();
  tabManager.createTab();
  setInterval(async () => {
    if (state.autoConnecting || state.probeInFlight) return;
    state.probeInFlight = true;
    try {
      const r = await window.electronAPI.probe();
      if (r.devices) state.devices = r.devices;
      state.connected = !!r.connected; state.tunnelAlive = !!r.tunnelAlive; state.proxyAlive = !!r.proxyAlive;
      state.proxyReason = r.proxyReason || null; state.latencyMs = typeof r.latencyMs === 'number' ? r.latencyMs : null;
      updateConnectionUI();
    } catch {} finally { state.probeInFlight = false; }
  }, 5000);
  setInterval(() => {
    const cur = tabManager.getActiveTab();
    if (cur && (cur.internal === 'adb-status' || cur.internal === 'stats')) window.electronAPI.getStats().then((d) => syncActiveInternalView(cur.internal, d)).catch(() => {});
  }, 2500);
  setInterval(() => {
    const cutoff = Date.now() - 180000;
    tabManager.tabs.forEach((t) => { if (t.webview && t.id !== tabManager.activeTabId && t.lastActiveAt < cutoff) tabManager.hibernateTab(t.id); });
  }, 60000);
}

function updateDeviceUI() {
  if (state.devices.length === 0) { state.connected = false; state.latencyMs = null; state.manuallyDisconnected = false; }
  else if (!state.connected && !state.autoConnecting && !state.manuallyDisconnected) autoConnect();
  updateConnectionUI();
}

document.addEventListener('DOMContentLoaded', init);
window.addEventListener('resize', resizeWebviewsToContainer);
