// DOM Elements
const elements = {
  appFrame: document.getElementById('app-frame'),
  mainContent: document.getElementById('main-content'),

  // Sidebar
  btnSidebarToggle: document.getElementById('btn-sidebar-toggle'),
  connectionStatus: document.getElementById('connection-status'),
  sbDeviceName: document.getElementById('sb-device-name'),
  sbDeviceSub: document.getElementById('sb-device-sub'),
  btnBridgePower: document.getElementById('btn-bridge-power'),
  pinnedTiles: document.getElementById('pinned-tiles'),
  tabBar: document.getElementById('tab-bar'),
  tabList: document.getElementById('tab-list'),
  btnNewTab: document.getElementById('btn-new-tab'),

  // Navigation & Top Bar
  btnBack: document.getElementById('btn-back'),
  btnForward: document.getElementById('btn-forward'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnHome: document.getElementById('btn-home'),
  topRouteChip: document.getElementById('top-route-chip'),
  topRouteLabel: document.getElementById('top-route-label'),
  urlBar: document.getElementById('url-bar'),
  urlInput: document.getElementById('url-input'),
  urlSuggestions: document.getElementById('url-suggestions'),
  zoomIndicator: document.getElementById('zoom-indicator'),
  btnBookmarkStar: document.getElementById('btn-bookmark-star'),

  // Window Controls
  btnWinMin: document.getElementById('btn-win-min'),
  btnWinMax: document.getElementById('btn-win-max'),
  btnWinClose: document.getElementById('btn-win-close'),

  // Sidebar Bottom Utility Dock
  btnTerminal: document.getElementById('btn-terminal'),
  terminalActiveDot: document.getElementById('terminal-active-dot'),
  btnWireDrop: document.getElementById('btn-wiredrop'),
  btnDownloads: document.getElementById('btn-downloads'),
  downloadsBadge: document.getElementById('downloads-badge'),
  btnHistory: document.getElementById('btn-history'),
  btnSettings: document.getElementById('btn-settings'),

  // Popovers
  downloadsPanel: document.getElementById('downloads-panel'),
  downloadsList: document.getElementById('downloads-list'),
  btnClearDownloads: document.getElementById('btn-clear-downloads'),
  historyPanel: document.getElementById('history-panel'),
  historySearchInput: document.getElementById('history-search-input'),
  historyPopList: document.getElementById('history-pop-list'),
  btnClearHistoryPop: document.getElementById('btn-clear-history-pop'),
  btnOpenHistoryTab: document.getElementById('btn-open-history-tab'),

  // Settings Modal
  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  btnCancelSettings: document.getElementById('btn-cancel-settings'),
  btnSaveSettings: document.getElementById('btn-save-settings'),
  settingsProxyPort: document.getElementById('settings-proxy-port'),
  settingsRemotePort: document.getElementById('settings-remote-port'),
  settingsProxyType: document.getElementById('settings-proxy-type'),
  appVersionChip: document.getElementById('app-version-chip'),
  aboutVersion: document.getElementById('about-version'),

  // Views
  browserContainer: document.getElementById('browser-container'),
  browserWrapper: document.getElementById('browser-wrapper'),
  progressBar: document.getElementById('progress-bar'),

  // Find Bar
  findBar: document.getElementById('find-bar'),
  findInput: document.getElementById('find-input'),
  findCount: document.getElementById('find-count'),
  findPrev: document.getElementById('find-prev'),
  findNext: document.getElementById('find-next'),
  findClose: document.getElementById('find-close'),

  // Terminal
  terminalPanel: document.getElementById('terminal-panel'),
  terminalContainer: document.getElementById('terminal-container'),
  terminalTabs: document.getElementById('terminal-tabs'),
  btnTerminalAddAdb: document.getElementById('btn-terminal-add-adb'),
  btnTerminalAddSsh: document.getElementById('btn-terminal-add-ssh'),
  btnTerminalDockFlip: document.getElementById('btn-terminal-dock-flip'),
  btnCloseTerminal: document.getElementById('btn-close-terminal'),
  terminalResizeHandle: document.getElementById('terminal-resize-handle'),

  toast: document.getElementById('toast')
};

const i18n = window.APB_I18N;
const tr = (key) => (i18n ? i18n.t(key) : key);

let toastTimer = null;
function showToast(message, tone = 'success') {
  if (!elements.toast) return;
  elements.toast.textContent = message;
  elements.toast.className = 'toast' + (tone === 'muted' ? ' is-muted' : tone === 'error' ? ' is-error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => elements.toast.classList.add('hidden'), 2200);
}

function triggerDownloadCatch(endX, endY) {
  const btn = elements.btnDownloads;
  if (!btn) return;
  btn.classList.remove('dock-catch-bounce');
  void btn.offsetWidth;
  btn.classList.add('dock-catch-bounce');
  setTimeout(() => btn.classList.remove('dock-catch-bounce'), 520);

  const badge = elements.downloadsBadge;
  if (badge && !badge.classList.contains('hidden')) {
    badge.classList.remove('badge-pop');
    void badge.offsetWidth;
    badge.classList.add('badge-pop');
    setTimeout(() => badge.classList.remove('badge-pop'), 450);
  }

  if (typeof endX === 'number' && typeof endY === 'number') {
    const ripple = document.createElement('div');
    ripple.className = 'dock-ripple';
    ripple.style.left = `${endX}px`;
    ripple.style.top = `${endY}px`;
    document.body.appendChild(ripple);
    setTimeout(() => ripple.remove(), 600);
  }
}

function animateFlyToDownloads({ startX, startY, thumbDataUrl } = {}) {
  const targetBtn = elements.btnDownloads;
  if (!targetBtn) return;
  const targetRect = targetBtn.getBoundingClientRect();
  if (!targetRect || (!targetRect.width && !targetRect.height)) return;

  const endX = targetRect.left + targetRect.width / 2;
  const endY = targetRect.top + targetRect.height / 2;

  const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduced) {
    triggerDownloadCatch(endX, endY);
    return;
  }

  let sx = typeof startX === 'number' ? startX : null;
  let sy = typeof startY === 'number' ? startY : null;
  if (sx === null || sy === null) {
    const viewRect = (elements.browserContainer || document.body).getBoundingClientRect();
    sx = viewRect.left + viewRect.width * 0.5;
    sy = viewRect.top + Math.min(110, viewRect.height * 0.25);
  }

  const orb = document.createElement('div');
  if (thumbDataUrl) {
    orb.className = 'fly-orb has-thumb';
    const img = document.createElement('img');
    img.src = thumbDataUrl;
    img.alt = '';
    orb.appendChild(img);
  } else {
    orb.className = 'fly-orb';
    orb.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11"/><polyline points="7 11 12 16 17 11"/><path d="M5 20h14"/></svg>';
  }
  orb.style.transform = `translate3d(${sx}px, ${sy}px, 0) scale(1)`;
  document.body.appendChild(orb);

  // Parabolic quadratic Bezier arcing upward before curving down to the dock button
  const cpX = (sx + endX) * 0.5 + 42;
  const cpY = Math.min(sy, endY) - 110;
  const duration = 560;
  const startedAt = performance.now();

  function step(now) {
    const rawT = Math.min(1, (now - startedAt) / duration);
    const t = rawT < 0.5
      ? 4 * rawT * rawT * rawT
      : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
    const inv = 1 - t;
    const x = inv * inv * sx + 2 * inv * t * cpX + t * t * endX;
    const y = inv * inv * sy + 2 * inv * t * cpY + t * t * endY;
    const scale = rawT < 0.35
      ? 1 + 0.16 * (rawT / 0.35)
      : 1.16 - 0.76 * ((rawT - 0.35) / 0.65);
    const opacity = rawT > 0.85 ? Math.max(0, 1 - (rawT - 0.85) / 0.15) : 1;

    orb.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
    orb.style.opacity = opacity.toFixed(3);

    if (rawT < 1) {
      requestAnimationFrame(step);
    } else {
      orb.remove();
      triggerDownloadCatch(endX, endY);
    }
  }
  requestAnimationFrame(step);
}

// URL History Manager (uses main process for persistence)
class URLHistory {
  async add(url, title = '') {
    if (!url || url === 'about:blank' || isInternalPage(url)) return;
    try {
      const history = await window.electronAPI.addHistory(url, title);
      refreshHistoryTabs(history);
      if (state.historyOpen) renderHistoryPopover();
      return history;
    } catch (e) {
      console.warn('Failed to add URL history:', e);
    }
  }

  async search(query) {
    try {
      return await window.electronAPI.searchHistory(query);
    } catch (e) {
      console.warn('Failed to search URL history:', e);
      return [];
    }
  }

  async clear() {
    try {
      await window.electronAPI.clearHistory();
    } catch (e) {
      console.warn('Failed to clear URL history:', e);
    }
  }
}

// Terminal Panel
const TERMINAL_SCROLLBACK = 10000;
const TERMINAL_THEME = {
  background: '#10131A',
  foreground: '#E2E8F0',
  cursor: '#60A5FA',
  cursorAccent: '#10131A',
  selectionBackground: 'rgba(59, 130, 246, 0.35)',
  black: '#1E293B',
  red: '#F87171',
  green: '#34D399',
  yellow: '#FBBF24',
  blue: '#60A5FA',
  magenta: '#C084FC',
  cyan: '#22D3EE',
  white: '#F1F5F9',
  brightBlack: '#64748B',
  brightRed: '#FCA5A5',
  brightGreen: '#6EE7B7',
  brightYellow: '#FDE68A',
  brightBlue: '#93C5FD',
  brightMagenta: '#D8B4FE',
  brightCyan: '#67E8F9',
  brightWhite: '#FFFFFF'
};

function normalizeTerminalMode(mode) {
  return mode === 'ssh' ? 'ssh' : 'adb';
}

let XtermTerminal = null;
let XtermFitAddon = null;

class TerminalSession {
  constructor(key, id, mode) {
    this.key = key;
    this.id = id;
    this.mode = normalizeTerminalMode(mode);
    this.connecting = true;
    this.connected = false;
    this.closed = false;
    this.disposed = false;
    this.stage = 'connecting';
    this.stageHint = '';
    this.index = 0;
    this.localAdbInput = '';
    this.adbPromptVisible = false;
    this.adbPromptTimer = null;

    this.wrapper = document.createElement('div');
    this.wrapper.className = 'terminal-session';
    this.terminal = new XtermTerminal({
      theme: TERMINAL_THEME,
      fontFamily: '"Cascadia Code", "JetBrains Mono", Consolas, monospace',
      fontSize: 13,
      lineHeight: 1.25,
      cursorBlink: true,
      cursorStyle: 'block',
      scrollback: TERMINAL_SCROLLBACK,
      allowProposedApi: true
    });
    this.fitAddon = new XtermFitAddon();
    this.terminal.loadAddon(this.fitAddon);
    this.terminal.open(this.wrapper);

    this.terminal.onData((data) => {
      if (!this.connected) return;
      if (this.mode === 'adb') this.handleAdbLocalInput(data);
      window.electronAPI.terminalWrite(this.id, data).catch(() => {});
    });
    this.terminal.onResize(({ cols, rows }) => {
      if (this.connected) window.electronAPI.terminalResize(this.id, cols, rows).catch(() => {});
    });
  }

  get modeLabel() {
    return this.mode === 'ssh' ? 'SSH' : 'ADB';
  }

  get title() {
    return `${this.modeLabel} ${this.index || ''}`.trim();
  }

  write(text) {
    this.terminal.write(text);
  }

  setStage(stage, hint = '') {
    this.stage = stage;
    this.stageHint = hint;
    terminalPanel.renderTabs();
  }

  clearAdbPromptTimer() {
    if (this.adbPromptTimer) {
      clearTimeout(this.adbPromptTimer);
      this.adbPromptTimer = null;
    }
  }

  resetAdbFlowState() {
    this.clearAdbPromptTimer();
    this.localAdbInput = '';
    this.adbPromptVisible = false;
  }

  renderAdbPrompt() {
    if (!this.connected || this.mode !== 'adb' || this.adbPromptVisible) return;
    this.terminal.write('\x1b[38;2;96;165;250m>\x1b[0m ');
    this.adbPromptVisible = true;
    this.setStage('ready');
  }

  scheduleAdbPrompt(delay = 220) {
    if (this.mode !== 'adb' || !this.connected) return;
    this.clearAdbPromptTimer();
    this.adbPromptTimer = setTimeout(() => {
      if (!this.connected || this.mode !== 'adb' || this.localAdbInput) return;
      this.renderAdbPrompt();
    }, delay);
  }

  handleAdbLocalInput(data) {
    for (const char of data) {
      if (char === '\r') {
        this.terminal.write('\r\n');
        const hadCommand = this.localAdbInput.trim().length > 0;
        this.localAdbInput = '';
        this.adbPromptVisible = false;
        this.setStage(hadCommand ? 'running' : 'ready');
        if (!hadCommand) this.scheduleAdbPrompt(120);
        continue;
      }
      if (char === '\u007f') {
        if (this.localAdbInput.length > 0) {
          this.localAdbInput = this.localAdbInput.slice(0, -1);
          this.terminal.write('\b \b');
        }
        this.setStage(this.localAdbInput ? 'typing' : 'ready');
        continue;
      }
      if (char === '\t') {
        if (!this.adbPromptVisible) this.renderAdbPrompt();
        this.localAdbInput += '  ';
        this.terminal.write('  ');
        this.setStage('typing');
        continue;
      }
      if (char === '\u0003') {
        this.localAdbInput = '';
        this.adbPromptVisible = false;
        this.terminal.write('^C\r\n');
        this.setStage('ready');
        this.scheduleAdbPrompt(120);
        continue;
      }
      if (char < ' ' || char === '\x7f') continue;
      if (!this.adbPromptVisible) this.renderAdbPrompt();
      this.localAdbInput += char;
      this.terminal.write(char);
      this.setStage('typing');
    }
  }

  handleData(data) {
    if (this.mode === 'adb') {
      this.clearAdbPromptTimer();
      this.adbPromptVisible = false;
      if (data && data.trim()) this.setStage('output');
      this.terminal.write(data);
      this.scheduleAdbPrompt();
      return;
    }
    this.terminal.write(data);
  }

  dispose() {
    this.disposed = true;
    this.connected = false;
    this.resetAdbFlowState();
    this.terminal.dispose();
    this.wrapper.remove();
  }
}

class TerminalPanel {
  constructor() {
    this.sessions = new Map();
    this.byId = new Map();
    this.activeKey = null;
    this.index = { adb: 0, ssh: 0 };
    this.mode = this.loadMode();
    this.credentials = null;
    this.promptNextSsh = true;
    this.xtermReady = false;
    this.listening = false;
    this.isOpen = false;
    this.pendingData = new Map();
    this._keyCounter = 0;
  }

  normalizeMode(mode) {
    return normalizeTerminalMode(mode);
  }

  loadMode() {
    try {
      return normalizeTerminalMode(localStorage.getItem('terminal_mode'));
    } catch (e) {
      return 'adb';
    }
  }

  saveMode(mode) {
    this.mode = normalizeTerminalMode(mode);
    try {
      localStorage.setItem('terminal_mode', this.mode);
    } catch (e) {}
  }

  get active() {
    return this.activeKey !== null ? this.sessions.get(this.activeKey) || null : null;
  }

  hasLiveSession() {
    for (const session of this.sessions.values()) {
      if (session.connected || session.connecting) return true;
    }
    return false;
  }

  async toggle() {
    if (this.isOpen) this.hide();
    else await this.open();
  }

  async open() {
    this.isOpen = true;
    elements.terminalPanel.classList.remove('hidden');
    elements.terminalResizeHandle.classList.remove('hidden');
    elements.btnTerminal.classList.add('active');
    if (elements.terminalActiveDot) elements.terminalActiveDot.classList.remove('hidden');
    elements.mainContent.classList.add('terminal-open');

    if (!this.listening) {
      this.listening = true;
      window.electronAPI.onTerminalData(({ id, data }) => this.onData(id, data));
      window.electronAPI.onTerminalClose(({ id, reason }) => this.onClose(id, reason));
      elements.terminalContainer.addEventListener('click', () => this.focusActive());
      window.addEventListener('resize', () => this.fitActive());
    }

    if (this.sessions.size === 0) {
      await this.create(this.mode);
    }
    setTimeout(() => {
      this.fitActive();
      this.focusActive();
    }, 90);
    setTimeout(() => resizeWebviewsToContainer(), 40);
  }

  hide() {
    this.isOpen = false;
    elements.terminalPanel.classList.add('hidden');
    elements.terminalResizeHandle.classList.add('hidden');
    elements.btnTerminal.classList.remove('active');
    if (elements.terminalActiveDot) elements.terminalActiveDot.classList.add('hidden');
    elements.mainContent.classList.remove('terminal-open');
    setTimeout(() => resizeWebviewsToContainer(), 40);
  }

  async ensureXterm() {
    if (this.xtermReady) return;
    await loadXterm();
    XtermTerminal = window.Terminal && window.Terminal.Terminal ? window.Terminal.Terminal : window.Terminal;
    XtermFitAddon = window.FitAddon && window.FitAddon.FitAddon ? window.FitAddon.FitAddon : window.FitAddon;
    if (typeof XtermTerminal !== 'function' || typeof XtermFitAddon !== 'function') {
      XtermTerminal = XtermFitAddon = null;
      throw new Error('xterm.js failed to load');
    }
    this.xtermReady = true;
  }

  async create(mode) {
    mode = normalizeTerminalMode(mode);
    this.saveMode(mode);
    try {
      await this.ensureXterm();
    } catch (err) {
      showToast('Terminal failed to load', 'error');
      return null;
    }

    const key = `s${++this._keyCounter}`;
    const session = new TerminalSession(key, null, mode);
    session.index = ++this.index[mode];
    this.sessions.set(key, session);
    elements.terminalContainer.appendChild(session.wrapper);
    this.switchTo(key);

    const started = Date.now();
    if (mode === 'ssh') {
      session.setStage('credentials');
      const credentials = await this.getSshCredentials();
      if (session.disposed) return session;
      if (!credentials) {
        session.write('\r\n\x1b[33mConnection cancelled.\x1b[0m\r\n');
        this.markClosed(session, 'Cancelled');
        return session;
      }
      session.write('\x1b[90mConnecting SSH over ADB...\x1b[0m\r\n');
      try {
        const { id } = await window.electronAPI.terminalCreate({
          mode: 'ssh',
          username: credentials.username,
          password: credentials.password,
          localPort: parseInt(state.config.sshPort, 10) || 8022,
          remotePort: parseInt(state.config.sshRemotePort, 10) || 8022
        });
        if (!this.adopt(session, id)) return session;
        session.write(`\x1b[32mSSH connected (${Date.now() - started}ms)\x1b[0m\r\n\r\n`);
        session.setStage('ready');
      } catch (err) {
        this.failSession(session, err.message);
        this.promptNextSsh = true;
        return session;
      }
    } else {
      session.write('\x1b[90mOpening ADB shell...\x1b[0m\r\n');
      try {
        const { id } = await window.electronAPI.terminalCreate({ mode: 'adb' });
        if (!this.adopt(session, id)) return session;
        session.write(`\x1b[32mADB shell connected (${Date.now() - started}ms)\x1b[0m\r\n\r\n`);
        session.renderAdbPrompt();
      } catch (err) {
        this.failSession(session, err.message);
        return session;
      }
    }

    this.fitActive();
    this.focusActive();
    this.syncState();
    return session;
  }

  adopt(session, id) {
    if (session.disposed) {
      window.electronAPI.terminalClose(id).catch(() => {});
      return false;
    }
    session.id = id;
    session.connecting = false;
    session.connected = true;
    this.byId.set(id, session);
    const buffered = this.pendingData.get(id);
    if (buffered) {
      this.pendingData.delete(id);
      for (const text of buffered) session.handleData(text);
    }
    this.renderTabs();
    return true;
  }

  failSession(session, message) {
    state.terminalLastError = message;
    session.connecting = false;
    session.write(`\r\n\x1b[31m${session.modeLabel} failed: ${message}\x1b[0m\r\n`);
    this.markClosed(session, message);
  }

  markClosed(session, reason) {
    if (session.closed) return;
    session.closed = true;
    session.connecting = false;
    session.connected = false;
    session.resetAdbFlowState();
    session.write(`\r\n\x1b[33m[${session.title} closed${reason ? `: ${reason}` : ''}]\x1b[0m\r\n`);
    session.setStage('error', reason || '');
    this.renderTabs();
    this.syncState();
  }

  async close(key) {
    const session = this.sessions.get(key);
    if (!session) return;
    if (session.id && !session.closed) {
      await window.electronAPI.terminalClose(session.id).catch(() => {});
    }
    this.remove(session);
  }

  remove(session) {
    this.sessions.delete(session.key);
    if (session.id) this.byId.delete(session.id);
    session.dispose();
    if (this.sessions.size === 0) state.terminalLastError = '';
    if (this.activeKey === session.key) {
      this.activeKey = null;
      const rest = [...this.sessions.keys()];
      if (rest.length) {
        this.switchTo(rest[rest.length - 1]);
      } else if (this.isOpen) {
        this.create(this.mode);
      }
    }
    this.renderTabs();
    this.syncState();
  }

  switchTo(key) {
    const target = this.sessions.get(key);
    if (!target) return;
    this.sessions.forEach((session) => {
      session.wrapper.classList.toggle('active', session.key === key);
    });
    this.activeKey = key;
    this.renderTabs();
    this.fitActive();
    this.focusActive();
  }

  onData(id, data) {
    const session = this.byId.get(id);
    if (!session) {
      if (this.pendingData.has(id)) this.pendingData.get(id).push(data);
      else this.pendingData.set(id, [data]);
      return;
    }
    session.handleData(data);
  }

  onClose(id, reason) {
    const session = this.byId.get(id);
    if (session) this.markClosed(session, reason);
    else this.pendingData.delete(id);
  }

  renderTabs() {
    const bar = elements.terminalTabs;
    if (!bar) return;
    bar.innerHTML = '';
    for (const session of this.sessions.values()) {
      const tab = document.createElement('div');
      tab.className = `terminal-tab${session.key === this.activeKey ? ' active' : ''}${session.closed ? ' closed' : ''}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(session.key === this.activeKey));
      tab.title = session.closed ? session.stageHint : `${session.title}`;

      const dot = document.createElement('span');
      dot.className = `term-tab-dot is-${session.closed ? 'error' : session.stage}`;
      tab.appendChild(dot);

      const label = document.createElement('span');
      label.textContent = session.title;
      tab.appendChild(label);

      const closeBtn = document.createElement('span');
      closeBtn.className = 'terminal-tab-close';
      closeBtn.setAttribute('role', 'button');
      closeBtn.title = 'Close session';
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.close(session.key);
      });
      tab.appendChild(closeBtn);

      tab.addEventListener('click', () => this.switchTo(session.key));
      bar.appendChild(tab);
    }
  }

  syncState() {
    const active = this.active;
    if (!active) {
      state.terminalStatus = 'disconnected';
    } else if (active.connecting) {
      state.terminalStatus = 'connecting';
    } else if (active.connected) {
      state.terminalStatus = 'connected';
    } else {
      state.terminalStatus = active.closed && active.stageHint ? 'error' : 'disconnected';
    }
    updateTunnelStatusUI();
  }

  async getSshCredentials() {
    if (!this.promptNextSsh && this.credentials) return this.credentials;
    this.credentials = await this.promptCredentials();
    this.promptNextSsh = !this.credentials;
    return this.credentials;
  }

  async loadCredentials() {
    try {
      return await window.electronAPI.loadCredentials();
    } catch (e) {
      return null;
    }
  }

  async saveCredentials(username, password) {
    try {
      await window.electronAPI.saveCredentials({ username, password });
    } catch (e) {}
  }

  async clearCredentials() {
    try {
      await window.electronAPI.clearCredentials();
    } catch (e) {}
  }

  async promptCredentials() {
    const saved = await this.loadCredentials();
    return new Promise((resolve) => {
      const dialog = document.createElement('div');
      dialog.className = 'terminal-credential-dialog';
      dialog.innerHTML = `
        <div class="terminal-credential-content">
          <h3>${escapeHtml(tr('ssh_login'))}</h3>
          <p class="credential-sub">127.0.0.1:${parseInt(state.config.sshPort, 10) || 8022}</p>
          <div class="credential-field">
            <label>${escapeHtml(tr('ssh_username'))}</label>
            <input type="text" id="ssh-username" value="${escapeHtml(saved?.username || '')}" placeholder="u0_a291">
          </div>
          <div class="credential-field">
            <label>${escapeHtml(tr('ssh_password'))}</label>
            <input type="password" id="ssh-password" value="${escapeHtml(saved?.password || '')}" placeholder="${escapeHtml(tr('ssh_password'))}">
          </div>
          <div class="credential-checkbox">
            <label>
              <input type="checkbox" id="ssh-remember" ${saved ? 'checked' : ''}>
              ${escapeHtml(tr('ssh_remember'))}
            </label>
          </div>
          <div class="credential-buttons">
            <button id="ssh-cancel" class="btn-cancel" type="button">${escapeHtml(tr('cancel'))}</button>
            <button id="ssh-connect" class="btn-connect" type="button">${escapeHtml(tr('ssh_connect'))}</button>
          </div>
          <p class="credential-hint">${escapeHtml(tr('ssh_hint'))}</p>
        </div>
      `;
      (elements.appFrame || document.body).appendChild(dialog);

      const usernameInput = document.getElementById('ssh-username');
      const passwordInput = document.getElementById('ssh-password');
      const rememberCheckbox = document.getElementById('ssh-remember');
      const cancelBtn = document.getElementById('ssh-cancel');
      const connectBtn = document.getElementById('ssh-connect');

      const cleanup = () => dialog.remove();
      cancelBtn.onclick = () => { cleanup(); resolve(null); };
      connectBtn.onclick = async () => {
        const username = usernameInput.value.trim();
        const password = passwordInput.value;
        if (rememberCheckbox.checked) await this.saveCredentials(username, password);
        else await this.clearCredentials();
        cleanup();
        resolve({ username, password });
      };
      passwordInput.onkeydown = (e) => { if (e.key === 'Enter') connectBtn.click(); };
      usernameInput.onkeydown = (e) => { if (e.key === 'Enter') passwordInput.focus(); };
      usernameInput.focus();
    });
  }

  fitActive() {
    const session = this.active;
    if (!this.isOpen || !session) return;
    try {
      session.fitAddon.fit();
      session.terminal.refresh(0, session.terminal.rows - 1);
    } catch (e) {}
  }

  focusActive() {
    const session = this.active;
    if (!session) return;
    try { session.terminal.focus(); } catch (e) {}
  }
}

// Resize all webviews to match container
function resizeWebviewsToContainer() {
  const container = elements.browserContainer;
  if (!container) return;
  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w <= 0 || h <= 0) return;
  document.querySelectorAll('webview').forEach((webview) => {
    webview.style.width = w + 'px';
    webview.style.height = h + 'px';
  });
}

function applyTerminalDockOrientation(pos) {
  const dockPos = pos === 'bottom' ? 'bottom' : 'right';
  state.config.terminalDockPos = dockPos;
  elements.mainContent.classList.toggle('terminal-dock-bottom', dockPos === 'bottom');
  const panel = elements.terminalPanel;
  if (dockPos === 'bottom') {
    const savedH = localStorage.getItem('terminal-height');
    const h = savedH ? Math.max(150, Math.min(window.innerHeight * 0.55, parseInt(savedH, 10))) : 250;
    panel.style.removeProperty('width');
    panel.style.removeProperty('min-width');
    panel.style.removeProperty('max-width');
    panel.style.setProperty('height', h + 'px', 'important');
  } else {
    const savedW = localStorage.getItem('terminal-width');
    const w = savedW ? Math.max(260, Math.min(window.innerWidth * 0.7, parseInt(savedW, 10))) : 390;
    panel.style.removeProperty('height');
    panel.style.setProperty('width', w + 'px', 'important');
    panel.style.setProperty('min-width', w + 'px', 'important');
    panel.style.setProperty('max-width', w + 'px', 'important');
  }
  setTimeout(() => {
    resizeWebviewsToContainer();
    terminalPanel.fitActive();
  }, 40);
}

function setupTerminalResize() {
  const handle = elements.terminalResizeHandle;
  const panel = elements.terminalPanel;
  let isDragging = false;
  let startPos = 0;
  let startSize = 0;

  function stopDrag() {
    if (!isDragging) return;
    isDragging = false;
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    if (state.config.terminalDockPos === 'bottom') {
      localStorage.setItem('terminal-height', panel.offsetHeight);
    } else {
      localStorage.setItem('terminal-width', panel.offsetWidth);
    }
    resizeWebviewsToContainer();
    terminalPanel.fitActive();
  }

  handle.addEventListener('pointerdown', (e) => {
    isDragging = true;
    const isBottom = state.config.terminalDockPos === 'bottom';
    startPos = isBottom ? e.clientY : e.clientX;
    startSize = isBottom ? panel.offsetHeight : panel.offsetWidth;
    handle.classList.add('dragging');
    document.body.style.cursor = isBottom ? 'row-resize' : 'col-resize';
    document.body.style.userSelect = 'none';
    handle.setPointerCapture(e.pointerId);
    e.preventDefault();
  });

  handle.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const isBottom = state.config.terminalDockPos === 'bottom';
    if (isBottom) {
      const h = Math.max(150, Math.min(window.innerHeight * 0.65, startSize + (startPos - e.clientY)));
      panel.style.setProperty('height', h + 'px', 'important');
    } else {
      const w = Math.max(260, Math.min(window.innerWidth * 0.7, startSize + (startPos - e.clientX)));
      panel.style.setProperty('width', w + 'px', 'important');
      panel.style.setProperty('min-width', w + 'px', 'important');
      panel.style.setProperty('max-width', w + 'px', 'important');
    }
    terminalPanel.fitActive();
    resizeWebviewsToContainer();
  });

  handle.addEventListener('pointerup', stopDrag);
  handle.addEventListener('pointercancel', stopDrag);
}

// Internal pages
const rendererDir = location.href.substring(0, location.href.lastIndexOf('/'));
const newTabUrl = (page) => `${rendererDir}/${page}`;
const isInternalPage = (url) => typeof url === 'string' && url.startsWith(`${rendererDir}/`);
const INTERNAL_PAGES = {
  'adb-status': 'adb-status-page.html',
  wiredrop: 'wiredrop-page.html',
  history: 'history-page.html',
  stats: 'stats-page.html'
};

function isLockedAppTab(tabOrUrl) {
  if (!tabOrUrl) return false;
  if (typeof tabOrUrl === 'string') return tabOrUrl === 'wiredrop' || tabOrUrl.includes('wiredrop-page.html');
  if (tabOrUrl.url === 'wiredrop') return true;
  try {
    const cur = tabOrUrl.webview && tabOrUrl.webview.getURL();
    return Boolean(cur && cur.includes('wiredrop-page.html'));
  } catch (e) {
    return false;
  }
}

function internalDisplayUrl(url) {
  if (!url) return '';
  if (url.includes('new-tab-page.html')) return 'adb://newtab';
  if (url.includes('adb-status-page.html')) return 'adb://network';
  if (url.includes('wiredrop-page.html')) return tr('url_locked_label');
  if (url.includes('stats-page.html')) return 'adb://stats';
  if (url.includes('history-page.html')) return 'adb://history';
  return '';
}

function syncUrlBarLock(tab) {
  const locked = isLockedAppTab(tab);
  if (elements.urlBar) elements.urlBar.classList.toggle('is-locked', locked);
  if (elements.urlInput) {
    elements.urlInput.readOnly = locked;
    if (locked) {
      elements.urlInput.value = tr('url_locked_label');
      hideSuggestions();
    }
  }
  if (elements.btnBookmarkStar && locked) elements.btnBookmarkStar.classList.add('hidden');
}

function pushThemeToWebview(webview) {
  try {
    webview.executeJavaScript(`if (typeof window.setTheme === 'function') window.setTheme(${JSON.stringify(state.config.theme || 'dark')});`).catch(() => {});
  } catch (e) {}
}

function pushLanguageToWebview(webview) {
  try {
    webview.executeJavaScript(`if (typeof window.setLanguage === 'function') window.setLanguage(${JSON.stringify(state.config.language || 'zh')});`).catch(() => {});
  } catch (e) {}
}

function pushBridgeToNewTab(webview) {
  const device = state.devices.find((d) => d.id === state.config.deviceId) || state.devices[0];
  const payload = {
    connected: !!(state.connected && state.tunnelAlive && !state.proxyReason),
    device: device ? device.id : '',
    latencyMs: state.latencyMs,
    localPort: state.config.localPort || 7890
  };
  try {
    webview.executeJavaScript(`if (typeof window.updateBridgeStatus === 'function') window.updateBridgeStatus(${JSON.stringify(payload)});`).catch(() => {});
  } catch (e) {}
}

function refreshNewTabPages() {
  tabManager.tabs.forEach((tab) => {
    try {
      const url = tab.webview.getURL();
      if (url && url.includes('new-tab-page.html')) {
        pushThemeToWebview(tab.webview);
        pushLanguageToWebview(tab.webview);
        pushBridgeToNewTab(tab.webview);
      }
    } catch (e) {}
  });
}

function loadNewTabPage(webview) {
  webview.src = newTabUrl('new-tab-page.html');
  webview.addEventListener('dom-ready', async function onDomReady() {
    webview.removeEventListener('dom-ready', onDomReady);
    try {
      const [bookmarks, history] = await Promise.all([
        window.electronAPI.getBookmarks().catch(() => []),
        window.electronAPI.getHistory().catch(() => [])
      ]);
      state.bookmarks = Array.isArray(bookmarks) ? bookmarks : [];
      await webview.executeJavaScript(`
        window.bookmarks = ${JSON.stringify(state.bookmarks)};
        window.__history = ${JSON.stringify((history || []).slice(0, 8))};
        if (typeof window.setTheme === 'function') window.setTheme(${JSON.stringify(state.config.theme || 'dark')});
        if (typeof window.setLanguage === 'function') window.setLanguage(${JSON.stringify(state.config.language || 'zh')});
        if (typeof renderBookmarks === 'function') renderBookmarks();
      `);
      pushBridgeToNewTab(webview);
      updateBookmarkStar();
    } catch (err) {
      console.warn('[NewTab] Failed to inject data:', err.message);
    }
  });
}

function openInternalPage(kind) {
  for (const [id, tab] of tabManager.tabs) {
    const url = tab.webview.getURL();
    if (url.includes(INTERNAL_PAGES[kind]) || (tab.url === kind && !url)) {
      tabManager.switchTab(id);
      pushPageData(tab.webview, kind);
      return;
    }
  }
  tabManager.createTab(kind);
}

function pushPageData(webview, kind, history) {
  pushThemeToWebview(webview);
  pushLanguageToWebview(webview);
  if (kind === 'adb-status') {
    pushAdbStatusToWebview(webview);
    pushStatsToWebview(webview);
  } else if (kind === 'wiredrop') {
    pushWireDropToWebview(webview);
  } else if (kind === 'stats') {
    pushStatsToWebview(webview);
  } else if (kind === 'history') {
    pushHistoryToWebview(webview, history);
  }
}

function pushWireDropToWebview(webview, data = state.wireDrop) {
  const send = (payload) => webview.executeJavaScript(`if (typeof window.updateWireDrop === 'function') window.updateWireDrop(${JSON.stringify(payload)});`).catch(() => {});
  if (data) send(data);
  else window.electronAPI.wireDropGetState().then((s) => { state.wireDrop = s; send(s); }).catch(() => {});
}

function pushWireDropToAllTabs(data) {
  if (data) state.wireDrop = data;
  tabManager.tabs.forEach((tab) => {
    try {
      const url = tab.webview.getURL();
      if (url && url.includes(INTERNAL_PAGES.wiredrop)) pushWireDropToWebview(tab.webview, state.wireDrop);
    } catch (e) {}
  });
}

function pushStatsToWebview(webview) {
  window.electronAPI.getStats()
    .then((data) => webview.executeJavaScript(`if (typeof window.setStats === 'function') window.setStats(${JSON.stringify(data)})`).catch(() => {}))
    .catch(() => {});
}

function refreshStatsTabs() {
  tabManager.tabs.forEach((tab) => {
    try {
      const url = tab.webview.getURL();
      if (url.includes(INTERNAL_PAGES.stats) || url.includes(INTERNAL_PAGES['adb-status'])) {
        pushStatsToWebview(tab.webview);
      }
    } catch (e) {}
  });
}

function pushHistoryToWebview(webview, history) {
  const send = (list) => webview.executeJavaScript(`if (typeof window.setHistory === 'function') window.setHistory(${JSON.stringify(list || [])})`).catch(() => {});
  if (history) send(history);
  else window.electronAPI.getHistory().then(send).catch(() => {});
}

function refreshHistoryTabs(history) {
  tabManager.tabs.forEach((tab) => {
    try {
      if (tab.webview.getURL().includes(INTERNAL_PAGES.history)) pushHistoryToWebview(tab.webview, history);
    } catch (e) {}
  });
}

function loadXterm() {
  if (window.Terminal && window.FitAddon) return Promise.resolve();
  return new Promise((resolve) => {
    const load = (src, onload) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = onload;
      script.onerror = () => resolve();
      document.body.appendChild(script);
    };
    load('lib/xterm.js', () => load('lib/addon-fit.js', resolve));
  });
}

// Tab Manager
class TabManager {
  constructor() {
    this.tabs = new Map();
    this.activeTabId = null;
    this.tabCounter = 0;
  }

  createTab(url = 'about:blank') {
    const tabId = `tab-${++this.tabCounter}`;
    const isNewTab = !url || url === 'about:blank';

    const tabElement = document.createElement('div');
    tabElement.className = 'tab-item';
    tabElement.setAttribute('role', 'tab');
    tabElement.dataset.tabId = tabId;
    tabElement.innerHTML = `
      <span class="tab-dot"></span>
      <span class="tab-title">${isNewTab ? escapeHtml(tr('new_tab_title')) : escapeHtml(url === 'adb-status' ? tr('tab_network') : url === 'wiredrop' ? tr('tab_wiredrop') : url === 'stats' ? tr('tab_stats') : url === 'history' ? tr('tab_history') : '...')}</span>
      <button class="tab-close" type="button" title="Close">&times;</button>
    `;

    tabElement.addEventListener('click', (e) => {
      if (!e.target.classList.contains('tab-close')) this.switchTab(tabId);
    });
    tabElement.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        this.closeTab(tabId);
      }
    });
    tabElement.querySelector('.tab-close').addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeTab(tabId);
    });

    elements.tabList.appendChild(tabElement);

    const webview = document.createElement('webview');
    webview.id = tabId;
    webview.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%;';
    webview.setAttribute('allowpopups', '');

    webview.addEventListener('did-start-loading', () => {
      this.updateProgress(0);
      elements.btnRefresh.classList.add('loading');
      this.showProgressBar(true);
    });

    webview.addEventListener('did-stop-loading', () => {
      elements.btnRefresh.classList.remove('loading');
      this.showProgressBar(false);
      const title = webview.getTitle();
      if (title && title !== 'Loading...' && title !== 'about:blank') {
        this.updateTabTitle(tabId, title);
      }
    });

    webview.addEventListener('did-finish-load', () => {
      const title = webview.getTitle() || 'Untitled';
      const loadedUrl = webview.getURL();
      this.updateTabTitle(tabId, title);
      if (isInternalPage(loadedUrl)) {
        pushThemeToWebview(webview);
        pushLanguageToWebview(webview);
      }
      if (this.activeTabId === tabId) {
        const curTab = this.tabs.get(tabId);
        elements.urlInput.value = isInternalPage(loadedUrl) ? internalDisplayUrl(loadedUrl) : loadedUrl;
        this.updateNavigationButtons(webview);
        updateBookmarkStar();
        syncUrlBarLock(curTab);
      }
      if (loadedUrl && loadedUrl !== 'about:blank' && !isInternalPage(loadedUrl)) {
        urlHistory.add(loadedUrl, title);
      }

      try {
        webview.executeJavaScript(`
          (function() {
            if (window.__blankLinkHandler) document.removeEventListener('click', window.__blankLinkHandler, true);
            window.__blankLinkHandler = function(e) {
              var link = e.target.closest('a[target="_blank"]');
              if (link && link.href) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                console.log('__NEW_TAB__:' + link.href);
                return false;
              }
            };
            document.addEventListener('click', window.__blankLinkHandler, true);
          })();
        `).catch(() => {});
      } catch (e) {}

      resizeWebviewsToContainer();
    });

    webview.addEventListener('did-navigate', (e) => {
      if (this.activeTabId === tabId) {
        elements.urlInput.value = isInternalPage(e.url) ? internalDisplayUrl(e.url) : e.url;
        this.updateNavigationButtons(webview);
        updateBookmarkStar();
        syncUrlBarLock(this.tabs.get(tabId));
      }
    });

    webview.addEventListener('did-navigate-in-page', (e) => {
      if (this.activeTabId === tabId && e.isMainFrame) {
        elements.urlInput.value = isInternalPage(e.url) ? internalDisplayUrl(e.url) : e.url;
        this.updateNavigationButtons(webview);
        updateBookmarkStar();
        syncUrlBarLock(this.tabs.get(tabId));
      }
    });

    webview.addEventListener('page-title-updated', (e) => this.updateTabTitle(tabId, e.title));
    webview.addEventListener('page-favicon-updated', (e) => {
      if (e.favicons && e.favicons.length > 0) this.updateTabFavicon(tabId, e.favicons[0]);
    });
    webview.addEventListener('new-window', (e) => this.createTab(e.url));

    webview.addEventListener('console-message', (e) => {
      const message = e.message;
      if (message === '__OPEN_NETWORK__') {
        const curUrl = webview.getURL();
        if (isInternalPage(curUrl) || curUrl === 'about:blank' || !state.connected) {
          openInternalPage('adb-status');
        }
        return;
      }
      if (message.startsWith('__NEW_TAB__:')) {
        const nextUrl = message.substring('__NEW_TAB__:'.length);
        if (/^https?:\/\//i.test(nextUrl)) this.createTab(nextUrl);
        return;
      }
      if (!isInternalPage(webview.getURL())) return;

      if (message.startsWith('__NAVIGATE__:')) {
        const raw = message.substring('__NAVIGATE__:'.length);
        const resolved = processUrl(raw);
        if (resolved) webview.src = resolved;
        return;
      }
      if (message.startsWith('__SAVE_BOOKMARKS__:')) {
        try {
          const list = JSON.parse(message.substring('__SAVE_BOOKMARKS__:'.length));
          state.bookmarks = Array.isArray(list) ? list : state.bookmarks;
          window.electronAPI.saveBookmarks(state.bookmarks);
        } catch (err) {}
        return;
      }
      if (message === '__OPEN_NETWORK__') { openInternalPage('adb-status'); return; }
      if (message === '__OPEN_WIREDROP__') { openInternalPage('wiredrop'); return; }
      if (message === '__OPEN_TERMINAL__') { if (!terminalPanel.isOpen) terminalPanel.open(); return; }
      if (message === '__COPY_ENV__') { copyCombinedEnvToClipboard(); return; }
      if (message === '__WIREDROP_INIT__') {
        pushThemeToWebview(webview);
        pushLanguageToWebview(webview);
        pushWireDropToWebview(webview);
        return;
      }
      if (message === '__WIREDROP_TEXT_READY__') {
        webview.executeJavaScript('window.__consumeWireDropText && window.__consumeWireDropText()')
          .then((txt) => (typeof txt === 'string' ? window.electronAPI.wireDropSetText(txt) : null))
          .catch(() => {});
        return;
      }
      if (message.startsWith('__WIREDROP_UPLOAD__:')) {
        const uid = message.substring('__WIREDROP_UPLOAD__:'.length);
        webview.executeJavaScript(`window.__consumeWireDropUpload && window.__consumeWireDropUpload(${JSON.stringify(uid)})`)
          .then((payload) => (payload ? window.electronAPI.wireDropAddImage(payload) : null))
          .catch((err) => showToast((err && err.message) || 'Upload failed', 'error'));
        return;
      }
      if (message.startsWith('__WIREDROP_GET_IMAGE__:')) {
        const id = message.substring('__WIREDROP_GET_IMAGE__:'.length);
        window.electronAPI.wireDropGetImageData(id)
          .then((dataUrl) => {
            if (dataUrl) webview.executeJavaScript(`window.setImageData && window.setImageData(${JSON.stringify(id)}, ${JSON.stringify(dataUrl)})`).catch(() => {});
          })
          .catch(() => {});
        return;
      }
      if (message.startsWith('__WIREDROP_COPY_IMAGE__:')) {
        const id = message.substring('__WIREDROP_COPY_IMAGE__:'.length);
        window.electronAPI.wireDropCopyImage(id)
          .then((ok) => { if (ok) showToast(tr('wd_toast_img_copied')); })
          .catch(() => {});
        return;
      }
      if (message.startsWith('__WIREDROP_SAVE_IMAGE__:')) {
        const raw = message.substring('__WIREDROP_SAVE_IMAGE__:'.length);
        let id = raw;
        let relX = null;
        let relY = null;
        if (raw.startsWith('{')) {
          try {
            const parsed = JSON.parse(raw);
            id = parsed.id || '';
            if (typeof parsed.x === 'number') relX = parsed.x;
            if (typeof parsed.y === 'number') relY = parsed.y;
          } catch (e) {}
        }
        if (!id) return;
        const wRect = webview.getBoundingClientRect();
        const startX = relX !== null ? wRect.left + relX : wRect.left + wRect.width * 0.5;
        const startY = relY !== null ? wRect.top + relY : wRect.top + wRect.height * 0.5;
        Promise.all([
          window.electronAPI.wireDropSaveImage(id),
          window.electronAPI.wireDropGetImageData(id).catch(() => null)
        ])
          .then(([res, thumbDataUrl]) => {
            if (res && res.filename) {
              animateFlyToDownloads({ startX, startY, thumbDataUrl });
              showToast(tr('wd_toast_img_saved') + res.filename);
            }
          })
          .catch(() => {});
        return;
      }
      if (message.startsWith('__WIREDROP_DELETE_IMAGE__:')) {
        const id = message.substring('__WIREDROP_DELETE_IMAGE__:'.length);
        window.electronAPI.wireDropDeleteImage(id).catch(() => {});
        return;
      }
      if (message === '__WIREDROP_CLEAR__') {
        window.electronAPI.wireDropClear({ images: false }).catch(() => {});
        return;
      }
      if (message === '__WIREDROP_COPY_URL__') {
        showToast(tr('wd_toast_url_copied'));
        return;
      }
      if (message === '__WIREDROP_ROTATE_TOKEN__') {
        window.electronAPI.wireDropRotateToken().then(() => showToast(tr('wd_toast_token_rotated'))).catch(() => {});
        return;
      }
      if (message === '__WIREDROP_SYNC_REVERSE__') {
        window.electronAPI.wireDropSyncReverse().catch(() => {});
        return;
      }
      if (message === '__TOGGLE_SOCKS5__') {
        const base = parseInt(state.config.localPort, 10) || 7890;
        state.config.socksPort = state.config.socksPort > 0 ? 0 : (base < 65535 ? base + 1 : base - 1);
        persistConfig();
        showToast(`Dual SOCKS5 ${state.config.socksPort ? 'enabled' : 'disabled'}`, state.config.socksPort ? 'success' : 'muted');
        return;
      }
      if (message === '__TOGGLE_MCP__') {
        state.config.mcpEnabled = !state.config.mcpEnabled;
        persistConfig();
        showToast(`MCP server ${state.config.mcpEnabled ? 'enabled' : 'disabled'}`, state.config.mcpEnabled ? 'success' : 'muted');
        return;
      }
      if (message === '__ADB_CONNECT__' || message === '__ADB_DISCONNECT__') { toggleConnection(); return; }
      if (message === '__ADB_DOWNLOAD__') { downloadAdb(); return; }
      if (message === '__ADB_HELP__') { showAdbHelp(); return; }
      if (message === '__ADB_GET_STATUS__') {
        pushThemeToWebview(webview);
        pushAdbStatusToWebview(webview);
        pushStatsToWebview(webview);
        return;
      }
      if (message.startsWith('__ADB_SET_CONFIG__:')) {
        try {
          state.config = { ...state.config, ...JSON.parse(message.substring('__ADB_SET_CONFIG__:'.length)) };
          persistConfig();
          showToast('Port configuration applied');
        } catch (err) {}
        return;
      }
      if (message.startsWith('__HISTORY_DELETE__:')) {
        window.electronAPI.deleteHistory(message.substring('__HISTORY_DELETE__:'.length)).then(refreshHistoryTabs).catch(() => {});
        return;
      }
      if (message === '__ADB_DIAG__') {
        const show = (r) => webview.executeJavaScript('window.setAdbDiag(' + JSON.stringify(r) + ')').catch(() => {});
        window.electronAPI.diagnoseAdb().then(show).catch((err) => show({ adbPath: '?', version: err.message, serverRunning: false, ready: false, devices: [], output: '' }));
        return;
      }
      if (message === '__STATS_RESET__') {
        window.electronAPI.resetStats().then(refreshStatsTabs).catch(() => {});
        showToast('Counters reset', 'muted');
        return;
      }
      if (message === '__HISTORY_CLEAR__') {
        window.electronAPI.clearHistory().then(() => refreshHistoryTabs([])).catch(() => {});
      }
    });

    webview.addEventListener('context-menu', (e) => {
      e.preventDefault();
      const { x, y, linkURL, srcURL, selectionText } = e.params;
      if (linkURL || srcURL) showContextMenu({ x, y, url: linkURL || srcURL, webview, type: 'link' });
      else if (selectionText) showContextMenu({ x, y, selectionText, webview, type: 'selection' });
      else showContextMenu({ x, y, webview, type: 'page' });
    });

    webview.addEventListener('load-progress', (e) => this.updateProgress(e.progress));
    webview.addEventListener('did-fail-load', (e) => {
      if (e.errorCode !== -3) this.showErrorPage(webview, e);
    });
    webview.addEventListener('found-in-page', (e) => handleFindResult(e.result));

    elements.browserWrapper.style.display = 'block';
    this.tabs.forEach((t) => {
      t.webview.style.display = 'none';
      t.element.classList.remove('active');
    });
    tabElement.classList.add('active');

    const container = elements.browserContainer;
    const containerWidth = container.clientWidth || window.innerWidth;
    const containerHeight = container.clientHeight || (window.innerHeight - 60);
    webview.style.cssText = `position: absolute; top: 0; left: 0; width: ${containerWidth}px; height: ${containerHeight}px; display: block; z-index: 10;`;
    this.tabs.forEach((t) => { t.webview.style.zIndex = '1'; });

    const progressBarContainer = document.getElementById('progress-bar-container');
    elements.browserContainer.insertBefore(webview, progressBarContainer);

    this.tabs.set(tabId, { element: tabElement, webview, url, zoomFactor: 1 });
    this.activeTabId = tabId;

    if (webview.shadowRoot) {
      const shadowStyle = document.createElement('style');
      shadowStyle.textContent = ':host { display: block !important; } iframe { width: 100% !important; height: 100% !important; }';
      webview.shadowRoot.appendChild(shadowStyle);
    }

    if (url && url !== 'about:blank') {
      if (INTERNAL_PAGES[url]) {
        webview.src = newTabUrl(INTERNAL_PAGES[url]);
        webview.addEventListener('dom-ready', function onDomReady() {
          webview.removeEventListener('dom-ready', onDomReady);
          pushPageData(webview, url);
        });
      } else {
        webview.src = url;
      }
    } else {
      loadNewTabPage(webview);
    }

    syncUrlBarLock(this.tabs.get(tabId));
    return tabId;
  }

  closeTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    if (this.tabs.size === 1) {
      tab.element.remove();
      tab.webview.remove();
      this.tabs.delete(tabId);
      this.activeTabId = null;
      this.createTab();
      return;
    }
    tab.element.remove();
    tab.webview.remove();
    this.tabs.delete(tabId);
    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.tabs.keys());
      this.switchTab(remaining[remaining.length - 1]);
    }
  }

  switchTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    this.tabs.forEach((t) => {
      t.webview.style.display = 'none';
      t.webview.style.zIndex = '1';
      t.element.classList.remove('active');
    });
    const container = elements.browserContainer;
    tab.webview.style.width = (container.clientWidth || window.innerWidth) + 'px';
    tab.webview.style.height = (container.clientHeight || (window.innerHeight - 60)) + 'px';
    tab.webview.style.display = 'block';
    tab.webview.style.zIndex = '10';
    tab.element.classList.add('active');
    this.activeTabId = tabId;

    const url = tab.webview.getURL();
    if (isInternalPage(url)) elements.urlInput.value = internalDisplayUrl(url);
    else if (url && url !== 'about:blank') elements.urlInput.value = url;
    else if (tab.url && tab.url !== 'about:blank') elements.urlInput.value = tab.url;
    else elements.urlInput.value = 'adb://newtab';

    this.updateNavigationButtons(tab.webview);
    updateZoomIndicator();
    updateBookmarkStar();
    syncUrlBarLock(tab);
  }

  updateTabTitle(tabId, title) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const titleElement = tab.element.querySelector('.tab-title');
    if (titleElement) {
      titleElement.textContent = title || 'Untitled';
      titleElement.title = title || 'Untitled';
    }
  }

  updateTabFavicon(tabId, faviconUrl) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    let faviconEl = tab.element.querySelector('.tab-favicon');
    if (!faviconEl) {
      const dot = tab.element.querySelector('.tab-dot');
      faviconEl = document.createElement('img');
      faviconEl.className = 'tab-favicon';
      if (dot) dot.replaceWith(faviconEl);
      else tab.element.insertBefore(faviconEl, tab.element.querySelector('.tab-title'));
    }
    faviconEl.src = faviconUrl;
  }

  updateNavigationButtons(webview) {
    const locked = isLockedAppTab(this.tabs.get(this.activeTabId));
    elements.btnBack.disabled = locked || !webview.canGoBack();
    elements.btnForward.disabled = locked || !webview.canGoForward();
  }

  showProgressBar(show) {
    if (show) {
      elements.progressBar.classList.add('indeterminate');
      elements.progressBar.style.width = '30%';
    } else {
      elements.progressBar.classList.remove('indeterminate');
      elements.progressBar.style.width = '100%';
      setTimeout(() => { elements.progressBar.style.width = '0%'; }, 200);
    }
  }

  updateProgress(progress) {
    if (progress >= 0 && progress < 100) {
      elements.progressBar.classList.remove('indeterminate');
      elements.progressBar.style.width = `${progress}%`;
    }
  }

  showErrorPage(webview, error) {
    const dark = state.config.theme !== 'light';
    const tunnelUp = !!(state.connected && state.tunnelAlive);
    const proxyDown = tunnelUp && error.errorCode === -130;
    const isLocked = !tunnelUp || error.errorCode === -20 || error.errorCode === -130;
    const heading = proxyDown
      ? tr('err_proxy_down_title')
      : isLocked
        ? tr('err_locked_title')
        : tr('err_load_title');
    const bodyText = proxyDown
      ? tr('err_proxy_down_desc')
      : isLocked
        ? tr('err_locked_desc')
        : escapeHtml(error.errorDescription || 'Failed to load page');
    const actionBtn = isLocked
      ? `<button onclick="console.log('__OPEN_NETWORK__')">${escapeHtml(tr('err_open_cockpit'))}</button>`
      : `<button onclick="location.reload()">${escapeHtml(tr('err_retry'))}</button>`;
    const errorHtml = `
      <html><head><style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: ${dark ? '#11141B' : '#F7F9FC'}; color: ${dark ? '#F4F6FA' : '#0F172A'}; display:flex; flex-direction:column; align-items:center; justify-content:center; height:100vh; margin:0; }
        h2 { color:${isLocked ? '#F59E0B' : '#EF4444'}; margin-bottom:10px; font-size:16px; }
        p { color:${dark ? '#8B95A7' : '#64748B'}; margin-bottom:18px; font-size:13px; max-width:390px; text-align:center; line-height:1.6; }
        button { padding:8px 20px; background:#3B82F6; color:#fff; border:none; border-radius:8px; cursor:pointer; font-size:12px; font-weight:600; }
      </style></head>
      <body><h2>${heading}</h2><p>${bodyText}</p>${actionBtn}</body></html>
    `;
    const showPage = () => {
      try { webview.executeJavaScript(`document.open(); document.write(${JSON.stringify(errorHtml)}); document.close();`); } catch (e) {}
    };
    try {
      webview.getWebContentsId();
      showPage();
    } catch (e) {
      const onDomReady = () => { webview.removeEventListener('dom-ready', onDomReady); showPage(); };
      webview.addEventListener('dom-ready', onDomReady);
    }
  }

  getActiveWebview() {
    if (!this.activeTabId) return null;
    const tab = this.tabs.get(this.activeTabId);
    return tab ? tab.webview : null;
  }

  navigate(url) {
    const webview = this.getActiveWebview();
    if (webview) webview.loadURL(url);
  }

  goBack() {
    const webview = this.getActiveWebview();
    if (webview && webview.canGoBack()) webview.goBack();
  }

  goForward() {
    const webview = this.getActiveWebview();
    if (webview && webview.canGoForward()) webview.goForward();
  }

  refresh() {
    const webview = this.getActiveWebview();
    if (webview) webview.reload();
  }

  switchToNextTab() {
    const tabIds = Array.from(this.tabs.keys());
    const nextIndex = (tabIds.indexOf(this.activeTabId) + 1) % tabIds.length;
    this.switchTab(tabIds[nextIndex]);
  }

  switchToPrevTab() {
    const tabIds = Array.from(this.tabs.keys());
    const prevIndex = (tabIds.indexOf(this.activeTabId) - 1 + tabIds.length) % tabIds.length;
    this.switchTab(tabIds[prevIndex]);
  }
}

function showContextMenu({ x, y, url, selectionText, webview, type }) {
  const existing = document.getElementById('context-menu');
  if (existing) existing.remove();
  const menu = document.createElement('div');
  menu.id = 'context-menu';
  menu.className = 'context-menu';
  let html = '';
  if (type === 'link') {
    html += `<div class="menu-item" data-action="open-new-tab">Open link in new tab</div><div class="menu-item" data-action="copy-link">Copy link address</div><div class="menu-divider"></div>`;
  } else if (type === 'selection') {
    html += `<div class="menu-item" data-action="copy">Copy</div><div class="menu-divider"></div>`;
  }
  html += `<div class="menu-item" data-action="back">Back</div><div class="menu-item" data-action="forward">Forward</div><div class="menu-item" data-action="reload">Reload</div><div class="menu-divider"></div><div class="menu-item" data-action="inspect">Inspect element</div><div class="menu-item" data-action="devtools">Developer tools</div>`;
  menu.innerHTML = html;
  menu.style.left = `${Math.min(x, window.innerWidth - 190)}px`;
  menu.style.top = `${Math.min(y, window.innerHeight - 220)}px`;
  (elements.appFrame || document.body).appendChild(menu);

  menu.addEventListener('click', (e) => {
    const action = e.target.dataset.action;
    if (!action) return;
    if (action === 'open-new-tab') tabManager.createTab(url);
    else if (action === 'copy-link' || action === 'copy') navigator.clipboard.writeText(url || selectionText);
    else if (action === 'back') webview.goBack();
    else if (action === 'forward') webview.goForward();
    else if (action === 'reload') webview.reload();
    else if (action === 'inspect') webview.inspectElement(x, y);
    else if (action === 'devtools') {
      const id = webContentsIdOf(webview);
      if (id) window.electronAPI.toggleDevTools(id).catch(() => {});
    }
    menu.remove();
  });
  const closeMenu = (e) => { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener('click', closeMenu); } };
  setTimeout(() => document.addEventListener('click', closeMenu), 0);
}

// Find Bar
function showFindBar() {
  elements.findBar.classList.add('active');
  elements.findInput.focus();
  elements.findInput.select();
}

function hideFindBar() {
  elements.findBar.classList.remove('active');
  elements.findInput.value = '';
  elements.findCount.textContent = '';
  const webview = tabManager.getActiveWebview();
  if (webview) webview.stopFindInPage('clearSelection');
}

function findInPage(direction = 'forward') {
  const searchText = elements.findInput.value;
  if (!searchText) { elements.findCount.textContent = ''; return; }
  const webview = tabManager.getActiveWebview();
  if (!webview) return;
  if (direction === 'forward') webview.findInPage(searchText);
  else webview.findInPage(searchText, { forward: false, findNext: true });
}

function handleFindResult(e) {
  elements.findCount.textContent = e.matches > 0 ? `${e.activeMatchOrdinal}/${e.matches}` : '0/0';
}

// Application State
let state = {
  connected: false,
  tunnelAlive: false,
  proxyAlive: false,
  proxyReason: null,
  latencyMs: null,
  manuallyDisconnected: false,
  activeTunnelConfig: null,
  lastProbeAt: null,
  lastConnectError: '',
  devices: [],
  bookmarks: [],
  adbError: null,
  adbDownload: null,
  downloads: [],
  downloadsOpen: false,
  historyOpen: false,
  envShell: 'powershell',
  mcp: { enabled: false, listening: false, url: null, error: null },
  wireDrop: { text: '', images: [], port: 7895, url: '', qrSvg: '', reverseActive: false, reverseDeviceId: null, reverseError: null, language: 'zh' },
  socksAlive: null,
  socksError: null,
  autoConnecting: false,
  probeInFlight: false,
  probePhase: 'idle',
  probeMessage: '',
  reconnectAttempt: 0,
  terminalStatus: 'disconnected',
  terminalLastError: '',
  config: {
    localPort: 7890,
    remotePort: 7890,
    proxyType: 'http',
    deviceId: '',
    sshPort: 8022,
    sshRemotePort: 8022,
    socksPort: 0,
    wireDropPort: 7895,
    mcpEnabled: false,
    mcpPort: 8787,
    theme: 'dark',
    language: 'zh',
    sidebarCollapsed: false,
    terminalDockPos: 'right'
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const yieldToBrowser = () => new Promise((resolve) => setTimeout(resolve, 0));

function setProbeState(phase = 'idle', message = '') {
  state.probePhase = phase;
  state.probeMessage = message;
}

function isTerminalInteractionActive() {
  return !!(elements.terminalPanel && !elements.terminalPanel.classList.contains('hidden') && terminalPanel.isOpen && terminalPanel.hasLiveSession());
}

const tabManager = new TabManager();
window.tabManager = tabManager;
const urlHistory = new URLHistory();
const terminalPanel = new TerminalPanel();
let selectedSuggestionIndex = -1;
let currentSuggestions = [];

function applyTheme(theme) {
  const t = theme === 'light' ? 'light' : 'dark';
  state.config.theme = t;
  document.body.setAttribute('data-theme', t);
  elements.appFrame.setAttribute('data-theme', t);
  document.querySelectorAll('.theme-pick-card').forEach((card) => {
    card.classList.toggle('active', card.dataset.themePick === t);
  });
  tabManager.tabs.forEach((tab) => {
    try {
      if (isInternalPage(tab.webview.getURL())) pushThemeToWebview(tab.webview);
    } catch (e) {}
  });
}

function applyLanguage(lang) {
  const l = lang === 'en' ? 'en' : 'zh';
  state.config.language = l;
  if (i18n) {
    i18n.setLang(l);
    i18n.applyDom(document, l);
  }
  const langSelect = document.getElementById('settings-language');
  if (langSelect) langSelect.value = l;

  tabManager.tabs.forEach((tab, tabId) => {
    try {
      const url = tab.webview.getURL();
      if (isInternalPage(url)) {
        pushLanguageToWebview(tab.webview);
        if (url.includes(INTERNAL_PAGES.wiredrop)) tabManager.updateTabTitle(tabId, tr('tab_wiredrop'));
        else if (url.includes(INTERNAL_PAGES['adb-status'])) tabManager.updateTabTitle(tabId, tr('tab_network'));
        else if (url.includes(INTERNAL_PAGES.stats)) tabManager.updateTabTitle(tabId, tr('tab_stats'));
        else if (url.includes(INTERNAL_PAGES.history)) tabManager.updateTabTitle(tabId, tr('tab_history'));
        else if (url.includes('new-tab-page.html')) tabManager.updateTabTitle(tabId, tr('new_tab_title'));
      }
    } catch (e) {}
  });
  syncUrlBarLock(tabManager.tabs.get(tabManager.activeTabId));
  updateConnectionUI();
}

function applySidebarCollapsed(collapsed) {
  const c = !!collapsed;
  state.config.sidebarCollapsed = c;
  elements.appFrame.classList.toggle('sidebar-collapsed', c);
  const cb = document.getElementById('settings-compact-sidebar');
  if (cb) cb.checked = c;
  setTimeout(() => {
    resizeWebviewsToContainer();
    terminalPanel.fitActive();
  }, 190);
}

async function init() {
  setupTerminalResize();

  try {
    const version = await window.electronAPI.getAppVersion();
    if (elements.appVersionChip) elements.appVersionChip.textContent = `v${version}`;
    if (elements.aboutVersion) elements.aboutVersion.textContent = `v${version}`;
  } catch (err) {}

  window.electronAPI.onAdbError((error) => {
    state.adbError = error;
    updateDeviceUI();
    updateTunnelStatusUI();
  });

  window.electronAPI.onMcpStatus((status) => {
    state.mcp = status || { enabled: false, listening: false, url: null, error: null };
    renderMcpStatus();
    updateTunnelStatusUI();
  });
  try { state.mcp = await window.electronAPI.getMcpStatus(); } catch (err) {}

  window.electronAPI.onMcpRequest(async ({ id, kind, args }) => {
    try {
      window.electronAPI.mcpRespond(id, await handleMcpTabRequest(kind, args || {}));
    } catch (err) {
      window.electronAPI.mcpRespond(id, { __error: String((err && err.message) || err) });
    }
  });

  window.electronAPI.onWireDropUpdated((data) => {
    state.wireDrop = data || state.wireDrop;
    pushWireDropToAllTabs(state.wireDrop);
    updateTunnelStatusUI();
  });
  try { state.wireDrop = await window.electronAPI.wireDropGetState(); } catch (err) {}

  setInterval(refreshStatsTabs, 2000);

  let downloadsInitialized = false;
  const knownDownloadIds = new Set();
  window.electronAPI.onDownloadsChanged((list) => {
    const items = list || [];
    if (downloadsInitialized) {
      let hasNewDownload = false;
      for (const item of items) {
        if (item && item.id && !knownDownloadIds.has(item.id)) {
          hasNewDownload = true;
          knownDownloadIds.add(item.id);
        }
      }
      if (hasNewDownload) animateFlyToDownloads();
    } else {
      for (const item of items) {
        if (item && item.id) knownDownloadIds.add(item.id);
      }
    }
    state.downloads = items;
    renderDownloads();
  });
  try {
    state.downloads = await window.electronAPI.getDownloads();
    for (const item of state.downloads) {
      if (item && item.id) knownDownloadIds.add(item.id);
    }
    downloadsInitialized = true;
    renderDownloads();
  } catch (err) {
    downloadsInitialized = true;
  }

  window.electronAPI.onZoomChanged(({ webContentsId, factor }) => {
    for (const tab of tabManager.tabs.values()) {
      if (webContentsIdOf(tab.webview) !== webContentsId) continue;
      tab.zoomFactor = factor;
      if (tab.webview === tabManager.getActiveWebview()) updateZoomIndicator();
    }
  });

  window.electronAPI.onAdbDownloadProgress((data) => {
    state.adbDownload = typeof data.progress === 'number' ? data.progress : 0;
    pushAdbStatusToAllStatusTabs();
  });

  try {
    const [config, bookmarks] = await Promise.all([
      window.electronAPI.getConfig(),
      window.electronAPI.getBookmarks().catch(() => [])
    ]);
    state.config = { ...state.config, ...config };
    state.bookmarks = Array.isArray(bookmarks) ? bookmarks : [];
    applyTheme(state.config.theme);
    applyLanguage(state.config.language);
    applySidebarCollapsed(state.config.sidebarCollapsed);
    applyTerminalDockOrientation(state.config.terminalDockPos);
    updateSettingsUI();
  } catch (err) {
    console.error('Failed to load config:', err);
  }

  try {
    state.devices = await window.electronAPI.getDevices();
    updateDeviceUI();
  } catch (err) {}

  try {
    const status = await window.electronAPI.getStatus();
    state.connected = status.connected;
    state.tunnelAlive = status.connected;
    updateConnectionUI();
    updateTunnelStatusUI();
  } catch (err) {}

  setupEventListeners();
  tabManager.createTab();
  startConnectionProbe();
}

function startConnectionProbe() {
  const PROBE_INTERVAL = 5000;
  const TERMINAL_ACTIVE_INTERVAL = 10000;

  async function probe() {
    const interval = isTerminalInteractionActive() ? TERMINAL_ACTIVE_INTERVAL : PROBE_INTERVAL;
    if (state.autoConnecting || state.probeInFlight) {
      setTimeout(probe, interval);
      return;
    }

    try {
      state.probeInFlight = true;
      setProbeState('probing');
      updateConnectionUI();
      await yieldToBrowser();

      const result = await window.electronAPI.probe();
      state.tunnelAlive = !!result.tunnelAlive;
      state.proxyAlive = !!result.proxyAlive;
      state.latencyMs = typeof result.latencyMs === 'number' ? result.latencyMs : null;
      state.socksAlive = result.socksAlive === undefined ? null : !!result.socksAlive;
      state.proxyReason = state.tunnelAlive && !state.proxyAlive ? (result.proxyReason || 'silent') : null;
      state.lastProbeAt = Date.now();

      const prevCount = state.devices.length;
      state.devices = result.devices || [];
      if (state.devices.length !== prevCount) updateDeviceUI();

      if (result.connected) {
        state.connected = true;
        state.lastConnectError = '';
        setProbeState(!result.tunnelAlive ? 'degraded' : state.proxyReason ? 'proxy-down' : 'online');
      } else {
        state.connected = false;
        state.latencyMs = null;
        setProbeState('offline');
        if (state.devices.length > 0 && !state.autoConnecting && !state.manuallyDisconnected) autoConnect();
      }
      updateTunnelStatusUI();
    } catch (e) {
      setProbeState('error');
      updateTunnelStatusUI();
    } finally {
      state.probeInFlight = false;
      updateConnectionUI();
    }
    setTimeout(probe, interval);
  }

  setTimeout(probe, 1500);
}

function buildTunnelSnapshot() {
  const localPort = state.config.localPort || 7890;
  const remotePort = state.config.remotePort || 7890;
  const proxyType = (state.config.proxyType || 'http').toUpperCase();
  const proxyDown = !!state.proxyReason;
  let proxyStatusLabel = 'Offline';
  let proxyStatusTone = 'disconnected';
  if (state.connected && state.tunnelAlive && !proxyDown) {
    proxyStatusLabel = 'Online';
    proxyStatusTone = 'connected';
  } else if (state.connected && state.tunnelAlive) {
    proxyStatusLabel = 'Proxy Down';
    proxyStatusTone = 'error';
  } else if (state.autoConnecting || state.devices.length > 0) {
    proxyStatusLabel = state.autoConnecting ? 'Connecting' : 'Ready';
    proxyStatusTone = 'connecting';
  }
  return {
    proxyStatusLabel,
    proxyStatusTone,
    proxyRoute: `127.0.0.1:${localPort} -> phone:${remotePort} (${proxyType})`
  };
}

function updateTunnelStatusUI() {
  pushAdbStatusToAllStatusTabs();
  refreshNewTabPages();
}

function setupEventListeners() {
  // Sidebar & Window controls
  elements.btnSidebarToggle.addEventListener('click', () => {
    applySidebarCollapsed(!state.config.sidebarCollapsed);
    persistConfig();
  });

  elements.btnWinMin.addEventListener('click', () => window.electronAPI.windowMinimize());
  elements.btnWinMax.addEventListener('click', () => window.electronAPI.windowToggleMaximize());
  elements.btnWinClose.addEventListener('click', () => window.electronAPI.windowClose());

  // Navigation
  elements.btnBack.addEventListener('click', () => tabManager.goBack());
  elements.btnForward.addEventListener('click', () => tabManager.goForward());
  elements.btnRefresh.addEventListener('click', () => {
    elements.btnRefresh.classList.remove('spin-once');
    void elements.btnRefresh.offsetWidth;
    elements.btnRefresh.classList.add('spin-once');
    setTimeout(() => elements.btnRefresh.classList.remove('spin-once'), 500);
    tabManager.refresh();
  });
  elements.btnHome.addEventListener('click', () => {
    const activeTab = tabManager.tabs.get(tabManager.activeTabId);
    if (isLockedAppTab(activeTab)) {
      tabManager.createTab();
      return;
    }
    const webview = tabManager.getActiveWebview();
    if (webview) loadNewTabPage(webview);
  });

  elements.btnBookmarkStar.addEventListener('click', toggleActiveBookmark);
  elements.topRouteChip.addEventListener('click', () => openInternalPage('adb-status'));

  // Pinned quick tiles
  if (elements.pinnedTiles) {
    elements.pinnedTiles.querySelectorAll('.pin-tile').forEach((btn) => {
      btn.addEventListener('click', () => {
        const url = btn.dataset.pinUrl;
        if (url) navigate(url);
      });
    });
  }

  // URL Input (blocked when active tab is a locked app tab like WireDrop)
  elements.urlInput.addEventListener('keydown', (e) => {
    if (isLockedAppTab(tabManager.tabs.get(tabManager.activeTabId))) {
      e.preventDefault();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (selectedSuggestionIndex >= 0 && currentSuggestions[selectedSuggestionIndex]) {
        navigate(currentSuggestions[selectedSuggestionIndex].url);
      } else {
        navigate();
      }
    } else if (['ArrowDown', 'ArrowUp', 'Escape'].includes(e.key)) {
      handleSuggestionKeydown(e);
    }
  });
  elements.urlInput.addEventListener('input', async () => {
    if (isLockedAppTab(tabManager.tabs.get(tabManager.activeTabId))) {
      hideSuggestions();
      return;
    }
    const query = elements.urlInput.value.trim();
    if (query) showSuggestions(await urlHistory.search(query));
    else hideSuggestions();
  });
  elements.urlInput.addEventListener('focus', async () => {
    if (isLockedAppTab(tabManager.tabs.get(tabManager.activeTabId))) {
      hideSuggestions();
      return;
    }
    elements.urlInput.select();
    const query = elements.urlInput.value.trim();
    if (query && !query.startsWith('adb://')) showSuggestions(await urlHistory.search(query));
  });
  elements.urlInput.addEventListener('blur', () => setTimeout(hideSuggestions, 200));

  elements.btnNewTab.addEventListener('click', () => tabManager.createTab());

  // Bridge capsule click vs power button
  elements.connectionStatus.addEventListener('click', (e) => {
    if (e.target.closest('#btn-bridge-power')) return;
    openInternalPage('adb-status');
  });
  elements.btnBridgePower.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleConnection();
  });

  // Bottom dock buttons
  elements.btnTerminal.addEventListener('click', () => terminalPanel.toggle());
  if (elements.btnWireDrop) {
    elements.btnWireDrop.addEventListener('click', () => openInternalPage('wiredrop'));
  }
  elements.btnDownloads.addEventListener('click', () => toggleDownloads());
  elements.btnClearDownloads.addEventListener('click', clearFinishedDownloads);
  elements.btnHistory.addEventListener('click', () => toggleHistoryPopover());
  elements.historySearchInput.addEventListener('input', () => renderHistoryPopover());
  elements.btnClearHistoryPop.addEventListener('click', async () => {
    await urlHistory.clear();
    refreshHistoryTabs([]);
    renderHistoryPopover();
    showToast(tr('toast_logs_cleared'), 'muted');
  });
  elements.btnOpenHistoryTab.addEventListener('click', () => {
    toggleHistoryPopover(false);
    openInternalPage('history');
  });
  elements.btnSettings.addEventListener('click', openSettings);
  elements.zoomIndicator.addEventListener('click', () => zoomActive('reset'));

  // Close popovers on outside click
  document.addEventListener('click', (e) => {
    if (state.downloadsOpen && !elements.downloadsPanel.contains(e.target) && !elements.btnDownloads.contains(e.target)) {
      toggleDownloads(false);
    }
    if (state.historyOpen && !elements.historyPanel.contains(e.target) && !elements.btnHistory.contains(e.target)) {
      toggleHistoryPopover(false);
    }
  });

  // Settings modal
  elements.btnCloseSettings.addEventListener('click', closeSettings);
  elements.btnCancelSettings.addEventListener('click', closeSettings);
  elements.btnSaveSettings.addEventListener('click', saveSettings);
  elements.settingsModal.addEventListener('click', (e) => {
    if (e.target === elements.settingsModal) closeSettings();
  });
  document.querySelectorAll('.settings-nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchSettingsTab(btn.dataset.settingsTab));
  });
  document.querySelectorAll('.theme-pick-card').forEach((card) => {
    card.addEventListener('click', () => applyTheme(card.dataset.themePick));
  });
  const langSelectEl = document.getElementById('settings-language');
  if (langSelectEl) {
    langSelectEl.addEventListener('change', () => applyLanguage(langSelectEl.value));
  }
  document.querySelectorAll('[data-env-shell]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.envShell = btn.dataset.envShell;
      document.querySelectorAll('[data-env-shell]').forEach((b) => b.classList.toggle('active', b === btn));
      setupEnvCopyButtons();
    });
  });
  const clearCredsBtn = document.getElementById('btn-clear-ssh-creds');
  if (clearCredsBtn) {
    clearCredsBtn.addEventListener('click', async () => {
      await terminalPanel.clearCredentials();
      terminalPanel.credentials = null;
      terminalPanel.promptNextSsh = true;
      showToast(tr('toast_ssh_cleared'), 'muted');
    });
  }

  // Terminal controls
  elements.btnCloseTerminal.addEventListener('click', () => terminalPanel.hide());
  elements.btnTerminalAddAdb.addEventListener('click', () => terminalPanel.create('adb'));
  elements.btnTerminalAddSsh.addEventListener('click', () => terminalPanel.create('ssh'));
  elements.btnTerminalDockFlip.addEventListener('click', () => {
    const next = state.config.terminalDockPos === 'bottom' ? 'right' : 'bottom';
    applyTerminalDockOrientation(next);
    const sel = document.getElementById('settings-terminal-dock');
    if (sel) sel.value = next;
    persistConfig();
  });

  window.electronAPI.onDeviceChanged((devices) => {
    state.devices = devices || [];
    updateDeviceUI();
    updateTunnelStatusUI();
  });

  window.electronAPI.onStatusChanged((status) => {
    state.connected = status.connected;
    state.tunnelAlive = status.connected;
    state.socksError = status.socksError || null;
    if (!status.connected) state.latencyMs = null;
    if (status.connected && !state.activeTunnelConfig) {
      state.activeTunnelConfig = {
        localPort: status.localPort,
        remotePort: status.remotePort,
        socksPort: status.socksPort || 0,
        proxyType: status.proxyType,
        deviceId: status.deviceId || ''
      };
    }
    updateConnectionUI();
    updateTunnelStatusUI();
  });

  // Find bar
  elements.findInput.addEventListener('input', () => findInPage());
  elements.findInput.addEventListener('keypress', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      findInPage(e.shiftKey ? 'backward' : 'forward');
    }
  });
  elements.findPrev.addEventListener('click', () => findInPage('backward'));
  elements.findNext.addEventListener('click', () => findInPage('forward'));
  elements.findClose.addEventListener('click', hideFindBar);

  // Keyboard shortcuts
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 't') { e.preventDefault(); tabManager.createTab(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'w') { e.preventDefault(); if (tabManager.activeTabId) tabManager.closeTab(tabManager.activeTabId); }
    else if (e.ctrlKey && e.shiftKey && e.key === 'Tab') { e.preventDefault(); tabManager.switchToPrevTab(); }
    else if (e.ctrlKey && e.key === 'Tab') { e.preventDefault(); tabManager.switchToNextTab(); }
    else if (e.key === 'F5' || ((e.ctrlKey || e.metaKey) && e.key === 'r')) { e.preventDefault(); tabManager.refresh(); }
    else if (e.altKey && e.key === 'ArrowLeft') { e.preventDefault(); tabManager.goBack(); }
    else if (e.altKey && e.key === 'ArrowRight') { e.preventDefault(); tabManager.goForward(); }
    else if ((e.ctrlKey || e.metaKey) && e.key === 'f') { e.preventDefault(); showFindBar(); }
    else if (e.key === 'Escape') {
      if (elements.findBar.classList.contains('active')) hideFindBar();
      if (elements.settingsModal.classList.contains('active')) closeSettings();
      if (state.downloadsOpen) toggleDownloads(false);
      if (state.historyOpen) toggleHistoryPopover(false);
    }
    else if (e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'i')) {
      e.preventDefault();
      const tab = tabManager.tabs.get(tabManager.activeTabId);
      const target = tab && webContentsIdOf(tab.webview);
      if (target) window.electronAPI.toggleDevTools(target).catch(() => {});
    }
    else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomActive('in'); }
    else if ((e.ctrlKey || e.metaKey) && e.key === '-') { e.preventDefault(); zoomActive('out'); }
    else if ((e.ctrlKey || e.metaKey) && e.key === '0') { e.preventDefault(); zoomActive('reset'); }
    else if ((e.ctrlKey || e.metaKey) && (e.key === 'l' || e.key === 'k')) {
      e.preventDefault();
      if (!isLockedAppTab(tabManager.tabs.get(tabManager.activeTabId))) elements.urlInput.focus();
    }
  });
}

function processUrl(input) {
  input = String(input || '').trim();
  if (!input) return null;
  if (input === 'adb://newtab') return 'about:blank';
  if (input === 'adb://network' || input === 'adb://tunnel') return 'adb-status';
  if (input === 'adb://wiredrop' || input === 'adb://pad') return 'wiredrop';
  if (input === 'adb://stats') return 'stats';
  if (input === 'adb://history') return 'history';

  let result = null;
  if (input.startsWith('http://') || input.startsWith('https://')) {
    result = input;
  } else if (/^(localhost|\d+\.\d+\.\d+\.\d+|[\w-]+\.[\w.-]+)/i.test(input)) {
    result = (input.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(input) ? 'http://' : 'https://') + input;
  }
  if (result) {
    try {
      const protocol = new URL(result).protocol;
      if (protocol === 'http:' || protocol === 'https:') return result;
    } catch (e) {}
  }
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
}

async function navigate(url) {
  if (!url) url = processUrl(elements.urlInput.value);
  if (!url) return;
  hideSuggestions();

  if (url === 'about:blank') {
    const activeTab = tabManager.tabs.get(tabManager.activeTabId);
    if (isLockedAppTab(activeTab)) {
      tabManager.createTab();
      return;
    }
    const webview = tabManager.getActiveWebview();
    if (webview) loadNewTabPage(webview);
    return;
  }
  if (INTERNAL_PAGES[url]) {
    openInternalPage(url);
    return;
  }

  const activeTab = tabManager.tabs.get(tabManager.activeTabId);
  if (isLockedAppTab(activeTab) || tabManager.tabs.size === 0) {
    tabManager.createTab(url);
    return;
  }
  elements.urlInput.value = url;
  tabManager.navigate(url);
}

// Bookmarks star
function updateBookmarkStar() {
  const webview = tabManager.getActiveWebview();
  if (!webview || !elements.btnBookmarkStar) return;
  let url = '';
  try { url = webview.getURL(); } catch (e) {}
  const internal = !url || url === 'about:blank' || isInternalPage(url);
  elements.btnBookmarkStar.classList.toggle('hidden', internal);
  const starred = !internal && state.bookmarks.some((b) => b.url === url);
  elements.btnBookmarkStar.classList.toggle('is-bookmarked', starred);
}

async function toggleActiveBookmark() {
  const webview = tabManager.getActiveWebview();
  if (!webview) return;
  const url = webview.getURL();
  if (!url || isInternalPage(url)) return;
  const idx = state.bookmarks.findIndex((b) => b.url === url);
  if (idx >= 0) {
    state.bookmarks.splice(idx, 1);
    showToast(tr('toast_unbookmarked'), 'muted');
  } else {
    state.bookmarks.push({ title: webview.getTitle() || url, url });
    showToast(tr('toast_bookmarked'));
    if (elements.btnBookmarkStar) {
      elements.btnBookmarkStar.classList.remove('just-starred');
      void elements.btnBookmarkStar.offsetWidth;
      elements.btnBookmarkStar.classList.add('just-starred');
      setTimeout(() => elements.btnBookmarkStar.classList.remove('just-starred'), 550);
    }
  }
  await window.electronAPI.saveBookmarks(state.bookmarks).catch(() => {});
  updateBookmarkStar();
}

// History popover
function toggleHistoryPopover(force) {
  state.historyOpen = typeof force === 'boolean' ? force : !state.historyOpen;
  if (state.historyOpen && state.downloadsOpen) toggleDownloads(false);
  elements.historyPanel.classList.toggle('hidden', !state.historyOpen);
  elements.btnHistory.classList.toggle('active', state.historyOpen);
  if (state.historyOpen) {
    renderHistoryPopover();
    elements.historySearchInput.focus();
  }
}

async function renderHistoryPopover() {
  const query = (elements.historySearchInput.value || '').trim();
  const list = await urlHistory.search(query);
  const container = elements.historyPopList;
  container.innerHTML = '';
  if (!list || list.length === 0) {
    container.innerHTML = `<div class="downloads-empty">${escapeHtml(tr('no_matching_history'))}</div>`;
    return;
  }
  for (const item of list.slice(0, 12)) {
    const row = document.createElement('div');
    row.className = 'history-pop-item';
    const time = item.timestamp ? new Date(item.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
    row.innerHTML = `<span class="history-pop-title">${escapeHtml(item.title || item.url)}</span><span class="history-pop-time">${escapeHtml(time)}</span>`;
    row.addEventListener('click', () => {
      toggleHistoryPopover(false);
      navigate(item.url);
    });
    container.appendChild(row);
  }
}

// Downloads popover
function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

function toggleDownloads(force) {
  state.downloadsOpen = typeof force === 'boolean' ? force : !state.downloadsOpen;
  if (state.downloadsOpen && state.historyOpen) toggleHistoryPopover(false);
  elements.downloadsPanel.classList.toggle('hidden', !state.downloadsOpen);
  renderDownloads();
}

async function clearFinishedDownloads() {
  for (const item of state.downloads.filter((d) => d.state !== 'progressing' && d.state !== 'paused')) {
    await window.electronAPI.removeDownload(item.id, false).catch(() => {});
  }
}

function renderDownloads() {
  const list = state.downloads;
  const running = list.filter((d) => d.state === 'progressing' || d.state === 'paused').length;
  elements.downloadsBadge.textContent = String(running);
  elements.downloadsBadge.classList.toggle('hidden', running === 0);
  elements.btnDownloads.classList.toggle('active', state.downloadsOpen);
  if (!state.downloadsOpen) return;

  const container = elements.downloadsList;
  container.innerHTML = '';
  if (list.length === 0) {
    container.innerHTML = `<div class="downloads-empty">${escapeHtml(tr('no_downloads'))}</div>`;
    return;
  }
  for (const item of list) container.appendChild(renderDownloadItem(item));
}

function renderDownloadItem(item) {
  const live = item.state === 'progressing' || item.state === 'paused';
  const failed = item.state === 'cancelled' || item.state === 'interrupted';
  const percent = item.total ? Math.min(100, Math.round((item.received / item.total) * 100)) : null;

  const row = document.createElement('div');
  row.className = 'download-item';
  const main = document.createElement('div');
  main.className = 'download-main';
  const name = document.createElement('div');
  name.className = `download-name${item.state === 'completed' ? ' done' : ''}`;
  name.textContent = item.filename;
  if (item.state === 'completed') name.addEventListener('click', () => window.electronAPI.openDownload(item.id).catch(() => {}));
  const meta = document.createElement('div');
  meta.className = `download-meta${failed ? ' failed' : ''}`;
  const size = `${formatBytes(item.received)}${item.total ? ` / ${formatBytes(item.total)}` : ''}`;
  meta.textContent = item.state === 'completed' ? formatBytes(item.received)
    : item.state === 'cancelled' ? 'Cancelled'
    : item.state === 'interrupted' ? 'Failed'
    : item.state === 'paused' ? `Paused · ${size}`
    : `${size}${percent !== null ? ` · ${percent}%` : ''}`;
  main.appendChild(name);
  main.appendChild(meta);
  row.appendChild(main);

  const actions = document.createElement('div');
  actions.className = 'download-actions';
  const svgBtn = (svgPath, title, fn) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'download-btn';
    btn.title = title;
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg>`;
    btn.addEventListener('click', fn);
    return btn;
  };
  if (item.state === 'progressing') actions.appendChild(svgBtn('<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>', 'Pause', () => window.electronAPI.pauseDownload(item.id)));
  if (item.state === 'paused') actions.appendChild(svgBtn('<polygon points="5 3 19 12 5 21 5 3"/>', 'Resume', () => window.electronAPI.resumeDownload(item.id)));
  if (live) actions.appendChild(svgBtn('<path d="M18 6 6 18M6 6l12 12"/>', 'Cancel', () => window.electronAPI.cancelDownload(item.id)));
  else {
    if (item.state === 'completed') {
      actions.appendChild(svgBtn('<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>', 'Show in folder', () => window.electronAPI.showDownload(item.id)));
    }
    actions.appendChild(svgBtn('<path d="M18 6 6 18M6 6l12 12"/>', 'Remove', () => window.electronAPI.removeDownload(item.id, false)));
  }
  row.appendChild(actions);

  if (live && percent !== null) {
    const bar = document.createElement('div');
    bar.className = 'download-progress';
    const fill = document.createElement('span');
    fill.style.width = `${percent}%`;
    bar.appendChild(fill);
    row.appendChild(bar);
  }
  return row;
}

// Zoom
function webContentsIdOf(webview) {
  try { return typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null; }
  catch (e) { return null; }
}

function zoomActive(action) {
  const tab = tabManager.tabs.get(tabManager.activeTabId);
  const webContentsId = tab && webContentsIdOf(tab.webview);
  if (!webContentsId) return;
  window.electronAPI.zoomApply(webContentsId, action).then((factor) => {
    if (!factor) return;
    tab.zoomFactor = factor;
    updateZoomIndicator();
  }).catch(() => {});
}

function updateZoomIndicator() {
  const tab = tabManager.tabs.get(tabManager.activeTabId);
  const factor = tab ? tab.zoomFactor : 1;
  elements.zoomIndicator.textContent = `${Math.round(factor * 100)}%`;
  elements.zoomIndicator.classList.toggle('hidden', !tab || Math.abs(factor - 1) < 0.001);
}

// URL Suggestions
function showSuggestions(suggestions) {
  currentSuggestions = suggestions;
  selectedSuggestionIndex = -1;
  if (suggestions.length === 0) { hideSuggestions(); return; }
  elements.urlSuggestions.innerHTML = suggestions.map((item, index) => `
    <div class="url-suggestion-item" data-index="${index}" data-url="${escapeHtml(item.url)}">
      <svg class="url-suggestion-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8"/></svg>
      <span class="url-suggestion-text">${highlightMatch(escapeHtml(item.title), elements.urlInput.value)}</span>
      <span class="url-suggestion-url">${escapeHtml(item.url)}</span>
    </div>
  `).join('');
  elements.urlSuggestions.style.display = 'block';
  elements.urlSuggestions.querySelectorAll('.url-suggestion-item').forEach((item) => {
    item.addEventListener('click', () => navigate(item.dataset.url));
  });
}

function hideSuggestions() {
  elements.urlSuggestions.style.display = 'none';
  elements.urlSuggestions.innerHTML = '';
  currentSuggestions = [];
  selectedSuggestionIndex = -1;
}

function highlightMatch(text, query) {
  if (!query) return text;
  return text.replace(new RegExp(`(${escapeRegex(query)})`, 'gi'), '<span class="match">$1</span>');
}

function escapeRegex(string) { return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function escapeHtml(string) {
  return String(string).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function handleSuggestionKeydown(e) {
  if (currentSuggestions.length === 0) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); selectedSuggestionIndex = Math.min(selectedSuggestionIndex + 1, currentSuggestions.length - 1); updateSuggestionSelection(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); selectedSuggestionIndex = Math.max(selectedSuggestionIndex - 1, -1); updateSuggestionSelection(); }
  else if (e.key === 'Enter' && selectedSuggestionIndex >= 0) { e.preventDefault(); navigate(currentSuggestions[selectedSuggestionIndex].url); }
  else if (e.key === 'Escape') hideSuggestions();
}

function updateSuggestionSelection() {
  elements.urlSuggestions.querySelectorAll('.url-suggestion-item').forEach((item, index) => {
    const selected = index === selectedSuggestionIndex;
    item.classList.toggle('selected', selected);
    if (selected) elements.urlInput.value = currentSuggestions[index].url;
  });
}

// Connection Lifecycle
async function autoConnect() {
  if (state.autoConnecting || state.connected || state.devices.length === 0 || state.manuallyDisconnected) return;
  state.autoConnecting = true;
  state.reconnectAttempt = 0;
  state.lastConnectError = '';
  updateConnectionUI();
  updateTunnelStatusUI();
  await yieldToBrowser();

  while (state.devices.length > 0 && !state.connected) {
    state.reconnectAttempt += 1;
    try {
      await window.electronAPI.connect({
        localPort: state.config.localPort,
        remotePort: state.config.remotePort,
        proxyType: state.config.proxyType,
        deviceId: state.config.deviceId || ''
      });
      state.connected = true;
      state.tunnelAlive = true;
      state.lastConnectError = '';
      if (state.adbError && state.adbError.fatal !== false) state.adbError = null;
      state.activeTunnelConfig = {
        localPort: state.config.localPort,
        remotePort: state.config.remotePort,
        socksPort: state.config.socksPort || 0,
        proxyType: state.config.proxyType,
        deviceId: state.config.deviceId || ''
      };
    } catch (err) {
      state.lastConnectError = err.message;
      const delay = Math.min(2000 * 2 ** Math.min(state.reconnectAttempt - 1, 4), 30000);
      updateConnectionUI();
      updateTunnelStatusUI();
      await sleep(delay);
    }
  }
  state.autoConnecting = false;
  state.reconnectAttempt = 0;
  updateConnectionUI();
  updateTunnelStatusUI();
}

async function toggleConnection() {
  if (!state.connected) {
    state.manuallyDisconnected = false;
    if (state.devices.length === 0) {
      await window.electronAPI.disconnect().catch(() => {});
      showToast(tr('toast_no_usb'), 'muted');
    }
    autoConnect();
    return;
  }
  try {
    await window.electronAPI.disconnect();
    state.connected = false;
    state.tunnelAlive = false;
    state.latencyMs = null;
    state.lastConnectError = '';
    state.manuallyDisconnected = true;
    showToast(tr('toast_disconnected'), 'muted');
  } catch (err) {}
  updateConnectionUI();
  updateTunnelStatusUI();
}

function pushAdbStatusToWebview(webview) {
  try {
    const data = {
      connected: state.connected,
      autoConnecting: state.autoConnecting,
      latencyMs: state.latencyMs,
      devices: state.devices,
      config: state.config,
      mcp: state.mcp,
      wireDrop: state.wireDrop,
      adbError: state.adbError,
      adbDownload: state.adbDownload,
      tunnel: buildTunnelSnapshot()
    };
    webview.executeJavaScript(`if (typeof window.updateStatus === 'function') window.updateStatus(${JSON.stringify(data)});`).catch(() => {});
  } catch (err) {}
}

function pushAdbStatusToAllStatusTabs() {
  tabManager.tabs.forEach((tab) => {
    try {
      const url = tab.webview.getURL();
      if (url && url.includes('adb-status-page.html')) pushAdbStatusToWebview(tab.webview);
    } catch (e) {}
  });
}

let wasBridgeOnline = false;
function updateConnectionUI() {
  const indicator = elements.connectionStatus.querySelector('.status-indicator');
  const device = state.devices.find((d) => d.id === state.config.deviceId) || state.devices[0];
  const tunnelUp = state.connected && state.tunnelAlive;
  const port = state.config.localPort || 7890;

  let tone = 'disconnected';
  let capsuleCls = '';
  let routeCls = '';
  let routeText = tr('adb_lock');
  let devName = device ? device.id : tr('no_device');
  let devSub = tr('nic_locked');

  const isNowOnline = !!(tunnelUp && !state.proxyReason);
  if (isNowOnline) {
    tone = 'connected';
    capsuleCls = 'is-online';
    routeCls = 'is-online';
    routeText = `:${port}`;
    devSub = `${typeof state.latencyMs === 'number' ? state.latencyMs + ' ms · ' : ''}:${port}`;
  } else if (tunnelUp) {
    tone = 'error';
    capsuleCls = 'is-error';
    routeCls = 'is-error';
    routeText = tr('proxy_down');
    devSub = tr('proxy_down');
  } else if (state.autoConnecting || (state.devices.length > 0 && state.probeInFlight)) {
    tone = 'connecting';
    capsuleCls = 'is-connecting';
    routeCls = 'is-connecting';
    routeText = tr('connecting');
    devSub = tr('connecting');
  } else if (device) {
    tone = 'connecting';
    capsuleCls = 'is-connecting';
    devSub = tr('ready');
  }

  indicator.className = `status-indicator ${tone}`;
  elements.connectionStatus.className = `connection-status bridge-capsule no-drag ${capsuleCls}`;
  if (isNowOnline && !wasBridgeOnline) {
    elements.connectionStatus.classList.add('just-connected');
    setTimeout(() => elements.connectionStatus.classList.remove('just-connected'), 600);
  }
  wasBridgeOnline = isNowOnline;
  elements.sbDeviceName.textContent = devName;
  elements.sbDeviceSub.textContent = devSub;
  elements.topRouteChip.className = `route-chip ${routeCls}`;
  elements.topRouteLabel.textContent = routeText;

  pushAdbStatusToAllStatusTabs();
  refreshNewTabPages();
}

function updateDeviceUI() {
  renderDeviceOptions(document.getElementById('settings-device'));
  if (state.devices.length === 0) {
    state.connected = false;
    state.latencyMs = null;
    state.manuallyDisconnected = false;
  } else if (!state.connected && !state.autoConnecting && !state.manuallyDisconnected) {
    autoConnect();
  }
  updateConnectionUI();
}

async function persistConfig() {
  try {
    await window.electronAPI.setConfig(state.config);
  } catch (err) {
    showToast(tr('toast_settings_failed'), 'error');
    return;
  }
  updateSettingsUI();
  updateTunnelStatusUI();

  const active = state.activeTunnelConfig;
  if (
    state.connected &&
    active &&
    (active.localPort !== state.config.localPort ||
      active.remotePort !== state.config.remotePort ||
      (active.socksPort || 0) !== (state.config.socksPort || 0) ||
      active.proxyType !== state.config.proxyType ||
      (active.deviceId || '') !== (state.config.deviceId || ''))
  ) {
    state.manuallyDisconnected = false;
    state.connected = false;
    state.tunnelAlive = false;
    autoConnect();
  }
}

function updateSettingsUI() {
  elements.settingsProxyPort.value = state.config.localPort;
  elements.settingsRemotePort.value = state.config.remotePort;
  elements.settingsProxyType.value = state.config.proxyType;
  const socksPortInput = document.getElementById('settings-socks-port');
  if (socksPortInput) socksPortInput.value = state.config.socksPort || 0;
  renderDeviceOptions(document.getElementById('settings-device'));
  const sshPort = document.getElementById('settings-ssh-port');
  const sshRemotePort = document.getElementById('settings-ssh-remote-port');
  if (sshPort) sshPort.value = state.config.sshPort || 8022;
  if (sshRemotePort) sshRemotePort.value = state.config.sshRemotePort || 8022;
  const wireDropPortInput = document.getElementById('settings-wiredrop-port');
  if (wireDropPortInput) wireDropPortInput.value = state.config.wireDropPort || 7895;
  const langSelect = document.getElementById('settings-language');
  if (langSelect) langSelect.value = state.config.language || 'zh';
  const mcpToggle = document.getElementById('settings-mcp-enabled');
  if (mcpToggle) mcpToggle.checked = !!state.config.mcpEnabled;
  const mcpPortInput = document.getElementById('settings-mcp-port');
  if (mcpPortInput) mcpPortInput.value = state.config.mcpPort || 8787;
  const compactCb = document.getElementById('settings-compact-sidebar');
  if (compactCb) compactCb.checked = !!state.config.sidebarCollapsed;
  const dockSel = document.getElementById('settings-terminal-dock');
  if (dockSel) dockSel.value = state.config.terminalDockPos || 'right';
  renderMcpStatus();
}

function renderMcpStatus() {
  const urlInput = document.getElementById('settings-mcp-url');
  const statusEl = document.getElementById('settings-mcp-status');
  if (!urlInput || !statusEl) return;
  const mcp = state.mcp || {};
  urlInput.value = mcp.url || '';
  if (mcp.error) {
    statusEl.textContent = 'Error: ' + mcp.error;
    statusEl.classList.add('error');
  } else if (mcp.listening) {
    statusEl.textContent = 'Listening';
    statusEl.classList.remove('error');
  } else if (mcp.enabled) {
    statusEl.textContent = 'Starting...';
    statusEl.classList.remove('error');
  } else {
    statusEl.textContent = 'Disabled';
    statusEl.classList.remove('error');
  }
}

async function handleMcpTabRequest(kind, args) {
  const tabByWebContents = (id) => [...tabManager.tabs.entries()].find(([, tab]) => webContentsIdOf(tab.webview) === id) || null;
  switch (kind) {
    case 'tabs.list':
      return [...tabManager.tabs.values()].map((tab) => {
        let url = '';
        let title = '';
        try { url = tab.webview.getURL(); title = tab.webview.getTitle(); } catch (e) {}
        return { id: webContentsIdOf(tab.webview), url, title, active: tabManager.tabs.get(tabManager.activeTabId) === tab };
      }).filter((tab) => tab.id);
    case 'tabs.create': {
      const previous = tabManager.activeTabId;
      const tabId = tabManager.createTab(args.url && args.url !== 'about:blank' ? args.url : undefined);
      const tab = tabManager.tabs.get(tabId);
      await whenAttached(tab.webview);
      if (args.active === false && previous && tabManager.tabs.has(previous)) tabManager.switchTab(previous);
      return { id: webContentsIdOf(tab.webview), url: tab.webview.getURL(), title: tab.webview.getTitle() };
    }
    case 'tabs.select': {
      const found = tabByWebContents(args.id);
      if (!found) return false;
      tabManager.switchTab(found[0]);
      return true;
    }
    case 'tabs.close': {
      const found = tabByWebContents(args.id);
      if (!found) return false;
      tabManager.closeTab(found[0]);
      return true;
    }
    default:
      throw new Error('unknown request ' + kind);
  }
}

function whenAttached(webview) {
  try { if (webview.getWebContentsId()) return Promise.resolve(); } catch (e) {}
  return new Promise((resolve) => {
    const done = () => { webview.removeEventListener('did-attach', done); resolve(); };
    webview.addEventListener('did-attach', done);
    setTimeout(done, 5000);
  });
}

function renderDeviceOptions(select) {
  if (!select) return;
  const current = state.config.deviceId || '';
  const html = ['<option value="">Auto</option>'];
  for (const device of state.devices) {
    html.push(`<option value="${escapeHtml(device.id)}"${device.id === current ? ' selected' : ''}>${escapeHtml(device.id)}</option>`);
  }
  if (current && !state.devices.some((d) => d.id === current)) {
    html.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (offline)</option>`);
  }
  select.innerHTML = html.join('');
}

function switchSettingsTab(name) {
  document.querySelectorAll('.settings-nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.settingsTab === name);
  });
  document.querySelectorAll('.settings-pane').forEach((p) => {
    p.classList.toggle('hidden', p.id !== `spane-${name}`);
  });
}

async function openSettings() {
  updateSettingsUI();
  switchSettingsTab('appearance');
  elements.settingsModal.classList.add('active');
  setupEnvCopyButtons();
  setupLogButtons();
  setupMcpCopyButton();
  renderMcpStatus();
  await updateLogPathUI();
}

function setupMcpCopyButton() {
  const btn = document.getElementById('btn-copy-mcp');
  if (!btn || btn.onclick) return;
  btn.onclick = async () => {
    const url = (state.mcp && state.mcp.url) || '';
    if (!url) return;
    await navigator.clipboard.writeText(url).catch(() => {});
    showToast(tr('toast_mcp_copied'));
  };
}

async function updateLogPathUI() {
  const logPathInput = document.getElementById('settings-log-path');
  if (!logPathInput) return;
  try { logPathInput.value = await window.electronAPI.getLogPath(); }
  catch (err) { logPathInput.value = 'Unavailable'; }
}

function setupLogButtons() {
  const btnOpenLog = document.getElementById('btn-open-log-folder');
  const btnClearLog = document.getElementById('btn-clear-logs');
  if (btnOpenLog) btnOpenLog.onclick = () => window.electronAPI.openLogFolder().catch(() => {});
  if (btnClearLog) {
    btnClearLog.onclick = async () => {
      if (await window.electronAPI.clearLogs().catch(() => false)) {
        await updateLogPathUI();
        showToast(tr('toast_logs_cleared'), 'muted');
      }
    };
  }
}

function closeSettings() {
  elements.settingsModal.classList.remove('active');
}

async function saveSettings() {
  state.config.localPort = parseInt(elements.settingsProxyPort.value, 10) || 7890;
  state.config.remotePort = parseInt(elements.settingsRemotePort.value, 10) || 7890;
  state.config.proxyType = elements.settingsProxyType.value;
  const socksPortInput = document.getElementById('settings-socks-port');
  state.config.socksPort = Math.max(0, parseInt(socksPortInput && socksPortInput.value, 10) || 0);
  const deviceSelect = document.getElementById('settings-device');
  if (deviceSelect) state.config.deviceId = deviceSelect.value;
  const sshPort = document.getElementById('settings-ssh-port');
  const sshRemotePort = document.getElementById('settings-ssh-remote-port');
  if (sshPort) state.config.sshPort = parseInt(sshPort.value, 10) || 8022;
  if (sshRemotePort) state.config.sshRemotePort = parseInt(sshRemotePort.value, 10) || 8022;
  const wireDropPortInput = document.getElementById('settings-wiredrop-port');
  if (wireDropPortInput) state.config.wireDropPort = parseInt(wireDropPortInput.value, 10) || 7895;
  const langSelect = document.getElementById('settings-language');
  if (langSelect) applyLanguage(langSelect.value);
  const mcpToggle = document.getElementById('settings-mcp-enabled');
  if (mcpToggle) state.config.mcpEnabled = mcpToggle.checked;
  const mcpPortInput = document.getElementById('settings-mcp-port');
  if (mcpPortInput) state.config.mcpPort = parseInt(mcpPortInput.value, 10) || 8787;

  const compactCb = document.getElementById('settings-compact-sidebar');
  if (compactCb) applySidebarCollapsed(compactCb.checked);
  const dockSel = document.getElementById('settings-terminal-dock');
  if (dockSel) applyTerminalDockOrientation(dockSel.value);

  await persistConfig();
  closeSettings();
  showToast(tr('toast_settings_saved'));
}

function buildEnvCommands() {
  const port = state.config.localPort || 7890;
  const proxyType = state.config.proxyType || 'http';
  const proxyUrl = proxyType === 'socks5' ? `socks5://127.0.0.1:${port}` : `http://127.0.0.1:${port}`;
  const socksAll = state.config.socksPort > 0
    ? `socks5://127.0.0.1:${port < 65535 ? port + 1 : port - 1}`
    : proxyUrl;

  if (state.envShell === 'bash') {
    return {
      http: `export HTTP_PROXY="${proxyUrl}"`,
      https: `export HTTPS_PROXY="${proxyUrl}"`,
      all: `export ALL_PROXY="${socksAll}"`,
      combined: `export HTTP_PROXY="${proxyUrl}"\nexport HTTPS_PROXY="${proxyUrl}"\nexport ALL_PROXY="${socksAll}"`
    };
  }
  return {
    http: `$env:HTTP_PROXY = "${proxyUrl}"`,
    https: `$env:HTTPS_PROXY = "${proxyUrl}"`,
    all: `$env:ALL_PROXY = "${socksAll}"`,
    combined: `$env:HTTP_PROXY = "${proxyUrl}"\n$env:HTTPS_PROXY = "${proxyUrl}"\n$env:ALL_PROXY = "${socksAll}"`
  };
}

function copyCombinedEnvToClipboard() {
  const cmds = buildEnvCommands();
  navigator.clipboard.writeText(cmds.combined).then(() => showToast(tr('toast_env_copied'))).catch(() => {});
}

function setupEnvCopyButtons() {
  const cmds = buildEnvCommands();
  const previewCode = document.getElementById('env-preview-code');
  const previewContainer = document.getElementById('env-preview');
  const copy = (text, btn) => {
    navigator.clipboard.writeText(text).then(() => {
      if (previewCode && previewContainer) {
        previewCode.textContent = text;
        previewContainer.classList.add('visible');
      }
      const lbl = btn.querySelector('.env-label');
      const prev = lbl.textContent;
      btn.classList.add('copied');
      lbl.textContent = 'Copied';
      setTimeout(() => { btn.classList.remove('copied'); lbl.textContent = prev; }, 1400);
    }).catch(() => {});
  };
  const map = { 'copy-env-http': cmds.http, 'copy-env-https': cmds.https, 'copy-env-all': cmds.all, 'copy-env-all-combined': cmds.combined };
  Object.entries(map).forEach(([id, txt]) => {
    const el = document.getElementById(id);
    if (el) el.onclick = () => copy(txt, el);
  });
}

document.addEventListener('DOMContentLoaded', init);
window.addEventListener('resize', () => resizeWebviewsToContainer());

async function downloadAdb() {
  state.adbDownload = 0;
  state.adbError = null;
  updateTunnelStatusUI();
  try {
    const result = await window.electronAPI.downloadAdb();
    state.adbDownload = null;
    if (!result.success) {
      state.adbError = { message: result.error || 'ADB download failed' };
    } else {
      const retryResult = await window.electronAPI.retryAdb();
      if (!retryResult.success && !state.adbError) state.adbError = { message: 'ADB server did not start' };
    }
  } catch (err) {
    state.adbDownload = null;
    state.adbError = { message: err.message };
  }
  updateDeviceUI();
  updateTunnelStatusUI();
}

function showAdbHelp() {
  const modal = document.createElement('div');
  modal.className = 'modal active';
  modal.innerHTML = `
    <div class="modal-content adb-help-modal">
      <h3>Install ADB (Offline)</h3>
      <div class="help-section">
        <h4>Local Platform Tools</h4>
        <ol>
          <li>Online download is disabled under ADB-only lockdown.</li>
          <li>Place Android platform-tools in <code>bundled-tools/platform-tools</code> or add <code>adb</code> to your system PATH.</li>
        </ol>
      </div>
      <div class="help-section">
        <h4>Package Manager (on another terminal)</h4>
        <pre>choco install adb  # or: scoop install adb</pre>
      </div>
      <button class="btn-primary" type="button">Close</button>
    </div>
  `;
  modal.querySelector('.btn-primary').addEventListener('click', () => modal.remove());
  (elements.appFrame || document.body).appendChild(modal);
}
