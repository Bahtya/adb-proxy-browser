const { send, sleep } = require("./cdp");

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const ease = (s) => (s < 0.5 ? 2 * s * s : 1 - Math.pow(-2 * s + 2, 2) / 2);
function gauss(mean, sd) {
  let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random();
  return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}
async function pace(t) {
  const since = Date.now() - (t.lastInput || 0), want = clamp(gauss(750, 250), 350, 1600);
  if (since < want) await sleep(want - since);
}
const done = (t) => { t.lastInput = Date.now(); };
const aim = (x0, y0, x1, y1) => ({ x: x0 + (x1 - x0) * clamp(gauss(0.5, 0.12), 0.25, 0.75), y: y0 + (y1 - y0) * clamp(gauss(0.5, 0.1), 0.3, 0.7) });

async function move(t, x, y, { buttons = 0, modifiers = 0 } = {}) {
  let from = t.mouse;
  if (!from) {
    const m = await send(t, "Page.getLayoutMetrics").catch(() => null);
    const vw = (m && (m.cssVisualViewport || m.layoutViewport)) || { clientWidth: 1000, clientHeight: 700 };
    from = { x: clamp(x + rand(-260, 260), 2, vw.clientWidth - 2), y: clamp(y + rand(120, 260) * (Math.random() < 0.5 ? -1 : 1), 2, vw.clientHeight - 2) };
  }
  const dx = x - from.x, dy = y - from.y, dist = Math.hypot(dx, dy);
  const steps = clamp(Math.round(dist / rand(18, 30)), dist < 3 ? 1 : 4, 40);
  const bend = clamp(dist * rand(0.05, 0.2), 0, 120) * (Math.random() < 0.5 ? -1 : 1);
  const nx = dist ? -dy / dist : 0, ny = dist ? dx / dist : 0;
  const c1 = { x: from.x + dx * 0.3 + nx * bend, y: from.y + dy * 0.3 + ny * bend };
  const c2 = { x: from.x + dx * 0.7 + nx * bend * 0.6, y: from.y + dy * 0.7 + ny * bend * 0.6 };
  for (let i = 1; i <= steps; i++) {
    const s = ease(i / steps), r = 1 - s;
    let px = r * r * r * from.x + 3 * r * r * s * c1.x + 3 * r * s * s * c2.x + s * s * s * x;
    let py = r * r * r * from.y + 3 * r * r * s * c1.y + 3 * r * s * s * c2.y + s * s * s * y;
    if (i < steps) { px += rand(-0.7, 0.7); py += rand(-0.7, 0.7); }
    await send(t, "Input.dispatchMouseEvent", { type: "mouseMoved", x: Math.round(px * 100) / 100, y: Math.round(py * 100) / 100, modifiers, button: buttons ? "left" : "none", buttons, ...(buttons ? { force: 0.5 } : {}) });
    t.mouse = { x: px, y: py }; await sleep(rand(7, 17));
  }
  t.mouse = { x, y };
}

const BUTTONS = { left: "left", right: "right", middle: "middle" }, BUTTON_BIT = { left: 1, right: 2, middle: 4 };
async function click(t, x, y, opts = {}) {
  const button = BUTTONS[opts.button] || "left", modifiers = opts.modifiers || 0, count = opts.double ? 2 : 1;
  await move(t, x, y, { modifiers }); await sleep(clamp(gauss(110, 40), 45, 260));
  for (let i = 1; i <= count; i++) {
    await send(t, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button, buttons: BUTTON_BIT[button], clickCount: i, modifiers, force: 0.5 });
    await sleep(clamp(gauss(80, 22), 40, 150));
    await send(t, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button, buttons: 0, clickCount: i, modifiers });
    if (i < count) await sleep(rand(70, 130));
  }
}

async function drag(t, p, q) {
  await move(t, p.x, p.y); await sleep(rand(80, 160));
  await send(t, "Input.dispatchMouseEvent", { type: "mousePressed", x: p.x, y: p.y, button: "left", buttons: 1, clickCount: 1, force: 0.5 });
  try { await sleep(rand(90, 180)); await move(t, q.x, q.y, { buttons: 1 }); await sleep(rand(80, 160)); }
  finally { await send(t, "Input.dispatchMouseEvent", { type: "mouseReleased", x: q.x, y: q.y, button: "left", buttons: 0, clickCount: 1 }); }
}

async function wheel(t, x, y, dx, dy) {
  if (!t.mouse || Math.hypot(t.mouse.x - x, t.mouse.y - y) > 40) await move(t, x, y);
  const n = Math.max(1, Math.round((Math.abs(dx) + Math.abs(dy)) / 100));
  let left = { x: dx, y: dy };
  for (let i = 0; i < n; i++) {
    const last = i === n - 1, sx = last ? left.x : Math.round(dx / n), sy = last ? left.y : Math.round(dy / n);
    left = { x: left.x - sx, y: left.y - sy };
    await send(t, "Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: sx, deltaY: sy });
    await sleep(i % 4 === 3 ? rand(120, 260) : rand(28, 70));
  }
}

const SHIFTED = { "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", "_": "-", "+": "=", "{": "[", "}": "]", "|": "\\", ":": ";", "\"": "'", "<": ",", ">": ".", "?": "/", "~": "`" };
const PUNCT = { "-": ["Minus", 189], "=": ["Equal", 187], "[": ["BracketLeft", 219], "]": ["BracketRight", 221], "\\": ["Backslash", 220], ";": ["Semicolon", 186], "'": ["Quote", 222], ",": ["Comma", 188], ".": ["Period", 190], "/": ["Slash", 191], "`": ["Backquote", 192], " ": ["Space", 32] };
function keyOf(ch) {
  let base = ch, shift = false;
  if (/^[A-Z]$/.test(ch)) { base = ch.toLowerCase(); shift = true; } else if (SHIFTED[ch]) { base = SHIFTED[ch]; shift = true; }
  if (/^[a-z]$/.test(base)) return { key: ch, code: "Key" + base.toUpperCase(), keyCode: base.toUpperCase().charCodeAt(0), shift };
  if (/^[0-9]$/.test(base)) return { key: ch, code: "Digit" + base, keyCode: base.charCodeAt(0), shift };
  return PUNCT[base] ? { key: ch, code: PUNCT[base][0], keyCode: PUNCT[base][1], shift } : null;
}

const IME = /[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯　-〿＀-￯]/;
const shiftKey = (t, down) => send(t, "Input.dispatchKeyEvent", { type: down ? "rawKeyDown" : "keyUp", key: "Shift", code: "ShiftLeft", location: 1, windowsVirtualKeyCode: 16, modifiers: down ? 8 : 0 });
function gap(ch, scale) {
  let ms = clamp(gauss(105, 38), 38, 260) + (ch === " " ? rand(10, 70) : /[.,!?;:，。！？；：、]/.test(ch) ? rand(60, 220) : 0);
  if (Math.random() < 0.035) ms += rand(250, 700);
  return Math.max(10, ms * scale);
}
const TYPE_LONGEST_MS = 240000;
const typingTime = (text) => [...String(text)].length * 165;

async function type(t, text, opts = {}) {
  const chars = [...String(text)], est = typingTime(text), scale = est > TYPE_LONGEST_MS ? TYPE_LONGEST_MS / est : 1;
  const progress = opts.progress || {}; progress.of = chars.length; progress.done = 0;
  const newline = opts.newline ?? "Shift+Enter"; let held = false;
  for (let i = 0; i < chars.length; i++) {
    progress.done = i;
    if (t.stoppedByUser) throw new Error("typing was stopped in this tab");
    const ch = chars[i]; if (ch === "\r") continue;
    if (ch === "\n") { if (held) { await shiftKey(t, false); held = false; } if (newline) await opts.press(newline); await sleep(gap(ch, scale)); continue; }
    if (IME.test(ch)) {
      if (held) { await shiftKey(t, false); held = false; }
      let run = ch; const len = Math.round(rand(1, 4));
      while (run.length < len && i + 1 < chars.length && IME.test(chars[i + 1])) run += chars[++i];
      await compose(t, run, scale); await sleep(gap(run.slice(-1), scale) * 1.5); continue;
    }
    const k = keyOf(ch);
    if (!k) { if (held) { await shiftKey(t, false); held = false; } await send(t, "Input.insertText", { text: ch }); await sleep(gap(ch, scale) * 2); continue; }
    if (k.shift !== held) { await shiftKey(t, k.shift); held = k.shift; await sleep(rand(15, 45) * scale); }
    const mods = held ? 8 : 0;
    await send(t, "Input.dispatchKeyEvent", { type: "keyDown", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, text: ch, unmodifiedText: ch, modifiers: mods });
    await sleep(clamp(gauss(55, 18), 18, 120) * Math.max(scale, 0.3));
    await send(t, "Input.dispatchKeyEvent", { type: "keyUp", key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: mods });
    const next = chars[i + 1];
    if (held && !(next && keyOf(next) && keyOf(next).shift)) { await sleep(rand(10, 40) * scale); await shiftKey(t, false); held = false; }
    await sleep(gap(ch, scale));
  }
  if (held) await shiftKey(t, false);
  progress.done = chars.length;
}

async function compose(t, run, scale) {
  const ime = (type) => send(t, "Input.dispatchKeyEvent", { type, key: "Process", code: "", windowsVirtualKeyCode: 229 });
  for (let j = 1, ok = true; j <= run.length && ok; j++) {
    await ime("rawKeyDown");
    ok = await send(t, "Input.imeSetComposition", { text: run.slice(0, j), selectionStart: j, selectionEnd: j }).then(() => true, () => false);
    await sleep(clamp(gauss(50, 15), 20, 100) * Math.max(scale, 0.3));
    await ime("keyUp"); await sleep(clamp(gauss(140, 50), 50, 320) * scale);
  }
  await ime("rawKeyDown"); await send(t, "Input.insertText", { text: run });
  await sleep(rand(20, 60) * Math.max(scale, 0.3)); await ime("keyUp");
}

module.exports = { pace, done, aim, move, click, drag, wheel, keyOf, typingTime, type };
