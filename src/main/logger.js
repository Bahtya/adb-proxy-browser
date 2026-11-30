const fs = require('fs');
const path = require('path');
const { app, shell } = require('electron');

// Logging itself is Chromium's: index.js passes --enable-logging=file --log-file=<logFile>
// before app ready, so every console.log/error from the main process lands in the file
// (truncated on each launch instead of rotated). This module only owns the path for the
// Settings > Logs buttons.
const logDir = path.join(app.getPath('userData'), 'logs');
const logFile = path.join(logDir, 'app.log');
fs.mkdirSync(logDir, { recursive: true }); // Chromium does not create the directory

module.exports = {
  logFile,
  getLogPath: () => logFile,
  openLogFolder: () => shell.openPath(logDir),
  clearLogs() {
    try {
      fs.writeFileSync(logFile, '');
      return true;
    } catch (err) {
      console.error('[Logger] Failed to clear log:', err.message);
      return false;
    }
  }
};
