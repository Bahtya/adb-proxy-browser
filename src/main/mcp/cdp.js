const IDLE_MS = 20000, BUSY_MS = 300000, LOG_KEPT = 300;
const tabs = new Map();
let _webContentsById = () => null;
const setWebContentsLookup = (fn) => { _webContentsById = fn; };
const webContentsById = (id) => _webContentsById(id);
const lookup = (id) => tabs.get(id) || null;
const forget = (id) => { const t = tabs.get(id); if (t) clearTimeout(t.idle); tabs.delete(id); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fault = (code, msg) => { const e = new Error(msg); e.code = code; return e; };

function state(wc) {
  let t = tabs.get(wc.id);
  if (!t) {
    t = {
      wc, tabId: wc.id, attached: false, attaching: null, idle: 0, refs: new Map(), keys: new Map(), next: 1, doc: "",
      logs: [], dialog: null, answer: null, chooser: null, inflight: new Map(), lastNet: 0, loading: false, reqs: 0,
      docStatus: 0, stoppedByUser: false, children: new Map(), frameOf: new Map(), worlds: new Map(), sentInput: false,
      console: false, mouse: null, lastInput: 0, typing: null, typingFailed: null, typingEnds: 0
    };
    tabs.set(wc.id, t);
    wc.debugger.on("message", (ev, method, params, sid) => onEvent(t, method, params || {}, sid));
    wc.debugger.on("detach", (ev, reason) => {
      t.attached = false; t.children.clear(); t.frameOf.clear(); t.worlds.clear();
      if (reason === "target closed") forget(t.tabId);
    });
    wc.once("destroyed", () => forget(t.tabId));
  }
  return t;
}

const DEV = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\]|.+\.localhost|.+\.test)$/i;
async function devHost(t) {
  try { const u = t.wc.getURL(); return u.startsWith("file://") || DEV.test(new URL(u).hostname); } catch { return false; }
}
const why = (m) => /Cannot access|Cannot attach/i.test(m)
  ? "this page can't be controlled (an app-internal page or a privileged one): open a web page in the tab first"
  : /Another debugger is already attached/i.test(m)
    ? "DevTools or another debugger is attached to this tab: close DevTools in it (F12), or use another tab" : m;

async function attach(wcOrId) {
  const wc = typeof wcOrId === "object" ? wcOrId : await webContentsById(wcOrId);
  if (!wc || wc.isDestroyed()) throw fault("STALE_REF", `there is no tab t${wcOrId} now: call browser_tabs for the open ones`);
  const t = state(wc);
  clearTimeout(t.idle); t.idle = setTimeout(() => detach(t.tabId), BUSY_MS); t.busy = true;
  if (t.attached) return t;
  if (!t.attaching) {
    t.attaching = (async () => {
      try { wc.debugger.attach("1.3"); } catch (e) { const m = String((e && e.message) || e); if (!/already attached/i.test(m)) throw fault("PAGE_BLOCKED", why(m)); }
      t.attached = true; t.stoppedByUser = false; t.children.clear(); t.frameOf.clear(); t.worlds.clear();
      t.console = t.console || await devHost(t);
      await Promise.all([send(t, "Page.enable"), ...(t.console ? [send(t, "Runtime.enable")] : []), send(t, "Network.enable")]);
      await send(t, "Emulation.setFocusEmulationEnabled", { enabled: true }).catch(() => {});
      await send(t, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
      await autoAttach(t);
    })().finally(() => { t.attaching = null; });
  }
  await t.attaching;
  return t;
}

async function watchConsole(t) {
  if (t.console) return false;
  t.console = true;
  await send(t, "Runtime.enable").catch(() => {});
  for (const sid of t.frameOf.keys()) send(t, "Runtime.enable", {}, sid).catch(() => {});
  return true;
}

function hold(id) {
  const t = tabs.get(id); if (!t || !t.attached || t.stoppedByUser || t.attaching) return false;
  clearTimeout(t.idle); t.idle = setTimeout(() => detach(id), BUSY_MS); t.busy = true; return true;
}
function release(id) {
  const t = tabs.get(id); if (!t || !t.attached || !t.busy || t.typing) return;
  t.busy = false; clearTimeout(t.idle); t.idle = setTimeout(() => detach(id), IDLE_MS);
}
function releaseAll() { for (const id of tabs.keys()) release(id); }

async function detach(id) {
  const t = tabs.get(id); if (!t || !t.attached) return;
  clearTimeout(t.idle);
  await send(t, "Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
  t.attached = false; try { t.wc.debugger.detach(); } catch {}
}

const autoAttach = (t, sid) => send(t, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true, filter: [{ type: "iframe", exclude: false }, { exclude: true }] }, sid).catch(() => {});
async function child(t, sid) {
  await Promise.all([...(t.console ? [send(t, "Runtime.enable", {}, sid)] : []), send(t, "Network.enable", {}, sid)]).catch(() => {});
  await autoAttach(t, sid);
}

function send(t, method, params = {}, sid) {
  if (method.startsWith("Input.")) t.sentInput = true;
  return t.wc.debugger.sendCommand(method, params, sid).catch((e) => {
    const m = String((e && e.message) || e);
    if (!sid && /Debugger is not attached|No tab with given id|detached|not attached/i.test(m)) t.attached = false;
    throw new Error(m.replace(/^\{"code":-?\d+,"message":"(.*)"\}$/, "$1"));
  });
}

const STREAMING = new Set(["EventSource", "WebSocket", "Ping", "CSPViolationReport", "Preflight"]);
function log(t, level, txt) {
  t.logs.push({ at: Date.now(), level, text: String(txt).slice(0, 2000) });
  if (t.logs.length > LOG_KEPT) t.logs.splice(0, t.logs.length - LOG_KEPT);
}

function onEvent(t, method, p, sid) {
  if (sid && method.startsWith("Page.")) return;
  const req = (id) => (sid ? sid + ":" + id : id);
  if (method === "Target.attachedToTarget" && p.targetInfo?.type === "iframe") {
    t.children.set(p.targetInfo.targetId, p.sessionId); t.frameOf.set(p.sessionId, { frame: p.targetInfo.targetId, parent: sid }); child(t, p.sessionId);
  } else if (method === "Target.detachedFromTarget") {
    const f = t.frameOf.get(p.sessionId);
    if (f) { if (t.children.get(f.frame) === p.sessionId) t.children.delete(f.frame); t.frameOf.delete(p.sessionId); }
    for (const k of t.worlds.keys()) if (k.startsWith(p.sessionId + "|")) t.worlds.delete(k);
  } else if (method === "Network.requestWillBeSent") {
    if (!STREAMING.has(p.type) && !/^data:|^blob:/.test(p.request.url)) t.inflight.set(req(p.requestId), Date.now());
    t.lastNet = Date.now(); t.reqs++;
  } else if (method === "Network.loadingFinished" || method === "Network.loadingFailed") {
    t.inflight.delete(req(p.requestId)); t.lastNet = Date.now();
    if (method === "Network.loadingFailed" && !p.canceled && p.type === "Document") log(t, "network", `failed: ${p.errorText}`);
  } else if (method === "Network.responseReceived") {
    if (p.response.status >= 400) log(t, "network", `${p.response.status} ${p.type} ${p.response.url.slice(0, 300)}`);
    if (!sid && p.type === "Document" && (!t.mainFrame || p.frameId === t.mainFrame)) t.docStatus = p.response.status;
    if (/text\/event-stream/i.test(p.response.mimeType || "")) t.inflight.delete(req(p.requestId));
  } else if (method === "Page.frameStartedLoading") { if (!p.frameId || p.frameId === t.mainFrame) t.loading = true; }
  else if (method === "Page.loadEventFired") t.loading = false;
  else if (method === "Page.frameNavigated" && !p.frame.parentId) {
    t.mainFrame = p.frame.id; t.inflight.clear();
    try { if (!t.console && (p.frame.url.startsWith("file://") || DEV.test(new URL(p.frame.url).hostname))) watchConsole(t); } catch {}
  } else if (method === "Runtime.consoleAPICalled") {
    log(t, p.type === "warning" ? "warn" : p.type, (p.args || []).map((a) => (a.value !== undefined ? String(a.value) : (a.description || a.type))).join(" "));
  } else if (method === "Runtime.exceptionThrown") {
    const d = p.exceptionDetails || {}; log(t, "error", (d.exception && d.exception.description) || d.text || "exception");
  } else if (method === "Page.javascriptDialogOpening") {
    if (t.answer) { const a = t.answer; t.answer = null; send(t, "Page.handleJavaScriptDialog", { accept: a.accept, promptText: a.promptText }).catch(() => {}); t.answered = { type: p.type, message: p.message, accept: a.accept }; }
    else t.dialog = { type: p.type, message: p.message, defaultPrompt: p.defaultPrompt };
  } else if (method === "Page.javascriptDialogClosed") t.dialog = null;
  else if (method === "Page.fileChooserOpened" && t.chooser) t.chooser(p);
}

const WATCH = `(()=>{if(!window.__apbWatch){const w=window.__apbWatch={n:0,at:0};new MutationObserver(r=>{w.n+=r.length;w.at=Date.now();}).observe(document,{subtree:true,childList:true,attributes:true,characterData:true});}const w=window.__apbWatch;return[w.n,w.at?Date.now()-w.at:1e9];})()`;
const STALE_WORLD = /Cannot find context|context with specified id|Execution context was destroyed|Inspected target navigated/i;

async function mainFrame(t) {
  if (!t.mainFrame) try { t.mainFrame = (await send(t, "Page.getFrameTree")).frameTree.frame.id; } catch {}
  return t.mainFrame;
}
async function world(t, frame, sid) {
  if (!frame) frame = sid ? t.frameOf.get(sid)?.frame : await mainFrame(t);
  if (!frame) throw new Error("the page has no frame to read");
  const k = (sid || "") + "|" + frame;
  let ctx = t.worlds.get(k);
  if (!ctx) { ctx = (await send(t, "Page.createIsolatedWorld", { frameId: frame, worldName: "adb-proxy-browser" }, sid)).executionContextId; t.worlds.set(k, ctx); }
  return ctx;
}
async function inWorld(t, where, fn) {
  for (let i = 0; ; i++) {
    let ctx;
    try { ctx = await world(t, where.frame, where.sid); return await fn(ctx); }
    catch (e) {
      if (i > 0 || !STALE_WORLD.test(String((e && e.message) || e))) throw e;
      if (where.frame) t.worlds.delete((where.sid || "") + "|" + where.frame);
      else for (const [k, v] of t.worlds) if (v === ctx) t.worlds.delete(k);
      if (!where.frame && !where.sid) t.mainFrame = null;
    }
  }
}
const read = (t, expression, where = {}) => inWorld(t, where, async (contextId) => {
  const r = await send(t, "Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }, where.sid);
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
  return r.result.value;
});
const evaluate = (t, expression, objectGroup, where = {}) => inWorld(t, where, async (contextId) => (await send(t, "Runtime.evaluate", { expression, contextId, objectGroup }, where.sid)).result);
const resolve = (t, backendNodeId, where = {}, objectGroup = "apb-act") => inWorld(t, where, async (executionContextId) => (await send(t, "DOM.resolveNode", { backendNodeId, objectGroup, executionContextId }, where.sid)).object);
async function watch(t, frame, sid) { try { const v = await read(t, WATCH, { frame, sid }); return Array.isArray(v) ? v : null; } catch { return null; } }

async function settle(t, bound = 2500, quiet = 400, frames = []) {
  const end = Date.now() + bound, watched = [{}, ...frames.filter((f) => f && (f.frame || f.sid))];
  await sleep(60);
  while (Date.now() < end) {
    const now = Date.now();
    for (const [id, at] of t.inflight) if (now - at > 10000) t.inflight.delete(id);
    if (!t.loading && t.inflight.size === 0 && now - t.lastNet >= quiet) {
      if ((await Promise.all(watched.map((f) => watch(t, f.frame, f.sid)))).every((r) => !r || r[1] >= quiet)) return;
    }
    await sleep(80);
  }
}
async function waitLoad(t, bound = 30000) {
  const end = Date.now() + bound; await sleep(100);
  while (Date.now() < end) {
    if (!t.loading) try { const v = await read(t, "document.readyState"); if (v === "complete" || v === "interactive") return true; } catch {}
    await sleep(150);
  }
  return false;
}

module.exports = { state, lookup, forget, attach, hold, release, releaseAll, detach, fault, send, watchConsole, read, evaluate, resolve, watch, settle, waitLoad, sleep, setWebContentsLookup };
