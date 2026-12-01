// What adb the app uses and what it sees. Shown on the status page, so that a
// "no device" can be read off a screenshot instead of a log.
const fs = require('fs');

async function diagnose(adbManager) {
  const run = async (args) => {
    try {
      const r = await adbManager.runAdb(args);
      const out = [`$ adb ${args.join(' ')}`, `(exit ${r.code})`, (r.stdout || '').trimEnd()];
      if (r.stderr && r.stderr.trim()) out.push(`[stderr] ${r.stderr.trim()}`);
      return out.join('\n');
    } catch (err) {
      return `$ adb ${args.join(' ')}\nfailed: ${err.message}`;
    }
  };

  const adbPath = adbManager.deviceManager.getAdbPath();
  let version;
  try {
    version = (await adbManager.runAdb(['version'])).stdout.trim().split(/\r?\n/)[0];
  } catch (err) {
    version = 'cannot run it: ' + err.message;
  }

  return {
    adbPath,
    exists: adbPath === 'adb' ? null : fs.existsSync(adbPath),
    version,
    serverRunning: adbManager.deviceManager.isServerRunning(),
    ready: adbManager.isReady(),
    devices: adbManager.getDevices(),
    output: [await run(['devices', '-l']), await run(['forward', '--list'])].join('\n\n')
  };
}

module.exports = { diagnose };
