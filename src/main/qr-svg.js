// ISO/IEC 18004 QR Code encoder (Byte mode, ECC Level M, Versions 1-6).
const VERSION_TABLE_M = [null, [26, 16, 10, 1, []], [44, 28, 16, 1, [6, 18]], [70, 44, 26, 1, [6, 22]], [100, 64, 18, 2, [6, 26]], [134, 86, 24, 2, [6, 30]], [172, 108, 16, 4, [6, 34]]];
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  GF_EXP[i] = x; GF_LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];

const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

function rsComputeEc(data, ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) { next[j] ^= poly[j]; next[j + 1] ^= gfMul(poly[j], GF_EXP[i]); }
    poly = next;
  }
  const work = new Uint8Array(data.length + ecLen);
  work.set(data, 0);
  for (let i = 0; i < data.length; i++) {
    const coef = work[i];
    if (coef) for (let j = 0; j < poly.length; j++) work[i + j] ^= gfMul(poly[j], coef);
  }
  return Array.from(work.slice(data.length));
}

function encodeCodewords(bytes, dataCap, ecPerBlock, numBlocks) {
  const bits = [];
  const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  pushBits(0, Math.min(4, dataCap * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const cw = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    cw.push(v);
  }
  for (let pad = 0; cw.length < dataCap; pad ^= 1) cw.push(pad ? 0x11 : 0xec);

  const blockSize = Math.floor(cw.length / numBlocks);
  const dataBlocks = [], ecBlocks = [], out = [];
  for (let b = 0; b < numBlocks; b++) {
    const slice = cw.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, ecPerBlock));
  }
  for (let i = 0; i < blockSize; i++) for (let b = 0; b < numBlocks; b++) out.push(dataBlocks[b][i]);
  for (let i = 0; i < ecPerBlock; i++) for (let b = 0; b < numBlocks; b++) out.push(ecBlocks[b][i]);
  return out;
}

function buildFunctionGrid(version) {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array(size).fill(0));
  const isFunc = Array.from({ length: size }, () => new Array(size).fill(false));
  const setF = (r, c, dark) => {
    if (r >= 0 && r < size && c >= 0 && c < size) { modules[r][c] = dark ? 1 : 0; isFunc[r][c] = true; }
  };
  const finder = (top, left) => {
    for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
      const inO = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
      const ring = dr === 0 || dr === 6 || dc === 0 || dc === 6;
      const core = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
      setF(top + dr, left + dc, inO && (ring || core));
    }
  };
  finder(0, 0); finder(0, size - 7); finder(size - 7, 0);
  for (const rc of VERSION_TABLE_M[version][4]) for (const cc of VERSION_TABLE_M[version][4]) {
    if ((rc <= 8 && cc <= 8) || (rc <= 8 && cc >= size - 9) || (rc >= size - 9 && cc <= 8)) continue;
    for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setF(rc + dr, cc + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  }
  for (let i = 8; i < size - 8; i++) {
    if (!isFunc[6][i]) setF(6, i, i % 2 === 0);
    if (!isFunc[i][6]) setF(i, 6, i % 2 === 0);
  }
  setF(4 * version + 9, 8, true);
  for (let i = 0; i <= 8; i++) { if (!isFunc[8][i]) setF(8, i, false); if (!isFunc[i][8]) setF(i, 8, false); }
  for (let i = size - 8; i < size; i++) { if (!isFunc[8][i]) setF(8, i, false); if (!isFunc[i][8]) setF(i, 8, false); }
  return { size, modules, isFunc };
}

function applyFormatBits(modules, mask) {
  const size = modules.length;
  let rem = (mask & 7) << 10;
  for (let i = 14; i >= 10; i--) if ((rem >> i) & 1) rem ^= 0b10100110111 << (i - 10);
  const fmt = (((mask & 7) << 10) | rem) ^ 0x5412;
  const bit = (i) => (fmt >> i) & 1;
  for (let i = 0; i <= 5; i++) modules[8][i] = bit(i);
  modules[8][7] = bit(6); modules[8][8] = bit(7); modules[7][8] = bit(8);
  for (let i = 9; i < 15; i++) modules[14 - i][8] = bit(i);
  for (let i = 0; i < 7; i++) modules[size - 1 - i][8] = bit(i);
  for (let i = 7; i < 15; i++) modules[8][size - 15 + i] = bit(i);
}

const MASK_FNS = [
  (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
];

function penaltyScore(m) {
  const n = m.length;
  let score = 0, dark = 0;
  const runScore = (get) => {
    for (let a = 0; a < n; a++) {
      let col = get(a, 0), len = 1;
      for (let b = 1; b < n; b++) {
        if (get(a, b) === col) len++;
        else { if (len >= 5) score += 3 + (len - 5); col = get(a, b); len = 1; }
      }
      if (len >= 5) score += 3 + (len - 5);
    }
  };
  runScore((r, c) => m[r][c]);
  runScore((c, r) => m[r][c]);
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) {
    const v = m[r][c];
    if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
  }
  const p1 = '10111010000', p2 = '00001011101';
  const countPat = (line) => {
    for (let i = 0; i <= n - 11; i++) {
      const sub = line.slice(i, i + 11);
      if (sub === p1 || sub === p2) score += 40;
    }
  };
  for (let r = 0; r < n; r++) countPat(m[r].join(''));
  for (let c = 0; c < n; c++) countPat(m.map((row) => row[c]).join(''));
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += m[r][c];
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

function generateQrMatrix(text) {
  const bytes = Array.from(Buffer.from(String(text || ''), 'utf8'));
  let version = 0;
  for (let v = 1; v < VERSION_TABLE_M.length; v++) {
    if (bytes.length + 2 <= VERSION_TABLE_M[v][1]) { version = v; break; }
  }
  if (!version) throw new Error(`QR payload too long (${bytes.length} bytes, max 106 bytes)`);
  const [, dataCap, ecPerBlock, numBlocks] = VERSION_TABLE_M[version];
  const codewords = encodeCodewords(bytes, dataCap, ecPerBlock, numBlocks);
  const { size, modules: base, isFunc } = buildFunctionGrid(version);

  let bitIdx = 0, upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let off = 0; off < 2; off++) {
        const c = right - off;
        if (isFunc[r][c]) continue;
        base[r][c] = bitIdx < codewords.length * 8 ? ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) : 0;
        bitIdx++;
      }
    }
    upward = !upward;
  }

  let bestMask = 0, bestScore = Infinity, bestMatrix = null;
  for (let mask = 0; mask < 8; mask++) {
    const cand = base.map((row) => row.slice());
    const fn = MASK_FNS[mask];
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (!isFunc[r][c] && fn(r, c)) cand[r][c] ^= 1;
    applyFormatBits(cand, mask);
    const sc = penaltyScore(cand);
    if (sc < bestScore) { bestScore = sc; bestMask = mask; bestMatrix = cand; }
  }
  return { version, size, mask: bestMask, modules: bestMatrix };
}

function generateQrSvg(text, { margin = 4, darkColor = '#0B0D11', lightColor = '#FFFFFF' } = {}) {
  const { size, modules } = generateQrMatrix(text);
  const total = size + margin * 2;
  const parts = [];
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (modules[r][c]) parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${total}" height="${total}" fill="${lightColor}"/><path d="${parts.join('')}" fill="${darkColor}"/></svg>`;
}

module.exports = { generateQrMatrix, generateQrSvg };
