// The browser tool's actions, carried out in the app's own webview tabs with the
// DevTools protocol. Adapted from Magpie's browser extension (MIT, yetone/magpie):
// each agent session works in a tab of its own (a new one behind the user's), a
// session names a tab to go to it, and every action answers with the page after it.
const { attach, fault, read, release, releaseAll, send, settle, sleep, waitLoad, watch, watchConsole } = require("./cdp");
const { find, take } = require("./snapshot");
const { press: keyPress } = require("./keys");
const human = require("./human");

const ACT_SNAPSHOT_MAX = 30000;
// how long browser_type waits for its typing before it answers
const TYPE_WAIT_MS = 40000;
// how long a call waits for typing still going on in its tab
const TYPING_WAIT_MS = 60000;

// ---- tabs: the renderer's tab list, through an adapter index.js sets ----
//
//   list()                  → [{ id, url, title, active }]   (id = webContents id)
//   create(url, { active }) → { id, url, title }
//   select(id), close(id)   → boolean
let tabs = null;
function setTabs(adapter) {
  tabs = adapter;
}

const sessions = new Map(); // session → tab id

function endSession(session) {
  sessions.delete(session);
}

function tabArg(v) {
  if (v === undefined || v === null || v === "") return null;
  const m = /^t?(\d+)$/i.exec(String(v).trim());
  if (!m) throw fault("BAD_ARGS", `"${v}" isn't a tab: tabs look like t123, from browser_tabs`);
  return Number(m[1]);
}

// the tab a call works in: the one it names, else the session's, else a new
// tab of the session's own, behind the user's.
async function tabFor(session, args) {
  const named = tabArg(args.tab);
  const all = await tabs.list();
  if (named !== null) {
    if (!all.some((t) => t.id === named)) throw fault("BAD_ARGS", `there is no tab t${named} now: call browser_tabs for the open ones`);
    sessions.set(session, named);
    return named;
  }
  const had = sessions.get(session);
  if (had !== undefined && all.some((t) => t.id === had)) return had;
  const created = await tabs.create("about:blank", { active: false });
  sessions.set(session, created.id);
  return created.id;
}

// ---- running a call ------------------------------------------------------

const text = (s) => ({ type: "text", text: s });
const fail = (s) => ({ content: [text(s)], isError: true });

// what each kind of failure means for trying again, said after it
const AFTER = {
  STALE_REF: "Take a snapshot and use a ref from it.",
  AMBIGUOUS: "Take a snapshot and pick one.",
  UNACTIONABLE: "The same call fails the same way until the page changes.",
  BAD_ARGS: "Fix the arguments; the call did nothing.",
  WAIT_TIMEOUT: "The page may still be working: wait again, or take a snapshot to see where it is.",
  SITE_REFUSED: "The site turned the browser away. Don't try again at once: tell the user, who may need to sign in or wait.",
  LOAD_FAILED: "The address didn't load: check it, or the tunnel.",
  PAGE_BLOCKED: "Nothing works in this tab until that changes: use another tab.",
  SCREENSHOT_FAILED: "Go on without the picture: take a snapshot to read the page.",
  OUTCOME_UNKNOWN: "It may or may not have happened: take a snapshot to see before doing it again, since a form or a purchase could go twice.",
};
const GONE = /Execution context was destroyed|Cannot find context|Inspected target navigated or closed|Target closed|No node with given id|Could not find node|Node with given id does not belong/i;

// failure answers with the kind of failure first (STALE_REF: …) and what
// it means for trying again
function failure(e) {
  const m = String((e && e.message) || e);
  const code = (e && e.code) || (GONE.test(m) ? "STALE_REF" : "");
  if (!code) return fail(m);
  const after = AFTER[code] || "";
  return fail(`${code}: ${m}${after && !m.includes(after) ? "\n" + after : ""}`);
}

// what a call is told before its answer: session → text
const said = new Map();

// calls running now: tabs are let go only once none is
let running = 0;

// run carries out one tool call (name like browser_click) and answers MCP
// content; a failure is an answer too, never a throw.
async function run(name, session, args) {
  running++;
  try {
    const tool = TOOLS[name];
    if (!tool) return fail(`this app has no browser action ${String(name).replace(/^browser_/, "")}`);
    session = session || "default";
    said.delete(session);
    const r = await tool(session, args || {});
    const note = said.get(session);
    if (note) {
      said.delete(session);
      const first = r.content && r.content.find((c) => c.type === "text");
      if (first) first.text = note + "\n\n" + first.text;
      else (r.content = r.content || []).unshift(text(note));
    }
    return r;
  } catch (e) {
    return failure(e);
  } finally {
    if (--running === 0) releaseAll();
  }
}

async function ready(session, args) {
  const tabId = await tabFor(session, args);
  const t = await attach(tabId);
  if (t.typing) {
    await Promise.race([t.typing, sleep(TYPING_WAIT_MS)]);
    if (t.typing) throw fault("BUSY", `still typing in this tab, about ${Math.max(1, Math.ceil((t.typingEnds - Date.now()) / 1000))}s more: call again then`);
  }
  if (t.typingFailed) {
    const why = t.typingFailed;
    t.typingFailed = null;
    throw fault("TYPING_FAILED", `the typing the last browser_type went on with stopped: ${why}. Take a snapshot to see what went in.`);
  }
  t.by = session; // whose call this is: act moves that session on to a tab it opens
  return t;
}

async function head(t) {
  return `Tab t${t.tabId}: ${t.wc.getTitle() || "(untitled)"} — ${t.wc.getURL()}`;
}

async function page(t, max = ACT_SNAPSHOT_MAX, opts = {}) {
  const s = await take(t, { maxChars: max, ...opts });
  return `${await head(t)}\n${s.count} refs\n\n${s.text || "(the page shows nothing)"}`;
}

function notices(t) {
  const out = [];
  if (t.answered) {
    out.push(`A ${t.answered.type} dialog ("${t.answered.message}") was ${t.answered.accept ? "accepted" : "dismissed"} as asked.`);
    t.answered = null;
  }
  if (t.dialog) out.push(`A ${t.dialog.type} dialog is open: "${t.dialog.message}". Answer it with browser_dialog before anything else.`);
  return out;
}

const dialogOpen = (t) => fail("DIALOG_OPEN: " + notices(t).join("\n"));

// roles a click is for: one that changes nothing on the page did nothing
// a reader can see (a checkbox's tick is no change to the document)
const PRESSES = new Set(["button", "link", "clickable", "menuitem", "tab", "treeitem", "PopUpButton", "DisclosureTriangle"]);

// look is what a click can be seen to change: the address, the page's
// scroll, its requests and its document (the element's frame and the main
// one); null where a part can't be read
async function look(t, el) {
  const scroll = await read(t, "scrollX + ',' + scrollY").catch(() => null);
  const doc = [await watch(t)];
  if (el && (el.sid || el.frame)) doc.push(await watch(t, el.frame, el.sid));
  return { url: t.wc.getURL(), scroll, reqs: t.reqs, doc: doc.map((d) => (d ? d[0] : null)) };
}

// act runs an action, waits for the page to settle and answers with what
// happened and the page after it. A dialog the action opens stops the
// page; it is reported rather than waited on. A tab the action opens
// becomes the session's.
async function act(t, what, fn, el = null, press = false) {
  if (t.dialog) return dialogOpen(t);
  const before = new Set((await tabs.list()).map((x) => x.id));
  const was = press ? await look(t, el) : null;
  await human.pace(t);
  t.sentInput = false;
  let saidText;
  let over = false;
  try {
    const p = fn().finally(() => { over = true; });
    p.catch(() => {});
    // a dialog opening mid-action is reported at once; otherwise this ends with the action
    saidText = await Promise.race([
      p,
      (async () => { while (!t.dialog && !over) await sleep(100); return ""; })(),
    ]);
  } catch (e) {
    // the page went away under an action already under way: what it did
    // isn't known
    if (t.sentInput && !e.code) throw fault("OUTCOME_UNKNOWN", `${what.replace(/\.$/, "")} was under way when the page changed (${String(e.message || e).slice(0, 200)})`);
    throw e;
  } finally {
    human.done(t);
  }
  if (!t.dialog) await settle(t, 2500, 400, el ? [el] : []);
  const out = [];
  out.push(saidText || what);
  out.push(...notices(t));
  if (t.dialog) return { content: [text(out.join("\n"))] };
  const opened = (await tabs.list()).find((x) => !before.has(x.id));
  if (opened) {
    // a link that opened a new tab: the agent goes on in it
    if (t.by) sessions.set(t.by, opened.id);
    const nt = await attach(opened.id);
    await waitLoad(nt, 15000);
    await settle(nt);
    out.push(`It opened a new tab, t${opened.id}; calls now go to it (browser_tabs select to go back).`);
    out.push("", await page(nt));
    return { content: [text(out.join("\n"))] };
  }
  if (was && !t.answered) {
    const now = await look(t, el);
    const same = now.url === was.url && now.scroll === was.scroll && now.reqs === was.reqs &&
      now.doc.every((d, i) => d !== null && was.doc[i] !== null && d === was.doc[i]);
    if (same) out.push("NO_EFFECT: nothing on the page changed after it: no new content, no request, no new address. It may not have worked, or it acts out of sight (a copy to the clipboard). Check with a screenshot before trying again, and never press a send, buy or post button a second time to see.");
  }
  out.push("", await page(t));
  return { content: [text(out.join("\n"))] };
}

// point is where to click an element: the middle of its first box that
// isn't covered by something else, scrolled into view
async function point(t, el) {
  if (el.sid) await reveal(t, el.sid);
  await send(t, "DOM.scrollIntoViewIfNeeded", { backendNodeId: el.backend }, el.sid).catch(() => {});
  const off = await offset(t, el.sid);
  let quads;
  try {
    quads = (await send(t, "DOM.getContentQuads", { backendNodeId: el.backend }, el.sid)).quads;
  } catch {
    quads = [];
  }
  if (!quads.length) throw fault("UNACTIONABLE", `${el.ref} (${el.role} "${el.name}") has no box on the page (hidden or collapsed): open what holds it first, or take a snapshot`);
  const q = quads[0];
  const xs = [q[0], q[2], q[4], q[6]], ys = [q[1], q[3], q[5], q[7]];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  // somewhere near the middle, as a person aims, then other spots when
  // something covers it
  const a = human.aim(x0, y0, x1, y1);
  const tries = [[(a.x - x0) / (x1 - x0 || 1), (a.y - y0) / (y1 - y0 || 1)], [0.5, 0.5], [0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.2], [0.8, 0.8]];
  let cover = "";
  for (const [fx, fy] of tries) {
    const x = x0 + (x1 - x0) * fx, y = y0 + (y1 - y0) * fy;
    const r = await send(t, "Runtime.callFunctionOn", {
      objectId: el.objectId,
      functionDeclaration: `function(x, y) {
        if (this.ownerDocument.defaultView !== window.top) return "";
        const e = document.elementFromPoint(x, y);
        if (!e) return "outside";
        if (e === this || this.contains(e) || (e.shadowRoot && e.contains(this))) return "";
        let r = e; while (r && r.shadowRoot && r !== this) { const d = r.shadowRoot.elementFromPoint(x, y); if (!d || d === r) break; r = d; if (r === this || this.contains(r)) return ""; }
        if (this.contains && e.contains(this) && getComputedStyle(e).pointerEvents !== "none" && e.tagName === "LABEL") return "";
        const s = (e.innerText || e.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ").slice(0, 60);
        return "<" + e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + (e.className && typeof e.className === "string" ? "." + e.className.trim().split(/\\s+/).slice(0, 2).join(".") : "") + ">" + (s ? " \\"" + s + "\\"" : "");
      }`,
      arguments: [{ value: x }, { value: y }],
      returnByValue: true,
    }, el.sid).catch(() => ({ result: { value: "" } }));
    const v = r.result.value;
    // the mouse goes to the tab, in the page's own coordinates
    if (!v) return { x: x + off.x, y: y + off.y };
    if (v !== "outside") cover = v;
  }
  if (cover) throw fault("UNACTIONABLE", `${el.ref} (${el.role} "${el.name}") is covered by ${cover}: close or move what covers it (a dialog, a cookie banner, a menu) and try again`);
  throw fault("UNACTIONABLE", `${el.ref} (${el.role} "${el.name}") is outside the window: scroll to it (browser_scroll) and try again`);
}

// reveal scrolls the frames from other sites that hold an element (its
// session sid) into view, the innermost first
async function reveal(t, sid) {
  for (let n = 0; sid && n < 8; n++) {
    const f = t.frameOf.get(sid);
    if (!f) return;
    try {
      const { backendNodeId } = await send(t, "DOM.getFrameOwner", { frameId: f.frame }, f.parent);
      await send(t, "DOM.scrollIntoViewIfNeeded", { backendNodeId }, f.parent);
    } catch {}
    sid = f.parent;
  }
}

// offset is where the document of a frame from another site (session sid)
// starts in the tab's: that frame's session measures from its own corner
async function offset(t, sid) {
  let x = 0, y = 0;
  for (let n = 0; sid && n < 8; n++) {
    const f = t.frameOf.get(sid);
    if (!f) throw fault("STALE_REF", "the frame that element was in has gone");
    const { backendNodeId } = await send(t, "DOM.getFrameOwner", { frameId: f.frame }, f.parent);
    const { model } = await send(t, "DOM.getBoxModel", { backendNodeId }, f.parent);
    x += model.content[0];
    y += model.content[1];
    sid = f.parent;
  }
  return { x, y };
}

const BUTTONS = { left: "left", right: "right", middle: "middle" };
const MODS = { Alt: 1, Control: 2, Ctrl: 2, Meta: 4, Command: 4, Cmd: 4, Shift: 8 };

async function mouse(t, x, y, opts = {}) {
  const modifiers = (opts.modifiers || []).reduce((a, m) => a | (MODS[m] || 0), 0);
  await human.click(t, x, y, { button: BUTTONS[opts.button] || "left", double: !!opts.double, modifiers });
}

async function call(t, el, fn, args = []) {
  const r = await send(t, "Runtime.callFunctionOn", {
    objectId: el.objectId, functionDeclaration: fn, arguments: args.map((value) => ({ value })),
    returnByValue: true, awaitPromise: true,
  }, el.sid);
  if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text);
  return r.result.value;
}

function need(args, ...names) {
  for (const n of names) {
    if (args[n] === undefined || args[n] === null || args[n] === "") throw fault("BAD_ARGS", `${n} is needed`);
  }
}

function withScheme(u) {
  u = String(u).trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  if (/^(localhost|127\.|\[::1\])/i.test(u)) return "http://" + u;
  return "https://" + u;
}

const TOOLS = {
  async browser_tabs(session, args) {
    const action = args.action || "list";
    if (action === "new") {
      const tab = await tabs.create(args.url ? withScheme(args.url) : "about:blank", { active: args.front !== false });
      sessions.set(session, tab.id);
      const t = await attach(tab.id);
      if (args.url) { await waitLoad(t); await settle(t); }
      return { content: [text(`Opened t${tab.id}; calls now go to it.\n\n` + (args.url ? await page(t) : await head(t)))] };
    }
    if (action === "select") {
      need(args, "tab");
      const t = await ready(session, { tab: args.tab });
      await tabs.select(t.tabId);
      return { content: [text(`Calls now go to t${t.tabId}.\n\n` + await page(t))] };
    }
    if (action === "close") {
      const id = args.tab ? tabArg(args.tab) : sessions.get(session);
      if (id === undefined || id === null) throw fault("BAD_ARGS", "tab is needed");
      if (!(await tabs.close(id))) throw fault("BAD_ARGS", `there is no tab t${id} now`);
      if (sessions.get(session) === id) sessions.delete(session);
      return { content: [text(`Closed t${id}.`)] };
    }
    const all = await tabs.list();
    const mine = sessions.get(session);
    const lines = all.map((x) => `${x.id === mine ? "*" : x.active ? "+" : " "} t${x.id} ${x.title ? JSON.stringify(String(x.title).slice(0, 100)) : ""} ${x.url ? String(x.url).slice(0, 200) : ""}`);
    return { content: [text(`${all.length} tabs (* is the one calls go to, + the one shown):\n` + lines.join("\n"))] };
  },

  async browser_navigate(session, args) {
    const t = await ready(session, args);
    const go = args.go || (["back", "forward", "reload"].includes(args.url) ? args.url : "");
    let saidText;
    if (go === "reload") {
      await send(t, "Page.reload", {});
      saidText = "Reloaded.";
    } else if (go === "back" || go === "forward") {
      const h = await send(t, "Page.getNavigationHistory");
      const e = h.entries[h.currentIndex + (go === "back" ? -1 : 1)];
      if (!e) throw fault("BAD_ARGS", `there is no page to go ${go} to`);
      await send(t, "Page.navigateToHistoryEntry", { entryId: e.id });
      saidText = `Went ${go} to ${e.url}.`;
    } else {
      need(args, "url");
      const url = withScheme(args.url);
      t.loading = true;
      t.docStatus = 0;
      const r = await send(t, "Page.navigate", { url });
      if (r.errorText) { t.loading = false; throw fault("LOAD_FAILED", `${url} didn't load: ${r.errorText}`); }
      saidText = `Opened ${url}.`;
    }
    const loaded = await waitLoad(t);
    await settle(t);
    if (!loaded) saidText += " (It is still loading after 30s.)";
    const out = [saidText, ...notices(t), "", await page(t)].join("\n");
    // a sign-in wall, a bot check or a rate limit: the page shown is the
    // site's refusal, not what was asked for
    if (go !== "back" && go !== "forward" && [401, 403, 429, 999].includes(t.docStatus)) {
      return fail(`SITE_REFUSED: the site answered ${t.docStatus} (${t.docStatus === 429 ? "too many requests" : t.docStatus === 401 ? "not signed in" : "refused"}).\n${AFTER.SITE_REFUSED}\n\n${out}`);
    }
    return { content: [text(out)] };
  },

  async browser_snapshot(session, args) {
    const t = await ready(session, args);
    if (t.dialog) return dialogOpen(t);
    const s = await take(t, { interactive: !!args.interactive, ref: args.ref, maxChars: Math.min(Number(args.maxChars) || 60000, 200000) });
    return { content: [text(`${await head(t)}\n${s.count} refs, ${s.interactive} to act on\n\n${s.text || "(the page shows nothing)"}`)] };
  },

  async browser_click(session, args) {
    need(args, "ref");
    const t = await ready(session, args);
    const el = await find(t, args.ref);
    return act(t, `Clicked ${el.ref} (${el.role} "${el.name}").`, async () => {
      const p = await point(t, el);
      await mouse(t, p.x, p.y, args);
    }, el, PRESSES.has(el.role) && !args.button && !args.double);
  },

  async browser_hover(session, args) {
    need(args, "ref");
    const t = await ready(session, args);
    const el = await find(t, args.ref);
    return act(t, `Hovering over ${el.ref}.`, async () => {
      const p = await point(t, el);
      await human.move(t, p.x, p.y);
    }, el);
  },

  async browser_type(session, args) {
    need(args, "ref");
    if (typeof args.text !== "string") throw fault("BAD_ARGS", "text is needed");
    const t = await ready(session, args);
    const el = await find(t, args.ref);
    return act(t, `Typed into ${el.ref}${args.submit ? " and pressed Enter" : ""}.`, async () => {
      // into the field as a person goes: a click on it, its old text
      // selected and taken out with Backspace, then the keys
      const p = await point(t, el).catch(() => null);
      if (p) await mouse(t, p.x, p.y);
      const kind = await call(t, el, `function(clear) {
        const e = this;
        const edit = (x) => x && (x.isContentEditable || /^(INPUT|TEXTAREA)$/.test(x.tagName));
        let to = edit(e) ? e : (e.querySelector && e.querySelector('input,textarea,[contenteditable=""],[contenteditable="true"]')) || e;
        if (document.activeElement !== to && !(to.contains && to.contains(document.activeElement))) to.focus();
        const a = document.activeElement;
        if (!edit(a) && !(a && a.isContentEditable)) return "";
        let empty;
        if (/^(INPUT|TEXTAREA)$/.test(a.tagName)) {
          empty = !a.value;
          if (clear) a.select(); else { try { const n = a.value.length; a.setSelectionRange(n, n); } catch {} }
        } else {
          empty = !a.textContent.replace(/[\\u200b\\ufeff\\s]/g, "");
          const s = getSelection(), r = document.createRange();
          r.selectNodeContents(a);
          if (!clear) r.collapse(false);
          s.removeAllRanges(); s.addRange(r);
        }
        return (a.tagName === "INPUT" ? "line" : "lines") + (empty ? " empty" : "");
      }`, [args.clear !== false]);
      if (!kind) throw fault("UNACTIONABLE", `${el.ref} (${el.role} "${el.name}") doesn't take text: click the field itself`);
      if (args.clear !== false && !kind.endsWith("empty")) {
        await sleep(120 + Math.random() * 200);
        await keyPress(t, "Backspace");
        await sleep(150 + Math.random() * 250);
      }
      const progress = {};
      const job = (async () => {
        await typeIn();
      })();
      async function typeIn() {
        if (args.text) await human.type(t, args.text, { progress, newline: kind.startsWith("line ") || kind === "line" ? "" : "Shift+Enter", press: (k) => keyPress(t, k) });
        if (args.submit) {
          // a look over what was typed before sending it
          await sleep(250 + Math.random() * 450);
          await keyPress(t, "Enter");
        }
      }
      // a long text is typed at a person's pace, longer than a call may
      // wait: the call answers and the typing goes on, and the tab's next
      // call waits for it
      const finished = await Promise.race([job.then(() => true), sleep(TYPE_WAIT_MS).then(() => false)]);
      if (finished) return "";
      t.typing = job.then(() => { t.typingFailed = null; }, (e) => { t.typingFailed = String((e && e.message) || e).slice(0, 200); })
        .finally(() => { t.typing = null; human.done(t); if (!running) release(t.tabId); });
      t.typingEnds = Date.now() + human.typingTime([...args.text].slice(progress.done).join(""));
      return `Typing into ${el.ref}: ${progress.done} of ${progress.of} characters so far. The rest goes in at a person's pace, about ${Math.ceil((t.typingEnds - Date.now()) / 1000)}s more${args.submit ? ", then Enter" : ""}; the next call in this tab waits for it.`;
    }, el);
  },

  async browser_press(session, args) {
    need(args, "key");
    const t = await ready(session, args);
    let el = null;
    if (args.ref) el = await find(t, args.ref);
    return act(t, `Pressed ${args.key}.`, async () => {
      if (el) await call(t, el, "function(){ if (document.activeElement !== this && !this.contains(document.activeElement)) this.focus() }");
      await keyPress(t, args.key);
    }, el);
  },

  async browser_select(session, args) {
    need(args, "ref");
    const values = Array.isArray(args.values) ? args.values.map(String) : args.value !== undefined ? [String(args.value)] : [];
    if (!values.length) throw fault("BAD_ARGS", "values is needed");
    const t = await ready(session, args);
    const el = await find(t, args.ref);
    return act(t, `Chose ${values.map((v) => JSON.stringify(v)).join(", ")} in ${el.ref}.`, async () => {
      const why = await call(t, el, `function(values) {
        const s = this.tagName === "SELECT" ? this : this.querySelector && this.querySelector("select");
        if (!s) return "is not a native list: click it, then click the option in the snapshot";
        const opts = [...s.options], picked = [];
        for (const v of values) {
          const l = v.trim().toLowerCase();
          const o = opts.find((o) => o.value === v) || opts.find((o) => o.label.trim().toLowerCase() === l) || opts.find((o) => o.label.toLowerCase().includes(l));
          if (!o) return "has no option " + JSON.stringify(v) + "; it has: " + opts.map((o) => o.label.trim()).slice(0, 60).join(", ");
          picked.push(o);
        }
        if (!s.multiple && picked.length > 1) return "takes one value";
        for (const o of opts) o.selected = picked.includes(o);
        s.dispatchEvent(new Event("input", { bubbles: true }));
        s.dispatchEvent(new Event("change", { bubbles: true }));
        return "";
      }`, [values]);
      if (why) throw fault(/^takes one/.test(why) ? "BAD_ARGS" : "UNACTIONABLE", `${el.ref} (${el.role} "${el.name}") ${why}`);
    }, el);
  },

  async browser_scroll(session, args) {
    const t = await ready(session, args);
    const m = await send(t, "Page.getLayoutMetrics");
    const vw = m.cssVisualViewport || m.layoutViewport;
    let x = vw.clientWidth / 2, y = vw.clientHeight / 2;
    if (args.ref) {
      const el = await find(t, args.ref);
      if (!args.direction) {
        return act(t, `Scrolled ${el.ref} into view.`, async () => {
          if (el.sid) await reveal(t, el.sid);
          await send(t, "DOM.scrollIntoViewIfNeeded", { backendNodeId: el.backend }, el.sid);
        }, el);
      }
      const off = await offset(t, el.sid);
      const q = (await send(t, "DOM.getContentQuads", { backendNodeId: el.backend }, el.sid).catch(() => ({ quads: [] }))).quads[0];
      if (q) { x = (q[0] + q[4]) / 2 + off.x; y = (q[1] + q[5]) / 2 + off.y; }
    }
    const dir = args.direction || "down";
    const amount = Number(args.amount) || Math.round((dir === "left" || dir === "right" ? vw.clientWidth : vw.clientHeight) * 0.8);
    const dx = dir === "left" ? -amount : dir === "right" ? amount : 0;
    const dy = dir === "up" ? -amount : dir === "down" ? amount : 0;
    return act(t, `Scrolled ${dir} ${amount}px.`, async () => {
      // a little off the middle, where a hand rests
      await human.wheel(t, x + (Math.random() - 0.5) * 60, y + (Math.random() - 0.5) * 60, dx, dy);
      await sleep(250);
      const [sx, sy, h, ih] = await read(t, "[scrollX, scrollY, document.documentElement.scrollHeight, innerHeight]");
      return `Scrolled ${dir} ${amount}px; the page is at ${Math.round(sy)} of ${Math.max(0, h - ih)}px down${sx ? `, ${Math.round(sx)}px across` : ""}.`;
    });
  },

  async browser_drag(session, args) {
    need(args, "from", "to");
    const t = await ready(session, args);
    const a = await find(t, args.from);
    const b = await find(t, args.to);
    return act(t, `Dragged ${a.ref} onto ${b.ref}.`, async () => {
      const p = await point(t, a);
      const q = await point(t, b);
      await human.drag(t, p, q);
    }, a);
  },

  async browser_upload(session, args) {
    need(args, "ref");
    const files = Array.isArray(args.paths) ? args.paths.map(String) : [];
    if (!files.length) throw fault("BAD_ARGS", "paths is needed: the files' full paths on this computer");
    const t = await ready(session, args);
    const el = await find(t, args.ref);
    return act(t, `Chose ${files.length} file${files.length > 1 ? "s" : ""} in ${el.ref}.`, async () => {
      const isInput = await call(t, el, 'function(){ return this.tagName === "INPUT" && this.type === "file" }');
      const set = (backendNodeId, sid) => send(t, "DOM.setFileInputFiles", { files, backendNodeId }, sid);
      if (isInput) return void (await set(el.backend, el.sid));
      // a button that opens the file picker: the picker is caught and
      // answered with the files
      await send(t, "Page.setInterceptFileChooserDialog", { enabled: true });
      try {
        const opened = new Promise((resolve, reject) => {
          t.chooser = resolve;
          setTimeout(() => reject(fault("UNACTIONABLE", `clicking ${el.ref} opened no file picker: use the file field's ref`)), 5000);
        });
        const p = await point(t, el);
        await mouse(t, p.x, p.y);
        const c = await opened;
        await set(c.backendNodeId);
      } finally {
        t.chooser = null;
        await send(t, "Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
      }
    }, el);
  },

  async browser_wait(session, args) {
    const t = await ready(session, args);
    const bound = Math.min(Number(args.timeout) || 10, 60) * 1000;
    if (args.seconds) {
      await sleep(Math.min(Number(args.seconds), 60) * 1000);
      return { content: [text([`Waited ${args.seconds}s.`, ...notices(t), "", await page(t)].join("\n"))] };
    }
    if (!args.text && !args.textGone && !args.url) throw fault("BAD_ARGS", "text, textGone, url or seconds is needed");
    const end = Date.now() + bound;
    for (;;) {
      if (t.dialog) return dialogOpen(t);
      const v = await read(t, "[location.href, document.body ? document.body.innerText : '']").catch(() => null);
      if (v) {
        const [href, body] = v;
        const ok = (!args.text || body.includes(args.text)) && (!args.textGone || !body.includes(args.textGone)) && (!args.url || href.includes(args.url));
        if (ok) break;
      }
      if (Date.now() > end) throw fault("WAIT_TIMEOUT", `waited ${bound / 1000}s and the page still ${args.text ? `doesn't show "${args.text}"` : args.textGone ? `shows "${args.textGone}"` : `isn't at ${args.url}`}`);
      await sleep(250);
    }
    await settle(t);
    return { content: [text(["Done waiting.", "", await page(t)].join("\n"))] };
  },

  async browser_screenshot(session, args) {
    const t = await ready(session, args);
    if (t.dialog) return dialogOpen(t);
    const params = { format: args.png ? "png" : "jpeg", ...(args.png ? {} : { quality: 80 }) };
    if (args.ref) {
      const el = await find(t, args.ref);
      if (el.sid) await reveal(t, el.sid);
      await send(t, "DOM.scrollIntoViewIfNeeded", { backendNodeId: el.backend }, el.sid).catch(() => {});
      const off = await offset(t, el.sid);
      const { model } = await send(t, "DOM.getBoxModel", { backendNodeId: el.backend }, el.sid);
      const b = model.border;
      const xs = [b[0], b[2], b[4], b[6]].map((v) => v + off.x), ys = [b[1], b[3], b[5], b[7]].map((v) => v + off.y);
      const lm = await send(t, "Page.getLayoutMetrics");
      const vv = lm.cssVisualViewport;
      params.clip = { x: Math.min(...xs) + vv.pageX, y: Math.min(...ys) + vv.pageY, width: Math.max(1, Math.max(...xs) - Math.min(...xs)), height: Math.max(1, Math.max(...ys) - Math.min(...ys)), scale: 1 };
      params.captureBeyondViewport = true;
    } else if (args.fullPage) {
      const lm = await send(t, "Page.getLayoutMetrics");
      const c = lm.cssContentSize || lm.contentSize;
      params.clip = { x: 0, y: 0, width: c.width, height: Math.min(c.height, 12000), scale: 1 };
      params.captureBeyondViewport = true;
    }
    // a tab hidden behind the shown one is not drawn (the first picture
    // can take a few seconds); the tab is never brought forward for it
    const r = await Promise.race([send(t, "Page.captureScreenshot", params), sleep(20000).then(() => null)]);
    if (!r) throw fault("SCREENSHOT_FAILED", "the tab, hidden behind the shown one, wasn't drawn in 20s; select it (browser_tabs) and try again");
    return { content: [{ type: "image", data: r.data, mimeType: args.png ? "image/png" : "image/jpeg" }, text(await head(t))] };
  },

  async browser_evaluate(session, args) {
    need(args, "script");
    const t = await ready(session, args);
    if (t.dialog) return dialogOpen(t);
    const src = String(args.script).trim();
    // async may touch its parameters (async()=>…), and a parameter list
    // holds no parentheses, so (async () => …)() stays an expression.
    const fn = /^(async\b\s*)?(function\b|\([^()]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)/.test(src);
    let r;
    if (args.ref) {
      const el = await find(t, args.ref);
      // the script is the agent's, for the page's own JavaScript: the
      // element as the page's world has it
      const o = await send(t, "DOM.resolveNode", { backendNodeId: el.backend, objectGroup: "apb-eval" }, el.sid);
      r = await send(t, "Runtime.callFunctionOn", {
        objectId: o.object.objectId, returnByValue: true, awaitPromise: true,
        functionDeclaration: fn ? `function() { return (${src})(this); }` : `function() { return (${src}); }`,
      }, el.sid);
    } else {
      r = await send(t, "Runtime.evaluate", { expression: fn ? `(${src})()` : src, returnByValue: true, awaitPromise: true, userGesture: true });
    }
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw fault("SCRIPT_ERROR", "the script threw: " + ((d.exception && d.exception.description) || d.text));
    }
    let out = r.result.value === undefined ? (r.result.description || r.result.type) : JSON.stringify(r.result.value, null, 1);
    if (out && out.length > 20000) out = out.slice(0, 20000) + "\n… (cut at 20000 characters)";
    return { content: [text([out === undefined ? "undefined" : out, ...notices(t)].join("\n"))] };
  },

  async browser_text(session, args) {
    const t = await ready(session, args);
    if (t.dialog) return dialogOpen(t);
    const max = Math.min(Number(args.maxChars) || 40000, 200000);
    let s = String((await read(t, "document.body ? document.body.innerText : ''")) || "").replace(/\n{3,}/g, "\n\n").trim();
    if (s.length > max) s = s.slice(0, max) + `\n… (cut at ${max} characters of ${s.length})`;
    return { content: [text(`${await head(t)}\n\n${s || "(the page has no text)"}`)] };
  },

  async browser_console(session, args) {
    const t = await ready(session, args);
    // the console is read only once asked for (on a developer's own host
    // from the start): a site can tell when it is
    if (await watchConsole(t)) {
      await sleep(300);
      if (!t.logs.some((l) => l.level !== "network")) {
        return { content: [text("This tab's console is read from now on (it is off until asked for, since a site can tell it is read). What the page logs next shows here: do what logs it, then call console again." + (t.logs.length ? "\n\n" + t.logs.map((l) => `[${new Date(l.at).toISOString().slice(11, 19)}] ${l.level}: ${l.text}`).join("\n") : ""))] };
      }
    }
    const levels = args.level === "errors" ? ["error", "assert"] : args.level === "network" ? ["network"] : null;
    let logs = t.logs.filter((l) => !levels || levels.includes(l.level));
    const n = Math.min(Number(args.limit) || 50, 300);
    logs = logs.slice(-n);
    if (!logs.length) return { content: [text("Nothing logged since this tab's console was watched.")] };
    return { content: [text(logs.map((l) => `[${new Date(l.at).toISOString().slice(11, 19)}] ${l.level}: ${l.text}`).join("\n"))] };
  },

  async browser_dialog(session, args) {
    const t = await ready(session, args);
    const accept = args.accept !== false;
    if (t.dialog) {
      const d = t.dialog;
      await send(t, "Page.handleJavaScriptDialog", { accept, ...(args.promptText !== undefined ? { promptText: String(args.promptText) } : {}) });
      t.dialog = null;
      await settle(t);
      return { content: [text(`${accept ? "Accepted" : "Dismissed"} the ${d.type} dialog ("${d.message}").\n\n` + await page(t))] };
    }
    t.answer = { accept, promptText: args.promptText !== undefined ? String(args.promptText) : undefined };
    return { content: [text(`No dialog is open. The next one in t${t.tabId} will be ${accept ? "accepted" : "dismissed"}.`)] };
  },
};

module.exports = { TOOLS, run, setTabs, endSession, sessions };
