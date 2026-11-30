const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { extractZip } = require('../src/main/adb/download');

const PLATFORM_TOOLS_URLS = {
  win32: 'https://dl.google.com/android/repository/platform-tools-latest-windows.zip',
  darwin: 'https://dl.google.com/android/repository/platform-tools-latest-darwin.zip',
  linux: 'https://dl.google.com/android/repository/platform-tools-latest-linux.zip'
};

function getAdbExecutableName() {
  return process.platform === 'win32' ? 'adb.exe' : 'adb';
}

function downloadFile(url, dest) {
  return new Promise((resolve, reject) => {
    console.log(`[CI] Downloading ${url}`);
    const file = fs.createWriteStream(dest);
    const fail = (err) => {
      file.close();
      try {
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
      } catch (e) {}
      reject(err);
    };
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
        response.on('error', fail);
        response.pipe(file);
        file.on('finish', () => {
          file.close();
          resolve();
        });
      }).on('error', fail);
    };

    request(url, 0);
  });
}

async function main() {
  const url = PLATFORM_TOOLS_URLS[process.platform];
  if (!url) {
    throw new Error(`Unsupported platform: ${process.platform}`);
  }

  const targetDir = path.resolve(__dirname, '../bundled-tools/platform-tools');
  const zipPath = path.join(os.tmpdir(), `platform-tools-${process.platform}-${Date.now()}.zip`);
  console.log(`[CI] Preparing platform-tools in ${targetDir}`);

  try {
    await downloadFile(url, zipPath);
    await extractZip(zipPath, targetDir);

    const adbPath = path.join(targetDir, getAdbExecutableName());
    if (process.platform !== 'win32' && fs.existsSync(adbPath)) {
      fs.chmodSync(adbPath, '755');
    }
    if (!fs.existsSync(adbPath)) {
      throw new Error(`ADB binary not found after extraction: ${adbPath}`);
    }
    console.log(`[CI] ADB prepared at ${adbPath}`);
  } finally {
    try {
      if (fs.existsSync(zipPath)) fs.unlinkSync(zipPath);
    } catch (e) {}
  }
}

main().catch((err) => {
  console.error('[CI] Failed to prepare platform-tools:', err);
  process.exit(1);
});
