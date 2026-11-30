// DOM Elements
const elements = {
  // Navigation
  btnBack: document.getElementById('btn-back'),
  btnForward: document.getElementById('btn-forward'),
  btnRefresh: document.getElementById('btn-refresh'),
  btnHome: document.getElementById('btn-home'),
  urlInput: document.getElementById('url-input'),
  urlSuggestions: document.getElementById('url-suggestions'),

  // Connection
  connectionStatus: document.getElementById('connection-status'),
  deviceInfo: document.getElementById('device-info'),
  btnConnect: document.getElementById('btn-connect'),

  // Settings
  proxyPort: document.getElementById('proxy-port'),
  remotePort: document.getElementById('remote-port'),
  proxyType: document.getElementById('proxy-type'),
  btnSettings: document.getElementById('btn-settings'),
  appVersionChip: document.getElementById('app-version-chip'),
  appVersionText: document.getElementById('app-version-text'),
  tunnelProxyStatus: document.getElementById('tunnel-proxy-status'),
  tunnelProxyRoute: document.getElementById('tunnel-proxy-route'),
  tunnelProbeStatus: document.getElementById('tunnel-probe-status'),
  tunnelSshStatus: document.getElementById('tunnel-ssh-status'),
  tunnelSshRoute: document.getElementById('tunnel-ssh-route'),
  tunnelNote: document.getElementById('tunnel-note'),

  // Modal
  settingsModal: document.getElementById('settings-modal'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  btnSaveSettings: document.getElementById('btn-save-settings'),
  settingsProxyPort: document.getElementById('settings-proxy-port'),
  settingsRemotePort: document.getElementById('settings-remote-port'),
  settingsProxyType: document.getElementById('settings-proxy-type'),
  settingsSshPort: document.getElementById('settings-ssh-port'),
  settingsSshRemotePort: document.getElementById('settings-ssh-remote-port'),

  // Views
  welcomeScreen: document.getElementById('welcome-screen'),
  browserContainer: document.getElementById('browser-container'),
  browserWrapper: document.getElementById('browser-wrapper'),

  // Tabs
  tabBar: document.getElementById('tab-bar'),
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
  terminalStatus: document.getElementById('terminal-status'),
  terminalPresence: document.getElementById('terminal-presence'),
  terminalPresenceLabel: document.getElementById('terminal-presence-label'),
  terminalPresenceHint: document.getElementById('terminal-presence-hint'),
  btnTerminalModeAdb: document.getElementById('btn-terminal-mode-adb'),
  btnTerminalModeSsh: document.getElementById('btn-terminal-mode-ssh'),
  btnCloseTerminal: document.getElementById('btn-close-terminal'),
  terminalResizeHandle: document.getElementById('terminal-resize-handle')
};

// URL History Manager (uses main process for persistence)
class URLHistory {
  async add(url, title = '') {
    if (!url || url === 'about:blank') return;

    try {
      return await window.electronAPI.addHistory(url, title);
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

// Terminal Manager - xterm.js terminal with ADB shell and SSH switching
class TerminalManager {
  constructor() {
    this.terminal = null;
    this.fitAddon = null;
    this.connected = false;
    this.connecting = false;
    this.connectedMode = null;
    this.mode = this.loadMode();
    this.credentials = null;
    this.rememberCredentials = false;
    this.localAdbInput = '';
    this.adbPromptVisible = false;
    this.adbPromptTimer = null;
  }

  normalizeMode(mode) {
    return mode === 'ssh' ? 'ssh' : 'adb';
  }

  loadMode() {
    try {
      return this.normalizeMode(localStorage.getItem('terminal_mode'));
    } catch (e) {
      console.warn('[Terminal] Failed to load saved mode:', e);
      return 'adb';
    }
  }

  saveMode(mode) {
    try {
      localStorage.setItem('terminal_mode', this.normalizeMode(mode));
    } catch (e) {
      console.warn('[Terminal] Failed to save terminal mode:', e);
    }
  }

  getModeLabel(mode = this.mode) {
    return this.normalizeMode(mode) === 'ssh' ? 'SSH' : 'ADB';
  }

  getModeTitle(mode = this.mode) {
    return this.normalizeMode(mode) === 'ssh' ? 'SSH Terminal' : 'ADB Terminal';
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

  updateInteractionState(stage, hint = '') {
    const presenceEl = elements.terminalPresence;
    const labelEl = elements.terminalPresenceLabel;
    const hintEl = elements.terminalPresenceHint;
    if (!presenceEl || !labelEl || !hintEl) return;

    const defaults = {
      disconnected: {
        label: 'Disconnected',
        hint: 'Open the terminal to start a shell session.'
      },
      connecting: {
        label: `Opening ${this.getModeLabel()}`,
        hint: `Preparing the ${this.getModeLabel().toLowerCase()} session...`
      },
      credentials: {
        label: 'Waiting For Credentials',
        hint: 'Enter your SSH username and password to continue.'
      },
      ready: {
        label: `${this.getModeLabel(this.connectedMode || this.mode)} Ready`,
        hint: this.normalizeMode(this.connectedMode || this.mode) === 'adb'
          ? 'Blue ">" means you can type. Press Enter to run the command.'
          : 'Use the remote shell prompt in the terminal to keep typing.'
      },
      typing: {
        label: 'Typing',
        hint: 'Your command is still being edited. Press Enter to run it.'
      },
      running: {
        label: 'Running',
        hint: 'The command was sent to the device. Waiting for response...'
      },
      output: {
        label: 'Streaming Output',
        hint: 'Device output is still arriving. A new prompt appears when it settles.'
      },
      error: {
        label: 'Needs Attention',
        hint: 'Check the latest terminal message for details.'
      }
    };

    const next = defaults[stage] || defaults.disconnected;
    presenceEl.className = `terminal-presence is-${stage}`;
    labelEl.textContent = next.label;
    hintEl.textContent = hint || next.hint;
  }

  renderAdbPrompt() {
    if (!this.terminal || this.connectedMode !== 'adb' || this.adbPromptVisible) {
      return;
    }

    this.terminal.write('\x1b[38;2;96;165;250m>\x1b[0m ');
    this.adbPromptVisible = true;
    this.updateInteractionState('ready');
  }

  scheduleAdbPrompt(delay = 220) {
    if (this.connectedMode !== 'adb') return;

    this.clearAdbPromptTimer();
    this.adbPromptTimer = setTimeout(() => {
      if (!this.connected || this.connectedMode !== 'adb' || this.localAdbInput) {
        return;
      }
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
        this.updateInteractionState(hadCommand ? 'running' : 'ready');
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
        this.updateInteractionState(this.localAdbInput ? 'typing' : 'ready');
        continue;
      }

      if (char === '\t') {
        if (!this.adbPromptVisible) {
          this.renderAdbPrompt();
        }
        this.localAdbInput += '  ';
        this.terminal.write('  ');
        this.updateInteractionState('typing');
        continue;
      }

      if (char === '\u0003') {
        this.localAdbInput = '';
        this.adbPromptVisible = false;
        this.terminal.write('^C\r\n');
        this.updateInteractionState('ready', 'Command interrupted. You can type the next one.');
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
      this.updateInteractionState('typing');
    }
  }

  handleTerminalData(data) {
    if (!this.terminal) return;

    if (this.connectedMode === 'adb') {
      this.clearAdbPromptTimer();
      this.adbPromptVisible = false;
      if (data && data.trim()) {
        this.updateInteractionState('output');
      }
      this.terminal.write(data);
      this.scheduleAdbPrompt();
      return;
    }

    this.terminal.write(data);
  }

  updateModeUI() {
    const isAdb = this.mode === 'adb';

    if (elements.terminalTitleText) {
      elements.terminalTitleText.textContent = this.getModeTitle();
    }

    if (elements.btnTerminalModeAdb) {
      elements.btnTerminalModeAdb.classList.toggle('active', isAdb);
      elements.btnTerminalModeAdb.setAttribute('aria-selected', String(isAdb));
    }

    if (elements.btnTerminalModeSsh) {
      elements.btnTerminalModeSsh.classList.toggle('active', !isAdb);
      elements.btnTerminalModeSsh.setAttribute('aria-selected', String(!isAdb));
    }
  }

  /**
   * Load saved credentials via main process (safeStorage-encrypted)
   */
  async loadCredentials() {
    try {
      const data = await window.electronAPI.loadCredentials();
      if (data && (data.username || data.password)) {
        this.rememberCredentials = true;
        return data;
      }
    } catch (e) {
      console.warn('[Terminal] Failed to load saved credentials:', e);
    }
    return null;
  }

  /**
   * Save credentials via main process (safeStorage-encrypted)
   */
  async saveCredentials(username, password) {
    try {
      await window.electronAPI.saveCredentials({ username, password });
      console.log('[Terminal] Credentials saved');
    } catch (e) {
      console.warn('[Terminal] Failed to save credentials:', e);
    }
  }

  /**
   * Clear saved credentials via main process
   */
  async clearCredentials() {
    try {
      await window.electronAPI.clearCredentials();
      this.rememberCredentials = false;
      console.log('[Terminal] Credentials cleared');
    } catch (e) {
      console.warn('[Terminal] Failed to clear credentials:', e);
    }
  }

  /**
   * Initialize xterm.js terminal (lazy load on first use)
   */
  async init() {
    if (this.terminal) {
      this.updateModeUI();
      return;
    }

    // Lazy load xterm.js if not already loaded
    if (typeof window.loadXterm === 'function') {
      await window.loadXterm();
    }

    // Use global xterm from script tags
    // Terminal might be at window.Terminal or window.Terminal.Terminal
    let Terminal = window.Terminal;
    let FitAddon = window.FitAddon;

    // Handle UMD module exports
    if (Terminal && Terminal.Terminal) {
      Terminal = Terminal.Terminal;
    }
    if (FitAddon && FitAddon.FitAddon) {
      FitAddon = FitAddon.FitAddon;
    }

    if (!Terminal || !FitAddon) {
      console.error('xterm.js not loaded', { Terminal, FitAddon });
      return;
    }

    // Create terminal instance
    this.terminal = new Terminal({
      theme: {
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
      },
      fontFamily: 'Consolas, "Courier New", monospace',
      fontSize: 14,
      lineHeight: 1.2,
      cursorBlink: true,
      cursorStyle: 'block',
      allowProposedApi: true
    });

    // Create fit addon
    this.fitAddon = new FitAddon();
    this.terminal.loadAddon(this.fitAddon);

    // Open terminal in container
    this.terminal.open(elements.terminalContainer);

    // Fit to container
    setTimeout(() => {
      this.fit();
      this.focusTerminal();
    }, 100);

    elements.terminalContainer.addEventListener('click', () => {
      this.focusTerminal();
    });

    // Handle input
    this.terminal.onData((data) => {
      if (this.connected) {
        if (this.connectedMode === 'adb') {
          this.handleAdbLocalInput(data);
        }
        window.electronAPI.terminalWrite(data);
      }
    });

    // Handle resize
    this.terminal.onResize(({ cols, rows }) => {
      if (this.connected) {
        window.electronAPI.terminalResize(cols, rows);
      }
    });

    // Listen for data from main process
    window.electronAPI.onTerminalData((data) => {
      this.handleTerminalData(data);
    });

    // Listen for close event
    window.electronAPI.onTerminalClose((data) => {
      const closedMode = this.normalizeMode(data && data.mode ? data.mode : this.connectedMode);
      this.resetAdbFlowState();
      this.connected = false;
      this.connecting = false;
      this.connectedMode = null;
      this.updateStatus('disconnected');
      this.updateInteractionState('disconnected', `${this.getModeTitle(closedMode)} closed${data && data.reason ? `: ${data.reason}` : '.'}`);
      this.updateModeUI();
      this.terminal.write(`\r\n\x1b[33m[${this.getModeTitle(closedMode)} closed${data && data.reason ? `: ${data.reason}` : ''}]\x1b[0m\r\n`);
    });

    // Handle window resize
    window.addEventListener('resize', () => {
      this.fit();
    });

    this.updateModeUI();
    this.updateInteractionState('disconnected');
  }

  /**
   * Fit terminal to container
   */
  fit() {
    if (this.terminal && this.fitAddon) {
      try {
        this.fitAddon.fit();
      } catch (e) {
        console.warn('Failed to fit terminal:', e);
      }
    }
  }

  focusTerminal() {
    if (!this.terminal) return;

    try {
      this.terminal.focus();
    } catch (e) {
      console.warn('Failed to focus terminal:', e);
    }
  }

  /**
   * Update status indicator
   */
  updateStatus(status, message = '') {
    const statusEl = elements.terminalStatus;
    statusEl.className = 'terminal-status';

    state.terminalStatus = status;
    state.terminalMessage = message || '';
    if (status !== 'error') {
      state.terminalLastError = '';
    }

    switch (status) {
      case 'connecting':
        statusEl.classList.add('connecting');
        statusEl.textContent = `Connecting ${this.getModeLabel()}...`;
        this.updateInteractionState('connecting');
        break;
      case 'connected':
        statusEl.classList.add('connected');
        statusEl.textContent = `${this.getModeLabel(this.connectedMode)} connected`;
        break;
      case 'error':
        statusEl.classList.add('error');
        statusEl.textContent = message || 'Error';
        this.updateInteractionState('error', message || '');
        break;
      default:
        statusEl.textContent = '';
    }

    updateTunnelStatusUI();
  }

  /**
   * Prompt for credentials using a simple dialog
   */
  async promptCredentials() {
    // Check for saved credentials first
    const saved = await this.loadCredentials();

    return new Promise((resolve) => {
      // Create a simple credential dialog
      const dialog = document.createElement('div');
      dialog.className = 'terminal-credential-dialog';
      dialog.innerHTML = `
        <div class="terminal-credential-content">
          <h3>SSH Credentials</h3>
          <p>Enter your Termux SSH credentials</p>
          <div class="credential-field">
            <label>Username:</label>
            <input type="text" id="ssh-username" value="${saved?.username || ''}" placeholder="Enter username">
          </div>
          <div class="credential-field">
            <label>Password:</label>
            <input type="password" id="ssh-password" value="${saved?.password || ''}" placeholder="Enter password">
          </div>
          <div class="credential-checkbox">
            <label>
              <input type="checkbox" id="ssh-remember" ${saved ? 'checked' : ''}>
              Remember credentials
            </label>
          </div>
          <div class="credential-buttons">
            <button id="ssh-cancel" class="btn-cancel">Cancel</button>
            <button id="ssh-connect" class="btn-connect">Connect</button>
          </div>
          <p class="credential-hint">Make sure sshd is running on your phone (run "sshd" in Termux)</p>
        </div>
      `;

      // Add styles
      const style = document.createElement('style');
      style.textContent = `
        .terminal-credential-dialog {
          position: fixed;
          top: 0;
          left: 0;
          right: 0;
          bottom: 0;
          background: rgba(0,0,0,0.5);
          display: flex;
          align-items: center;
          justify-content: center;
          z-index: 3000;
        }
        .terminal-credential-content {
          background: #fff;
          padding: 24px;
          border-radius: 8px;
          min-width: 320px;
          box-shadow: 0 4px 16px rgba(0,0,0,0.2);
        }
        .terminal-credential-content h3 {
          margin: 0 0 8px;
          font-size: 16px;
        }
        .terminal-credential-content p {
          margin: 0 0 16px;
          color: #666;
          font-size: 13px;
        }
        .credential-field {
          margin-bottom: 12px;
        }
        .credential-field label {
          display: block;
          font-size: 12px;
          color: #666;
          margin-bottom: 4px;
        }
        .credential-field input {
          width: 100%;
          padding: 8px 12px;
          border: 1px solid #ddd;
          border-radius: 4px;
          font-size: 14px;
        }
        .credential-field input:focus {
          outline: none;
          border-color: #1a73e8;
        }
        .credential-buttons {
          display: flex;
          justify-content: flex-end;
          gap: 8px;
          margin-top: 16px;
        }
        .credential-buttons button {
          padding: 8px 16px;
          border-radius: 4px;
          font-size: 14px;
          cursor: pointer;
        }
        .btn-cancel {
          background: #fff;
          border: 1px solid #ddd;
          color: #666;
        }
        .btn-cancel:hover {
          background: #f5f5f5;
        }
        .btn-connect {
          background: #1a73e8;
          border: none;
          color: #fff;
        }
        .btn-connect:hover {
          background: #1557b0;
        }
        .credential-hint {
          margin-top: 12px;
          font-size: 11px;
          color: #888;
        }
        .credential-checkbox {
          margin-bottom: 12px;
        }
        .credential-checkbox label {
          display: flex;
          align-items: center;
          gap: 6px;
          font-size: 13px;
          color: #666;
          cursor: pointer;
        }
        .credential-checkbox input[type="checkbox"] {
          width: 16px;
          height: 16px;
          cursor: pointer;
        }
      `;
      document.head.appendChild(style);
      document.body.appendChild(dialog);

      const usernameInput = document.getElementById('ssh-username');
      const passwordInput = document.getElementById('ssh-password');
      const rememberCheckbox = document.getElementById('ssh-remember');
      const cancelBtn = document.getElementById('ssh-cancel');
      const connectBtn = document.getElementById('ssh-connect');

      const cleanup = () => {
        document.body.removeChild(dialog);
        document.head.removeChild(style);
      };

      cancelBtn.onclick = () => {
        cleanup();
        resolve(null);
      };

      connectBtn.onclick = async () => {
        const username = usernameInput.value.trim();
        const password = passwordInput.value;
        const remember = rememberCheckbox.checked;

        // Save or clear credentials based on checkbox
        if (remember) {
          await this.saveCredentials(username, password);
        } else {
          await this.clearCredentials();
        }

        cleanup();
        resolve({ username, password, remember });
      };

      // Handle Enter key
      passwordInput.onkeypress = (e) => {
        if (e.key === 'Enter') {
          connectBtn.click();
        }
      };

      // Focus username input
      usernameInput.focus();
    });
  }

  async setMode(mode) {
    const nextMode = this.normalizeMode(mode);
    if (this.mode === nextMode && (!this.connected || this.connectedMode === nextMode)) {
      this.updateModeUI();
      return;
    }

    this.mode = nextMode;
    this.saveMode(nextMode);
    this.updateModeUI();

    if (!elements.terminalPanel.classList.contains('hidden')) {
      await this.connect(nextMode);
    }
  }

  writeBanner(mode) {
    const title = this.getModeTitle(mode);
    this.resetAdbFlowState();
    this.terminal.clear();
    this.terminal.write(`\x1b[36m=== ${title} ===\x1b[0m\r\n`);
    if (mode === 'adb') {
      this.terminal.write('\x1b[90mDirect interactive shell over adb.\x1b[0m\r\n');
      this.terminal.write('\x1b[90mBlue ">" means ready for input. Status strip shows typing, running and output.\x1b[0m\r\n\r\n');
    } else {
      this.terminal.write('\x1b[90mTermux SSH session over the adb tunnel.\x1b[0m\r\n');
      this.terminal.write('\x1b[90mFollow the remote shell prompt shown by the device once connected.\x1b[0m\r\n\r\n');
    }
  }

  /**
   * Connect to the selected terminal mode
   */
  async connect(mode = this.mode) {
    await this.init();
    this.mode = this.normalizeMode(mode);
    this.saveMode(this.mode);
    this.updateModeUI();

    if (this.connected && this.connectedMode === this.mode) {
      this.updateStatus('connected');
      this.fit();
      this.focusTerminal();
      return true;
    }

    if (this.connected) {
      await this.disconnect({ silent: true });
    }

    this.connecting = true;
    this.connected = false;
    this.connectedMode = null;
    this.writeBanner(this.mode);
    this.updateStatus('connecting');
    state.terminalLastError = '';

    if (this.mode === 'adb') {
      return this.connectAdb();
    }

    return this.connectSshMode();
  }

  /**
   * Connect to SSH using the selected tunnel settings
   */
  async connectSshMode() {
    console.log('[Terminal] Starting SSH connection process');
    this.updateInteractionState('credentials');
    this.terminal.write('\x1b[90mStep 1/3: Waiting for SSH credentials...\x1b[0m\r\n');
    const credentials = await this.promptCredentials();

    if (!credentials || !credentials.username || !credentials.password) {
      this.connecting = false;
      this.terminal.write('\r\n\x1b[33mConnection cancelled by user.\x1b[0m\r\n');
      this.updateStatus('error', 'Cancelled');
      return false;
    }

    this.credentials = credentials;
    state.terminalLastError = '';

    try {
      const sshLocalPort = parseInt(elements.settingsSshPort?.value || '8022', 10);
      const sshRemotePort = parseInt(elements.settingsSshRemotePort?.value || '8022', 10);

      this.terminal.write('\x1b[90mStep 2/3: Forwarding the SSH port through adb...\x1b[0m\r\n');
      this.terminal.write(`\x1b[90mStep 3/3: Connecting to sshd on ${sshLocalPort} -> ${sshRemotePort}...\x1b[0m\r\n`);

      const startTime = Date.now();
      await window.electronAPI.terminalConnect({
        mode: 'ssh',
        username: credentials.username,
        password: credentials.password,
        localPort: sshLocalPort,
        remotePort: sshRemotePort
      });

      const elapsed = Date.now() - startTime;
      this.connected = true;
      this.connecting = false;
      this.connectedMode = 'ssh';
      this.updateModeUI();
      this.updateStatus('connected');
      this.updateInteractionState('ready');
      this.terminal.write(`\r\n\x1b[32mSSH connected in ${elapsed}ms.\x1b[0m\r\n\r\n`);
      this.fit();
      this.focusTerminal();
      return true;
    } catch (err) {
      this.connecting = false;
      state.terminalLastError = err.message;
      console.error('[Terminal] SSH connection failed:', err);
      this.terminal.write('\r\n\x1b[31mSSH connection failed.\x1b[0m\r\n');
      this.terminal.write(`\x1b[31mError: ${err.message}\x1b[0m\r\n`);
      this.terminal.write('\r\n\x1b[33mTroubleshooting tips:\x1b[0m\r\n');
      this.terminal.write('\x1b[33m1. Make sure sshd is running in Termux (run: sshd)\x1b[0m\r\n');
      this.terminal.write('\x1b[33m2. Check username with: whoami\x1b[0m\r\n');
      this.terminal.write('\x1b[33m3. Reset password with: passwd\x1b[0m\r\n');
      this.terminal.write('\x1b[33m4. Verify the phone is still connected over adb\x1b[0m\r\n');
      this.updateStatus('error', 'Failed');
      return false;
    }
  }

  /**
   * Connect to adb shell
   */
  async connectAdb() {
    console.log('[Terminal] Starting adb shell connection process');
    this.terminal.write('\x1b[90mStep 1/1: Opening interactive adb shell...\x1b[0m\r\n');

    try {
      const startTime = Date.now();
      await window.electronAPI.terminalConnect({ mode: 'adb' });
      const elapsed = Date.now() - startTime;

      this.connected = true;
      this.connecting = false;
      this.connectedMode = 'adb';
      this.updateModeUI();
      this.updateStatus('connected');
      this.terminal.write(`\r\n\x1b[32mADB shell connected in ${elapsed}ms.\x1b[0m\r\n\r\n`);
      this.renderAdbPrompt();
      this.fit();
      this.focusTerminal();
      return true;
    } catch (err) {
      this.connecting = false;
      state.terminalLastError = err.message;
      console.error('[Terminal] ADB shell failed:', err);
      this.terminal.write('\r\n\x1b[31mADB shell failed to start.\x1b[0m\r\n');
      this.terminal.write(`\x1b[31mError: ${err.message}\x1b[0m\r\n`);
      this.terminal.write('\r\n\x1b[33mTroubleshooting tips:\x1b[0m\r\n');
      this.terminal.write('\x1b[33m1. Confirm the phone is visible to adb\x1b[0m\r\n');
      this.terminal.write('\x1b[33m2. Reconnect USB if the shell exits immediately\x1b[0m\r\n');
      this.terminal.write('\x1b[33m3. Retry after the adb connection becomes stable\x1b[0m\r\n');
      this.updateStatus('error', 'Failed');
      return false;
    }
  }

  /**
   * Disconnect from the current terminal backend
   */
  async disconnect(options = {}) {
    const { silent = false } = options;
    if (!this.connected && !this.connecting) return;

    try {
      await window.electronAPI.terminalDisconnect();
    } catch (err) {
      console.warn('Disconnect error:', err);
    }

    this.connected = false;
    this.connecting = false;
    this.connectedMode = null;
    this.resetAdbFlowState();
    state.terminalLastError = '';
    this.updateStatus('disconnected');
    this.updateInteractionState('disconnected');
    if (this.terminal && !silent) {
      this.terminal.write('\r\n\x1b[33mDisconnected.\x1b[0m\r\n');
    }
  }

  /**
   * Show terminal panel
   */
  async show() {
    elements.terminalPanel.classList.remove('hidden');
    elements.terminalResizeHandle.classList.remove('hidden');
    elements.btnTerminal.classList.add('active');
    // Add class to main-content for Chrome DevTools-like split view
    document.querySelector('.main-content').classList.add('terminal-open');

    // Fit terminal after showing
    setTimeout(() => {
      this.fit();
      this.focusTerminal();
    }, 100);

    // Resize webviews to fit the split layout
    setTimeout(() => resizeWebviewsToContainer(), 50);

    // Auto-connect if not connected
    if (!this.connected || this.connectedMode !== this.mode) {
      await this.connect(this.mode);
    }
  }

  /**
   * Hide terminal panel
   */
  hide() {
    elements.terminalPanel.classList.add('hidden');
    elements.terminalResizeHandle.classList.add('hidden');
    elements.btnTerminal.classList.remove('active');
    // Remove class from main-content
    document.querySelector('.main-content').classList.remove('terminal-open');

    // Resize webviews to expand back to fullscreen
    setTimeout(() => resizeWebviewsToContainer(), 50);
  }

  /**
   * Toggle terminal panel
   */
  async toggle() {
    if (elements.terminalPanel.classList.contains('hidden')) {
      await this.show();
    } else {
      this.hide();
    }
  }
}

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

    // Trigger terminal fit
    if (terminalManager.terminal) {
      terminalManager.fit();
    }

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

// New Tab Page builder
// bookmarks: array of {title, url} injected at generation time (persisted in main process)
// history: array of {title, url} injected at generation time
// Navigation and saves are communicated back via console.log messages intercepted by the webview handler
function buildNewTabPage(bookmarks, history) {
  bookmarks = bookmarks || [];
  history = (history || []).slice(0, 8);

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>New Tab</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    background: #f8f9fa;
    color: #202124;
    height: 100vh;
    overflow: auto;
  }
  .page { max-width: 800px; margin: 0 auto; padding: 48px 24px 32px; }
  h2 { font-size: 13px; font-weight: 500; color: #5f6368; text-transform: uppercase; letter-spacing: 0.5px; margin-bottom: 14px; display: flex; align-items: center; justify-content: space-between; }
  .btn-edit { font-size: 12px; color: #1a73e8; background: none; border: none; cursor: pointer; padding: 2px 6px; border-radius: 4px; text-transform: none; letter-spacing: 0; font-weight: 400; }
  .btn-edit:hover { background: #e8f0fe; }
  .bookmarks { display: grid; grid-template-columns: repeat(auto-fill, minmax(96px, 1fr)); gap: 8px; margin-bottom: 40px; }
  .bookmark {
    display: flex; flex-direction: column; align-items: center; gap: 6px;
    padding: 14px 8px; background: #fff; border-radius: 10px; text-decoration: none;
    color: #202124; font-size: 12px; text-align: center; cursor: pointer;
    border: 1px solid #e8eaed; transition: box-shadow 0.15s, background 0.15s; position: relative;
  }
  .bookmark:hover { box-shadow: 0 2px 8px rgba(0,0,0,0.12); background: #fff; }
  .bookmark img { width: 28px; height: 28px; border-radius: 6px; object-fit: contain; }
  .bookmark .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; width: 100%; }
  .bookmark .del {
    display: none; position: absolute; top: 4px; right: 4px;
    background: #ea4335; color: #fff; border: none; border-radius: 50%;
    width: 18px; height: 18px; font-size: 12px; line-height: 18px; text-align: center;
    cursor: pointer;
  }
  .edit-mode .bookmark .del { display: block; }
  .edit-mode .bookmark { border-style: dashed; }
  .bookmark-add {
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
    padding: 14px 8px; background: transparent; border-radius: 10px;
    border: 2px dashed #dadce0; color: #5f6368; font-size: 12px; cursor: pointer; transition: all 0.15s;
  }
  .bookmark-add:hover { border-color: #1a73e8; color: #1a73e8; background: #e8f0fe; }
  .bookmark-add .plus { font-size: 24px; line-height: 28px; }
  .history-section h2 { margin-bottom: 12px; }
  .history-list { display: flex; flex-direction: column; gap: 2px; }
  .history-item {
    display: flex; align-items: center; gap: 10px; padding: 8px 12px;
    border-radius: 8px; cursor: pointer; text-decoration: none; color: #202124;
  }
  .history-item:hover { background: #f1f3f4; }
  .history-item img { width: 16px; height: 16px; border-radius: 3px; flex-shrink: 0; }
  .history-item .h-title { font-size: 13px; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .history-item .h-url { font-size: 11px; color: #5f6368; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 300px; }
  .modal-overlay {
    display: none; position: fixed; inset: 0; background: rgba(0,0,0,0.4);
    align-items: center; justify-content: center; z-index: 100;
  }
  .modal-overlay.active { display: flex; }
  .modal { background: #fff; border-radius: 12px; padding: 24px; width: 320px; box-shadow: 0 8px 32px rgba(0,0,0,0.2); }
  .modal h3 { font-size: 16px; font-weight: 500; margin-bottom: 16px; }
  .modal input {
    width: 100%; padding: 8px 12px; border: 1px solid #dadce0; border-radius: 6px;
    font-size: 14px; margin-bottom: 10px; outline: none;
  }
  .modal input:focus { border-color: #1a73e8; }
  .modal-btns { display: flex; gap: 8px; justify-content: flex-end; margin-top: 4px; }
  .btn-cancel { padding: 8px 16px; border: none; background: none; color: #5f6368; border-radius: 6px; cursor: pointer; font-size: 14px; }
  .btn-cancel:hover { background: #f1f3f4; }
  .btn-save { padding: 8px 16px; border: none; background: #1a73e8; color: #fff; border-radius: 6px; cursor: pointer; font-size: 14px; }
  .btn-save:hover { background: #1557b0; }
  .favicon-err { background: #e8eaed; border-radius: 6px; width: 28px; height: 28px; display: flex; align-items: center; justify-content: center; font-size: 14px; color: #5f6368; }
</style>
</head>
<body>
<div class="page">
  <section>
    <h2>
      <span>Bookmarks</span>
      <button class="btn-edit" id="btn-edit-mode">Edit</button>
    </h2>
    <div class="bookmarks" id="bookmark-grid"></div>
  </section>
  <section class="history-section">
    <h2><span>Recent</span></h2>
    <div class="history-list" id="history-list"></div>
  </section>
</div>

<!-- Add Bookmark Modal -->
<div class="modal-overlay" id="add-modal">
  <div class="modal">
    <h3>Add Bookmark</h3>
    <input type="text" id="bm-title" placeholder="Title">
    <input type="url" id="bm-url" placeholder="https://...">
    <div class="modal-btns">
      <button class="btn-cancel" id="bm-cancel">Cancel</button>
      <button class="btn-save" id="bm-save">Add</button>
    </div>
  </div>
</div>

<script>
  // Bookmarks injected at page-generation time — no localStorage needed
  let bookmarks = ${JSON.stringify(bookmarks)};
  let editMode = false;

  // Persist bookmarks: send to host app via console.log protocol
  function persistBookmarks() {
    console.log('__SAVE_BOOKMARKS__:' + JSON.stringify(bookmarks));
  }

  // Navigate: send URL to host app via console.log protocol
  function navigate(url) {
    console.log('__NAVIGATE__:' + url);
  }

  function iconEl(url) {
    const domain = (() => { try { return new URL(url).origin; } catch { return ''; } })();
    const img = document.createElement('img');
    img.src = domain + '/favicon.ico';
    img.onerror = () => {
      const d = document.createElement('div');
      d.className = 'favicon-err';
      try { d.textContent = (new URL(url).hostname[0] || '?').toUpperCase(); } catch { d.textContent = '?'; }
      img.replaceWith(d);
    };
    return img;
  }

  function renderBookmarks() {
    const grid = document.getElementById('bookmark-grid');
    grid.className = 'bookmarks' + (editMode ? ' edit-mode' : '');
    grid.innerHTML = '';
    bookmarks.forEach((bm, i) => {
      const a = document.createElement('div');
      a.className = 'bookmark';
      a.appendChild(iconEl(bm.url));
      const name = document.createElement('span');
      name.className = 'name';
      name.title = bm.title;
      name.textContent = bm.title;
      a.appendChild(name);
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '×';
      del.onclick = (e) => {
        e.stopPropagation();
        bookmarks.splice(i, 1);
        persistBookmarks();
        renderBookmarks();
      };
      a.appendChild(del);
      if (!editMode) {
        a.onclick = () => navigate(bm.url);
      }
      grid.appendChild(a);
    });
    // Add button
    const add = document.createElement('div');
    add.className = 'bookmark-add';
    add.innerHTML = '<span class="plus">+</span><span>Add</span>';
    add.onclick = () => openAddModal();
    grid.appendChild(add);
  }

  function openAddModal(prefillUrl) {
    document.getElementById('bm-title').value = '';
    document.getElementById('bm-url').value = prefillUrl || '';
    document.getElementById('add-modal').classList.add('active');
    document.getElementById('bm-title').focus();
  }

  document.getElementById('bm-cancel').onclick = () => document.getElementById('add-modal').classList.remove('active');
  document.getElementById('bm-save').onclick = () => {
    const title = document.getElementById('bm-title').value.trim();
    const url = document.getElementById('bm-url').value.trim();
    if (!url) return;
    bookmarks.push({ title: title || url, url });
    persistBookmarks();
    document.getElementById('add-modal').classList.remove('active');
    renderBookmarks();
  };
  document.getElementById('add-modal').onclick = (e) => { if (e.target === e.currentTarget) e.currentTarget.classList.remove('active'); };

  document.getElementById('btn-edit-mode').onclick = () => {
    editMode = !editMode;
    document.getElementById('btn-edit-mode').textContent = editMode ? 'Done' : 'Edit';
    renderBookmarks();
  };

  // History injected at page-generation time
  function renderHistory() {
    const list = document.getElementById('history-list');
    list.innerHTML = '';
    const items = ${JSON.stringify(history)};
    if (!items.length) return;
    items.forEach(item => {
      const a = document.createElement('div');
      a.className = 'history-item';
      const domain = (() => { try { return new URL(item.url).origin; } catch { return ''; } })();
      const img = document.createElement('img');
      img.src = domain + '/favicon.ico';
      img.onerror = () => img.remove();
      a.appendChild(img);
      const info = document.createElement('div');
      info.style.flex = '1';
      info.style.overflow = 'hidden';
      const t = document.createElement('div');
      t.className = 'h-title';
      t.textContent = item.title || item.url;
      const u = document.createElement('div');
      u.className = 'h-url';
      u.textContent = item.url;
      info.appendChild(t);
      info.appendChild(u);
      a.appendChild(info);
      a.onclick = () => navigate(item.url);
      list.appendChild(a);
    });
  }

  renderBookmarks();
  renderHistory();
<\/script>
</body>
</html>`;
}

// Tab Manager
class TabManager {
  constructor() {
    this.tabs = new Map();
    this.activeTabId = null;
    this.tabCounter = 0;
  }

  // Preload script for Ctrl+click handling
  getPreloadScript() {
    return 'data:text/javascript,' + encodeURIComponent(`
      // Ctrl+click handling
      document.addEventListener('click', (e) => {
        if (e.ctrlKey || e.metaKey) {
          const link = e.target.closest('a');
          if (link && link.href) {
            e.preventDefault();
            e.stopPropagation();
            window.postMessage({ type: 'open-in-new-tab', url: link.href }, '*');
          }
        }
      }, true);
    `);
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
        elements.urlInput.value = url;
        this.updateNavigationButtons(webview);
      }
      // Save to history
      if (url && url !== 'about:blank') {
        urlHistory.add(url, title);
      }

      // Log the guest page's actual viewport size to diagnose layout issues
      try {
        webview.executeJavaScript(`
          (window.innerWidth + 'x' + window.innerHeight + ' docW=' + document.documentElement.clientWidth + ' docH=' + document.documentElement.clientHeight)
        `).then(result => {
          console.log('[Guest viewport]', result, '| webview element:', webview.offsetWidth + 'x' + webview.offsetHeight);
        }).catch(() => {});
      } catch (e) {}

      // Force webview content to fill the container
      // This fixes the issue where webview guest page doesn't fill the element
      try {
        webview.executeJavaScript(`
          (function() {
            var style = document.createElement('style');
            style.textContent = 'html, body { min-height: 100% !important; height: auto !important; margin: 0 !important; padding: 0 !important; } body > * { min-height: auto !important; }';
            if (document.head) document.head.appendChild(style);
            else if (document.documentElement) document.documentElement.appendChild(style);
          })();
        `).catch(() => {}); // Ignore errors for cross-origin pages
      } catch (e) {
        // executeJavaScript may fail for some pages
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

    const isInternalPage = (url) => {
      return url && (url.includes('adb-status-page.html') || url.includes('new-tab-page.html'));
    };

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

    // Handle console messages for new-tab requests from injected script
    webview.addEventListener('console-message', (e) => {
      const message = e.message;
      // New tab request from preload script
      if (message.startsWith('__NEW_TAB__:')) {
        const url = message.substring('__NEW_TAB__:'.length);
        this.createTab(url);
        return;
      }
      // Navigate in current tab (from new-tab page bookmark/history clicks)
      if (message.startsWith('__NAVIGATE__:')) {
        const url = message.substring('__NAVIGATE__:'.length);
        if (url) webview.src = url;
        return;
      }
      // Save bookmarks from new-tab page
      if (message.startsWith('__SAVE_BOOKMARKS__:')) {
        const json = message.substring('__SAVE_BOOKMARKS__:'.length);
        try {
          const bookmarks = JSON.parse(json);
          window.electronAPI.saveBookmarks(bookmarks);
        } catch (err) {
          console.error('[Bookmarks] Failed to parse:', err);
        }
        return;
      }
      // ADB status page protocols
      if (message === '__ADB_CONNECT__') {
        autoConnect();
        return;
      }
      if (message === '__ADB_DISCONNECT__') {
        toggleConnection();
        return;
      }
      if (message === '__ADB_GET_STATUS__') {
        pushAdbStatusToWebview(webview);
        return;
      }
      if (message.startsWith('__ADB_SET_CONFIG__:')) {
        const json = message.substring('__ADB_SET_CONFIG__:'.length);
        try {
          const cfg = JSON.parse(json);
          state.config.localPort = cfg.localPort || state.config.localPort;
          state.config.remotePort = cfg.remotePort || state.config.remotePort;
          state.config.proxyType = cfg.proxyType || state.config.proxyType;
          // Sync to main welcome screen inputs
          elements.proxyPort.value = state.config.localPort;
          elements.remotePort.value = state.config.remotePort;
          elements.proxyType.value = state.config.proxyType;
          window.electronAPI.setConfig(state.config).catch(err => console.error('Failed to save config:', err));
        } catch (err) {
          console.error('[ADB Config] Failed to parse:', err);
        }
        return;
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

    // Handle messages from preload script (Ctrl+click)
    webview.addEventListener('ipc-message', (e) => {
      if (e.channel === 'open-in-new-tab') {
        const url = e.args[0];
        this.createTab(url);
      }
    });

    // Listen for postMessage from preload script
    window.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open-in-new-tab' && e.source === webview.contentWindow) {
        this.createTab(e.data.url);
      }
    });

    // Load progress
    webview.addEventListener('did-start-loading', () => {
      this.updateProgress(0);
    });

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

    // CRITICAL: Show browser view FIRST before any webview operations
    // This ensures container has proper dimensions when we measure them
    elements.welcomeScreen.style.display = 'none';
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
    console.log(`[createTab] container measured: ${containerWidth}x${containerHeight}, window: ${window.innerWidth}x${window.innerHeight}`);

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
      url: url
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
    const currentDir = location.href.substring(0, location.href.lastIndexOf('/'));
    if (url && url !== 'about:blank') {
      // Check if it's the ADB status page URL
      if (url === 'adb-status') {
        webview.src = `${currentDir}/adb-status-page.html`;
        webview.addEventListener('dom-ready', function onDomReady() {
          webview.removeEventListener('dom-ready', onDomReady);
          pushAdbStatusToWebview(webview);
        });
      } else {
        webview.src = url;
      }
    } else {
      // Show the new-tab navigation page
      webview.src = `${currentDir}/new-tab-page.html`;

      // Inject bookmarks and history data after page loads
      const injectData = async () => {
        try {
          const [bookmarks, history] = await Promise.all([
            window.electronAPI.getBookmarks().catch(() => []),
            window.electronAPI.getHistory().catch(() => [])
          ]);
          const historyItems = (history || []).slice(0, 8);
          webview.executeJavaScript(`
            window.bookmarks = ${JSON.stringify(bookmarks)};
            window.history = ${JSON.stringify(historyItems)};
            if (typeof renderBookmarks === 'function') renderBookmarks();
            if (typeof renderHistory === 'function') renderHistory();
          `).catch(() => {});
        } catch (err) {
          console.error('[createTab] Failed to inject data:', err.message);
        }
      };

      webview.addEventListener('dom-ready', function onDomReady() {
        webview.removeEventListener('dom-ready', onDomReady);
        injectData();
      });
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
    if (!tab) {
      console.warn('[switchTab] Tab not found:', tabId);
      return;
    }

    console.log('[switchTab] Switching to tab:', tabId, 'current active:', this.activeTabId);

    // Hide all webviews and reset z-index
    this.tabs.forEach((t, id) => {
      console.log('[switchTab] Hiding webview:', id, 'current display:', t.webview.style.display);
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

    console.log('[switchTab] Showing webview:', tabId, 'display:', tab.webview.style.display, 'dimensions:', w + 'x' + h);
    console.log('[switchTab] Webview URL:', tab.webview.getURL());

    // Update URL bar - only if webview has a URL loaded
    const isInternalPage = (url) => url && (url.includes('adb-status-page.html') || url.includes('new-tab-page.html'));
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
          <p>${error.errorDescription || 'Failed to load the page'}</p>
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
  currentUrl: '',
  adbError: null,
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

function yieldToBrowser() {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function setProbeState(phase = 'idle', message = '') {
  state.probePhase = phase;
  state.probeMessage = message;
}

function isTerminalInteractionActive() {
  if (!elements.terminalPanel || elements.terminalPanel.classList.contains('hidden')) {
    return false;
  }

  return !!(terminalManager && (terminalManager.connected || terminalManager.connecting));
}

// Tab manager instance
const tabManager = new TabManager();
window.tabManager = tabManager; // Expose for testing

// URL history instance
const urlHistory = new URLHistory();

// Terminal manager instance
const terminalManager = new TerminalManager();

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
    if (elements.appVersionText) {
      elements.appVersionText.textContent = `Version ${version}`;
    }
  } catch (err) {
    console.warn('Failed to load app version:', err);
  }

  // Listen for ADB errors
  window.electronAPI.onAdbError((error) => {
    state.adbError = error;
    if (!error || error.fatal !== false) {
      showAdbError(error);
    } else {
      // fatal: false = forwarding still works (only adbkit is missing); keep the UI usable
      updateDeviceUI();
    }
    updateTunnelStatusUI();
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
    const devices = await window.electronAPI.getDevices();
    console.log('[Init] Got devices:', JSON.stringify(devices));
    state.devices = devices;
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
      updateStatusBarProbe(result);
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

function setStatusBadge(element, label, tone) {
  if (!element) return;
  element.textContent = label;
  element.className = `status-badge status-badge-${tone}`;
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
  const terminalMode = terminalManager && terminalManager.mode === 'ssh' ? 'ssh' : 'adb';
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
    probeLabel,
    sshStatusLabel: terminalState.label,
    sshStatusTone: terminalState.tone,
    sshRoute: terminalMode === 'ssh'
      ? `SSH 127.0.0.1:${sshPort} -> phone:${sshRemotePort}`
      : 'ADB shell via adb transport',
    note
  };
}

function updateTunnelStatusUI() {
  const tunnel = buildTunnelSnapshot();

  setStatusBadge(elements.tunnelProxyStatus, tunnel.proxyStatusLabel, tunnel.proxyStatusTone);
  if (elements.tunnelProxyRoute) {
    elements.tunnelProxyRoute.textContent = tunnel.proxyRoute;
  }
  if (elements.tunnelProbeStatus) {
    elements.tunnelProbeStatus.textContent = tunnel.probeLabel;
  }
  setStatusBadge(elements.tunnelSshStatus, tunnel.sshStatusLabel, tunnel.sshStatusTone);
  if (elements.tunnelSshRoute) {
    elements.tunnelSshRoute.textContent = tunnel.sshRoute;
  }
  if (elements.tunnelNote) {
    elements.tunnelNote.textContent = tunnel.note;
  }

  pushAdbStatusToAllStatusTabs();
}

// Update the status bar chip with live probe result
function updateStatusBarProbe(result) {
  const indicator = elements.connectionStatus.querySelector('.status-indicator');
  const text = elements.connectionStatus.querySelector('.status-text');

  if (result.connected && result.tunnelAlive && !result.proxyReason) {
    indicator.className = 'status-indicator connected';
    text.textContent = 'Online';
  } else if (result.connected && result.tunnelAlive) {
    indicator.className = 'status-indicator error';
    text.textContent = 'Proxy Down';
  } else if (state.autoConnecting) {
    indicator.className = 'status-indicator connecting';
    text.textContent = 'Reconnecting';
  } else if (state.probeInFlight || state.probePhase === 'probing' || result.connected) {
    indicator.className = 'status-indicator connecting';
    text.textContent = 'Checking';
  } else if (result.devices && result.devices.length > 0) {
    indicator.className = 'status-indicator connecting';
    text.textContent = 'Device found';
  } else {
    indicator.className = 'status-indicator disconnected';
    text.textContent = 'No device';
  }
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
      const currentDir = location.href.substring(0, location.href.lastIndexOf('/'));
      webview.src = `${currentDir}/new-tab-page.html`;
      // Inject data after load
      const injectData = async () => {
        try {
          const [bookmarks, history] = await Promise.all([
            window.electronAPI.getBookmarks().catch(() => []),
            window.electronAPI.getHistory().catch(() => [])
          ]);
          const historyItems = (history || []).slice(0, 8);
          webview.executeJavaScript(`
            window.bookmarks = ${JSON.stringify(bookmarks)};
            window.history = ${JSON.stringify(historyItems)};
            if (typeof renderBookmarks === 'function') renderBookmarks();
            if (typeof renderHistory === 'function') renderHistory();
          `).catch(() => {});
        } catch (err) {
          console.error('[Home] Failed to inject data:', err.message);
        }
      };
      webview.addEventListener('dom-ready', function onDomReady() {
        webview.removeEventListener('dom-ready', onDomReady);
        injectData();
      });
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

  // Connection status indicator - open ADB status page
  elements.connectionStatus.addEventListener('click', () => {
    tabManager.createTab('adb-status');
  });

  // Connection
  elements.btnConnect.addEventListener('click', toggleConnection);

  // Settings
  elements.btnSettings.addEventListener('click', openSettings);
  elements.btnCloseSettings.addEventListener('click', closeSettings);
  elements.btnSaveSettings.addEventListener('click', saveSettings);

  // Terminal
  elements.btnTerminal.addEventListener('click', () => terminalManager.toggle());
  elements.btnCloseTerminal.addEventListener('click', () => terminalManager.hide());
  elements.btnTerminalModeAdb.addEventListener('click', () => terminalManager.setMode('adb'));
  elements.btnTerminalModeSsh.addEventListener('click', () => terminalManager.setMode('ssh'));

  // Settings change listeners
  elements.proxyPort.addEventListener('change', updateConfig);
  elements.remotePort.addEventListener('change', updateConfig);
  elements.proxyType.addEventListener('change', updateConfig);

  // Listen for device changes
  window.electronAPI.onDeviceChanged((devices) => {
    console.log('[Renderer] device:changed received, count:', devices ? devices.length : 'null');
    state.devices = devices || [];
    updateDeviceUI();
    updateTunnelStatusUI();
  });

  // Listen for connection status changes
  window.electronAPI.onStatusChanged((status) => {
    state.connected = status.connected;
    state.tunnelAlive = status.connected;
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
    // Ctrl+Tab: Next tab
    else if (e.ctrlKey && e.key === 'Tab') {
      e.preventDefault();
      tabManager.switchToNextTab();
    }
    // Ctrl+Shift+Tab: Previous tab
    else if (e.ctrlKey && e.shiftKey && e.key === 'Tab') {
      e.preventDefault();
      tabManager.switchToPrevTab();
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

  // Show browser view
  showBrowserView();

  // Use TabManager for navigation
  if (tabManager.tabs.size === 0) {
    // No tabs exist, create first tab with URL
    tabManager.createTab(url);
  } else {
    // Navigate in current tab
    tabManager.navigate(url);
  }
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

// Show browser view
function showBrowserView() {
  elements.welcomeScreen.style.display = 'none';
  elements.browserWrapper.style.display = 'block';
  elements.tabBar.style.display = 'flex';
}

// Show welcome screen
function showWelcomeScreen() {
  elements.welcomeScreen.style.display = 'flex';
  elements.browserWrapper.style.display = 'none';
  elements.tabBar.style.display = 'none';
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
      state.activeTunnelConfig = {
        localPort: state.config.localPort,
        remotePort: state.config.remotePort,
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

// Update connection UI
function updateConnectionUI() {
  const btn = elements.btnConnect;
  const statusIndicator = elements.connectionStatus.querySelector('.status-indicator');
  const statusText = elements.connectionStatus.querySelector('.status-text');

  if (state.connected) {
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="20" height="20">
        <path fill="currentColor" d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>
      </svg>
      <span>Disconnect</span>
    `;
    btn.classList.add('connected');
    btn.disabled = false;
    statusIndicator.className = 'status-indicator connected';
    statusText.textContent = 'Online';
  } else if (state.autoConnecting) {
    btn.innerHTML = `<span>${state.reconnectAttempt > 0 ? `Reconnecting #${state.reconnectAttempt}` : 'Connecting...'}</span>`;
    btn.classList.remove('connected');
    btn.disabled = true;
    statusIndicator.className = 'status-indicator connecting';
    statusText.textContent = 'Reconnecting';
  } else if (state.probeInFlight || state.probePhase === 'probing') {
    btn.innerHTML = '<span>Checking tunnel...</span>';
    btn.classList.remove('connected');
    btn.disabled = true;
    statusIndicator.className = 'status-indicator connecting';
    statusText.textContent = 'Checking';
  } else {
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="20" height="20">
        <path fill="currentColor" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z"/>
      </svg>
      <span>Connect</span>
    `;
    btn.classList.remove('connected');
    btn.disabled = false;
    statusIndicator.className = 'status-indicator disconnected';
    statusText.textContent = 'Offline';
  }
  pushAdbStatusToAllStatusTabs();
}

// Update device UI and trigger auto-connect when a device appears
function updateDeviceUI() {
  const deviceInfo = elements.deviceInfo;
  // Keep the settings picker in step with the device list
  renderDeviceOptions(document.getElementById('settings-device'));

  if (state.devices.length === 0) {
    deviceInfo.innerHTML = '<span class="device-status">No device detected</span>';
    // Device unplugged — reset connected state so auto-connect fires on next plug-in
    if (state.connected) {
      state.connected = false;
      updateConnectionUI();
    }
    // Re-plugging a device should auto-connect again
    state.manuallyDisconnected = false;
  } else {
    const device = state.devices.find(d => d.id === state.config.deviceId) || state.devices[0];
    // adbkit missing: forwarding works, clipboard sync does not (details on hover)
    const degraded = state.adbError && state.adbError.fatal === false
      ? `<span class="device-type" title="${escapeHtml(state.adbError.message || '')}">⚠ clipboard sync unavailable</span>`
      : '';
    deviceInfo.innerHTML = `
      <span class="device-status connected">Device: ${escapeHtml(device.id)}</span>
      <span class="device-type">${escapeHtml(device.type || 'USB')}</span>
      ${degraded}
    `;
    // Auto-connect when device is detected and not yet connected
    if (!state.connected && !state.autoConnecting && !state.manuallyDisconnected) {
      autoConnect();
    }
  }
  pushAdbStatusToAllStatusTabs();
}

// Update config from UI
async function updateConfig() {
  state.config.localPort = parseInt(elements.proxyPort.value) || 7890;
  state.config.remotePort = parseInt(elements.remotePort.value) || 7890;
  state.config.proxyType = elements.proxyType.value;

  try {
    await window.electronAPI.setConfig(state.config);
    updateTunnelStatusUI();
  } catch (err) {
    console.error('Failed to save config:', err);
  }
}

// Update settings UI
function updateSettingsUI() {
  elements.proxyPort.value = state.config.localPort;
  elements.remotePort.value = state.config.remotePort;
  elements.proxyType.value = state.config.proxyType;

  elements.settingsProxyPort.value = state.config.localPort;
  elements.settingsRemotePort.value = state.config.remotePort;
  elements.settingsProxyType.value = state.config.proxyType;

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
  await updateLogPathUI();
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

  // Device
  const deviceSelect = document.getElementById('settings-device');
  if (deviceSelect) state.config.deviceId = deviceSelect.value;

  // SSH settings
  const sshPort = document.getElementById('settings-ssh-port');
  const sshRemotePort = document.getElementById('settings-ssh-remote-port');
  if (sshPort) state.config.sshPort = parseInt(sshPort.value) || 8022;
  if (sshRemotePort) state.config.sshRemotePort = parseInt(sshRemotePort.value) || 8022;

  // Clipboard sync
  const clipboardToggle = document.getElementById('settings-clipboard-sync');
  if (clipboardToggle) {
    state.config.clipboardSync = clipboardToggle.checked;
    await window.electronAPI.setClipboardSyncEnabled(clipboardToggle.checked);
  }

  try {
    await window.electronAPI.setConfig(state.config);
    updateSettingsUI();
    updateTunnelStatusUI();

    // If connected and the active tunnel config changed, reconnect with the new settings
    const active = state.activeTunnelConfig;
    if (
      state.connected &&
      active &&
      (active.localPort !== state.config.localPort ||
        active.remotePort !== state.config.remotePort ||
        active.proxyType !== state.config.proxyType ||
        (active.deviceId || '') !== (state.config.deviceId || ''))
    ) {
      state.manuallyDisconnected = false;
      try {
        await window.electronAPI.disconnect();
        state.connected = false;
        state.tunnelAlive = false;
      } catch (e) {
        console.error('Reconnect disconnect failed:', e);
      }
      autoConnect();
    }

    closeSettings();
  } catch (err) {
    console.error('Failed to save settings:', err);
    alert('Failed to save settings: ' + err.message);
  }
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
      .welcome-screen { border: 3px solid purple !important; }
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

// Show ADB error
function showAdbError(error) {
  const deviceInfo = elements.deviceInfo;
  deviceInfo.innerHTML = `
    <div class="adb-error">
      <span class="error-icon">⚠️</span>
      <span class="error-text">${escapeHtml((error && error.message) || 'ADB not found')}</span>
      <button class="btn-download" onclick="downloadAdb()">Auto Download</button>
      <button class="error-help" onclick="showAdbHelp()">Manual</button>
    </div>
  `;

  // Disable connect button
  elements.btnConnect.disabled = true;
  elements.btnConnect.title = 'ADB is required to connect';
}

// Download ADB automatically
async function downloadAdb() {
  const deviceInfo = elements.deviceInfo;
  deviceInfo.innerHTML = `
    <div class="adb-downloading">
      <span class="download-icon">⬇️</span>
      <span class="download-text">Downloading ADB...</span>
      <span class="download-progress" id="adb-progress">0%</span>
    </div>
  `;

  // Listen for progress
  window.electronAPI.onAdbDownloadProgress((data) => {
    const progressEl = document.getElementById('adb-progress');
    if (progressEl) {
      progressEl.textContent = `${data.progress}%`;
    }
  });

  try {
    const result = await window.electronAPI.downloadAdb();
    if (result.success) {
      deviceInfo.innerHTML = `
        <div class="adb-success">
          <span class="success-icon">✅</span>
          <span class="success-text">ADB installed!</span>
        </div>
      `;

      // Retry ADB initialization
      const retryResult = await window.electronAPI.retryAdb();
      if (retryResult.success) {
        // Re-enable connect button
        elements.btnConnect.disabled = false;
        elements.btnConnect.title = '';
        updateDeviceUI();
      } else {
        showAdbError(retryResult.error);
      }
    } else {
      showAdbError(result.error);
    }
  } catch (err) {
    showAdbError(err.message);
  }
}

// Make downloadAdb available globally
window.downloadAdb = downloadAdb;

// Show ADB installation help
window.showAdbHelp = function() {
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
      <button class="btn btn-primary" onclick="this.closest('.modal').remove()">Close</button>
    </div>
  `;
  document.body.appendChild(modal);
};

// Open external link - exposed via preload
window.openExternal = function(url) {
  // This will be handled by clicking the link directly
  // Electron will open external links in default browser
  return true;
};
