const { contextBridge, ipcRenderer, webFrame } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  clearMemoryCache: () => webFrame.clearCache(),
  // Device management
  getDevices: () => ipcRenderer.invoke('adb:getDevices'),
  onDeviceChanged: (callback) => ipcRenderer.on('device:changed', (event, data) => callback(data)),
  onAdbError: (callback) => ipcRenderer.on('adb:error', (event, error) => callback(error)),

  // ADB management
  downloadAdb: () => ipcRenderer.invoke('adb:download'),
  retryAdb: () => ipcRenderer.invoke('adb:retry'),
  diagnoseAdb: () => ipcRenderer.invoke('adb:diagnose'),
  onAdbDownloadProgress: (callback) => ipcRenderer.on('adb:downloadProgress', (event, data) => callback(data)),

  // Connection management
  connect: (config) => ipcRenderer.invoke('connection:connect', config),
  disconnect: () => ipcRenderer.invoke('connection:disconnect'),
  getStatus: () => ipcRenderer.invoke('connection:getStatus'),
  probe: () => ipcRenderer.invoke('connection:probe'),
  onStatusChanged: (callback) => ipcRenderer.on('connection:statusChanged', (event, status) => callback(status)),

  // Config
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (config) => ipcRenderer.invoke('config:set', config),
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),

  // History
  getHistory: () => ipcRenderer.invoke('history:getAll'),
  addHistory: (url, title) => ipcRenderer.invoke('history:add', url, title),
  searchHistory: (query) => ipcRenderer.invoke('history:search', query),
  clearHistory: () => ipcRenderer.invoke('history:clear'),
  deleteHistory: (url) => ipcRenderer.invoke('history:delete', url),

  // Page zoom (per webview, addressed by its webContents id)
  zoomApply: (webContentsId, action) => ipcRenderer.invoke('zoom:apply', webContentsId, action),
  onZoomChanged: (callback) => ipcRenderer.on('zoom:changed', (event, info) => callback(info)),

  // DevTools of a tab (its webContents id)
  toggleDevTools: (webContentsId) => ipcRenderer.invoke('devtools:toggle', webContentsId),

  // Downloads
  getDownloads: () => ipcRenderer.invoke('downloads:list'),
  pauseDownload: (id) => ipcRenderer.invoke('downloads:pause', id),
  resumeDownload: (id) => ipcRenderer.invoke('downloads:resume', id),
  cancelDownload: (id) => ipcRenderer.invoke('downloads:cancel', id),
  openDownload: (id) => ipcRenderer.invoke('downloads:open', id),
  showDownload: (id) => ipcRenderer.invoke('downloads:show', id),
  removeDownload: (id, deleteFile) => ipcRenderer.invoke('downloads:remove', id, deleteFile),
  onDownloadsChanged: (callback) => ipcRenderer.on('downloads:changed', (event, list) => callback(list)),

  // Bookmarks
  getBookmarks: () => ipcRenderer.invoke('bookmarks:getAll'),
  saveBookmarks: (bookmarks) => ipcRenderer.invoke('bookmarks:save', bookmarks),

  // Terminal sessions (any number, addressed by id)
  terminalCreate: (options) => ipcRenderer.invoke('terminal:create', options),
  terminalWrite: (id, data) => ipcRenderer.invoke('terminal:write', id, data),
  terminalResize: (id, cols, rows) => ipcRenderer.invoke('terminal:resize', id, cols, rows),
  terminalClose: (id) => ipcRenderer.invoke('terminal:close', id),
  onTerminalData: (callback) => ipcRenderer.on('terminal:data', (event, data) => callback(data)),
  onTerminalClose: (callback) => ipcRenderer.on('terminal:close', (event, data) => callback(data)),

  // Statistics panel
  getStats: () => ipcRenderer.invoke('stats:get'),
  resetStats: () => ipcRenderer.invoke('stats:reset'),

  // WireDrop (USB-reverse shared whiteboard: text + images)
  wireDropGetState: () => ipcRenderer.invoke('wiredrop:getState'),
  wireDropSetText: (text) => ipcRenderer.invoke('wiredrop:setText', text),
  wireDropAddImage: (payload) => ipcRenderer.invoke('wiredrop:addImage', payload),
  wireDropGetImageData: (id) => ipcRenderer.invoke('wiredrop:getImageData', id),
  wireDropDeleteImage: (id) => ipcRenderer.invoke('wiredrop:deleteImage', id),
  wireDropCopyImage: (id) => ipcRenderer.invoke('wiredrop:copyImage', id),
  wireDropSaveImage: (id) => ipcRenderer.invoke('wiredrop:saveImage', id),
  wireDropClear: (opts) => ipcRenderer.invoke('wiredrop:clear', opts),
  wireDropRotateToken: () => ipcRenderer.invoke('wiredrop:rotateToken'),
  wireDropSyncReverse: () => ipcRenderer.invoke('wiredrop:syncReverse'),
  onWireDropUpdated: (callback) => ipcRenderer.on('wiredrop:updated', (event, data) => callback(data)),

  // Log
  getLogPath: () => ipcRenderer.invoke('log:getPath'),
  openLogFolder: () => ipcRenderer.invoke('log:openFolder'),
  clearLogs: () => ipcRenderer.invoke('log:clear'),

  // The app's own MCP server: status for Settings, tab requests from the server
  getMcpStatus: () => ipcRenderer.invoke('mcp:getStatus'),
  onMcpStatus: (callback) => ipcRenderer.on('mcp:status', (event, status) => callback(status)),
  onMcpRequest: (callback) => ipcRenderer.on('mcp:request', (event, request) => callback(request)),
  mcpRespond: (id, result) => ipcRenderer.invoke('mcp:respond', id, result),

  // Window controls (frameless shell)
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowMaximizedChanged: (callback) => ipcRenderer.on('window:maximizedChanged', (event, maximized) => callback(maximized)),

  // SSH credentials (encrypted via safeStorage in main process)
  saveCredentials: (data) => ipcRenderer.invoke('credentials:save', data),
  loadCredentials: () => ipcRenderer.invoke('credentials:load'),
  clearCredentials: () => ipcRenderer.invoke('credentials:clear')
});
