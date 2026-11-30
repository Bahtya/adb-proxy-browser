const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const os = require('os');
const { createLockError } = require('../network-lock');

function getAdbExecutableName() {
  return process.platform === 'win32' ? 'adb.exe' : 'adb';
}

function getDownloadedPlatformToolsDir() {
  return path.join(os.homedir(), '.adb-proxy-browser', 'platform-tools');
}

function getDevBundledPlatformToolsDir() {
  return path.resolve(__dirname, '../../../bundled-tools/platform-tools');
}

function getPackagedPlatformToolsDir() {
  if (!process.resourcesPath) {
    return null;
  }
  return path.join(process.resourcesPath, 'platform-tools');
}

function getPlatformToolsDirCandidates() {
  const candidates = [];
  const packagedDir = getPackagedPlatformToolsDir();
  const devBundledDir = getDevBundledPlatformToolsDir();
  const downloadedDir = getDownloadedPlatformToolsDir();

  if (packagedDir) candidates.push(packagedDir);
  candidates.push(devBundledDir);
  candidates.push(downloadedDir);

  return candidates;
}

function getExistingPlatformToolsDir() {
  return getPlatformToolsDirCandidates().find((dir) => fs.existsSync(path.join(dir, getAdbExecutableName()))) || null;
}

function getPlatformToolsDir() {
  return getExistingPlatformToolsDir() || getDownloadedPlatformToolsDir();
}

function getBundledAdbPath() {
  return path.join(getPlatformToolsDir(), getAdbExecutableName());
}

// Local zip extraction kept for offline staging / unit tests.
async function extractZip(zipPath, destDir) {
  console.log(`[ADB] Extracting ${zipPath} to ${destDir}`);
  const parent = path.dirname(destDir);
  fs.mkdirSync(parent, { recursive: true });
  const [tool, args] = process.platform === 'win32'
    ? ['tar', ['-xf', zipPath, '-C', parent]]
    : ['unzip', ['-o', zipPath, '-d', parent]];

  return new Promise((resolve, reject) => {
    execFile(tool, args, (error, stdout, stderr) => {
      if (error) {
        const detail = (stderr || stdout || error.message).trim();
        console.error(`[ADB] Extract error (${tool} exit ${error.code}): ${detail}`);
        reject(new Error(`${tool} failed: ${detail}`));
        return;
      }
      console.log('[ADB] Extraction complete');
      resolve();
    });
  });
}

// Online platform-tools download is prohibited under Zero-NIC ADB lockdown.
async function downloadPlatformTools() {
  return Promise.reject(createLockError('Online ADB download is disabled: direct NIC network access is prohibited.'));
}

module.exports = {
  getBundledAdbPath,
  downloadPlatformTools,
  extractZip
};
