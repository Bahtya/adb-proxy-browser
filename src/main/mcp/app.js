// The app tool: the same MCP connection that drives the pages can look into and
// operate this app itself (tunnel, settings, terminals, downloads, logs, the host
// renderer), which is what makes debugging it from an agent possible.
const fs = require("fs");
const path = require("path");

const text = (s) => ({ type: "text", text: typeof s === "string" ? s : JSON.stringify(s, null, 1) });
const ok = (s) => ({ content: [text(s)] });
const fail = (s) => ({ content: [text(s)], isError: true });

// ctx is set by index.js: { app, window(), connectionManager(), terminalManager(),
// downloadManager(), probeTunnel(), logFile, runAdb(args), zoom(contentsId, action),
// devTools(contentsId), hostEval(script), hostScreenshot() }
let ctx = null;
function setContext(c) {
  ctx = c;
}

function need(args, ...names) {
  for (const n of names) {
    if (args[n] === undefined || args[n] === null || args[n] === "") throw new Error(`BAD_ARGS: ${n} is needed`);
  }
}

const TOOLS = {
  async app_status() {
    const cm = ctx.connectionManager();
    const status = cm.getStatus();
    let probe = null;
    if (status.connected) {
      const port = cm.activeLocalPort || status.localPort;
      probe = await ctx.probeTunnel(port, status.proxyType === "socks5", 3000);
    }
    return ok({
      version: ctx.app.getVersion(),
      connected: status.connected,
      device: status.device ? status.device.id : null,
      config: { localPort: status.localPort, remotePort: status.remotePort, proxyType: status.proxyType, deviceId: status.deviceId, sshPort: status.sshPort, sshRemotePort: status.sshRemotePort, wireDropPort: status.wireDropPort, language: status.language },
      proxyUrl: status.proxyUrl,
      probe,
      devices: ctx.connectionManager().adbManager.getDevices(),
      adbError: ctx.connectionManager().adbManager.getServerError(),
      terminals: ctx.terminalManager().list().map((s) => ({ id: s.id, mode: s.mode, device: s.device.id })),
      downloads: ctx.downloadManager().list().length
    });
  },

  async app_config_get() {
    return ok(ctx.connectionManager().getConfig());
  },

  async app_config_set(args) {
    if (!args || typeof args !== "object" || Object.keys(args).length === 0) throw new Error("BAD_ARGS: a settings object is needed, e.g. {localPort: 7891}");
    const { action, ...config } = args; // action is the unfold key, not a setting
    ctx.connectionManager().setConfig(config);
    if (ctx.syncMcp) ctx.syncMcp();
    return ok(ctx.connectionManager().getConfig());
  },

  async app_connect(args) {
    const result = await ctx.connectionManager().connect(args || {});
    return ok({ success: result.success, device: result.device, localPort: result.localPort, remotePort: result.remotePort, proxyType: result.proxyType });
  },

  async app_disconnect() {
    await ctx.connectionManager().disconnect();
    return ok({ success: true, connected: ctx.connectionManager().connected });
  },

  async app_probe() {
    const cm = ctx.connectionManager();
    const status = cm.getStatus();
    const port = cm.activeLocalPort || status.localPort || 7890;
    return ok({ connected: status.connected, ...(await ctx.probeTunnel(port, status.proxyType === "socks5", 3000)) });
  },

  async app_adb(args) {
    const argv = Array.isArray(args.args) ? args.args.map(String) : typeof args.args === "string" ? args.args.split(/\s+/) : [];
    if (!argv.length) throw new Error("BAD_ARGS: args is needed, e.g. [\"devices\"] or [\"forward\", \"--list\"]");
    return ok(await ctx.runAdb(argv));
  },

  async app_terminal_list() {
    return ok(ctx.terminalManager().list().map((s) => ({ id: s.id, mode: s.mode, device: s.device.id, tailChars: (s.tail || "").length })));
  },

  async app_terminal_create(args) {
    const mode = args.mode === "ssh" ? "ssh" : "adb";
    const id = await ctx.terminalManager().create({ ...args, mode });
    return ok({ id, mode });
  },

  async app_terminal_write(args) {
    need(args, "id", "data");
    return ok({ written: ctx.terminalManager().write(String(args.id), String(args.data)) });
  },

  async app_terminal_read(args) {
    need(args, "id");
    const chars = Math.min(Number(args.chars) || 4000, 20000);
    const out = ctx.terminalManager().readTail(String(args.id), chars);
    if (out === null) throw new Error(`STALE_REF: there is no terminal ${args.id} now (app_terminal_list)`);
    return ok(out);
  },

  async app_terminal_close(args) {
    need(args, "id");
    return ok({ closed: await ctx.terminalManager().close(String(args.id)) });
  },

  async app_downloads() {
    return ok(ctx.downloadManager().list());
  },

  async app_download_remove(args) {
    need(args, "id");
    return ok({ removed: await ctx.downloadManager().remove(Number(args.id), args.deleteFile === true) });
  },

  async app_log_tail(args) {
    const lines = Math.min(Number(args.lines) || 200, 2000);
    let out = "";
    try {
      out = fs.readFileSync(ctx.logFile, "utf8");
    } catch (err) {
      return fail(`Cannot read the log (${err.message}): ${ctx.logFile}`);
    }
    const all = out.split(/\r?\n/);
    return ok(`${ctx.logFile}, last ${lines} of ${all.length} lines:\n` + all.slice(-lines).join("\n"));
  },

  // the script runs in the host renderer, where state, tabManager and
  // terminalPanel are in scope: the quickest way to see why the UI is wrong
  async app_eval_host(args) {
    need(args, "script");
    const value = await ctx.hostEval(String(args.script));
    let out = value === undefined ? "undefined" : JSON.stringify(value, null, 1);
    if (out && out.length > 20000) out = out.slice(0, 20000) + "\n… (cut at 20000 characters)";
    return ok(out);
  },

  async app_screenshot(args) {
    const image = await ctx.hostScreenshot();
    if (!image || image.isEmpty()) return fail("SCREENSHOT_FAILED: the window is hidden or not drawn; show it and try again");
    return { content: [{ type: "image", data: image.toPNG().toString("base64"), mimeType: "image/png" }, text("the app window")] };
  },

  async app_devtools(args) {
    if (args.tab) return ok({ opened: ctx.devTools(Number(args.tab)) });
    return ok({ opened: ctx.devTools(null) });
  },

  async app_zoom(args) {
    need(args, "tab", "action");
    const factor = ctx.zoom(Number(args.tab), String(args.action));
    if (!factor) throw new Error(`STALE_REF: there is no tab t${args.tab} now (browser_tabs)`);
    return ok({ factor });
  },
};

// run carries out one app tool call (name like app_status); a failure is an
// answer too, never a throw.
async function run(name, args) {
  try {
    const tool = TOOLS[name];
    if (!tool) return fail(`this app has no action ${String(name).replace(/^app_/, "")}`);
    return await tool(args || {});
  } catch (e) {
    return fail(String((e && e.message) || e));
  }
}

module.exports = { TOOLS, run, setContext };
