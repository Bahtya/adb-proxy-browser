const https = require('https');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const os = require('os');

// Platform Tools download URLs
const PLATFORM_TOOLS_URLS = {
  win32: 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip',
  darwin: 'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip',
  linux: 'https://dl.google.com/android/repository/platform-tools-latest-linux.zip'
};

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

// Backward-compatible name used by the rest of the app.
function getPlatformToolsDir() {
  return getExistingPlatformToolsDir() || getDownloadedPlatformToolsDir();
}

// Get adb path
function getBundledAdbPath() {
  return path.join(getPlatformToolsDir(), getAdbExecutableName());
}

// Download file (follows redirects, at most a handful: dl.google.com uses one)
function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    console.log(`[ADB] Downloading from ${url}`);
    const file = fs.createWriteStream(dest);
    const fail = (err) => {
      file.close();
      fs.unlink(dest, () => {});
      reject(err);
    };
    // An open error (EACCES, EISDIR on the tmp path) fires before anything else
    file.on('error', fail);

    const request = (nextUrl, redirects) => {
      if (redirects > 5) {
        fail(new Error('Too many redirects'));
        return;
      }

      https.get(nextUrl, (response) => {
        if ([301, 302, 307, 308].includes(response.statusCode)) {
          response.resume();
          const { location } = response.headers;
          if (!location) {
            fail(new Error(`Redirect without Location from ${nextUrl}`));
            return;
          }
          try {
            request(new URL(location, nextUrl).href, redirects + 1);
          } catch (err) {
            fail(new Error(`Invalid redirect from ${nextUrl}: ${location}`));
          }
          return;
        }

        if (response.statusCode !== 200) {
          response.resume();
          fail(new Error(`Download failed: HTTP ${response.statusCode}`));
          return;
        }

        const totalSize = parseInt(response.headers['content-length'], 10);
        let downloaded = 0;

        response.on('data', (chunk) => {
          downloaded += chunk.length;
          const percent = totalSize ? Math.round((downloaded / totalSize) * 100) : 0;
          process.stdout.write(`\r[ADB] Downloading: ${percent}%`);
        });

        response.on('error', fail);
        response.pipe(file);

        file.on('finish', () => {
          file.close();
          console.log(`\n[ADB] Download complete (${downloaded} bytes)`);
          resolve();
        });
      }).on('error', fail);
    };

    request(url, 0);
  });
}

// The zip contains a top-level platform-tools/ folder, so it is extracted into the
// parent of destDir. Windows ships bsdtar (tar.exe), which reads zips and, unlike
// Expand-Archive, exits non-zero when it fails (it reported success on CI while
// writing nothing). Other platforms have unzip.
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

function ensureAdbExecutable(targetDir) {
  if (process.platform === 'win32') {
    return;
  }

  const adbPath = path.join(targetDir, getAdbExecutableName());
  if (fs.existsSync(adbPath)) {
    fs.chmodSync(adbPath, '755');
  }
}

function ensureAdbExists(targetDir) {
  const adbPath = path.join(targetDir, getAdbExecutableName());
  if (!fs.existsSync(adbPath)) {
    throw new Error(`ADB binary not found after extraction: ${adbPath}`);
  }
  return adbPath;
}

// Download and setup platform tools
async function downloadPlatformTools(onProgress, options = {}) {
  const url = PLATFORM_TOOLS_URLS[process.platform];
  if (!url) {
    throw new Error(`Unsupported platform: ${process.platform}`);
  }

  const platformToolsDir = options.targetDir || getDownloadedPlatformToolsDir();
  const zipPath = options.zipPath || path.join(os.tmpdir(), `platform-tools-${process.platform}.zip`);

  try {
    if (onProgress) onProgress('downloading', 0);

    await downloadFile(url, zipPath);
    if (onProgress) onProgress('extracting', 50);

    await extractZip(zipPath, platformToolsDir);
    ensureAdbExecutable(platformToolsDir);
    const adbPath = ensureAdbExists(platformToolsDir);
    if (onProgress) onProgress('complete', 100);

    fs.unlinkSync(zipPath);

    return adbPath;
  } catch (err) {
    try {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    } catch (e) {}
    throw err;
  }
}

module.exports = {
  getBundledAdbPath,
  downloadPlatformTools,
  extractZip
};
