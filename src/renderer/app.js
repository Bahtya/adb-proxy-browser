// DOM Elements
const elements = {
  // Navigation
  btnBack: document.getElementById('btn-back'),
  btnForward: document.getElementById('btn-forward'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnHome: document.getElementById('btn-home'),
  urlInput: document.getElementById('url-input'),
  urlSuggestions: document.getElementById('url-suggestions'),

  // Connection status chip (opens the ADB status page)
  connectionStatus: document.getElementById('connection-status'),

  // Settings
  btnSettings: document.getElementById('btn-settings'),
  appVersionChip: document.getElementById('app-version-chip'),
  btnHistory: document.getElementById('btn-history'),
  btnStats: document.getElementById('btn-stats'),
  btnDownloads: document.getElementById('btn-downloads'),
  downloadsBadge: document.getElementById('downloads-badge'),
  downloadsPanel: document.getElementById('downloads-panel'),
  downloadsList: document.getElementById('downloads-list'),
  btnClearDownloads: document.getElementById('btn-clear-downloads'),
  zoomIndicator: document.getElementById('zoom-indicator'),

  // Modal
  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  btnSaveSettings: document.getElementById('btn-save-settings'),
  settingsProxyPort: document.getElementById('settings-proxy-port'),
  settingsRemotePort: document.getElementById('settings-remote-port'),
  settingsProxyType: document.getElementById('settings-proxy-type'),

  // Views
  browserContainer: document.getElementById('browser-container'),
  browserWrapper: document.getElementById('browser-wrapper'),
  tabBar: document.getElementById('tab-bar'),

  // Tabs
  tabList: document.getElementById('tab-list'),
  btnNewTab: document.getElementById('btn-new-tab'),

  // Find Bar
  findBar: document.getElementById('find-bar'),
  findInput: document.getElementById('find-input'),
  findCount: document.getElementById('find-count'),
  findPrev: document.getElementById('find-prev'),
  findNext: document.getElementById('find-next'),
  findClose: document.getElementById('find-close'),

  // Progress Bar
  progressBar: document.getElementById('progress-bar'),

  // Terminal
  btnTerminal: document.getElementById('btn-terminal'),
  terminalPanel: document.getElementById('terminal-panel'),
  terminalContainer: document.getElementById('terminal-container'),
  terminalTitleText: document.getElementById('terminal-title-text'),
  terminalTabs: document.getElementById('terminal-tabs'),
  btnTerminalAddAdb: document.getElementById('btn-terminal-add-adb'),
  btnTerminalAddSsh: document.getElementById('btn-terminal-add-ssh'),
  terminalStatus: document.getElementById('terminal-status'),
  terminalPresence: document.getElementById('terminal-presence'),
  terminalPresenceLabel: document.getElementById('terminal-presence-label'),
  terminalPresenceHint: document.getElementById('terminal-presence-hint'),
  btnCloseTerminal: document.getElementById('btn-close-terminal'),
  terminalResizeHandle: document.getElementById('terminal-resize-handle')
};

// URL History Manager (uses main process for persistence)
class URLHistory {
  async add(url, title = '') {
    if (!url || url === 'about:blank') return;

    try {
      const history = await window.electronAPI.addHistory(url, title);
      refreshHistoryTabs(history); // an open History page shows the new entry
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

// Terminal panel: any number of xterm.js sessions (adb shell, or SSH through the adb
// forward) side by side in tabs. Every session owns its own Terminal and keeps
// running while hidden, so switching tabs loses nothing and reconnects nothing.
const TERMINAL_SCROLLBACK = 10000;
const TERMINAL_THEME = {
  background: '#1e1e1e',
  foreground: '#cccccc',
  cursor: '#ffffff',
  cursorAccent: '#1e1e1e',
  selectionBackground: '#264f78',
  black: '#000000',
  red: '#cd3131',
  green: '#0dbc79',
  yellow: '#e5e510',
  blue: '#2472c8',
  magenta: '#bc3fbc',
  cyan: '#11a8cd',
  white: '#e5e5e5',
  brightBlack: '#666666',
  brightRed: '#f14c4c',
  brightGreen: '#23d18b',
  brightYellow: '#f5f543',
  brightBlue: '#3b8eea',
  brightMagenta: '#d670d6',
  brightCyan: '#29b8db',
  brightWhite: '#e5e5e5'
};

function normalizeTerminalMode(mode) {
  return mode === 'ssh' ? 'ssh' : 'adb';
}

// The bundles in lib/ are UMD: xterm.js exposes the class as window.Terminal, the fit
// addon as window.FitAddon = { FitAddon }. Normalized by TerminalPanel.ensureXterm().
let XtermTerminal = null;
let XtermFitAddon = null;

class TerminalSession {
  constructor(key, id, mode) {
    this.key = key;          // local tab key (stable before main has assigned an id)
    this.id = id;            // main-side session id, null while connecting
    this.mode = normalizeTerminalMode(mode);
    this.connecting = true;  // until main confirms the shell
    this.connected = false;
    this.closed = false;     // main reported the end; the output stays readable
    this.disposed = false;   // tab removed
    this.stage = 'connecting';
    this.stageHint = '';
    this.index = 0;
    // Local echo for the pty-less `adb shell` (see handleAdbLocalInput)
    this.localAdbInput = '';
    this.adbPromptVisible = false;
    this.adbPromptTimer = null;

    this.wrapper = document.createElement('div');
    this.wrapper.className = 'terminal-session';
    this.terminal = new XtermTerminal({
      theme: TERMINAL_THEME,
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize: 14,
      lineHeight: 1.2,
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

  // The presence strip under the header describes the active session's stage.
  setStage(stage, hint = '') {
    this.stage = stage;
    this.stageHint = hint;
    terminalPanel.renderPresence();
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
    if (!this.connected || this.mode !== 'adb' || this.adbPromptVisible) {
      return;
    }
    this.terminal.write('\x1b[38;2;96;165;250m>\x1b[0m ');
    this.adbPromptVisible = true;
    this.setStage('ready');
  }

  scheduleAdbPrompt(delay = 220) {
    if (this.mode !== 'adb' || !this.connected) return;

    this.clearAdbPromptTimer();
    this.adbPromptTimer = setTimeout(() => {
      if (!this.connected || this.mode !== 'adb' || this.localAdbInput) {
        return;
      }
      this.renderAdbPrompt();
    }, delay);
  }

  // `adb shell` over a pipe has no pty, hence no echo and no prompt: echo typed
  // keys locally and draw a blue "> " prompt when the device is quiet.
  handleAdbLocalInput(data) {
    for (const char of data) {
      if (char === '\r') {
        this.terminal.write('\r\n');
        const hadCommand = this.localAdbInput.trim().length > 0;
        this.localAdbInput = '';
        this.adbPromptVisible = false;
        this.setStage(hadCommand ? 'running' : 'ready');
        if (!hadCommand) {
          this.scheduleAdbPrompt(120);
        }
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
        if (!this.adbPromptVisible) {
          this.renderAdbPrompt();
        }
        this.localAdbInput += '  ';
        this.terminal.write('  ');
        this.setStage('typing');
        continue;
      }

      if (char === '\u0003') {
        this.localAdbInput = '';
        this.adbPromptVisible = false;
        this.terminal.write('^C\r\n');
        this.setStage('ready', 'Command interrupted. You can type the next one.');
        this.scheduleAdbPrompt(120);
        continue;
      }

      if (char < ' ' || char === '\x7f') {
        continue;
      }

      if (!this.adbPromptVisible) {
        this.renderAdbPrompt();
      }

      this.localAdbInput += char;
      this.terminal.write(char);
      this.setStage('typing');
    }
  }

  handleData(data) {
    if (this.mode === 'adb') {
      this.clearAdbPromptTimer();
      this.adbPromptVisible = false;
      if (data && data.trim()) {
        this.setStage('output');
      }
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
    this.sessions = new Map();     // key -> TerminalSession
    this.byId = new Map();         // main-side id -> TerminalSession
    this.activeKey = null;
    this.index = { adb: 0, ssh: 0 };
    this.mode = this.loadMode();   // mode of the last session (default for the next)
    this.credentials = null;       // SSH credentials for this run, prompted once
    this.promptNextSsh = true;     // ask again after a failed attempt or first use
    this.xtermReady = false;
    this.listening = false;
    this.isOpen = false;
    // Output main pushes before our create() call has resolved with the id.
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
    } catch (e) {
      console.warn('[Terminal] Failed to save terminal mode:', e);
    }
  }

  getModeTitle(mode = this.mode) {
    return normalizeTerminalMode(mode) === 'ssh' ? 'SSH Terminal' : 'ADB Terminal';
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

  // ---- panel visibility (sessions keep running while hidden) ----
  async toggle() {
    if (this.isOpen) {
      this.hide();
    } else {
      await this.open();
    }
  }

  async open() {
    this.isOpen = true;
    elements.terminalPanel.classList.remove('hidden');
    elements.terminalResizeHandle.classList.remove('hidden');
    elements.btnTerminal.classList.add('active');
    document.querySelector('.main-content').classList.add('terminal-open');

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
    }, 100);
    setTimeout(() => resizeWebviewsToContainer(), 50);
  }

  hide() {
    this.isOpen = false;
    elements.terminalPanel.classList.add('hidden');
    elements.terminalResizeHandle.classList.add('hidden');
    elements.btnTerminal.classList.remove('active');
    document.querySelector('.main-content').classList.remove('terminal-open');
    setTimeout(() => resizeWebviewsToContainer(), 50);
  }

  // ---- sessions ----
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
      console.error('[Terminal] Cannot open a session:', err.message);
      alert('Terminal library failed to load: ' + err.message);
      return null;
    }

    const key = `s${++this._keyCounter}`;
    const session = new TerminalSession(key, null, mode);
    session.index = ++this.index[mode];
    this.sessions.set(key, session);
    elements.terminalContainer.appendChild(session.wrapper);
    this.switchTo(key);

    session.write(`\x1b[36m=== ${session.title} ===\x1b[0m\r\n`);
    if (mode === 'adb') {
      session.write('\x1b[90mDirect interactive shell over adb.\x1b[90m Blue ">" means ready for input.\x1b[0m\r\n\r\n');
    }

    const started = Date.now();
    if (mode === 'ssh') {
      session.setStage('credentials');
      const credentials = await this.getSshCredentials();
      if (session.disposed) return session;
      if (!credentials) {
        session.write('\r\n\x1b[33mConnection cancelled by user.\x1b[0m\r\n');
        this.markClosed(session, 'Cancelled');
        return session;
      }
      session.write('\x1b[90mForwarding the SSH port through adb and connecting to sshd...\x1b[0m\r\n');
      try {
        const { id } = await window.electronAPI.terminalCreate({
          mode: 'ssh',
          username: credentials.username,
          password: credentials.password,
          localPort: parseInt(state.config.sshPort, 10) || 8022,
          remotePort: parseInt(state.config.sshRemotePort, 10) || 8022
        });
        if (!this.adopt(session, id)) return session;
        session.write(`\r\n\x1b[32mSSH connected in ${Date.now() - started}ms.\x1b[0m\r\n\r\n`);
        session.setStage('ready');
      } catch (err) {
        this.failSession(session, err.message, [
          'Make sure sshd is running in Termux (run: sshd)',
          'Check username with: whoami',
          'Reset password with: passwd',
          'Verify the phone is still connected over adb'
        ]);
        // Wrong password or stale saved credentials: ask again next time.
        this.promptNextSsh = true;
        return session;
      }
    } else {
      session.write('\x1b[90mOpening interactive adb shell...\x1b[0m\r\n');
      try {
        const { id } = await window.electronAPI.terminalCreate({ mode: 'adb' });
        if (!this.adopt(session, id)) return session;
        session.write(`\r\n\x1b[32mADB shell connected in ${Date.now() - started}ms.\x1b[0m\r\n\r\n`);
        session.renderAdbPrompt();
      } catch (err) {
        this.failSession(session, err.message, [
          'Confirm the phone is visible to adb',
          'Reconnect USB if the shell exits immediately',
          'Retry after the adb connection becomes stable'
        ]);
        return session;
      }
    }

    this.renderStatus();
    this.fitActive();
    this.focusActive();
    this.syncState();
    return session;
  }

  // main confirmed the session: bind its id and replay anything it already sent.
  adopt(session, id) {
    if (session.disposed) {
      // The tab was closed while main was still connecting: do not leave a zombie.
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
    this.renderStatus();
    this.renderPresence();
    return true;
  }

  failSession(session, message, tips) {
    state.terminalLastError = message;
    session.connecting = false;
    session.write(`\r\n\x1b[31m${session.modeLabel} session failed.\x1b[0m\r\n`);
    session.write(`\x1b[31mError: ${message}\x1b[0m\r\n`);
    session.write('\r\n\x1b[33mTroubleshooting tips:\x1b[0m\r\n');
    tips.forEach((tip, i) => session.write(`\x1b[33m${i + 1}. ${tip}\x1b[0m\r\n`));
    this.markClosed(session, message);
  }

  markClosed(session, reason) {
    if (session.closed) return;
    session.closed = true;
    session.connecting = false;
    session.connected = false;
    session.resetAdbFlowState();
    session.write(`\r\n\x1b[33m[${session.title} closed${reason ? `: ${reason}` : ''}]\x1b[0m\r\n`);
    session.setStage('disconnected', `${session.title} closed${reason ? `: ${reason}` : '.'}`);
    this.renderTabs();
    this.renderStatus();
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
        // An empty panel is pointless: start a fresh default session.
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
    if (elements.terminalTitleText) {
      elements.terminalTitleText.textContent = target.title;
    }
    this.renderTabs();
    this.renderPresence();
    this.renderStatus();
    this.fitActive();
    this.focusActive();
  }

  onData(id, data) {
    const session = this.byId.get(id);
    if (!session) {
      // Can arrive before create() resolves (16ms flush vs IPC round trip).
      if (this.pendingData.has(id)) this.pendingData.get(id).push(data);
      else this.pendingData.set(id, [data]);
      return;
    }
    session.handleData(data);
  }

  onClose(id, reason) {
    const session = this.byId.get(id);
    if (session) {
      this.markClosed(session, reason);
    } else {
      this.pendingData.delete(id);
    }
  }

  // ---- header: tabs, status, presence ----
  renderTabs() {
    const bar = elements.terminalTabs;
    if (!bar) return;
    bar.innerHTML = '';
    for (const session of this.sessions.values()) {
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = `terminal-tab${session.key === this.activeKey ? ' active' : ''}${session.closed ? ' closed' : ''}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(session.key === this.activeKey));
      tab.title = session.closed ? session.stageHint : `${session.title} session`;

      const label = document.createElement('span');
      label.className = 'terminal-tab-label';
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

  renderStatus() {
    const statusEl = elements.terminalStatus;
    const session = this.active;
    statusEl.className = 'terminal-status';
    if (!session) {
      statusEl.textContent = '';
      return;
    }
    if (session.connecting) {
      statusEl.classList.add('connecting');
      statusEl.textContent = `Opening ${session.modeLabel}...`;
    } else if (session.connected) {
      statusEl.classList.add('connected');
      statusEl.textContent = `${session.modeLabel} connected`;
    } else if (session.closed) {
      statusEl.textContent = 'Closed';
    } else {
      statusEl.textContent = '';
    }
  }

  renderPresence() {
    const presenceEl = elements.terminalPresence;
    const labelEl = elements.terminalPresenceLabel;
    const hintEl = elements.terminalPresenceHint;
    const session = this.active;
    if (!presenceEl || !labelEl || !hintEl) return;

    const label = session ? session.modeLabel : 'Terminal';
    const defaults = {
      disconnected: { label: 'Disconnected', hint: 'Open the terminal to start a shell session.' },
      connecting: { label: `Opening ${label}`, hint: `Preparing the ${label.toLowerCase()} session...` },
      credentials: { label: 'Waiting For Credentials', hint: 'Enter your SSH username and password to continue.' },
      ready: {
        label: `${label} Ready`,
        hint: (session ? session.mode : 'adb') === 'adb'
          ? 'Blue ">" means you can type. Press Enter to run the command.'
          : 'Use the remote shell prompt in the terminal to keep typing.'
      },
      typing: { label: 'Typing', hint: 'Your command is still being edited. Press Enter to run it.' },
      running: { label: 'Running', hint: 'The command was sent to the device. Waiting for response...' },
      output: { label: 'Streaming Output', hint: 'Device output is still arriving. A new prompt appears when it settles.' },
      error: { label: 'Needs Attention', hint: 'Check the latest terminal message for details.' }
    };
    const stage = session ? session.stage : 'disconnected';
    const next = defaults[stage] || defaults.disconnected;

    presenceEl.className = `terminal-presence is-${stage}`;
    labelEl.textContent = next.label;
    hintEl.textContent = (session && session.stageHint) || next.hint;
  }

  // The status page shows one terminal line: the most alive state of any session.
  syncState() {
    const sessions = [...this.sessions.values()];
    let status = 'disconnected';
    if (sessions.some((s) => s.connected)) status = 'connected';
    else if (sessions.some((s) => s.connecting)) status = 'connecting';
    else if (state.terminalLastError) status = 'error';
    if (status !== 'error') state.terminalLastError = '';
    state.terminalStatus = status;
    updateTunnelStatusUI();
  }

  // ---- SSH credentials ----
  // Asked for on the first SSH session and again after a failed attempt (prefilled
  // from safeStorage); further sessions in this run reuse what worked.
  async getSshCredentials() {
    if (!this.promptNextSsh && this.credentials) return this.credentials;
    const picked = await this.promptCredentials();
    if (picked) {
      this.credentials = picked;
      this.promptNextSsh = false;
    }
    return picked;
  }

  async loadCredentials() {
    try {
      const data = await window.electronAPI.loadCredentials();
      if (data && (data.username || data.password)) return data;
    } catch (e) {
      console.warn('[Terminal] Failed to load saved credentials:', e);
    }
    return null;
  }

  async saveCredentials(username, password) {
    try {
      await window.electronAPI.saveCredentials({ username, password });
    } catch (e) {
      console.warn('[Terminal] Failed to save credentials:', e);
    }
  }

  async clearCredentials() {
    try {
      await window.electronAPI.clearCredentials();
    } catch (e) {
      console.warn('[Terminal] Failed to clear credentials:', e);
    }
  }

  async promptCredentials() {
    const saved = await this.loadCredentials();

    return new Promise((resolve) => {
      const dialog = document.createElement('div');
      dialog.className = 'terminal-credential-dialog';
      dialog.innerHTML = `
        <div class="terminal-credential-content">
          <h3>SSH Credentials</h3>
          <p>Enter your Termux SSH credentials</p>
          <div class="credential-field">
            <label>Username:</label>
            <input type="text" id="ssh-username" value="${escapeHtml(saved?.username || '')}" placeholder="Enter username">
          </div>
          <div class="credential-field">
            <label>Password:</label>
            <input type="password" id="ssh-password" value="${escapeHtml(saved?.password || '')}" placeholder="Enter password">
          </div>
          <div class="credential-checkbox">
            <label>
              <input type="checkbox" id="ssh-remember" ${saved ? 'checked' : ''}>
              Remember credentials
            </label>
          </div>
          <div class="credential-buttons">
            <button id="ssh-cancel" class="btn-cancel" type="button">Cancel</button>
            <button id="ssh-connect" class="btn-connect" type="button">Connect</button>
          </div>
          <p class="credential-hint">Make sure sshd is running on your phone (run "sshd" in Termux)</p>
        </div>
      `;

      const style = document.createElement('style');
      style.textContent = TERMINAL_DIALOG_CSS;
      document.head.appendChild(style);
      document.body.appendChild(dialog);

      const usernameInput = document.getElementById('ssh-username');
      const passwordInput = document.getElementById('ssh-password');
      const rememberCheckbox = document.getElementById('ssh-remember');
      const cancelBtn = document.getElementById('ssh-cancel');
      const connectBtn = document.getElementById('ssh-connect');

      const cleanup = () => {
        dialog.remove();
        style.remove();
      };

      cancelBtn.onclick = () => {
        cleanup();
        resolve(null);
      };

      connectBtn.onclick = async () => {
        const username = usernameInput.value.trim();
        const password = passwordInput.value;
        if (rememberCheckbox.checked) {
          await this.saveCredentials(username, password);
        } else {
          await this.clearCredentials();
        }
        cleanup();
        resolve({ username, password });
      };

      passwordInput.onkeypress = (e) => {
        if (e.key === 'Enter') connectBtn.click();
      };
      usernameInput.focus();
    });
  }

  // ---- geometry / focus ----
  fitActive() {
    const session = this.active;
    if (!session) return;
    try {
      session.fitAddon.fit();
      // Force a full repaint: a terminal that was display:none may have stale rows.
      session.terminal.refresh(0, session.terminal.rows - 1);
    } catch (e) {
      console.warn('Failed to fit terminal:', e);
    }
  }

  focusActive() {
    const session = this.active;
    if (!session) return;
    try {
      session.terminal.focus();
    } catch (e) {
      console.warn('Failed to focus terminal:', e);
    }
  }
}

// Styles for the credential dialog (injected only while it is open)
const TERMINAL_DIALOG_CSS = `
  .terminal-credential-dialog { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: 3000; }
  .terminal-credential-content { background: #fff; padding: 24px; border-radius: 8px; min-width: 320px; box-shadow: 0 4px 16px rgba(0,0,0,0.2); }
  .terminal-credential-content h3 { margin: 0 0 8px; font-size: 16px; }
  .terminal-credential-content p { margin: 0 0 16px; color: #666; font-size: 13px; }
  .credential-field { margin-bottom: 12px; }
  .credential-field label { display: block; font-size: 12px; color: #666; margin-bottom: 4px; }
  .credential-field input { width: 100%; padding: 8px 12px; border: 1px solid #ddd; border-radius: 4px; font-size: 14px; }
  .credential-field input:focus { outline: none; border-color: #1a73e8; }
  .credential-buttons { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
  .credential-buttons button { padding: 8px 16px; border-radius: 4px; font-size: 14px; cursor: pointer; }
  .btn-cancel { background: #fff; border: 1px solid #ddd; color: #666; }
  .btn-cancel:hover { background: #f5f5f5; }
  .btn-connect { background: #1a73e8; border: none; color: #fff; }
  .btn-connect:hover { background: #1557b0; }
  .credential-hint { margin-top: 12px; font-size: 11px; color: #888; }
  .credential-checkbox { margin-bottom: 12px; }
  .credential-checkbox label { display: flex; align-items: center; gap: 6px; font-size: 13px; color: #666; cursor: pointer; }
  .credential-checkbox input[type="checkbox"] { width: 16px; height: 16px; cursor: pointer; }
`;

// Resize all visible webviews to match the current browser container dimensions
function resizeWebviewsToContainer() {
  const container = elements.browserContainer;
  if (!container) return;
  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w <= 0 || h <= 0) return;
  document.querySelectorAll('webview').forEach(webview => {
    webview.style.width = w + 'px';
    webview.style.height = h + 'px';
  });
}

// Setup terminal resize handle drag functionality
function setupTerminalResize() {
  const handle = elements.terminalResizeHandle;
  const panel = elements.terminalPanel;
  const mainContent = document.querySelector('.main-content');

  let isDragging = false;
  let startX = 0;
  let startWidth = 0;

  function stopDrag() {
    if (!isDragging) return;
    isDragging = false;
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';

    // Save width preference
    localStorage.setItem('terminal-width', panel.offsetWidth);

    // Resize webviews to fill the new browser container size
    resizeWebviewsToContainer();
  }

  handle.addEventListener('pointerdown', (e) => {
    isDragging = true;
    startX = e.clientX;
    startWidth = panel.offsetWidth;

    handle.classList.add('dragging');
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';

    // Prevent flex from overriding our width
    panel.style.setProperty('flex-shrink', '0', 'important');

    // Capture pointer so all pointer events route to this element,
    // even when the cursor moves outside the handle or window
    handle.setPointerCapture(e.pointerId);

    e.preventDefault();
  });

  // Use pointermove on the handle (not mousemove on document) so that
  // pointer capture works correctly — fast drags stay tracked
  handle.addEventListener('pointermove', (e) => {
    if (!isDragging) return;

    const deltaX = startX - e.clientX;
    const newWidth = Math.max(250, Math.min(window.innerWidth * 0.8, startWidth + deltaX));

    // Use setProperty with priority to override CSS
    panel.style.setProperty('width', newWidth + 'px', 'important');
    panel.style.setProperty('min-width', newWidth + 'px', 'important');
    panel.style.setProperty('max-width', newWidth + 'px', 'important');
    panel.style.setProperty('flex-shrink', '0', 'important');

    // Trigger terminal fit (the visible session only)
    terminalPanel.fitActive();

    // Keep webviews sized to the shrinking browser container during drag
    resizeWebviewsToContainer();
  });

  // pointerup on handle catches all releases (pointer capture ensures this fires
  // even when cursor is outside the window)
  handle.addEventListener('pointerup', stopDrag);

  // pointercancel also terminates the drag (e.g. Escape key, focus loss)
  handle.addEventListener('pointercancel', stopDrag);

  // Restore saved width
  const savedWidth = localStorage.getItem('terminal-width');
  if (savedWidth) {
    const width = Math.max(250, Math.min(window.innerWidth * 0.8, parseInt(savedWidth, 10)));
    panel.style.setProperty('width', width + 'px', 'important');
    panel.style.setProperty('min-width', width + 'px', 'important');
    panel.style.setProperty('max-width', width + 'px', 'important');
    panel.style.setProperty('flex-shrink', '0', 'important');
  }
}

// Pages of ours that live in webviews and talk to the host over console messages.
// Matched by directory, not by file name: https://evil.example/new-tab-page.html
// must not count as one of ours.
const rendererDir = location.href.substring(0, location.href.lastIndexOf('/'));
const newTabUrl = (page) => `${rendererDir}/${page}`;
const isInternalPage = (url) => typeof url === 'string' && url.startsWith(`${rendererDir}/`);

// Show the new-tab page in a webview and feed it bookmarks + recent history once loaded
function loadNewTabPage(webview) {
  webview.src = newTabUrl('new-tab-page.html');
  webview.addEventListener('dom-ready', async function onDomReady() {
    webview.removeEventListener('dom-ready', onDomReady);
    try {
      const [bookmarks, history] = await Promise.all([
        window.electronAPI.getBookmarks().catch(() => []),
        window.electronAPI.getHistory().catch(() => [])
      ]);
      await webview.executeJavaScript(`
        window.bookmarks = ${JSON.stringify(bookmarks)};
        window.__history = ${JSON.stringify((history || []).slice(0, 8))};
        if (typeof renderBookmarks === 'function') renderBookmarks();
        if (typeof renderHistory === 'function') renderHistory();
      `);
    } catch (err) {
      console.warn('[NewTab] Failed to inject data:', err.message);
    }
  });
}

// Our own pages that get a dedicated tab: 'adb-status' and 'history' (see INTERNAL_PAGES)
const INTERNAL_PAGES = { 'adb-status': 'adb-status-page.html', history: 'history-page.html', stats: 'stats-page.html' };

// One tab per internal page, reused. Goes by the live URL, since a tab created as
// one of ours may since have navigated elsewhere (tab.url is only what it was
// created with).
function openInternalPage(kind) {
  for (const [id, tab] of tabManager.tabs) {
    const url = tab.webview.getURL();
    const isOpen = url.includes(INTERNAL_PAGES[kind]) || (tab.url === kind && !url);
    if (isOpen) {
      tabManager.switchTab(id);
      pushPageData(tab.webview, kind);
      return;
    }
  }
  tabManager.createTab(kind);
}

// Data for our pages: the status page gets the tunnel snapshot, the history page the list
function pushPageData(webview, kind, history) {
  if (kind === 'adb-status') {
    pushAdbStatusToWebview(webview);
  } else if (kind === 'stats') {
    pushStatsToWebview(webview);
  } else {
    pushHistoryToWebview(webview, history);
  }
}

// The statistics page shows what main counts; refreshed while it is open
function pushStatsToWebview(webview) {
  window.electronAPI.getStats()
    .then((data) => webview.executeJavaScript(`window.setStats(${JSON.stringify(data)})`).catch(() => {}))
    .catch(() => {});
}

function refreshStatsTabs() {
  tabManager.tabs.forEach((tab) => {
    if (tab.webview.getURL().includes(INTERNAL_PAGES.stats)) pushStatsToWebview(tab.webview);
  });
}

function pushHistoryToWebview(webview, history) {
  const send = (list) => webview.executeJavaScript(`window.setHistory(${JSON.stringify(list || [])})`).catch(() => {});
  if (history) {
    send(history);
  } else {
    window.electronAPI.getHistory().then(send).catch(() => {});
  }
}

function refreshHistoryTabs(history) {
  tabManager.tabs.forEach((tab) => {
    if (tab.webview.getURL().includes(INTERNAL_PAGES.history)) pushHistoryToWebview(tab.webview, history);
  });
}

// xterm.js (~0.5 MB) and the fit addon, loaded on first terminal use
function loadXterm() {
  if (window.Terminal && window.FitAddon) return Promise.resolve();
  return new Promise((resolve) => {
    const load = (src, onload) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = onload;
      script.onerror = () => {
        console.error('[Terminal] Failed to load', src);
        resolve();
      };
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

    // Create tab item in tab bar
    const tabElement = document.createElement('button');
    tabElement.className = 'tab-item';
    tabElement.dataset.tabId = tabId;
    tabElement.innerHTML = `
      <span class="tab-title">${isNewTab ? 'New Tab' : 'Loading...'}</span>
      <button class="tab-close" title="Close tab">&times;</button>
    `;

    // Tab click to switch
    tabElement.addEventListener('click', (e) => {
      if (!e.target.classList.contains('tab-close')) {
        this.switchTab(tabId);
      }
    });

    // Middle-click to close
    tabElement.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        this.closeTab(tabId);
      }
    });

    // Close button click
    tabElement.querySelector('.tab-close').addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeTab(tabId);
    });

    elements.tabList.appendChild(tabElement);

    // Create webview
    const webview = document.createElement('webview');
    webview.id = tabId;
    // Use only top/left/width/height to avoid conflict with right/bottom
    webview.style.cssText = 'position: absolute; top: 0; left: 0; width: 100%; height: 100%;';
    webview.setAttribute('allowpopups', '');

    // Webview events
    webview.addEventListener('did-start-loading', () => {
      this.updateProgress(0);
      this.updateTabTitle(tabId, 'Loading...');
      elements.btnRefresh.classList.add('loading');
      this.showProgressBar(true);
    });

    webview.addEventListener('did-stop-loading', () => {
      elements.btnRefresh.classList.remove('loading');
      this.showProgressBar(false);
      // Final title update after all loading stops (catches SPA and redirects)
      const title = webview.getTitle();
      if (title && title !== 'Loading...' && title !== 'about:blank') {
        this.updateTabTitle(tabId, title);
      }
    });

    webview.addEventListener('did-finish-load', () => {
      const title = webview.getTitle() || 'Untitled';
      const url = webview.getURL();
      this.updateTabTitle(tabId, title);
      if (this.activeTabId === tabId) {
        elements.urlInput.value = isInternalPage(url) ? '' : url;
        this.updateNavigationButtons(webview);
      }
      // Save to history
      if (url && url !== 'about:blank') {
        urlHistory.add(url, title);
      }

      // Inject script to handle target="_blank" links
      // Since new-window event doesn't fire reliably in Electron 28, we use console message
      try {
        webview.executeJavaScript(`
          (function() {
            // Remove any existing handler
            if (window.__blankLinkHandler) {
              document.removeEventListener('click', window.__blankLinkHandler, true);
            }
            // Add new handler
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
      } catch (e) {
        // Ignore errors
      }

      // Force webview to recalculate its internal size
      const container = elements.browserContainer;
      if (container) {
        const width = container.clientWidth;
        const height = container.clientHeight;
        // Trigger resize by temporarily changing size
        webview.style.width = (width - 1) + 'px';
        webview.style.height = (height - 1) + 'px';
        // Restore correct size
        requestAnimationFrame(() => {
          webview.style.width = width + 'px';
          webview.style.height = height + 'px';
        });
      }
    });

    webview.addEventListener('did-navigate', (e) => {
      if (this.activeTabId === tabId) {
        elements.urlInput.value = isInternalPage(e.url) ? '' : e.url;
        this.updateNavigationButtons(webview);
      }
    });

    webview.addEventListener('did-navigate-in-page', (e) => {
      if (this.activeTabId === tabId && e.isMainFrame) {
        elements.urlInput.value = isInternalPage(e.url) ? '' : e.url;
        this.updateNavigationButtons(webview);
      }
    });

    webview.addEventListener('page-title-updated', (e) => {
      this.updateTabTitle(tabId, e.title);
    });

    // Favicon support
    webview.addEventListener('page-favicon-updated', (e) => {
      if (e.favicons && e.favicons.length > 0) {
        this.updateTabFavicon(tabId, e.favicons[0]);
      }
    });

    // Handle new window requests (links with target="_blank")
    webview.addEventListener('new-window', (e) => {
      this.createTab(e.url);
    });

    // Console messages are the IPC channel for our own pages (new-tab, adb-status).
    // Any website can console.log too, so everything that drives the host (tunnel,
    // bookmarks, settings) is reserved for pages under our origin; only "open a new
    // tab" is accepted from anywhere, which is no more than a popup.
    webview.addEventListener('console-message', (e) => {
      const message = e.message;
      if (message.startsWith('__NEW_TAB__:')) {
        const url = message.substring('__NEW_TAB__:'.length);
        if (/^https?:\/\//i.test(url)) this.createTab(url);
        return;
      }
      if (!isInternalPage(webview.getURL())) return;

      // Navigate in current tab (from new-tab page bookmark/history clicks)
      if (message.startsWith('__NAVIGATE__:')) {
        const url = message.substring('__NAVIGATE__:'.length);
        if (/^https?:\/\//i.test(url)) webview.src = url;
        return;
      }
      // Save bookmarks from new-tab page
      if (message.startsWith('__SAVE_BOOKMARKS__:')) {
        try {
          window.electronAPI.saveBookmarks(JSON.parse(message.substring('__SAVE_BOOKMARKS__:'.length)));
        } catch (err) {
          console.error('[Bookmarks] Failed to parse:', err);
        }
        return;
      }
      // ADB status page. toggleConnection() rather than autoConnect(): it also lifts a
      // previous manual disconnect, without which "Connect" would do nothing.
      if (message === '__ADB_CONNECT__') {
        toggleConnection();
        return;
      }
      if (message === '__ADB_DISCONNECT__') {
        toggleConnection();
        return;
      }
      if (message === '__ADB_DOWNLOAD__') {
        downloadAdb();
        return;
      }
      if (message === '__ADB_HELP__') {
        showAdbHelp();
        return;
      }
      if (message === '__ADB_GET_STATUS__') {
        pushAdbStatusToWebview(webview);
        return;
      }
      if (message.startsWith('__ADB_SET_CONFIG__:')) {
        try {
          state.config = { ...state.config, ...JSON.parse(message.substring('__ADB_SET_CONFIG__:'.length)) };
          persistConfig();
        } catch (err) {
          console.error('[ADB Config] Failed to parse:', err);
        }
        return;
      }
      // History page
      if (message.startsWith('__HISTORY_DELETE__:')) {
        window.electronAPI.deleteHistory(message.substring('__HISTORY_DELETE__:'.length))
          .then(refreshHistoryTabs).catch((err) => console.error('[History] Delete failed:', err));
        return;
      }
      // Statistics page
      if (message === '__STATS_RESET__') {
        window.electronAPI.resetStats().then(refreshStatsTabs).catch(() => {});
        return;
      }
      if (message === '__HISTORY_CLEAR__') {
        window.electronAPI.clearHistory()
          .then(() => refreshHistoryTabs([])).catch((err) => console.error('[History] Clear failed:', err));
      }
    });

    // Context menu (right-click)
    webview.addEventListener('context-menu', (e) => {
      e.preventDefault();
      const { x, y, linkURL, srcURL, selectionText } = e.params;

      if (linkURL || srcURL) {
        const url = linkURL || srcURL;
        showContextMenu({ x, y, url, webview, type: 'link' });
      } else if (selectionText) {
        showContextMenu({ x, y, selectionText, webview, type: 'selection' });
      } else {
        showContextMenu({ x, y, webview, type: 'page' });
      }
    });

    // Load progress
    webview.addEventListener('load-progress', (e) => {
      this.updateProgress(e.progress);
    });

    // Error handling
    webview.addEventListener('did-fail-load', (e) => {
      if (e.errorCode !== -3) { // Ignore aborted loads
        console.error('Load failed:', e);
        this.showErrorPage(webview, e);
      }
    });

    // Find in page results
    webview.addEventListener('found-in-page', (e) => {
      handleFindResult(e.result);
    });

    // Show the browser view FIRST before any webview operations, so the container has
    // proper dimensions when we measure them
    elements.browserWrapper.style.display = 'block';
    elements.tabBar.style.display = 'flex';

    // Hide other webviews and activate tab element
    this.tabs.forEach((t) => {
      t.webview.style.display = 'none';
      t.element.classList.remove('active');
    });
    tabElement.classList.add('active');

    // Measure container BEFORE inserting webview
    const container = elements.browserContainer;
    const containerWidth = container.clientWidth || window.innerWidth;
    const containerHeight = container.clientHeight || (window.innerHeight - 80);

    // Set explicit pixel dimensions BEFORE inserting into DOM.
    // Also override the shadow DOM iframe style: the internal <iframe> uses
    // flex:1 1 auto with no explicit height, so it falls back to 150px
    // (Chromium's default replaced-element height) when the shadow host
    // doesn't propagate its pixel height to the flex child properly.
    // Set z-index to 10 to ensure active webview is on top.
    webview.style.cssText = `position: absolute; top: 0; left: 0; width: ${containerWidth}px; height: ${containerHeight}px; display: block; z-index: 10;`;

    // Reset z-index of all other webviews to 1
    this.tabs.forEach((t) => {
      t.webview.style.zIndex = '1';
    });

    // Insert webview before progress bar
    const progressBarContainer = document.getElementById('progress-bar-container');
    elements.browserContainer.insertBefore(webview, progressBarContainer);

    // Store tab info
    this.tabs.set(tabId, {
      element: tabElement,
      webview: webview,
      url: url,
      zoomFactor: 1
    });

    this.activeTabId = tabId;

    // Fix the shadow DOM internal iframe height.
    // Electron's webview shadow root contains: :host { display: flex }
    // and an internal <iframe style="flex: 1 1 auto; width: 100%">.
    // The iframe has NO explicit height, so Chromium uses 150px (the default
    // replaced-element intrinsic height) when computing the guest viewport.
    // We inject a style into the shadow root to force the iframe to 100% height.
    if (webview.shadowRoot) {
      const shadowStyle = document.createElement('style');
      shadowStyle.textContent = ':host { display: block !important; } iframe { width: 100% !important; height: 100% !important; }';
      webview.shadowRoot.appendChild(shadowStyle);
    }

    // Load URL directly, or show new-tab page for blank tabs
    if (url && url !== 'about:blank') {
      // Check if it's the ADB status page URL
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

    return tabId;
  }

  closeTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // If only one tab, close it and open a new navigation tab
    if (this.tabs.size === 1) {
      tab.element.remove();
      tab.webview.remove();
      this.tabs.delete(tabId);
      this.activeTabId = null;
      this.createTab();
      return;
    }

    // Remove tab
    tab.element.remove();
    tab.webview.remove();
    this.tabs.delete(tabId);

    // Switch to another tab if active tab was closed
    if (this.activeTabId === tabId) {
      const remainingTabs = Array.from(this.tabs.keys());
      this.switchTab(remainingTabs[remainingTabs.length - 1]);
    }
  }

  switchTab(tabId) {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // Hide all webviews and reset z-index
    this.tabs.forEach((t) => {
      t.webview.style.display = 'none';
      t.webview.style.zIndex = '1';
      t.element.classList.remove('active');
    });

    // Show selected webview with correct dimensions and highest z-index
    const container = elements.browserContainer;
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || (window.innerHeight - 80);
    tab.webview.style.width = w + 'px';
    tab.webview.style.height = h + 'px';
    tab.webview.style.display = 'block';
    tab.webview.style.zIndex = '10';
    tab.element.classList.add('active');
    this.activeTabId = tabId;

    // Update URL bar - only if webview has a URL loaded
    const url = tab.webview.getURL();
    if (isInternalPage(url) || isInternalPage(tab.url)) {
      elements.urlInput.value = '';
    } else if (url && url !== 'about:blank') {
      elements.urlInput.value = url;
    } else if (tab.url && tab.url !== 'about:blank') {
      // Use stored URL if webview hasn't loaded yet
      elements.urlInput.value = tab.url;
    }

    // Update navigation buttons
    this.updateNavigationButtons(tab.webview);
    updateZoomIndicator();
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
      faviconEl = document.createElement('img');
      faviconEl.className = 'tab-favicon';
      const titleEl = tab.element.querySelector('.tab-title');
      tab.element.insertBefore(faviconEl, titleEl);
    }
    faviconEl.src = faviconUrl;
  }

  updateNavigationButtons(webview) {
    elements.btnBack.disabled = !webview.canGoBack();
    elements.btnForward.disabled = !webview.canGoForward();
  }

  showProgressBar(show) {
    if (show) {
      elements.progressBar.classList.add('indeterminate');
      elements.progressBar.style.width = '30%';
    } else {
      elements.progressBar.classList.remove('indeterminate');
      elements.progressBar.style.width = '100%';
      setTimeout(() => {
        elements.progressBar.style.width = '0%';
      }, 200);
    }
  }

  updateProgress(progress) {
    if (progress >= 0 && progress < 100) {
      elements.progressBar.classList.remove('indeterminate');
      elements.progressBar.style.width = `${progress}%`;
    }
  }

  showErrorPage(webview, error) {
    const errorHtml = `
      <html>
        <head>
          <style>
            body {
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
              background: #ffffff;
              color: #202124;
              display: flex;
              flex-direction: column;
              align-items: center;
              justify-content: center;
              height: 100vh;
              margin: 0;
            }
            h2 { color: #ea4335; margin-bottom: 12px; font-size: 18px; font-weight: 500; }
            p { color: #5f6368; margin-bottom: 20px; text-align: center; font-size: 14px; max-width: 400px; }
            button {
              padding: 10px 24px;
              background: #1a73e8;
              color: white;
              border: none;
              border-radius: 8px;
              cursor: pointer;
              font-size: 14px;
              font-weight: 500;
            }
            button:hover { background: #1557b0; }
          </style>
        </head>
        <body>
          <h2>Page Load Error</h2>
          <p>${escapeHtml(error.errorDescription || 'Failed to load the page')}</p>
          <button onclick="location.reload()">Retry</button>
        </body>
      </html>
    `;
    // Wait for dom-ready before calling executeJavaScript
    const showPage = () => {
      try {
        webview.executeJavaScript(`document.open(); document.write(\`${errorHtml}\`); document.close();`);
      } catch (e) {
        console.error('[showErrorPage] executeJavaScript failed:', e.message);
      }
    };
    // Check if webview is ready
    if (webview.getWebContentsId) {
      try {
        webview.getWebContentsId();
        showPage();
      } catch (e) {
        // Webview not ready, wait for dom-ready
        const onDomReady = () => {
          webview.removeEventListener('dom-ready', onDomReady);
          showPage();
        };
        webview.addEventListener('dom-ready', onDomReady);
      }
    } else {
      // Fallback: wait for dom-ready
      const onDomReady = () => {
        webview.removeEventListener('dom-ready', onDomReady);
        showPage();
      };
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
    if (webview) {
      webview.loadURL(url);
    }
  }

  goBack() {
    const webview = this.getActiveWebview();
    if (webview && webview.canGoBack()) {
      webview.goBack();
    }
  }

  goForward() {
    const webview = this.getActiveWebview();
    if (webview && webview.canGoForward()) {
      webview.goForward();
    }
  }

  refresh() {
    const webview = this.getActiveWebview();
    if (webview) {
      webview.reload();
    }
  }

  switchToNextTab() {
    const tabIds = Array.from(this.tabs.keys());
    const currentIndex = tabIds.indexOf(this.activeTabId);
    const nextIndex = (currentIndex + 1) % tabIds.length;
    this.switchTab(tabIds[nextIndex]);
  }

  switchToPrevTab() {
    const tabIds = Array.from(this.tabs.keys());
    const currentIndex = tabIds.indexOf(this.activeTabId);
    const prevIndex = (currentIndex - 1 + tabIds.length) % tabIds.length;
    this.switchTab(tabIds[prevIndex]);
  }
}

// Context Menu
function showContextMenu({ x, y, url, selectionText, webview, type }) {
  // Remove existing menu
  const existingMenu = document.getElementById('context-menu');
  if (existingMenu) existingMenu.remove();

  const menu = document.createElement('div');
  menu.id = 'context-menu';
  menu.className = 'context-menu';

  // Position menu within viewport
  const viewportWidth = window.innerWidth;
  const viewportHeight = window.innerHeight;

  let menuHtml = '';

  if (type === 'link') {
    menuHtml = `
      <div class="menu-item" data-action="open-new-tab">Open link in new tab</div>
      <div class="menu-item" data-action="copy-link">Copy link address</div>
      <div class="menu-divider"></div>
    `;
  } else if (type === 'selection') {
    menuHtml = `
      <div class="menu-item" data-action="copy">Copy</div>
      <div class="menu-divider"></div>
    `;
  }

  menuHtml += `
    <div class="menu-item" data-action="back">Back</div>
    <div class="menu-item" data-action="forward">Forward</div>
    <div class="menu-item" data-action="reload">Reload</div>
    <div class="menu-divider"></div>
    <div class="menu-item" data-action="inspect">Inspect element</div>
    <div class="menu-item" data-action="devtools">Developer tools</div>
  `;

  menu.innerHTML = menuHtml;

  // Adjust position to stay within viewport
  menu.style.left = `${Math.min(x, viewportWidth - 200)}px`;
  menu.style.top = `${Math.min(y, viewportHeight - 200)}px`;

  document.body.appendChild(menu);

  // Menu item click handling
  menu.addEventListener('click', (e) => {
    const action = e.target.dataset.action;
    if (!action) return;

    switch (action) {
      case 'open-new-tab':
        tabManager.createTab(url);
        break;
      case 'copy-link':
      case 'copy':
        navigator.clipboard.writeText(url || selectionText);
        break;
      case 'back':
        webview.goBack();
        break;
      case 'forward':
        webview.goForward();
        break;
      case 'reload':
        webview.reload();
        break;
      case 'inspect':
        webview.inspectElement(x, y);
        break;
      case 'devtools': {
        const id = webContentsIdOf(webview);
        if (id) window.electronAPI.toggleDevTools(id).catch(() => {});
        break;
      }
    }
    menu.remove();
  });

  // Close menu on click outside
  const closeMenu = (e) => {
    if (!menu.contains(e.target)) {
      menu.remove();
      document.removeEventListener('click', closeMenu);
    }
  };
  setTimeout(() => document.addEventListener('click', closeMenu), 0);

  // Close menu on Escape
  const handleEscape = (e) => {
    if (e.key === 'Escape') {
      menu.remove();
      document.removeEventListener('keydown', handleEscape);
    }
  };
  document.addEventListener('keydown', handleEscape);
}

// Find Bar Functions
function showFindBar() {
  elements.findBar.classList.add('active');
  elements.findInput.focus();
  elements.findInput.select();
}

function hideFindBar() {
  elements.findBar.classList.remove('active');
  elements.findInput.value = '';
  elements.findCount.textContent = '';

  // Stop finding in page
  const webview = tabManager.getActiveWebview();
  if (webview) {
    webview.stopFindInPage('clearSelection');
  }
}

function findInPage(direction = 'forward') {
  const searchText = elements.findInput.value;
  if (!searchText) {
    elements.findCount.textContent = '';
    return;
  }

  const webview = tabManager.getActiveWebview();
  if (!webview) return;

  if (direction === 'forward') {
    webview.findInPage(searchText);
  } else {
    webview.findInPage(searchText, { forward: false, findNext: true });
  }
}

// Handle find-in-page results
function handleFindResult(e) {
  const { activeMatchOrdinal, matches } = e;
  if (matches > 0) {
    elements.findCount.textContent = `${activeMatchOrdinal} of ${matches}`;
  } else {
    elements.findCount.textContent = 'No matches';
  }
}

// State
let state = {
  connected: false,
  tunnelAlive: false,
  proxyAlive: false,
  proxyReason: null, // 'refused' | 'silent' | 'protocol' | null; only a probe sets it
  manuallyDisconnected: false,
  activeTunnelConfig: null,
  lastProbeAt: null,
  lastConnectError: '',
  devices: [],
  adbError: null,
  adbDownload: null,   // progress % while "Auto Download" is running, else null
  downloads: [],       // mirror of the main-process download list
  downloadsOpen: false,
  mcp: { enabled: false, listening: false, url: null, error: null }, // the app's MCP server
  clipboard: { enabled: false, error: null, lastPushAt: null, lastPullAt: null, pushes: 0, pulls: 0 }, // clipboard sync state
  socksAlive: null, // the SOCKS5 channel of the last probe (null: no dual channel)
  socksError: null, // why the SOCKS5 channel could not be set up, when it could not
  autoConnecting: false,
  probeInFlight: false,
  probePhase: 'idle',
  probeMessage: '',
  reconnectAttempt: 0,
  terminalStatus: 'disconnected',
  terminalMessage: '',
  terminalLastError: '',
  config: {
    localPort: 7890,
    remotePort: 7890,
    proxyType: 'http',
    deviceId: '',
    sshPort: 8022,
    sshRemotePort: 8022
  }
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// A macrotask, not requestAnimationFrame: rAF stops when the window is hidden to the
// tray or covered by another window, and reconnects must not stall with it.
function yieldToBrowser() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function setProbeState(phase = 'idle', message = '') {
  state.probePhase = phase;
  state.probeMessage = message;
}

function isTerminalInteractionActive() {
  if (!elements.terminalPanel || elements.terminalPanel.classList.contains('hidden')) {
    return false;
  }

  return !!(terminalPanel && terminalPanel.isOpen && terminalPanel.hasLiveSession());
}

// Tab manager instance
const tabManager = new TabManager();
window.tabManager = tabManager; // Expose for testing

// URL history instance
const urlHistory = new URLHistory();

// Terminal panel instance
const terminalPanel = new TerminalPanel();

// Autocomplete state
let selectedSuggestionIndex = -1;
let currentSuggestions = [];

// Initialize
async function init() {
  // Setup terminal resize handle
  setupTerminalResize();

  try {
    const version = await window.electronAPI.getAppVersion();
    if (elements.appVersionChip) {
      elements.appVersionChip.textContent = `v${version}`;
    }
  } catch (err) {
    console.warn('Failed to load app version:', err);
  }

  // Listen for ADB errors (rendered on the ADB status page; fatal:false = forwarding
  // still works, only adbkit is missing)
  window.electronAPI.onAdbError((error) => {
    state.adbError = error;
    updateDeviceUI();
    updateTunnelStatusUI();
  });

  // The app's MCP server (Settings → Agent Control) asks the tab manager here
  window.electronAPI.onMcpStatus((status) => {
    state.mcp = status || { enabled: false, listening: false, url: null, error: null };
    renderMcpStatus();
  });
  try {
    state.mcp = await window.electronAPI.getMcpStatus();
  } catch (err) {
    console.warn('Failed to get the MCP status:', err);
  }
  window.electronAPI.onMcpRequest(async ({ id, kind, args }) => {
    try {
      window.electronAPI.mcpRespond(id, await handleMcpTabRequest(kind, args || {}));
    } catch (err) {
      window.electronAPI.mcpRespond(id, { __error: String((err && err.message) || err) });
    }
  });

  // Clipboard sync state (shown on the status page and in statistics)
  window.electronAPI.onClipboardStatus((status) => {
    state.clipboard = status || state.clipboard;
    updateTunnelStatusUI();
  });
  try {
    state.clipboard = await window.electronAPI.getClipboardStatus();
  } catch (err) {
    console.warn('Failed to get the clipboard status:', err);
  }
  // A statistics page, when open, is refreshed every couple of seconds
  setInterval(refreshStatsTabs, 2000);

  // Downloads list and page zoom come from the main process
  window.electronAPI.onDownloadsChanged((list) => {
    state.downloads = list || [];
    renderDownloads();
  });
  try {
    state.downloads = await window.electronAPI.getDownloads();
  } catch (err) {
    console.warn('Failed to list downloads:', err);
  }
  window.electronAPI.onZoomChanged(({ webContentsId, factor }) => {
    for (const tab of tabManager.tabs.values()) {
      if (webContentsIdOf(tab.webview) !== webContentsId) continue;
      tab.zoomFactor = factor;
      if (tab.webview === tabManager.getActiveWebview()) updateZoomIndicator();
    }
  });

  // "Auto Download" progress (rendered on the ADB status page)
  window.electronAPI.onAdbDownloadProgress((data) => {
    state.adbDownload = typeof data.progress === 'number' ? data.progress : 0;
    pushAdbStatusToAllStatusTabs();
  });

  // Load config
  try {
    const config = await window.electronAPI.getConfig();
    state.config = config;
    updateSettingsUI();
  } catch (err) {
    console.error('Failed to load config:', err);
  }

  // Get initial device list
  try {
    state.devices = await window.electronAPI.getDevices();
    updateDeviceUI();
  } catch (err) {
    console.error('Failed to get devices:', err);
  }

  // Get connection status
  try {
    const status = await window.electronAPI.getStatus();
    state.connected = status.connected;
    state.tunnelAlive = status.connected;
    updateConnectionUI();
    updateTunnelStatusUI();
  } catch (err) {
    console.error('Failed to get status:', err);
  }

  // Setup event listeners
  setupEventListeners();

  // Auto-create a navigation tab on startup
  tabManager.createTab();

  // Start 2-second probe loop to keep connection status accurate
  startConnectionProbe();
}

// Poll the main process every 5s (10s while the terminal is active, but never paused:
// a tunnel drop must still be caught while the user is in the terminal). Each probe
// checks that the adb forward still accepts AND that the proxy on the phone answers.
// A dead tunnel triggers auto-reconnect; a dead proxy is only reported, since
// rebuilding the forward cannot revive Clash. Each probe is one connection through
// the phone's proxy, so don't make this too chatty.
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
      setProbeState('probing', state.connected ? 'Checking whether the local tunnel is still reachable...' : 'Checking tunnel status...');
      updateConnectionUI();
      updateTunnelStatusUI();
      await yieldToBrowser();

      const result = await window.electronAPI.probe();
      state.tunnelAlive = !!result.tunnelAlive;
      state.proxyAlive = !!result.proxyAlive;
      state.socksAlive = result.socksAlive === undefined ? null : !!result.socksAlive;
      state.proxyReason = state.tunnelAlive && !state.proxyAlive ? (result.proxyReason || 'silent') : null;
      state.lastProbeAt = Date.now();

      // Update device list if it changed
      const prevCount = state.devices.length;
      state.devices = result.devices || [];
      if (state.devices.length !== prevCount) updateDeviceUI();

      const wasConnected = state.connected;

      if (result.connected) {
        // Still connected. tunnelAlive=false means one missed check (main process
        // only tears down after two in a row). tunnelAlive && !proxyAlive means the
        // forward is fine but the phone's proxy is not answering.
        state.connected = true;
        state.lastConnectError = '';
        let phase = 'online';
        let message = `Tunnel reachable at ${formatClock(state.lastProbeAt)}.`;
        if (!result.tunnelAlive) {
          phase = 'degraded';
          message = 'Tunnel check failed once; confirming before reconnecting.';
        } else if (state.proxyReason) {
          phase = 'proxy-down';
          message = proxyDownMessage();
        }
        setProbeState(phase, message);
        if (!wasConnected) updateConnectionUI();
      } else {
        // Tunnel is down or was never up
        state.connected = false;
        setProbeState('offline', state.devices.length > 0
          ? 'Tunnel not reachable. Reconnect will start automatically.'
          : 'No active device tunnel detected.');
        if (wasConnected) updateConnectionUI();

        // Trigger auto-connect if device is present and we're not already trying
        if (state.devices.length > 0 && !state.autoConnecting && !state.manuallyDisconnected) {
          autoConnect();
        }
      }
      updateTunnelStatusUI();
    } catch (e) {
      setProbeState('error', 'Status probe failed. Will retry automatically.');
      updateTunnelStatusUI();
    } finally {
      // Re-render once the "Checking..." state is over: while disconnected nothing
      // else would, and the Connect button would stay disabled until a device event.
      state.probeInFlight = false;
      updateConnectionUI();
    }

    setTimeout(probe, interval);
  }

  // Start after a short delay to let init() finish
  setTimeout(probe, 1500);
}

// Why the phone side failed, in user terms. Only called when the tunnel is up.
function proxyDownMessage() {
  const port = state.config.remotePort || 7890;
  const type = (state.config.proxyType || 'http').toUpperCase();
  if (state.proxyReason === 'refused') {
    return `Phone port ${port} refused the connection. Is the proxy (Clash) running on the phone?`;
  }
  if (state.proxyReason === 'protocol') {
    return `Phone port ${port} answered, but not as a ${type} proxy. Check Proxy Type and Phone Port.`;
  }
  return `Phone port ${port} accepted the connection but did not answer as a ${type} proxy.`;
}

function formatClock(ts) {
  if (!ts) return 'Waiting for first probe';
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  });
}

function buildTunnelSnapshot() {
  const localPort = state.config.localPort || 7890;
  const remotePort = state.config.remotePort || 7890;
  const sshPort = state.config.sshPort || 8022;
  const sshRemotePort = state.config.sshRemotePort || 8022;
  const proxyType = (state.config.proxyType || 'http').toUpperCase();
  const socksLocalPort = state.config.socksPort ? (localPort < 65535 ? localPort + 1 : localPort - 1) : null;
  const socksRoute = !state.config.socksPort ? ''
    : state.socksError ? `not available: ${state.socksError}`
    : `127.0.0.1:${socksLocalPort} -> phone:${state.config.socksPort} (SOCKS5)${state.socksAlive === false ? ' — down' : ''}`;
  const terminalMode = terminalPanel && terminalPanel.mode === 'ssh' ? 'ssh' : 'adb';
  // Only a probe can declare the phone's proxy dead; right after a (re)connect
  // proxyReason is null and the tunnel shows Online until the next probe.
  const proxyDown = !!state.proxyReason;
  // Main still reports connected but the last probe missed once (two misses = teardown).
  const degraded = state.connected && !state.tunnelAlive;

  let proxyStatusLabel = 'Offline';
  let proxyStatusTone = 'disconnected';
  if (state.connected && state.tunnelAlive && !proxyDown) {
    proxyStatusLabel = 'Online';
    proxyStatusTone = 'connected';
  } else if (state.connected && state.tunnelAlive) {
    // Forward is fine, the phone's proxy is not answering
    proxyStatusLabel = 'Proxy Down';
    proxyStatusTone = 'error';
  } else if (degraded) {
    proxyStatusLabel = 'Checking';
    proxyStatusTone = 'connecting';
  } else if (state.autoConnecting) {
    proxyStatusLabel = 'Connecting';
    proxyStatusTone = 'connecting';
  } else if (state.probeInFlight || state.probePhase === 'probing') {
    proxyStatusLabel = 'Checking';
    proxyStatusTone = 'connecting';
  } else if (state.devices.length > 0) {
    proxyStatusLabel = 'Device Ready';
    proxyStatusTone = 'connecting';
  }

  const terminalStateMap = {
    connected: { label: 'Connected', tone: 'connected' },
    connecting: { label: 'Connecting', tone: 'connecting' },
    error: { label: 'Failed', tone: 'error' },
    disconnected: { label: 'Disconnected', tone: 'disconnected' }
  };
  const terminalState = terminalStateMap[state.terminalStatus] || terminalStateMap.disconnected;

  let probeLabel = 'Waiting for first probe';
  if (state.connected && state.tunnelAlive && state.lastProbeAt) {
    probeLabel = proxyDown
      ? `Phone proxy not answering at ${formatClock(state.lastProbeAt)}`
      : `Reachable at ${formatClock(state.lastProbeAt)}`;
  } else if (degraded) {
    probeLabel = `Tunnel check failed once at ${formatClock(state.lastProbeAt)}; confirming before reconnecting`;
  } else if (state.probePhase === 'probing') {
    probeLabel = 'Checking tunnel reachability...';
  } else if (state.autoConnecting) {
    probeLabel = state.probeMessage || 'Waiting for proxy tunnel';
  } else if (state.devices.length > 0 && state.lastProbeAt) {
    probeLabel = `Not reachable at ${formatClock(state.lastProbeAt)}`;
  } else if (state.devices.length === 0) {
    probeLabel = 'No active tunnel';
  }

  let note = 'Connect a device to establish the proxy tunnel.';
  if (state.connected && state.tunnelAlive) {
    note = proxyDown ? proxyDownMessage() : 'Proxy tunnel is reachable from this computer.';
  } else if (state.terminalStatus === 'error' && state.terminalLastError) {
    note = `${terminalMode.toUpperCase()} terminal error: ${state.terminalLastError}`;
  } else if (state.lastConnectError) {
    note = `Tunnel error: ${state.lastConnectError}`;
  } else if (state.probeMessage) {
    note = state.probeMessage;
  } else if (state.adbError && state.adbError.message) {
    note = state.adbError.message;
  } else if (state.autoConnecting) {
    note = 'Device detected. Waiting for the local tunnel to become reachable.';
  } else if (state.devices.length > 0) {
    note = 'Device is detected, but the proxy tunnel is not established yet.';
  }

  return {
    proxyStatusLabel,
    proxyStatusTone,
    proxyRoute: `127.0.0.1:${localPort} -> phone:${remotePort} (${proxyType})`,
    socksRoute,
    clipboard: clipboardLine(),
    probeLabel,
    sshStatusLabel: terminalState.label,
    sshStatusTone: terminalState.tone,
    sshRoute: terminalMode === 'ssh'
      ? `SSH 127.0.0.1:${sshPort} -> phone:${sshRemotePort}`
      : 'ADB shell via adb transport',
    note
  };
}

// The tunnel panel lives on the ADB status page (adb-status-page.html); keep every
// open copy of it current.
// One line about clipboard sync for the status page: what moved last, or why not
function clipboardLine() {
  const c = state.clipboard || {};
  if (!c.enabled) return 'Off (Settings → Clipboard Sync)';
  if (c.error) return `Not working: ${c.error}`;
  const time = (ts) => (ts ? new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—');
  return `PC → phone ${time(c.lastPushAt)} · phone → PC ${time(c.lastPullAt)}`;
}

function updateTunnelStatusUI() {
  pushAdbStatusToAllStatusTabs();
}

// Setup event listeners
function setupEventListeners() {
  // Navigation
  elements.btnBack.addEventListener('click', () => tabManager.goBack());
  elements.btnForward.addEventListener('click', () => tabManager.goForward());
  elements.btnRefresh.addEventListener('click', () => tabManager.refresh());
  elements.btnHome.addEventListener('click', () => {
    const webview = tabManager.getActiveWebview();
    if (webview) {
      elements.urlInput.value = '';
      loadNewTabPage(webview);
    }
  });
  elements.urlInput.addEventListener('keydown', (e) => {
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
    const query = elements.urlInput.value.trim();
    if (query) {
      const suggestions = await urlHistory.search(query);
      showSuggestions(suggestions);
    } else {
      hideSuggestions();
    }
  });

  // URL input select on focus
  elements.urlInput.addEventListener('focus', async () => {
    elements.urlInput.select();
    const query = elements.urlInput.value.trim();
    if (query) {
      const suggestions = await urlHistory.search(query);
      showSuggestions(suggestions);
    }
  });

  // Hide suggestions on blur (with delay for click handling)
  elements.urlInput.addEventListener('blur', () => {
    setTimeout(hideSuggestions, 200);
  });

  // New tab button - always create navigation tab
  elements.btnNewTab.addEventListener('click', () => {
    tabManager.createTab();
  });

  // Connection status chip - show the ADB status page (one tab, reused)
  elements.connectionStatus.addEventListener('click', () => openInternalPage('adb-status'));
  elements.btnHistory.addEventListener('click', () => openInternalPage('history'));
  elements.btnStats.addEventListener('click', () => openInternalPage('stats'));
  elements.btnDownloads.addEventListener('click', () => toggleDownloads());
  elements.btnClearDownloads.addEventListener('click', clearFinishedDownloads);
  elements.zoomIndicator.addEventListener('click', () => zoomActive('reset'));
  // Clicking anywhere else closes the downloads panel
  document.addEventListener('click', (e) => {
    if (state.downloadsOpen && !elements.downloadsPanel.contains(e.target) && !elements.btnDownloads.contains(e.target)) {
      toggleDownloads(false);
    }
  });

  // Settings
  elements.btnSettings.addEventListener('click', openSettings);
  elements.btnCloseSettings.addEventListener('click', closeSettings);
  elements.btnSaveSettings.addEventListener('click', saveSettings);

  // Terminal
  elements.btnTerminal.addEventListener('click', () => terminalPanel.toggle());
  elements.btnCloseTerminal.addEventListener('click', () => terminalPanel.hide());
  elements.btnTerminalAddAdb.addEventListener('click', () => terminalPanel.create('adb'));
  elements.btnTerminalAddSsh.addEventListener('click', () => terminalPanel.create('ssh'));

  // Listen for device changes
  window.electronAPI.onDeviceChanged((devices) => {
    state.devices = devices || [];
    updateDeviceUI();
    updateTunnelStatusUI();
  });

  // Listen for connection status changes
  window.electronAPI.onStatusChanged((status) => {
    state.connected = status.connected;
    state.tunnelAlive = status.connected;
    state.socksError = status.socksError || null;
    // A connect from the tray menu does not go through autoConnect(); record what
    // main says is live so a later port change knows the tunnel has to be rebuilt.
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

  // Close modal on outside click
  elements.settingsModal.addEventListener('click', (e) => {
    if (e.target === elements.settingsModal) {
      closeSettings();
    }
  });

  // Find bar events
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
    // Ctrl+T: New tab
    if ((e.ctrlKey || e.metaKey) && e.key === 't') {
      e.preventDefault();
      tabManager.createTab();
    }
    // Ctrl+W: Close current tab
    else if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
      e.preventDefault();
      if (tabManager.activeTabId) {
        tabManager.closeTab(tabManager.activeTabId);
      }
    }
    // Ctrl+Shift+Tab: Previous tab (must be tested before plain Ctrl+Tab: e.key is
    // 'Tab' for both)
    else if (e.ctrlKey && e.shiftKey && e.key === 'Tab') {
      e.preventDefault();
      tabManager.switchToPrevTab();
    }
    // Ctrl+Tab: Next tab
    else if (e.ctrlKey && e.key === 'Tab') {
      e.preventDefault();
      tabManager.switchToNextTab();
    }
    // F5: Refresh
    else if (e.key === 'F5') {
      e.preventDefault();
      tabManager.refresh();
    }
    // Ctrl+R: Refresh
    else if ((e.ctrlKey || e.metaKey) && e.key === 'r') {
      e.preventDefault();
      tabManager.refresh();
    }
    // Alt+Left: Back
    else if (e.altKey && e.key === 'ArrowLeft') {
      e.preventDefault();
      tabManager.goBack();
    }
    // Alt+Right: Forward
    else if (e.altKey && e.key === 'ArrowRight') {
      e.preventDefault();
      tabManager.goForward();
    }
    // Ctrl+F: Find
    else if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
      e.preventDefault();
      showFindBar();
    }
    // Escape: Close find bar or context menu
    else if (e.key === 'Escape') {
      if (elements.findBar.classList.contains('active')) {
        hideFindBar();
      }
      // Context menu closes are handled in showContextMenu
    }
    // DevTools for the active tab. Inside a page the main process handles F12 / Ctrl+Shift+I
    // itself; this covers the host chrome having the focus.
    else if (e.key === 'F12' || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'i')) {
      e.preventDefault();
      const tab = tabManager.tabs.get(tabManager.activeTabId);
      const target = tab && webContentsIdOf(tab.webview);
      if (target) window.electronAPI.toggleDevTools(target).catch(() => {});
    }
    // Zoom, while the host chrome has the focus (inside a page the main process handles it)
    else if ((e.ctrlKey || e.metaKey) && (e.key === '=' || e.key === '+')) {
      e.preventDefault();
      zoomActive('in');
    }
    else if ((e.ctrlKey || e.metaKey) && e.key === '-') {
      e.preventDefault();
      zoomActive('out');
    }
    else if ((e.ctrlKey || e.metaKey) && e.key === '0') {
      e.preventDefault();
      zoomActive('reset');
    }
    // Ctrl+L: Focus address bar
    else if ((e.ctrlKey || e.metaKey) && e.key === 'l') {
      e.preventDefault();
      elements.urlInput.focus();
    }
  });
}

// Smart URL processing
function processUrl(input) {
  input = input.trim();
  if (!input) return null;

  // Compute a candidate URL based on heuristics
  let result = null;

  // Check if it's already a URL with protocol
  if (input.startsWith('http://') || input.startsWith('https://')) {
    result = input;
  } else {
    // Check if it looks like a URL (contains dot, localhost, or IP)
    const isUrl = /^(localhost|\d+\.\d+\.\d+\.\d+|[\w-]+\.[\w.-]+)/i.test(input);

    if (isUrl) {
      // Try HTTPS first for domains, HTTP for localhost/IP
      if (input.startsWith('localhost') || /^\d+\.\d+\.\d+\.\d+/.test(input)) {
        result = 'http://' + input;
      } else {
        result = 'https://' + input;
      }
    }
  }

  // Validate the scheme defensively; fall back to a search query for anything else
  if (result) {
    try {
      const protocol = new URL(result).protocol;
      if (protocol === 'http:' || protocol === 'https:') {
        return result;
      }
    } catch (e) {
      // Malformed URL — fall through to search query
    }
  }

  // Treat as search query
  return `https://www.google.com/search?q=${encodeURIComponent(input)}`;
}

// Navigate to URL
async function navigate(url) {
  if (!url) {
    url = processUrl(elements.urlInput.value);
  }

  if (!url) return;

  elements.urlInput.value = url;
  hideSuggestions();

  // Use TabManager for navigation
  if (tabManager.tabs.size === 0) {
    // No tabs exist, create first tab with URL
    tabManager.createTab(url);
  } else {
    // Navigate in current tab
    tabManager.navigate(url);
  }
}

// ---- Downloads (list kept in main, see downloads.js) ----
function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`;
}

function toggleDownloads(force) {
  state.downloadsOpen = typeof force === 'boolean' ? force : !state.downloadsOpen;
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
    container.innerHTML = '<div class="downloads-empty">No downloads yet</div>';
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
  name.title = item.path || item.url;
  if (item.state === 'completed') {
    name.addEventListener('click', () => window.electronAPI.openDownload(item.id).catch(() => {}));
  }
  const meta = document.createElement('div');
  meta.className = `download-meta${failed ? ' failed' : ''}`;
  meta.title = item.url;
  const size = `${formatBytes(item.received)}${item.total ? ` of ${formatBytes(item.total)}` : ''}`;
  meta.textContent = item.state === 'completed' ? `Completed · ${formatBytes(item.received)}`
    : item.state === 'cancelled' ? 'Cancelled'
    : item.state === 'interrupted' ? 'Failed'
    : item.state === 'paused' ? `Paused · ${size}`
    : `${size}${percent !== null ? ` · ${percent}%` : ''}`;
  main.appendChild(name);
  main.appendChild(meta);
  row.appendChild(main);

  const actions = document.createElement('div');
  actions.className = 'download-actions';
  const button = (label, title, fn) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'download-btn';
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('click', fn);
    return btn;
  };
  if (item.state === 'progressing') actions.appendChild(button('⏸', 'Pause', () => window.electronAPI.pauseDownload(item.id)));
  if (item.state === 'paused') actions.appendChild(button('▶', 'Resume', () => window.electronAPI.resumeDownload(item.id)));
  if (live) {
    actions.appendChild(button('✕', 'Cancel download', () => window.electronAPI.cancelDownload(item.id)));
  } else {
    if (item.state === 'completed') {
      actions.appendChild(button('📂', 'Show in folder', () => window.electronAPI.showDownload(item.id)));
      actions.appendChild(button('🗑', 'Delete file', () => window.electronAPI.removeDownload(item.id, true)));
    }
    actions.appendChild(button('✕', 'Remove from list', () => window.electronAPI.removeDownload(item.id, false)));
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

// ---- Zoom (the guest webContents zooms; main applies it, we show the number) ----
function webContentsIdOf(webview) {
  try {
    return typeof webview.getWebContentsId === 'function' ? webview.getWebContentsId() : null;
  } catch (e) {
    return null; // not attached yet
  }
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

// Show URL suggestions
function showSuggestions(suggestions) {
  currentSuggestions = suggestions;
  selectedSuggestionIndex = -1;

  if (suggestions.length === 0) {
    hideSuggestions();
    return;
  }

  const html = suggestions.map((item, index) => `
    <div class="url-suggestion-item" data-index="${index}" data-url="${escapeHtml(item.url)}">
      <svg class="url-suggestion-icon" viewBox="0 0 24 24" width="16" height="16">
        <path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/>
      </svg>
      <span class="url-suggestion-text">${highlightMatch(escapeHtml(item.title), elements.urlInput.value)}</span>
      <span class="url-suggestion-url">${escapeHtml(item.url)}</span>
    </div>
  `).join('');

  elements.urlSuggestions.innerHTML = html;
  elements.urlSuggestions.style.display = 'block';

  // Add click handlers
  elements.urlSuggestions.querySelectorAll('.url-suggestion-item').forEach(item => {
    item.addEventListener('click', () => {
      const url = item.dataset.url;
      elements.urlInput.value = url;
      navigate(url);
    });
  });
}

// Hide URL suggestions
function hideSuggestions() {
  elements.urlSuggestions.style.display = 'none';
  elements.urlSuggestions.innerHTML = '';
  currentSuggestions = [];
  selectedSuggestionIndex = -1;
}

// Highlight matching text
function highlightMatch(text, query) {
  if (!query) return text;
  const regex = new RegExp(`(${escapeRegex(query)})`, 'gi');
  return text.replace(regex, '<span class="match">$1</span>');
}

function escapeRegex(string) {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Escape HTML special characters to prevent XSS in innerHTML templates
function escapeHtml(string) {
  return String(string)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Handle suggestion keyboard navigation
function handleSuggestionKeydown(e) {
  if (currentSuggestions.length === 0) return;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    selectedSuggestionIndex = Math.min(selectedSuggestionIndex + 1, currentSuggestions.length - 1);
    updateSuggestionSelection();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    selectedSuggestionIndex = Math.max(selectedSuggestionIndex - 1, -1);
    updateSuggestionSelection();
  } else if (e.key === 'Enter' && selectedSuggestionIndex >= 0) {
    e.preventDefault();
    const url = currentSuggestions[selectedSuggestionIndex].url;
    elements.urlInput.value = url;
    navigate(url);
  } else if (e.key === 'Escape') {
    hideSuggestions();
  }
}

function updateSuggestionSelection() {
  const items = elements.urlSuggestions.querySelectorAll('.url-suggestion-item');
  items.forEach((item, index) => {
    if (index === selectedSuggestionIndex) {
      item.classList.add('selected');
      elements.urlInput.value = currentSuggestions[index].url;
    } else {
      item.classList.remove('selected');
    }
  });
}

// Auto-connect with retry every 2 seconds until success or no device
async function autoConnect() {
  if (state.autoConnecting || state.connected || state.devices.length === 0 || state.manuallyDisconnected) return;
  state.autoConnecting = true;
  state.reconnectAttempt = 0;
  state.lastConnectError = '';
  setProbeState('reconnecting', 'Preparing automatic reconnect...');
  updateConnectionUI();
  updateTunnelStatusUI();
  await yieldToBrowser();

  while (state.devices.length > 0 && !state.connected) {
    state.reconnectAttempt += 1;
    try {
      setProbeState('reconnecting', `Reconnect attempt ${state.reconnectAttempt}: rebuilding the local ADB tunnel...`);
      updateConnectionUI();
      updateTunnelStatusUI();
      await yieldToBrowser();

      await window.electronAPI.connect({
        localPort: state.config.localPort,
        remotePort: state.config.remotePort,
        proxyType: state.config.proxyType,
        deviceId: state.config.deviceId || ''
      });
      state.connected = true;
      state.tunnelAlive = true;
      state.lastConnectError = '';
      // A working tunnel means an earlier "server not running / binary not found"
      // error is obsolete (adb started by hand in the meantime). adbkit-missing
      // (fatal:false) stays: clipboard sync is still off.
      if (state.adbError && state.adbError.fatal !== false) state.adbError = null;
      state.activeTunnelConfig = {
        localPort: state.config.localPort,
        remotePort: state.config.remotePort,
        socksPort: state.config.socksPort || 0,
        proxyType: state.config.proxyType,
        deviceId: state.config.deviceId || ''
      };
      setProbeState('online', 'Tunnel restored.');
    } catch (err) {
      state.lastConnectError = err.message;
      const delay = Math.min(2000 * 2 ** Math.min(state.reconnectAttempt - 1, 4), 30000);
      setProbeState('retry-wait', `Reconnect attempt ${state.reconnectAttempt} failed. Retrying in ${Math.round(delay / 1000)} seconds...`);
      updateConnectionUI();
      updateTunnelStatusUI();
      // Retry with exponential backoff (capped at 30s)
      await sleep(delay);
    }
  }

  state.autoConnecting = false;
  state.reconnectAttempt = 0;
  if (!state.connected && state.devices.length === 0) {
    setProbeState('idle', 'Reconnect stopped because no device is currently available.');
  } else if (!state.connected) {
    setProbeState('idle', '');
  }
  updateConnectionUI();
  updateTunnelStatusUI();
}

// Toggle connection (manual disconnect only — connect is automatic)
async function toggleConnection() {
  if (!state.connected) {
    // Manual connect attempt if auto-connect isn't running
    state.manuallyDisconnected = false;
    if (state.devices.length === 0) {
      // Nothing to connect to. A dropped tunnel keeps the proxy (fail closed), so
      // pressing Connect is the explicit "browse direct until a device is back".
      await window.electronAPI.disconnect();
    }
    autoConnect();
    return;
  }

  // Disconnect
  try {
    await window.electronAPI.disconnect();
    state.connected = false;
    state.tunnelAlive = false;
    state.lastConnectError = '';
    state.manuallyDisconnected = true;
  } catch (err) {
    console.error('Disconnect failed:', err);
  }
  updateConnectionUI();
  updateTunnelStatusUI();
}

// Push current ADB status to a webview showing adb-status-page.html
function pushAdbStatusToWebview(webview) {
  try {
    const data = {
      connected: state.connected,
      autoConnecting: state.autoConnecting,
      devices: state.devices,
      config: state.config,
      adbError: state.adbError,
      adbDownload: state.adbDownload,
      tunnel: buildTunnelSnapshot()
    };
    webview.executeJavaScript(`
      if (typeof window.updateStatus === 'function') {
        window.updateStatus(${JSON.stringify(data)});
      }
    `).catch(() => {});
  } catch (err) {
    console.error('[pushAdbStatus] Failed:', err.message);
  }
}

// Push ADB status to all tabs showing the ADB status page
function pushAdbStatusToAllStatusTabs() {
  tabManager.tabs.forEach((tab) => {
    try {
      const url = tab.webview.getURL();
      if (url && url.includes('adb-status-page.html')) {
        pushAdbStatusToWebview(tab.webview);
      }
    } catch (err) {
      // Webview may not be ready yet
    }
  });
}

// Toolbar status chip, derived from state alone. It used to be written by two
// functions with different vocabularies ("Offline" vs "Device found") and flipped
// between them every probe.
function updateConnectionUI() {
  const indicator = elements.connectionStatus.querySelector('.status-indicator');
  const text = elements.connectionStatus.querySelector('.status-text');
  const tunnelUp = state.connected && state.tunnelAlive;

  let tone = 'disconnected';
  let label = 'No device';
  if (tunnelUp && !state.proxyReason) {
    tone = 'connected';
    label = 'Online';
  } else if (tunnelUp) {
    tone = 'error';
    label = 'Proxy Down';
  } else if (state.autoConnecting) {
    tone = 'connecting';
    label = 'Reconnecting';
  } else if (state.connected || state.probeInFlight || state.probePhase === 'probing') {
    tone = 'connecting';
    label = 'Checking';
  } else if (state.devices.length > 0) {
    tone = 'connecting';
    label = 'Device found';
  }
  indicator.className = `status-indicator ${tone}`;
  text.textContent = label;

  // The chip's tooltip is the only device line in the toolbar now
  const device = state.devices.find(d => d.id === state.config.deviceId) || state.devices[0];
  const lines = ['Click to manage connection'];
  if (device) lines.unshift(`Device: ${device.id} (${device.type || 'usb'})`);
  if (state.adbError && state.adbError.fatal === false) lines.push(state.adbError.message);
  if (state.proxyReason) lines.push(proxyDownMessage());
  if (state.socksAlive === false) lines.push('SOCKS5 channel is down');
  elements.connectionStatus.title = lines.join('\n');

  pushAdbStatusToAllStatusTabs();
}

// Device list (or ADB state) changed: keep the picker current and let auto-connect react
function updateDeviceUI() {
  renderDeviceOptions(document.getElementById('settings-device'));

  if (state.devices.length === 0) {
    // Device unplugged: forget the connection so auto-connect fires on the next
    // plug-in; a manual disconnect does not carry over to a new device either.
    state.connected = false;
    state.manuallyDisconnected = false;
  } else if (!state.connected && !state.autoConnecting && !state.manuallyDisconnected) {
    autoConnect();
  }
  updateConnectionUI();
}

// Persist state.config (main validates and writes config.json), then reconnect if the
// live tunnel no longer matches. Shared by the Settings dialog and the status page.
async function persistConfig() {
  try {
    await window.electronAPI.setConfig(state.config);
  } catch (err) {
    console.error('Failed to save config:', err);
    alert('Failed to save settings: ' + err.message);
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
    // No explicit disconnect: that would flip the browser to direct for the ~1s the
    // forward is rebuilt. connect() in main tears the old forward down with the
    // proxy left pointing at the (now dead) old port, i.e. fail closed like a drop.
    state.connected = false;
    state.tunnelAlive = false;
    autoConnect();
  }
}

// Update settings UI
function updateSettingsUI() {
  elements.settingsProxyPort.value = state.config.localPort;
  elements.settingsRemotePort.value = state.config.remotePort;
  elements.settingsProxyType.value = state.config.proxyType;
  const socksPortInput = document.getElementById('settings-socks-port');
  if (socksPortInput) socksPortInput.value = state.config.socksPort || 0;

  // Device picker (devices come and go while the app runs)
  renderDeviceOptions(document.getElementById('settings-device'));

  // SSH settings
  const sshPort = document.getElementById('settings-ssh-port');
  const sshRemotePort = document.getElementById('settings-ssh-remote-port');
  if (sshPort) sshPort.value = state.config.sshPort || 8022;
  if (sshRemotePort) sshRemotePort.value = state.config.sshRemotePort || 8022;

  // Clipboard sync toggle
  const clipboardToggle = document.getElementById('settings-clipboard-sync');
  if (clipboardToggle) clipboardToggle.checked = !!state.config.clipboardSync;

  // MCP server
  const mcpToggle = document.getElementById('settings-mcp-enabled');
  if (mcpToggle) mcpToggle.checked = !!state.config.mcpEnabled;
  const mcpPortInput = document.getElementById('settings-mcp-port');
  if (mcpPortInput) mcpPortInput.value = state.config.mcpPort || 8787;
  renderMcpStatus();
}

// The MCP server's state, as Settings shows it (and the copy button's address)
function renderMcpStatus() {
  const urlInput = document.getElementById('settings-mcp-url');
  const statusEl = document.getElementById('settings-mcp-status');
  if (!urlInput || !statusEl) return;
  const mcp = state.mcp || {};
  urlInput.value = mcp.url || '';
  if (mcp.error) {
    statusEl.textContent = 'Could not start: ' + mcp.error;
    statusEl.classList.add('error');
  } else if (mcp.listening) {
    statusEl.textContent = 'Listening. Any MCP client on this computer can connect.';
    statusEl.classList.remove('error');
  } else if (mcp.enabled) {
    statusEl.textContent = 'Starting…';
    statusEl.classList.remove('error');
  } else {
    statusEl.textContent = 'Off.';
    statusEl.classList.remove('error');
  }
}

// Requests from the app's MCP server about the tabs (id = webContents id)
async function handleMcpTabRequest(kind, args) {
  const tabByWebContents = (id) => [...tabManager.tabs.entries()].find(([, tab]) => webContentsIdOf(tab.webview) === id) || null;
  switch (kind) {
    case 'tabs.list':
      return [...tabManager.tabs.values()].map((tab) => {
        let url = '';
        let title = '';
        try { url = tab.webview.getURL(); title = tab.webview.getTitle(); } catch (e) { /* not attached yet */ }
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

// A webview is attached a moment after it is inserted; until then it has no id
function whenAttached(webview) {
  try {
    if (webview.getWebContentsId()) return Promise.resolve();
  } catch (e) { /* not yet */ }
  return new Promise((resolve) => {
    const done = () => { webview.removeEventListener('did-attach', done); resolve(); };
    webview.addEventListener('did-attach', done);
    setTimeout(done, 5000);
  });
}

// Fill the device picker: "" = auto, plus every device ADB reports. A configured
// serial stays selectable even while detached so the user can see it is the reason
// auto-connect keeps failing.
function renderDeviceOptions(select) {
  if (!select) return;
  const current = state.config.deviceId || '';
  const html = ['<option value="">Auto (first online device)</option>'];
  for (const device of state.devices) {
    html.push(`<option value="${escapeHtml(device.id)}"${device.id === current ? ' selected' : ''}>${escapeHtml(device.id)} (${escapeHtml(device.type || 'usb')})</option>`);
  }
  if (current && !state.devices.some(d => d.id === current)) {
    html.push(`<option value="${escapeHtml(current)}" selected>${escapeHtml(current)} (not attached)</option>`);
  }
  select.innerHTML = html.join('');
}

// Open settings modal
async function openSettings() {
  updateSettingsUI();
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
    try {
      await navigator.clipboard.writeText(url);
      btn.title = 'Copied ' + url;
    } catch (err) {
      console.error('[Settings] Failed to copy:', err.message);
    }
  };
}

async function updateLogPathUI() {
  const logPathInput = document.getElementById('settings-log-path');
  if (logPathInput) {
    try {
      const logPath = await window.electronAPI.getLogPath();
      logPathInput.value = logPath;
    } catch (err) {
      logPathInput.value = 'Unable to get log path';
    }
  }
}

function setupLogButtons() {
  const btnOpenLog = document.getElementById('btn-open-log-folder');
  const btnClearLog = document.getElementById('btn-clear-logs');

  if (btnOpenLog) {
    btnOpenLog.onclick = async () => {
      try {
        await window.electronAPI.openLogFolder();
      } catch (err) {
        console.error('[Settings] Failed to open log folder:', err.message);
      }
    };
  }

  if (btnClearLog) {
    btnClearLog.onclick = async () => {
      try {
        const result = await window.electronAPI.clearLogs();
        if (result) {
          await updateLogPathUI();
        }
      } catch (err) {
        console.error('[Settings] Failed to clear logs:', err.message);
      }
    };
  }
}

// Close settings modal
function closeSettings() {
  elements.settingsModal.classList.remove('active');
}

// Save settings
async function saveSettings() {
  state.config.localPort = parseInt(elements.settingsProxyPort.value) || 7890;
  state.config.remotePort = parseInt(elements.settingsRemotePort.value) || 7890;
  state.config.proxyType = elements.settingsProxyType.value;
  const socksPortInput = document.getElementById('settings-socks-port');
  state.config.socksPort = Math.max(0, parseInt(socksPortInput && socksPortInput.value, 10) || 0);

  // Device
  const deviceSelect = document.getElementById('settings-device');
  if (deviceSelect) state.config.deviceId = deviceSelect.value;

  // SSH settings
  const sshPort = document.getElementById('settings-ssh-port');
  const sshRemotePort = document.getElementById('settings-ssh-remote-port');
  if (sshPort) state.config.sshPort = parseInt(sshPort.value) || 8022;
  if (sshRemotePort) state.config.sshRemotePort = parseInt(sshRemotePort.value) || 8022;

  // Clipboard sync (started/stopped by setConfig in the main process)
  const clipboardToggle = document.getElementById('settings-clipboard-sync');
  if (clipboardToggle) {
    state.config.clipboardSync = clipboardToggle.checked;
  }

  // MCP server (started/stopped by setConfig in the main process)
  const mcpToggle = document.getElementById('settings-mcp-enabled');
  if (mcpToggle) state.config.mcpEnabled = mcpToggle.checked;
  const mcpPortInput = document.getElementById('settings-mcp-port');
  if (mcpPortInput) state.config.mcpPort = parseInt(mcpPortInput.value, 10) || 8787;

  await persistConfig();
  closeSettings();
}

// Setup environment variable copy buttons
function setupEnvCopyButtons() {
  const port = state.config.localPort || 7890;
  const proxyType = state.config.proxyType || 'http';
  const proxyUrl = proxyType === 'socks5' ? `socks5://127.0.0.1:${port}` : `http://127.0.0.1:${port}`;

  // PowerShell commands
  const envCommands = {
    http: `$env:HTTP_PROXY = "${proxyUrl}"`,
    https: `$env:HTTPS_PROXY = "${proxyUrl}"`,
    all: `$env:ALL_PROXY = "${proxyUrl}"`,
    combined: `$env:HTTP_PROXY = "${proxyUrl}"\n$env:HTTPS_PROXY = "${proxyUrl}"\n$env:ALL_PROXY = "${proxyUrl}"`
  };

  // CMD commands (alternative)
  const cmdCommands = {
    http: `set HTTP_PROXY=${proxyUrl}`,
    https: `set HTTPS_PROXY=${proxyUrl}`,
    all: `set ALL_PROXY=${proxyUrl}`,
    combined: `set HTTP_PROXY=${proxyUrl}\nset HTTPS_PROXY=${proxyUrl}\nset ALL_PROXY=${proxyUrl}`
  };

  const previewCode = document.getElementById('env-preview-code');
  const previewContainer = document.getElementById('env-preview');

  function showPreview(text) {
    if (previewCode && previewContainer) {
      previewCode.textContent = text;
      previewContainer.classList.add('visible');
    }
  }

  function copyToClipboard(text, button) {
    navigator.clipboard.writeText(text).then(() => {
      // Visual feedback
      const originalLabel = button.querySelector('.env-label').textContent;
      button.classList.add('copied');
      button.querySelector('.env-label').textContent = 'Copied!';
      showPreview(text);

      setTimeout(() => {
        button.classList.remove('copied');
        button.querySelector('.env-label').textContent = originalLabel;
      }, 1500);
    }).catch(err => {
      console.error('Failed to copy:', err);
      alert('Failed to copy to clipboard');
    });
  }

  // HTTP_PROXY button
  const httpBtn = document.getElementById('copy-env-http');
  if (httpBtn) {
    httpBtn.onclick = () => copyToClipboard(envCommands.http, httpBtn);
  }

  // HTTPS_PROXY button
  const httpsBtn = document.getElementById('copy-env-https');
  if (httpsBtn) {
    httpsBtn.onclick = () => copyToClipboard(envCommands.https, httpsBtn);
  }

  // ALL_PROXY button
  const allBtn = document.getElementById('copy-env-all');
  if (allBtn) {
    allBtn.onclick = () => copyToClipboard(envCommands.all, allBtn);
  }

  // Copy All button
  const allCombinedBtn = document.getElementById('copy-env-all-combined');
  if (allCombinedBtn) {
    allCombinedBtn.onclick = () => copyToClipboard(envCommands.combined, allCombinedBtn);
  }
}

// Initialize on load
document.addEventListener('DOMContentLoaded', init);

// Handle window resize - update all webview sizes
window.addEventListener('resize', () => {
  const container = document.getElementById('browser-container');
  if (!container) return;
  const w = container.clientWidth;
  const h = container.clientHeight;
  if (w <= 0 || h <= 0) return;

  document.querySelectorAll('webview').forEach(webview => {
    webview.style.width = w + 'px';
    webview.style.height = h + 'px';
  });
});

// ========== DEBUG MODE ==========
// Press Ctrl+Shift+D to toggle debug visualization
// Press Ctrl+Shift+L to log layout info to console
(function initDebugMode() {
  let debugStyles = null;

  function injectDebugCSS() {
    if (debugStyles) return;
    debugStyles = document.createElement('style');
    debugStyles.id = 'debug-styles';
    debugStyles.textContent = `
      /* Debug visualization */
      .main-content { border: 3px solid orange !important; background: rgba(255,165,0,0.1) !important; }
      .browser-wrapper { border: 3px solid red !important; background: rgba(255,0,0,0.1) !important; }
      .browser-container { border: 3px solid blue !important; background: rgba(0,0,255,0.1) !important; }
      webview, .browser-view { border: 3px solid green !important; background: rgba(0,255,0,0.2) !important; min-height: 100px !important; }
      .toolbar { border: 2px solid cyan !important; }
      .tab-bar { border: 2px solid magenta !important; }
    `;
    document.head.appendChild(debugStyles);
    console.log('[Debug] CSS injected - borders: toolbar(cyan), main-content(orange), wrapper(red), container(blue), webview(green)');
  }

  function removeDebugCSS() {
    if (debugStyles) {
      debugStyles.remove();
      debugStyles = null;
      console.log('[Debug] CSS removed');
    }
  }

  function logLayoutInfo() {
    const info = {
      window: { width: window.innerWidth, height: window.innerHeight },
      toolbar: document.querySelector('.toolbar')?.offsetHeight,
      tabBar: document.getElementById('tab-bar')?.offsetHeight,
      tabBarDisplay: getComputedStyle(document.getElementById('tab-bar')).display,
      mainContent: document.querySelector('.main-content')?.offsetHeight,
      wrapper: {
        display: getComputedStyle(document.getElementById('browser-wrapper')).display,
        height: document.getElementById('browser-wrapper')?.offsetHeight
      },
      container: {
        position: getComputedStyle(document.getElementById('browser-container')).position,
        height: document.getElementById('browser-container')?.offsetHeight
      },
      webview: (() => {
        const wv = document.querySelector('webview');
        return wv ? {
          display: getComputedStyle(wv).display,
          height: wv.offsetHeight,
          src: wv.src?.substring(0, 50)
        } : null;
      })()
    };
    console.log('\n========== LAYOUT DEBUG ==========');
    console.table({
      'Window': `${info.window.width} x ${info.window.height}`,
      'Toolbar': info.toolbar + 'px',
      'TabBar': `${info.tabBar}px (${info.tabBarDisplay})`,
      'MainContent': info.mainContent + 'px',
      'Wrapper': `${info.wrapper.height}px (${info.wrapper.display})`,
      'Container': `${info.container.height}px (${info.container.position})`,
      'Webview': info.webview ? `${info.webview.height}px` : 'N/A'
    });
    console.log('Full info:', info);

    // Check for issues
    if (info.webview && info.webview.height < 300) {
      console.warn('[Debug] ISSUE: Webview height is only ' + info.webview.height + 'px (should be > 300)');
    }
    if (info.wrapper && info.wrapper.height < 400 && info.wrapper.display !== 'none') {
      console.warn('[Debug] ISSUE: Wrapper height is only ' + info.wrapper.height + 'px (should be > 400)');
    }

    console.log('==================================\n');
    return info;
  }

  document.addEventListener('keydown', (e) => {
    // Ctrl+Shift+D: Toggle debug CSS
    if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.code === 'KeyD')) {
      e.preventDefault();
      if (debugStyles) {
        removeDebugCSS();
      } else {
        injectDebugCSS();
      }
    }
    // Ctrl+Shift+L: Log layout info
    if (e.ctrlKey && e.shiftKey && (e.key === 'L' || e.code === 'KeyL')) {
      e.preventDefault();
      logLayoutInfo();
    }
  });

  // Expose to window
  window.debugLayout = {
    injectCSS: injectDebugCSS,
    removeCSS: removeDebugCSS,
    log: logLayoutInfo
  };

  console.log('[Debug] Press Ctrl+Shift+D to toggle debug borders, Ctrl+Shift+L to log layout info');
})();

// "Auto Download" (ADB status page). Progress and outcome are rendered there from
// state.adbDownload / state.adbError; nothing of this lives in the toolbar document.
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
      // Re-initialize with the freshly installed binary. A failure arrives through the
      // adb:error event; the generic text is only a fallback if it does not.
      const retryResult = await window.electronAPI.retryAdb();
      if (!retryResult.success && !state.adbError) {
        state.adbError = { message: 'ADB server did not start after installation' };
      }
    }
  } catch (err) {
    state.adbDownload = null;
    state.adbError = { message: err.message };
  }
  updateDeviceUI();
  updateTunnelStatusUI();
}

// "Manual": installation help, opened in the host window over the status page.
function showAdbHelp() {
  const modal = document.createElement('div');
  modal.className = 'modal active';
  modal.innerHTML = `
    <div class="modal-content adb-help-modal">
      <h3>Install ADB (Android Debug Bridge)</h3>
      <div class="help-section">
        <h4>Option 1: Auto Download (Recommended)</h4>
        <p>Click the "Auto Download" button to automatically download and install ADB.</p>
      </div>
      <div class="help-section">
        <h4>Option 2: Download Platform Tools</h4>
        <ol>
          <li>Download from <a href="https://developer.android.com/studio/releases/platform-tools" target="_blank">Android Developer</a></li>
          <li>Extract to a folder (e.g., C:\\platform-tools)</li>
          <li>Add the folder to your PATH environment variable</li>
          <li>Restart ADB Proxy Browser</li>
        </ol>
      </div>
      <div class="help-section">
        <h4>Option 3: Install via Package Manager</h4>
        <pre>choco install adb</pre>
        <p>or</p>
        <pre>scoop install adb</pre>
      </div>
      <button class="btn btn-primary" type="button">Close</button>
    </div>
  `;
  modal.querySelector('.btn-primary').addEventListener('click', () => modal.remove());
  document.body.appendChild(modal);
}
