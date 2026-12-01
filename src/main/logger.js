// app.log = everything the main process logs (and the renderer's warnings and
// errors, relayed), written here. Chromium's own --enable-logging only captures
// renderer console lines and internals on Windows: main-process console output
// never reached the file, which left ADB problems undiagnosable from a user's
// log. Chromium internals go to chromium.log instead, so the two writers never
// share a handle.
const fs = require('fs');
const path = require('path');
const util = require('util');
const { app, shell } = require('electron');

const logDir = path.join(app.getPath('userData'), 'logs');
const logFile = path.join(logDir, 'app.log');
const chromiumLogFile = path.join(logDir, 'chromium.log');
try {
  fs.mkdirSync(logDir, { recursive: true });
  fs.writeFileSync(logFile, ''); // a fresh log per launch
} catch (err) {
  // nothing else to do with a log we cannot write
}

let queue = Promise.resolve();
function write(level, args) {
  const line = `[${new Date().toISOString()}] [${level}] ${util.format(...args)}\n`;
  queue = queue.then(() => fs.promises.appendFile(logFile, line)).catch(() => {});
}

// Tee the main process console into the file
for (const level of ['log', 'info', 'warn', 'error']) {
  const original = console[level].bind(console);
  console[level] = (...args) => {
    original(...args);
    write(level === 'info' ? 'log' : level, args);
  };
}
process.on('unhandledRejection', (reason) => {
  write('error', ['Unhandled rejection:', (reason && reason.stack) || reason]);
});

module.exports = {
  logFile,
  chromiumLogFile,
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
