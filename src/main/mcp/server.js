const http = require("http");
const browser = require("./tools");
const app = require("./app");
const { isStrictLoopback, createLockError } = require("../network-lock");

const INSTRUCTIONS = `Two tools, one address, for the ADB Proxy Browser app.\nbrowser: act in the app's tabs; every action answers with an accessibility snapshot carrying refs (e12).\napp: inspect and control tunnel, config, adb, terminal sessions, downloads, logs, eval_host, screenshot, devtools, zoom.`;
const BROWSER_ACTIONS = {
  tabs: "list tabs; new (url?, front?), select (tab), close (tab)", navigate: "url (or back|forward|reload)",
  snapshot: "accessibility snapshot with refs; interactive?, ref?, maxChars?", click: "ref (button?, double?, modifiers?)",
  hover: "ref", type: "ref, text, submit?, clear?", press: "key (e.g. Enter, Control+a), ref?",
  select: "ref, values (or value)", scroll: "direction? (down|up|left|right), amount?, ref?", drag: "from, to (refs)",
  upload: "ref, paths", wait: "text? | textGone? | url? | seconds, timeout?", screenshot: "png?, ref?, fullPage?",
  evaluate: "script, ref?", text: "visible text, maxChars?", console: "level? (errors|network), limit?", dialog: "accept?, promptText?"
};
const BROWSER_PARAMS = { tab: "string", url: "string", go: "string", front: "boolean", ref: "string", from: "string", to: "string", text: "string", textGone: "string", submit: "boolean", clear: "boolean", key: "string", button: "string", double: "boolean", modifiers: "array", values: "array", value: "string", direction: "string", amount: "number", paths: "array", seconds: "number", timeout: "number", png: "boolean", fullPage: "boolean", script: "string", maxChars: "number", interactive: "boolean", level: "string", limit: "number", accept: "boolean", promptText: "string" };
const APP_ACTIONS = {
  status: "version, tunnel state, config, devices, terminals, downloads, probe", config_get: "persisted settings",
  config_set: "merge and persist settings", connect: "open tunnel", disconnect: "close tunnel", probe: "check tunnel and phone proxy",
  adb: "args: raw adb arguments", terminal_list: "list shell sessions", terminal_create: "mode: adb|ssh (+ ssh creds/ports)",
  terminal_write: "id, data", terminal_read: "id, chars?", terminal_close: "id", downloads: "list downloads",
  download_remove: "id, deleteFile?", log_tail: "lines?", eval_host: "script in host renderer",
  screenshot: "app window png", devtools: "tab?", zoom: "tab, action: in|out|reset"
};

function browserTool() {
  const props = { action: { type: "string", enum: Object.keys(BROWSER_ACTIONS), description: Object.entries(BROWSER_ACTIONS).map(([k, v]) => `${k}: ${v}`).join("\n") } };
  for (const [k, type] of Object.entries(BROWSER_PARAMS)) props[k] = { type, description: "action parameter" };
  props.modifiers.items = props.values.items = props.paths.items = { type: "string" };
  return { name: "browser", title: "Browser", description: "Control browser tabs and pages via accessibility snapshots.", inputSchema: { type: "object", properties: props, required: ["action"] } };
}

function appTool() {
  return {
    name: "app", title: "ADB Proxy Browser", description: "Inspect and operate ADB tunnel, terminals, downloads, logs, and host UI.",
    inputSchema: {
      type: "object", required: ["action"],
      properties: {
        action: { type: "string", enum: Object.keys(APP_ACTIONS), description: Object.entries(APP_ACTIONS).map(([k, v]) => `${k}: ${v}`).join("\n") },
        args: { type: "array", items: { type: "string" } }, id: { type: "string" }, data: { type: "string" }, chars: { type: "number" },
        lines: { type: "number" }, script: { type: "string" }, tab: { type: "string" }, deleteFile: { type: "boolean" },
        mode: { type: "string", enum: ["adb", "ssh"] }, username: { type: "string" }, password: { type: "string" },
        localPort: { type: "number" }, remotePort: { type: "number" }, proxyType: { type: "string", enum: ["http", "socks5"] },
        deviceId: { type: "string" }, sshPort: { type: "number" }, sshRemotePort: { type: "number" },
        wireDropPort: { type: "number" }, language: { type: "string", enum: ["zh", "en"] }
      }
    }
  };
}

function unfold(name, args) {
  const { action, ...rest } = args || {};
  if (typeof action !== "string" || !action) throw new Error(`BAD_ARGS: action is needed (one of ${Object.keys(name === "browser" ? BROWSER_ACTIONS : APP_ACTIONS).join(", ")})`);
  return [`${name}_${action.replace(/[^a-z_]/gi, "").toLowerCase()}`, rest];
}

const sessionOf = (req) => String(req.headers["mcp-session-id"] || req.headers["x-session-id"] || "default").slice(0, 64);

async function handle(msg, session) {
  if (msg.method === "initialize") {
    return { protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "adb-proxy-browser", title: "ADB Proxy Browser", version: process.env.APPB_VERSION || "dev" }, instructions: INSTRUCTIONS };
  }
  if (msg.method === "ping") return {};
  if (msg.method === "tools/list") return { tools: [browserTool(), appTool()] };
  if (msg.method === "tools/call") {
    const name = msg.params && msg.params.name, args = (msg.params && msg.params.arguments) || {};
    if (name === "browser" || name === "app") {
      try { const [tool, rest] = unfold(name, args); return name === "browser" ? browser.run(tool, session, rest) : app.run(tool, rest); }
      catch (e) { return { content: [{ type: "text", text: String(e.message) }], isError: true }; }
    }
    throw { code: -32602, message: `unknown tool ${name}` };
  }
  if (msg.method === "resources/list") return { resources: [] };
  if (msg.method === "prompts/list") return { prompts: [] };
  throw { code: -32601, message: `method not found: ${msg.method}` };
}

function createMcpServer({ version }) {
  process.env.APPB_VERSION = version;
  let server = null, origin = "";
  async function start(port, host = "127.0.0.1") {
    if (server) return origin;
    if (!isStrictLoopback(host)) throw createLockError(`MCP server host "${host}" is prohibited; only 127.0.0.1 is allowed`);
    server = http.createServer((req, res) => {
      const url = req.url.split("?")[0];
      const send = (st, body) => { res.writeHead(st, { "content-type": "application/json", "cache-control": "no-store" }); res.end(body); };
      if (req.method === "GET" && (url === "/" || url === "/status")) return send(200, JSON.stringify({ name: "adb-proxy-browser", mcp: "/mcp", version: version || "dev" }));
      if (url !== "/mcp") return send(404, JSON.stringify({ error: "not found; the MCP endpoint is /mcp" }));
      if (req.method === "DELETE") { res.writeHead(200); return res.end(); }
      if (req.method !== "POST") return send(405, JSON.stringify({ jsonrpc: "2.0", error: { code: -32601, message: "POST JSON-RPC messages here" }, id: null }));
      let body = "";
      req.on("data", (c) => { body += c; if (body.length > 4 << 20) req.destroy(); });
      req.on("end", async () => {
        let msg; try { msg = JSON.parse(body); } catch { return send(400, JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "parse error" }, id: null })); }
        const batch = Array.isArray(msg) ? msg : [msg];
        if (batch.some((m) => !m || typeof m.method !== "string")) return send(400, JSON.stringify({ jsonrpc: "2.0", error: { code: -32600, message: "invalid request" }, id: null }));
        const session = sessionOf(req), answers = [];
        for (const m of batch) {
          if (m.id === undefined || m.id === null) continue;
          try { answers.push({ jsonrpc: "2.0", id: m.id, result: await handle(m, session) }); }
          catch (e) { answers.push({ jsonrpc: "2.0", id: m.id, error: (e && typeof e.code === "number") ? e : { code: -32603, message: String((e && e.message) || e) } }); }
        }
        if (!answers.length) { res.writeHead(202); return res.end(); }
        const headers = { "content-type": "application/json", "cache-control": "no-store" };
        if (session === "default" && batch.some((m) => m.method === "initialize")) headers["mcp-session-id"] = `s-${Date.now().toString(36)}`;
        res.writeHead(200, headers);
        res.end(JSON.stringify(batch.length === 1 ? answers[0] : answers));
      });
    });
    await new Promise((res, rej) => { server.once("error", rej); server.listen(port, host, res); });
    origin = `http://${host}:${server.address().port}`;
    return origin;
  }
  async function stop() {
    if (!server) return;
    const s = server; server = null; origin = "";
    await new Promise((r) => { if (typeof s.closeAllConnections === "function") s.closeAllConnections(); s.close(() => r()); });
  }
  return { start, stop, get origin() { return origin; }, get listening() { return !!server; } };
}

module.exports = { createMcpServer, handle, unfold, browserTool, appTool };
