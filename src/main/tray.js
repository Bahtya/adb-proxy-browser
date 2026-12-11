const { Tray, Menu, nativeImage, app } = require('electron');
const path = require('path');

class TrayManager {
  constructor(mainWindow, connectionManager) {
    this.mainWindow = mainWindow;
    this.connectionManager = connectionManager;
    this.tray = null;
  }

  _showMainWindow() {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    if (this.mainWindow.isMinimized()) this.mainWindow.restore();
    this.mainWindow.show();
    this.mainWindow.focus();
  }

  create() {
    let icon;
    try {
      icon = nativeImage.createFromPath(path.join(__dirname, '../../assets/icon.png'));
      if (icon.isEmpty()) icon = nativeImage.createEmpty();
    } catch { icon = nativeImage.createEmpty(); }
    this.tray = new Tray(icon);
    this.tray.setToolTip('ADB Proxy Browser');
    const show = () => this._showMainWindow();
    this.tray.on('click', show);
    this.tray.on('double-click', show);
    this.updateMenu();
  }

  updateMenu() {
    const connected = this.connectionManager.getStatus().connected;
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: connected ? 'Connected' : 'Disconnected', enabled: false },
      { type: 'separator' },
      {
        label: connected ? 'Disconnect' : 'Connect',
        click: async () => {
          try { await (connected ? this.connectionManager.disconnect() : this.connectionManager.connect()); }
          catch (err) { console.error('[Tray] Connection toggle failed:', err.message); }
          finally { this.updateMenu(); }
        }
      },
      { label: 'Show Window', click: () => this._showMainWindow() },
      { type: 'separator' },
      { label: 'Quit', click: () => this.connectionManager.disconnect().finally(() => app.quit()) }
    ]));
  }

  destroy() {
    if (this.tray) { this.tray.destroy(); this.tray = null; }
  }
}

module.exports = TrayManager;
