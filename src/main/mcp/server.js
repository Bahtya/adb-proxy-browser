// An MCP server over Streamable HTTP on localhost, inside the app: two tools,
// `browser` (the pages in the app's tabs, as Magpie's browser extension serves
// them) and `app` (the app itself, for debugging). No SDK, no gateway: JSON-RPC 2.0
// over POST /mcp, one JSON answer per request.
//
//   claude mcp add --transport http adb-proxy-browser http://127.0.0.1:8787/mcp
const http = require("http");

const browser = require("./tools");
const app = require("./app");
const { isStrictLoopback, createLockError } = require("../network-lock");

const INSTRUCTIONS = `Two tools, one address, for the ADB Proxy Browser app (a browser whose traffic goes through the phone's proxy over adb).

browser: act in the app's tabs as Magpie's browser tool does. Each session works in a tab of its own (a new one behind the user's); browser_tabs names or opens one, and every action answers with the page after it as an accessibility snapshot whose elements carry refs (e12) that the next action uses. Take a snapshot before acting when the page may have changed.

app: look into and operate the app itself: status (tunnel, devices, probe), config_get/set, connect/disconnect/probe, adb (raw adb args), terminal_list/create/write/read/close (adb shell / SSH sessions; output read back with terminal_read), downloads, log_tail, eval_host (JavaScript in the app's own renderer, where state, tabManager and terminalPanel are in scope), screenshot (the app window), devtools (F12 for a tab), zoom.`;

const BROWSER_ACTIONS = {
  tabs: "list tabs; new (url?, front?) opens one, select (tab) goes to one, close (tab) closes one",
  navigate: "url (or url: back|forward|reload)",
  snapshot: "the page as text with refs; interactive: true for only what can be acted on, ref to read one part, maxChars",
  click: "ref (button?, double?, modifiers?)",
  hover: "ref",
  type: "ref, text, submit? (Enter after), clear? (default true)",
  press: "key (a name like Enter, Escape, ArrowDown, F5 or a chord like Control+a), ref? to focus first",
  select: "ref, values (or value)",
  scroll: "direction? (down|up|left|right), amount? px, ref? to scroll to/over an element",
  drag: "from, to (refs)",
  upload: "ref, paths (full paths on this computer)",
  wait: "text? | textGone? | url? | seconds, timeout? (default 10, max 60)",
  screenshot: "png?, ref?, fullPage?",
  evaluate: "script (an expression or a function, run in the page), ref? to pass the element",
  text: "the page's visible text, maxChars?",
  console: "level? (errors|network), limit?; read from the first call on",
  dialog: "accept? (default true), promptText?",
};

// every parameter any browser action takes, with its type
const BROWSER_PARAMS = {
  tab: "string", url: "string", go: "string", front: "boolean", ref: "string", from: "string", to: "string",
  text: "string", textGone: "string", submit: "boolean", clear: "boolean", key: "string", button: "string",
  double: "boolean", modifiers: "array", values: "array", value: "string", direction: "string", amount: "number",
  paths: "array", seconds: "number", timeout: "number", png: "boolean", fullPage: "boolean", script: "string",
  maxChars: "number", interactive: "boolean", level: "string", limit: "number", accept: "boolean", promptText: "string",
};

const APP_ACTIONS = {
  status: "version, tunnel state, config, devices, terminals, downloads (and a tunnel probe when connected)",
  config_get: "the persisted settings",
  config_set: "settings to merge and persist, e.g. {localPort: 7891, proxyType: \"socks5\", deviceId: \"\"}",
  connect: "open the tunnel (optionally with new settings)",
  disconnect: "close the tunnel (browser is network-locked until reconnected)",
  probe: "is the forward alive and the phone's proxy answering",
  adb: "args: raw adb arguments, e.g. [\"forward\", \"--list\"] or [\"shell\", \"dumpsys\", \"battery\"]",
  terminal_list: "live adb shell / SSH sessions",
  terminal_create: "mode: adb|ssh (+ username, password, localPort, remotePort for ssh)",
  terminal_write: "id, data (write to a session's shell)",
  terminal_read: "id, chars? (default 4000): the session's recent output",
  terminal_close: "id",
  downloads: "the download list",
  download_remove: "id, deleteFile?",
  log_tail: "lines? (default 200): the app's log file",
  eval_host: "script: an expression or function run in the app's own renderer (state, tabManager, terminalPanel in scope)",
  screenshot: "the app window (png)",
  devtools: "tab? (a tab's webContents id): toggle DevTools for a tab, or the app's own",
  zoom: "tab, action: in|out|reset",
};

function browserTool() {
  const props = {
    action: { type: "string", enum: Object.keys(BROWSER_ACTIONS), description: Object.entries(BROWSER_ACTIONS).map(([k, v]) => `${k}: ${v}`).join("\n") },
  };
  for (const [k, type] of Object.entries(BROWSER_PARAMS)) {
    props[k] = { type, description: `for the actions that take it (see action)` };
  }
  props.modifiers.items = { type: "string" };
  props.values.items = { type: "string" };
  props.paths.items = { type: "string" };
  return {
    name: "browser",
    title: "Browser",
    description: "Use the app's browser: its tabs and pages, as an agent reads and acts in them. Start with action: tabs, then snapshot, then act with refs from the snapshot. Every action answers with the page after it.",
    inputSchema: { type: "object", properties: props, required: ["action"] },
  };
}

function appTool() {
  return {
    name: "app",
    title: "ADB Proxy Browser",
    description: "Look into and operate this app itself: the adb tunnel and its settings, terminal sessions, downloads, logs, and JavaScript in the app's own renderer. For debugging the app from an agent.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: Object.keys(APP_ACTIONS), description: Object.entries(APP_ACTIONS).map(([k, v]) => `${k}: ${v}`).join("\n") },
        args: { type: "array", items: { type: "string" }, description: "for adb" },
        id: { type: "string", description: "terminal session id / download id" },
        data: { type: "string", description: "for terminal_write" },
        chars: { type: "number", description: "for terminal_read" },
        lines: { type: "number", description: "for log_tail" },
        script: { type: "string", description: "for eval_host" },
        tab: { type: "string", description: "for devtools / zoom" },
        deleteFile: { type: "boolean", description: "for download_remove" },
        mode: { type: "string", enum: ["adb", "ssh"], description: "for terminal_create" },
        username: { type: "string" }, password: { type: "string" }, localPort: { type: "number" }, remotePort: { type: "number" },
        // config_set / connect take the settings themselves
        localPort: { type: "number" }, remotePort: { type: "number" }, proxyType: { type: "string", enum: ["http", "socks5"] },
        deviceId: { type: "string" }, sshPort: { type: "number" }, sshRemotePort: { type: "number" }, wireDropPort: { type: "number" }, language: { type: "string", enum: ["zh", "en"] },
      },
      required: ["action"],
    },
  };
}

// unfold turns {action: "click", ref: "e3"} into ("browser_click", {ref: "e3"})
function unfold(name, args) {
  const { action, ...rest } = args || {};
  if (typeof action !== "string" || !action) throw new Error(`BAD_ARGS: action is needed (one of ${Object.keys(name === "browser" ? BROWSER_ACTIONS : APP_ACTIONS).join(", ")})`);
  return [`${name}_${action.replace(/[^a-z_]/gi, "").toLowerCase()}`, rest];
}

function sessionOf(req) {
  const h = req.headers;
  return String(h["mcp-session-id"] || h["x-session-id"] || "default").slice(0, 64);
}

// handle is one JSON-RPC message → an answer object (or null for a notification)
async function handle(msg, session) {
  if (msg.method === "initialize") {
    return {
      protocolVersion: (msg.params && msg.params.protocolVersion) || "2025-03-26",
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "adb-proxy-browser", title: "ADB Proxy Browser", version: (process.env.APPB_VERSION || "dev") },
      instructions: INSTRUCTIONS,
    };
  }
  if (msg.method === "ping") return {};
  if (msg.method === "tools/list") return { tools: [browserTool(), appTool()] };
  if (msg.method === "tools/call") {
    const name = msg.params && msg.params.name;
    const args = (msg.params && msg.params.arguments) || {};
    if (name === "browser") {
      let tool, rest;
      try {
        [tool, rest] = unfold("browser", args);
      } catch (e) {
        return { content: [{ type: "text", text: String(e.message) }], isError: true };
      }
      return browser.run(tool, session, rest);
    }
    if (name === "app") {
      let tool, rest;
      try {
        [tool, rest] = unfold("app", args);
      } catch (e) {
        return { content: [{ type: "text", text: String(e.message) }], isError: true };
      }
      return app.run(tool, rest);
    }
    throw { code: -32602, message: `unknown tool ${name}` };
  }
  if (msg.method === "resources/list") return { resources: [] };
  if (msg.method === "prompts/list") return { prompts: [] };
  throw { code: -32601, message: `method not found: ${msg.method}` };
}

function createMcpServer({ version }) {
  process.env.APPB_VERSION = version;
  let server = null;
  let origin = "";

  async function start(port, host = "127.0.0.1") {
    if (server) return origin;
    if (!isStrictLoopback(host)) {
      throw createLockError(`MCP server host "${host}" is prohibited; only 127.0.0.1 is allowed`);
    }
    server = http.createServer((req, res) => {
      const url = req.url.split("?")[0];
      const send = (status, body, type) => {
        res.writeHead(status, { "content-type": type || "application/json", "cache-control": "no-store" });
        res.end(body);
      };
      if (req.method === "GET" && (url === "/" || url === "/status")) {
        return send(200, JSON.stringify({ name: "adb-proxy-browser", mcp: "/mcp", version: version || "dev" }));
      }
      if (url !== "/mcp") return send(404, JSON.stringify({ error: "not found; the MCP endpoint is /mcp" }));
      if (req.method === "DELETE") { res.writeHead(200); return res.end(); }
      if (req.method !== "POST") return send(405, JSON.stringify({ jsonrpc: "2.0", error: { code: -32601, message: "POST JSON-RPC messages here (Streamable HTTP); this server sends no streams" }, id: null }));

      let body = "";
      req.on("data", (chunk) => { body += chunk; if (body.length > 4 << 20) req.destroy(); });
      req.on("end", async () => {
        let msg;
        try {
          msg = JSON.parse(body);
        } catch (e) {
          return send(400, JSON.stringify({ jsonrpc: "2.0", error: { code: -32700, message: "parse error" }, id: null }));
        }
        // a batch is an array of messages
        const batch = Array.isArray(msg) ? msg : [msg];
        if (batch.some((m) => !m || typeof m.method !== "string")) {
          return send(400, JSON.stringify({ jsonrpc: "2.0", error: { code: -32600, message: "invalid request" }, id: null }));
        }
        const session = sessionOf(req);
        const answers = [];
        for (const m of batch) {
          if (m.id === undefined || m.id === null) continue; // a notification: no answer
          try {
            const result = await handle(m, session);
            answers.push({ jsonrpc: "2.0", id: m.id, result });
          } catch (e) {
            const err = (e && typeof e.code === "number") ? e : { code: -32603, message: String((e && e.message) || e) };
            answers.push({ jsonrpc: "2.0", id: m.id, error: err });
          }
        }
        if (!answers.length) { res.writeHead(202); return res.end(); }
        const out = batch.length === 1 ? answers[0] : answers;
        const headers = { "content-type": "application/json", "cache-control": "no-store" };
        if (session === "default" && batch.some((m) => m.method === "initialize")) headers["mcp-session-id"] = `s-${Date.now().toString(36)}`;
        res.writeHead(200, headers);
        res.end(JSON.stringify(out));
      });
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, host, resolve);
    });
    origin = `http://${host}:${server.address().port}`;
    return origin;
  }

  async function stop() {
    if (!server) return;
    const s = server;
    server = null;
    origin = "";
    await new Promise((resolve) => {
      // Electron 28 runs Node 18, whose close() waits for idle keep-alive connections
      if (typeof s.closeAllConnections === "function") s.closeAllConnections();
      s.close(() => resolve());
    });
  }

  return { start, stop, get origin() { return origin; }, get listening() { return !!server; } };
}

module.exports = { createMcpServer, handle, unfold, browserTool, appTool };
