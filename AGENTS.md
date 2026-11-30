# Repository Guidelines

## Project Structure & Module Organization
This repository is an Electron app. Main-process code lives in `src/main`, with ADB lifecycle code in `src/main/adb`, the tunnel probe in `src/main/tunnel-probe.js` and the persisted settings in `src/main/config-store.js`. The preload bridge is `src/preload/index.js`. Renderer HTML, JS, CSS, and bundled browser-side libraries live in `src/renderer`. Build assets and icons are in `assets/` and `img/`. Packaging-only ADB binaries are staged in `bundled-tools/platform-tools`. Unit tests (plain node, no Electron) live in `test/`; utility and manual verification scripts live in `scripts/`.

## Build, Test, and Development Commands
- `npm start`: run the Electron app locally.
- `npm run prepare:platform-tools`: download platform-tools into `bundled-tools/platform-tools` for packaging.
- `npm run build`: build with `electron-builder.yml`.
- `npm run build:win`, `npm run build:mac`, `npm run build:linux`: platform-specific builds.
- `npm test`: unit tests for the adb forward/restart logic, tunnel probe and settings store (no Electron needed; CI runs them).
- `npm run debug:auto` or `npm run debug:screenshot`: quick UI/debug helpers.
- `npm run test:browser` or other `scripts/test-*.js`: ad hoc Electron verification scripts.

## Coding Style & Naming Conventions
Use plain JavaScript with CommonJS modules, 2-space indentation, semicolons, and single quotes. Prefer descriptive names over abbreviations. Use `camelCase` for variables/functions, `PascalCase` for classes, and lowercase filenames unless existing files establish a pattern such as `README.md`. Renderer logic lives in `src/renderer/app.js` (tabs, terminal, settings); ADB-specific logic stays under `src/main/adb`. `adb-status-page.html` and `new-tab-page.html` run inside webviews and talk to the host through `console.log` messages handled in `TabManager.createTab`; only those two pages may drive the host (tunnel, bookmarks, settings), so extend that handler rather than adding new IPC from webview content.

## Testing Guidelines
Add a case to `test/adb.test.js` (adb, tunnel, devices) or `test/config-store.test.js` (settings) when changing nontrivial main-process logic; they use node's `assert` with adb/adbkit stubbed, no framework. Electron-only UI checks stay as `scripts/test-*.js`. Before release work, run `npm test`, verify the relevant UI path locally, and check the application log under `%APPDATA%/adb-proxy-browser/logs/app.log`.

## Commit & Pull Request Guidelines
Follow the existing commit style: `fix: ...`, `feat: ...`, `chore: ...`, `ci: ...`. Keep subjects short and imperative. For releases, use a separate version bump commit such as `chore: bump version to 0.7.49`. PRs should state user-visible impact, platform scope, and validation performed. Include screenshots for renderer changes and call out any packaging or workflow changes that affect release artifacts.

## Packaging Notes
Release builds must use `electron-builder.yml`. The embedded ADB flow depends on `extraResources` copying `bundled-tools/platform-tools` into `resources/platform-tools`, so avoid splitting build config across multiple sources without updating both the workflow and packaging commands.
