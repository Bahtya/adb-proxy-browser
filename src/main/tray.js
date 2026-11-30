const { Tray, Menu, nativeImage, app } = require('electron');
const path = require('path');

class TrayManager {
  constructor(mainWindow, connectionManager) {
    this.mainWindow = mainWindow;
    this.connectionManager = connectionManager;
    this.tray = null;
  }

  /**
   * Create system tray icon
   */
  create() {
    // Create a simple icon (we'll use a default or create one)
    const iconPath = path.join(__dirname, '../../assets/icon.png');
    let icon;

    try {
      icon = nativeImage.createFromPath(iconPath);
      if (icon.isEmpty()) {
        // Create a simple 16x16 icon if file doesn't exist
        icon = nativeImage.createEmpty();
      }
    } catch (err) {
      icon = nativeImage.createEmpty();
    }

    this.tray = new Tray(icon);
    this.tray.setToolTip('ADB Proxy Browser');

    const showMainWindow = () => {
      if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
      if (this.mainWindow.isMinimized()) this.mainWindow.restore();
      this.mainWindow.show();
      this.mainWindow.focus();
    };
    this.tray.on('click', showMainWindow);
    this.tray.on('double-click', showMainWindow);

    this.updateMenu();
  }

  /**
   * Update tray menu
   */
  updateMenu() {
    const status = this.connectionManager.getStatus();
    const connected = status.connected;

    const contextMenu = Menu.buildFromTemplate([
      {
        label: connected ? 'Connected' : 'Disconnected',
        enabled: false
      },
      { type: 'separator' },
      {
        label: connected ? 'Disconnect' : 'Connect',
        click: async () => {
          try {
            if (connected) {
              await this.connectionManager.disconnect();
            } else {
              await this.connectionManager.connect();
            }
          } catch (err) {
            console.error('[Tray] Connection toggle failed:', err.message);
          } finally {
            this.updateMenu();
          }
        }
      },
      {
        label: 'Show Window',
        click: () => {
          if (this.mainWindow && !this.mainWindow.isDestroyed()) {
            if (this.mainWindow.isMinimized()) this.mainWindow.restore();
            this.mainWindow.show();
            this.mainWindow.focus();
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Quit',
        click: () => {
          this.connectionManager.disconnect().finally(() => {
            app.quit();
          });
        }
      }
    ]);

    this.tray.setContextMenu(contextMenu);
  }

  /**
   * Destroy tray
   */
  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }
}

module.exports = TrayManager;
