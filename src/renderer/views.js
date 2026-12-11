(function (global) {
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtBytes = (n) => {
    if (!n || n < 0) return '0 B';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = n, i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return `${i === 0 ? v : v.toFixed(1)} ${u[i]}`;
  };
  const svgIcon = (w, d, sw = 1.8) => `<svg viewBox="0 0 24 24" width="${w}" height="${w}" fill="none" stroke="currentColor" stroke-width="${sw}">${d}</svg>`;
  const SVG = {
    copy: svgIcon(15, '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
    check: svgIcon(14, '<polyline points="20 6 9 17 4 12"/>', 2.2),
    miniCopy: svgIcon(13, '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>', 1.9),
    miniSave: svgIcon(13, '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/>', 1.9),
    miniDel: svgIcon(13, '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>', 1.9),
    link: svgIcon(13, '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>', 1.9)
  };
  let ctx = null, currentView = null, ntEditMode = false, histQuery = '';
  let wdSaveTimer = null, wdLastInputAt = 0, wdRenderedIds = new Set(), wdHasRendered = false;
  const wdCache = new Map(), wdReq = new Set();

  function flashCopied(btn, restore) {
    btn.classList.add('copied'); btn.innerHTML = SVG.check;
    setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = restore; }, 1100);
  }

  function renderNewTab(el) {
    el.innerHTML = `<div class="iv-center">
      <div class="iv-logo"><svg viewBox="0 0 24 24" width="22" height="22" fill="none"><rect x="2.5" y="3.5" width="19" height="17" rx="5" stroke="var(--zf-accent)" stroke-width="1.8"/><path d="M8 12h8m0 0-2.5-2.5M16 12l-2.5 2.5" stroke="var(--zf-emerald)" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <button class="iv-chip mono" id="nt-chip" type="button"><span class="dot"></span><span id="nt-chip-txt"></span></button>
      <form class="iv-spot" id="nt-form">${svgIcon(16, '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/>', 2).replace('currentColor', 'var(--zf-text-3)')}<input id="nt-search" type="text" data-i18n-placeholder="ntp_search_ph" autocomplete="off"><span class="iv-kbd mono">Ctrl+L</span></form>
      <div class="iv-dial"><div class="iv-dial-head"><button class="btn-ghost" id="nt-edit" type="button"></button></div><div class="iv-bm-grid" id="nt-grid"></div></div>
      <div class="iv-pills">
        <button class="iv-pill" id="nt-act-net" type="button"><span class="dot" style="width:6px;height:6px;border-radius:50%;background:var(--zf-emerald)"></span><span data-i18n="ntp_network"></span></button>
        <button class="iv-pill" id="nt-act-wd" type="button">${svgIcon(13, '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8 9h8M8 13h5M8 17h3"/>', 2)}<span data-i18n="ntp_wiredrop"></span></button>
        <button class="iv-pill" id="nt-act-term" type="button">${svgIcon(13, '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>', 2)}<span data-i18n="ntp_shell"></span></button>
        <button class="iv-pill" id="nt-act-env" type="button">${SVG.miniCopy}<span data-i18n="ntp_env"></span></button>
      </div>
    </div>
    <div class="modal" id="nt-modal"><div class="modal-content" style="max-width:320px;padding:18px;gap:10px">
      <h3 style="font-size:14px" data-i18n="ntp_add_bm"></h3>
      <input id="nt-bm-title" type="text" style="height:34px;padding:0 10px;border-radius:8px;border:1px solid var(--zf-border);background:var(--zf-elevated);color:var(--zf-text);outline:none" data-i18n-placeholder="ntp_bm_title">
      <input id="nt-bm-url" type="url" style="height:34px;padding:0 10px;border-radius:8px;border:1px solid var(--zf-border);background:var(--zf-elevated);color:var(--zf-text);outline:none" placeholder="https://...">
      <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:4px"><button class="btn-ghost" id="nt-bm-cancel" type="button" data-i18n="cancel"></button><button class="btn-primary" id="nt-bm-save" type="button" data-i18n="ntp_add"></button></div>
    </div></div>`;
    el.querySelector('#nt-form').onsubmit = (e) => { e.preventDefault(); const q = el.querySelector('#nt-search').value.trim(); if (q) ctx.navigate(q); };
    el.querySelector('#nt-chip').onclick = el.querySelector('#nt-act-net').onclick = () => ctx.openInternal('adb-status');
    el.querySelector('#nt-act-wd').onclick = () => ctx.openInternal('wiredrop');
    el.querySelector('#nt-act-term').onclick = () => ctx.openTerminal();
    el.querySelector('#nt-act-env').onclick = () => ctx.copyEnv();
    el.querySelector('#nt-edit').onclick = () => { ntEditMode = !ntEditMode; syncNewTab(el); };
    const modal = el.querySelector('#nt-modal');
    el.querySelector('#nt-bm-cancel').onclick = () => modal.classList.remove('active');
    modal.onclick = (e) => { if (e.target === modal) modal.classList.remove('active'); };
    el.querySelector('#nt-bm-save').onclick = () => {
      const title = el.querySelector('#nt-bm-title').value.trim(), url = el.querySelector('#nt-bm-url').value.trim();
      if (!url) return;
      ctx.state.bookmarks.push({ title: title || url, url }); ctx.saveBookmarks(); modal.classList.remove('active'); syncNewTab(el);
    };
    ctx.i18n.applyDom(el);
    syncNewTab(el);
  }

  function syncNewTab(el) {
    if (!el) return;
    const s = ctx.state, tr = ctx.tr;
    const dev = s.devices.find((d) => d.id === s.config.deviceId) || s.devices[0];
    const online = !!(s.connected && s.tunnelAlive && !s.proxyReason);
    const chip = el.querySelector('#nt-chip');
    if (chip) {
      chip.className = 'iv-chip mono' + (online ? ' on' : '');
      const parts = online ? [dev ? dev.id : 'Device', typeof s.latencyMs === 'number' ? `${s.latencyMs} ms` : null, `:${s.config.localPort || 7890}`].filter(Boolean)
        : [dev ? `${dev.id} · ${tr('stats_offline')}` : tr('no_device')];
      el.querySelector('#nt-chip-txt').textContent = parts.join(' · ');
    }
    const editBtn = el.querySelector('#nt-edit');
    if (editBtn) editBtn.textContent = tr(ntEditMode ? 'ntp_done' : 'ntp_edit');
    const grid = el.querySelector('#nt-grid');
    if (!grid) return;
    grid.className = 'iv-bm-grid' + (ntEditMode ? ' edit' : '');
    grid.innerHTML = '';
    s.bookmarks.forEach((bm, idx) => {
      const card = document.createElement('div'); card.className = 'iv-bm';
      const ico = document.createElement('div'); ico.className = 'iv-bm-ico';
      let ch = '?'; try { ch = (new URL(bm.url).hostname.replace(/^www\./, '')[0] || '?').toUpperCase(); } catch {}
      ico.textContent = ch;
      const nm = document.createElement('span'); nm.className = 'iv-bm-name'; nm.textContent = nm.title = bm.title;
      const del = document.createElement('button'); del.className = 'iv-bm-del'; del.type = 'button'; del.textContent = '×';
      del.onclick = (e) => { e.stopPropagation(); s.bookmarks.splice(idx, 1); ctx.saveBookmarks(); syncNewTab(el); };
      card.append(ico, nm, del);
      if (!ntEditMode) card.onclick = () => ctx.navigate(bm.url);
      grid.appendChild(card);
    });
    const add = document.createElement('button'); add.className = 'iv-bm-add'; add.type = 'button'; add.textContent = '+';
    add.onclick = () => {
      el.querySelector('#nt-bm-title').value = ''; el.querySelector('#nt-bm-url').value = '';
      el.querySelector('#nt-modal').classList.add('active'); el.querySelector('#nt-bm-title').focus();
    };
    grid.appendChild(add);
  }

  function renderWireDrop(el) {
    wdRenderedIds = new Set(); wdHasRendered = false;
    el.innerHTML = `<div class="wd-page" id="wd-page">
      <div class="wd-top">
        <div class="wd-title-row"><h1 data-i18n="wd_title"></h1><button class="wd-dot-btn" id="wd-pill" type="button" title=""><span class="wd-dot"></span></button><span class="help-q help-q-down" tabindex="0" data-i18n-tip="tip_wiredrop">?</span></div>
        <div class="wd-acts">
          <button class="wd-btn" id="wd-btn-qr" type="button" data-i18n-title="wd_scan_qr">${svgIcon(15, '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3h-3zM18 18h3v3h-3z"/>')}</button>
          <button class="wd-btn accent" id="wd-btn-img" type="button" data-i18n-title="wd_add_image">${svgIcon(15, '<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/>')}</button>
          <button class="wd-btn" id="wd-btn-copy" type="button" data-i18n-title="wd_copy_text">${SVG.copy}</button>
          <button class="wd-btn danger" id="wd-btn-clear" type="button" data-i18n-title="wd_clear_text">${svgIcon(15, '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>')}</button>
          <input id="wd-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden>
        </div>
      </div>
      <div class="wd-qr-pop" id="wd-qr-pop"><div class="wd-qr-frame" id="wd-qr-frame"></div><div class="wd-qr-foot"><span data-i18n="wd_qr_tip"></span><div style="display:flex;gap:5px"><button class="wd-btn" style="width:26px;height:26px;border-radius:8px" id="wd-copy-url" type="button" data-i18n-title="wd_copy_url">${SVG.link}</button><button class="wd-btn" style="width:26px;height:26px;border-radius:8px" id="wd-rotate" type="button" data-i18n-title="wd_rotate_token">${svgIcon(13, '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/>', 1.9)}</button></div></div></div>
      <textarea class="wd-textarea" id="wd-text" spellcheck="false" data-i18n-placeholder="wd_placeholder"></textarea>
      <div class="wd-strip" id="wd-strip"></div>
      <div class="wd-drop" id="wd-drop" data-i18n="wd_drop_overlay"></div>
    </div><div class="wd-lightbox" id="wd-lb"><img id="wd-lb-img" alt=""></div>`;
    const $txt = el.querySelector('#wd-text'), $pill = el.querySelector('#wd-pill'), $qrPop = el.querySelector('#wd-qr-pop'), $btnQr = el.querySelector('#wd-btn-qr'), $drop = el.querySelector('#wd-drop'), page = el.querySelector('#wd-page');
    const uploadFiles = (files) => {
      for (const f of files) {
        if (!f || !String(f.type || '').startsWith('image/')) continue;
        const r = new FileReader();
        r.onload = () => window.electronAPI.wireDropAddImage({ name: f.name || 'paste.png', mime: f.type || 'image/png', dataBase64: String(r.result || '') })
          .catch((err) => ctx.showToast((err && err.message) || 'Upload failed', 'error'));
        r.readAsDataURL(f);
      }
    };
    $txt.addEventListener('input', () => {
      wdLastInputAt = Date.now(); $pill.classList.add('syncing'); clearTimeout(wdSaveTimer);
      wdSaveTimer = setTimeout(() => { window.electronAPI.wireDropSetText($txt.value).catch(() => {}); $pill.classList.remove('syncing'); }, 280);
    });
    page.addEventListener('paste', (e) => {
      const imgs = Array.from((e.clipboardData && e.clipboardData.items) || []).filter((i) => i.kind === 'file' && i.type.startsWith('image/')).map((i) => i.getAsFile()).filter(Boolean);
      if (imgs.length) { e.preventDefault(); uploadFiles(imgs); }
    });
    let dragDepth = 0;
    page.addEventListener('dragenter', (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) { dragDepth++; $drop.classList.add('active'); } });
    page.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $drop.classList.remove('active'); });
    page.addEventListener('dragover', (e) => e.preventDefault());
    page.addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; $drop.classList.remove('active'); const fs = Array.from((e.dataTransfer && e.dataTransfer.files) || []); if (fs.length) uploadFiles(fs); });
    el.querySelector('#wd-btn-img').onclick = () => el.querySelector('#wd-file').click();
    el.querySelector('#wd-file').addEventListener('change', (e) => { const fs = Array.from(e.target.files || []); e.target.value = ''; if (fs.length) uploadFiles(fs); });
    el.querySelector('#wd-btn-copy').onclick = () => { navigator.clipboard?.writeText($txt.value).catch(() => {}); flashCopied(el.querySelector('#wd-btn-copy'), SVG.copy); };
    el.querySelector('#wd-btn-clear').onclick = () => { $txt.value = ''; window.electronAPI.wireDropClear({ images: false }).catch(() => {}); };
    $btnQr.onclick = (e) => { e.stopPropagation(); $btnQr.classList.toggle('active', $qrPop.classList.toggle('open')); };
    page.addEventListener('click', (e) => { if ($qrPop.classList.contains('open') && !$qrPop.contains(e.target) && !$btnQr.contains(e.target)) { $qrPop.classList.remove('open'); $btnQr.classList.remove('active'); } });
    el.querySelector('#wd-copy-url').onclick = () => { if (ctx.state.wireDrop.url) navigator.clipboard?.writeText(ctx.state.wireDrop.url).catch(() => {}); flashCopied(el.querySelector('#wd-copy-url'), SVG.link); ctx.showToast(ctx.tr('wd_toast_url_copied')); };
    el.querySelector('#wd-rotate').onclick = () => window.electronAPI.wireDropRotateToken().then(() => ctx.showToast(ctx.tr('wd_toast_token_rotated'))).catch(() => {});
    $pill.onclick = () => window.electronAPI.wireDropSyncReverse().catch(() => {});
    el.querySelector('#wd-lb').onclick = () => el.querySelector('#wd-lb').classList.remove('open');
    ctx.i18n.applyDom(el);
    syncWireDrop(el);
  }

  function syncWireDrop(el) {
    if (!el) return;
    const wd = ctx.state.wireDrop || {}, tr = ctx.tr, $txt = el.querySelector('#wd-text'), $pill = el.querySelector('#wd-pill');
    if ($txt && !(Date.now() - wdLastInputAt < 900 && document.activeElement === $txt) && typeof wd.text === 'string' && $txt.value !== wd.text) $txt.value = wd.text;
    if ($pill) {
      $pill.className = 'wd-dot-btn ' + (wd.reverseActive ? 'live' : 'warn') + ($pill.classList.contains('syncing') ? ' syncing' : '');
      $pill.title = tr(wd.reverseActive ? 'wd_reverse_on' : 'wd_reverse_off');
    }
    const qrFrame = el.querySelector('#wd-qr-frame');
    if (qrFrame && wd.qrSvg && qrFrame.dataset.url !== wd.url) { qrFrame.dataset.url = wd.url || ''; qrFrame.innerHTML = wd.qrSvg; }
    const $strip = el.querySelector('#wd-strip');
    if (!$strip) return;
    const list = Array.isArray(wd.images) ? wd.images : [], activeIds = new Set(list.map((i) => i.id));
    for (const k of [...wdCache.keys()]) if (!activeIds.has(k)) { wdCache.delete(k); wdReq.delete(k); }
    $strip.classList.toggle('has-items', list.length > 0); $strip.innerHTML = '';
    for (const item of list) {
      const card = document.createElement('div');
      card.className = 'wd-img-card' + (wdHasRendered && !wdRenderedIds.has(item.id) ? ' entering' : '');
      const img = document.createElement('img'); img.alt = item.name || 'image';
      if (wdCache.has(item.id)) img.src = wdCache.get(item.id);
      else if (!wdReq.has(item.id)) {
        wdReq.add(item.id);
        window.electronAPI.wireDropGetImageData(item.id).then((url) => { if (url) { wdCache.set(item.id, url); img.src = url; } }).catch(() => {});
      }
      img.onclick = () => { const src = wdCache.get(item.id); if (src) { el.querySelector('#wd-lb-img').src = src; el.querySelector('#wd-lb').classList.add('open'); } };
      const ov = document.createElement('div'); ov.className = 'wd-img-ov';
      const mk = (tKey, cls, svg, fn) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'wd-mini' + (cls ? ' ' + cls : ''); b.title = tr(tKey); b.innerHTML = svg;
        b.onclick = (e) => { e.stopPropagation(); fn(b); };
        return b;
      };
      ov.append(
        mk('wd_copy_img', '', SVG.miniCopy, (b) => { flashCopied(b, SVG.miniCopy); window.electronAPI.wireDropCopyImage(item.id).then((ok) => { if (ok) ctx.showToast(tr('wd_toast_img_copied')); }).catch(() => {}); }),
        mk('wd_save_img', '', SVG.miniSave, async (b) => {
          const r = b.getBoundingClientRect(), res = await window.electronAPI.wireDropSaveImage(item.id).catch(() => null);
          if (res && res.filename) { ctx.flyToDownloads({ startX: r.left + r.width / 2, startY: r.top + r.height / 2, thumbDataUrl: wdCache.get(item.id) || null }); ctx.showToast(tr('wd_toast_img_saved') + res.filename); }
        }),
        mk('wd_del_img', 'del', SVG.miniDel, () => { card.classList.add('removing'); setTimeout(() => window.electronAPI.wireDropDeleteImage(item.id).catch(() => {}), 170); })
      );
      card.append(img, ov); $strip.appendChild(card);
    }
    wdRenderedIds = activeIds; wdHasRendered = true;
  }

  function renderCockpit(el) {
    const linkSvg = (id, col) => `<svg class="ck-link" preserveAspectRatio="none" viewBox="0 0 120 12"><line x1="0" y1="6" x2="120" y2="6" stroke="var(--zf-border-strong)" stroke-width="2"/><line id="${id}" x1="0" y1="6" x2="120" y2="6" stroke="var(${col})" stroke-width="2.5" stroke-linecap="round" class="ck-flow" style="opacity:.15"/></svg>`;
    el.innerHTML = `<div class="iv-wrap">
      <div class="iv-card hidden" id="ck-banner" style="background:var(--zf-amber-tint);border-color:var(--zf-amber);display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12px"><span id="ck-banner-txt"></span><button class="btn-soft" id="ck-banner-help" type="button">Manual</button></div>
      <div class="ck-hero">
        <div class="ck-topo">
          <div class="ck-node"><div class="ck-ico">${svgIcon(20, '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M2 20h20"/>')}</div><span class="ck-node-lbl mono" id="ck-pc">127.0.0.1:7890</span></div>
          ${linkSvg('ck-f1', '--zf-emerald')}
          <div class="ck-node"><div class="ck-ico" id="ck-ph-ico">${svgIcon(20, '<rect x="6" y="2" width="12" height="20" rx="2.5"/><path d="M12 18h.01"/>')}</div><span class="ck-node-lbl" id="ck-ph"></span></div>
          ${linkSvg('ck-f2', '--zf-accent')}
          <div class="ck-node"><div class="ck-ico">${svgIcon(20, '<circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>')}</div><span class="ck-node-lbl mono" id="ck-ping"></span></div>
        </div>
        <div style="display:flex;align-items:center;gap:8px"><button class="ck-pwr" id="ck-btn-conn" type="button"></button><span class="help-q help-q-down" tabindex="0" data-i18n-tip="tip_cockpit_topo">?</span><button class="icon-btn" id="ck-btn-guide" type="button" data-i18n-title="cockpit_setup_title">${svgIcon(15, '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>', 1.9)}</button></div>
        <div class="ck-help-pop" id="ck-help-pop"><strong data-i18n="cockpit_setup_title"></strong><ol><li data-i18n="cockpit_step1"></li><li data-i18n="cockpit_step2"></li><li data-i18n="cockpit_step3"></li></ol></div>
      </div>
      <div class="iv-grid-2-1">
        <div class="iv-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:10px">
          <div style="display:flex;align-items:center;justify-content:space-between"><div><strong style="font-size:12px" data-i18n="cockpit_throughput"></strong> <span class="mono" id="ck-wave-txt" style="font-size:12px;color:var(--zf-accent);margin-left:8px">↓ 0 B · ↑ 0 B</span></div><button class="icon-btn" id="ck-reset" type="button" data-i18n-title="stats_reset">${svgIcon(14, '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>', 1.9)}</button></div>
          <svg id="ck-wave" viewBox="0 0 600 120" preserveAspectRatio="none" style="width:100%;height:124px"></svg>
        </div>
        <div class="ck-kpis">
          <div class="ck-kpi"><div><div class="ck-kpi-lbl" data-i18n="cockpit_traffic"></div><div class="ck-kpi-val mono" id="ck-kpi-traf">0 B</div></div><span class="ck-kpi-sub mono" id="ck-kpi-sub">↓ 0 · ↑ 0</span></div>
          <div class="ck-kpi"><div><div class="ck-kpi-lbl" data-i18n="cockpit_latency"></div><div class="ck-kpi-val mono" id="ck-kpi-lat">—</div></div><svg id="ck-spark" viewBox="0 0 80 28" width="74" height="24"></svg></div>
          <div class="ck-kpi"><div><div class="ck-kpi-lbl" data-i18n="cockpit_requests"></div><div class="ck-kpi-val mono" id="ck-kpi-req">0</div></div><span class="ck-kpi-sub mono" id="ck-kpi-ok">100% OK</span></div>
        </div>
      </div>
      <div class="iv-grid-2">
        <div class="ck-comp-grid">
          <button class="ck-comp" id="ck-wd" type="button"><div><div style="font-size:12px;font-weight:600" data-i18n="cockpit_wiredrop"></div><div class="ck-comp-sub mono" id="ck-wd-sub"></div></div><span class="ck-comp-dot"></span></button>
          <button class="ck-comp" id="ck-socks" type="button"><div><div class="label-with-help" style="font-size:12px;font-weight:600"><span data-i18n="cockpit_socks5"></span><span class="help-q" tabindex="0" data-i18n-tip="tip_dual_socks">?</span></div><div class="ck-comp-sub mono" id="ck-socks-sub"></div></div><span class="ck-comp-dot"></span></button>
          <button class="ck-comp" id="ck-mcp" type="button"><div><div class="label-with-help" style="font-size:12px;font-weight:600"><span data-i18n="cockpit_mcp"></span><span class="help-q" tabindex="0" data-i18n-tip="tip_mcp">?</span></div><div class="ck-comp-sub mono" id="ck-mcp-sub"></div></div><span class="ck-comp-dot"></span></button>
          <button class="ck-comp" id="ck-env" type="button"><div><div class="label-with-help" style="font-size:12px;font-weight:600"><span data-i18n="cockpit_shell_env"></span><span class="help-q" tabindex="0" data-i18n-tip="tip_proxy_env">?</span></div><div class="ck-comp-sub mono" data-i18n="cockpit_copy_proxy"></div></div>${svgIcon(13, '<path d="M5 12h14m-6-6 6 6-6 6"/>', 2).replace('currentColor', 'var(--zf-text-3)')}</button>
        </div>
        <div class="iv-card"><strong style="font-size:12px" data-i18n="cockpit_top_domains"></strong><div id="ck-hosts" style="margin-top:8px"></div></div>
      </div>
      <div class="ck-ports">
        <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px">
          <label style="color:var(--zf-text-2)"><span data-i18n="cockpit_local"></span> <input class="mono" type="number" id="ck-lp" min="1" max="65535"></label>
          <label style="color:var(--zf-text-2)"><span data-i18n="cockpit_phone"></span> <input class="mono" type="number" id="ck-rp" min="1" max="65535"></label>
          <div class="seg-group" id="ck-proto"><button class="seg-btn" type="button" data-proto="http">HTTP</button><button class="seg-btn" type="button" data-proto="socks5">SOCKS5</button></div>
        </div>
        <button class="btn-primary" id="ck-apply" type="button" data-i18n="cockpit_apply"></button>
      </div>
      <details style="font-size:12px;color:var(--zf-text-2)"><summary style="cursor:pointer" data-i18n="cockpit_diag"></summary><button class="btn-soft" id="ck-diag-btn" type="button" style="margin-top:8px" data-i18n="cockpit_run_diag"></button><pre id="ck-diag-out" class="mono" style="margin-top:8px;padding:12px;border-radius:10px;background:var(--zf-surface);border:1px solid var(--zf-border);font-size:11px;white-space:pre-wrap;max-height:260px;overflow:auto" data-i18n="cockpit_diag_idle"></pre></details>
    </div>`;
    el.querySelectorAll('.help-q').forEach((q) => q.addEventListener('click', (e) => e.stopPropagation()));
    el.querySelector('#ck-btn-conn').onclick = () => ctx.toggleConnection();
    el.querySelector('#ck-btn-guide').onclick = () => el.querySelector('#ck-help-pop').classList.toggle('open');
    el.querySelector('#ck-banner-help').onclick = () => ctx.showAdbHelp();
    el.querySelector('#ck-reset').onclick = () => window.electronAPI.resetStats().then(() => { ctx.showToast('Counters reset', 'muted'); syncCockpit(el); }).catch(() => {});
    el.querySelector('#ck-wd').onclick = () => ctx.openInternal('wiredrop');
    el.querySelector('#ck-socks').onclick = () => {
      const base = parseInt(ctx.state.config.localPort, 10) || 7890;
      ctx.state.config.socksPort = ctx.state.config.socksPort > 0 ? 0 : (base < 65535 ? base + 1 : base - 1);
      ctx.persistConfig();
      ctx.showToast(`Dual SOCKS5 ${ctx.state.config.socksPort ? 'enabled' : 'disabled'}`, ctx.state.config.socksPort ? 'success' : 'muted');
    };
    el.querySelector('#ck-mcp').onclick = () => { ctx.state.config.mcpEnabled = !ctx.state.config.mcpEnabled; ctx.persistConfig(); ctx.showToast(`MCP server ${ctx.state.config.mcpEnabled ? 'enabled' : 'disabled'}`, ctx.state.config.mcpEnabled ? 'success' : 'muted'); };
    el.querySelector('#ck-env').onclick = () => ctx.copyEnv();
    const savePorts = (proto) => {
      ctx.state.config.localPort = parseInt(el.querySelector('#ck-lp').value, 10) || 7890;
      ctx.state.config.remotePort = parseInt(el.querySelector('#ck-rp').value, 10) || 7890;
      if (proto) ctx.state.config.proxyType = proto;
      ctx.persistConfig(); ctx.showToast(ctx.tr('toast_settings_saved'));
    };
    el.querySelectorAll('#ck-proto .seg-btn').forEach((b) => { b.onclick = () => savePorts(b.dataset.proto); });
    el.querySelector('#ck-apply').onclick = () => savePorts();
    el.querySelector('#ck-diag-btn').onclick = async () => {
      const out = el.querySelector('#ck-diag-out'); out.textContent = 'Running...';
      try {
        const r = await window.electronAPI.diagnoseAdb();
        out.textContent = [`adb path: ${r.adbPath}${r.exists === false ? ' (MISSING)' : ''}`, `version:  ${r.version}`, `server: ${r.serverRunning}  ready: ${r.ready}`, `devices: ${JSON.stringify(r.devices)}`, '', r.output].join('\n');
      } catch (err) { out.textContent = err.message; }
    };
    ctx.i18n.applyDom(el); syncCockpit(el);
    window.electronAPI.getStats().then((d) => { if (currentView === 'adb-status') syncCockpit(el, d); }).catch(() => {});
  }

  function syncCockpit(el, statsData = null) {
    if (!el) return;
    const s = ctx.state, cfg = s.config, tr = ctx.tr;
    const dev = s.devices.find((d) => d.id === cfg.deviceId) || s.devices[0], banner = el.querySelector('#ck-banner');
    if (s.adbDownload !== null && s.adbDownload !== undefined) { banner.classList.remove('hidden'); el.querySelector('#ck-banner-txt').textContent = `Downloading Platform-Tools... ${s.adbDownload}%`; }
    else if (s.adbError && s.adbError.fatal !== false) { banner.classList.remove('hidden'); el.querySelector('#ck-banner-txt').textContent = s.adbError.message || 'ADB not found'; }
    else banner.classList.add('hidden');
    el.querySelector('#ck-pc').textContent = `127.0.0.1:${cfg.localPort || 7890}`;
    el.querySelector('#ck-ph').textContent = dev ? dev.id : tr('no_device');
    const phIco = el.querySelector('#ck-ph-ico'), f1 = el.querySelector('#ck-f1'), f2 = el.querySelector('#ck-f2'), ping = el.querySelector('#ck-ping'), btn = el.querySelector('#ck-btn-conn');
    const online = !!(s.connected && s.tunnelAlive && !s.proxyReason), proxyDown = !!(s.connected && s.tunnelAlive && s.proxyReason);
    phIco.className = 'ck-ico' + (online ? ' on' : (proxyDown || s.autoConnecting ? ' warn' : ''));
    f1.style.opacity = s.connected ? '1' : (s.autoConnecting ? '.5' : '.15'); f2.style.opacity = online ? '1' : '.15';
    ping.textContent = online ? (typeof s.latencyMs === 'number' ? `${s.latencyMs} ms` : tr('cockpit_online')) : proxyDown ? tr('proxy_down') : s.autoConnecting ? tr('cockpit_connecting') : tr('cockpit_locked');
    ping.style.color = online ? 'var(--zf-emerald)' : (proxyDown || s.autoConnecting ? 'var(--zf-amber)' : 'var(--zf-text-3)');
    btn.className = 'ck-pwr' + (online ? ' on' : proxyDown ? ' warn' : ''); btn.disabled = !!s.autoConnecting && !s.connected;
    btn.textContent = online ? tr('cockpit_connected') : proxyDown ? tr('cockpit_proxy_down') : s.autoConnecting ? tr('cockpit_connecting') : tr('cockpit_connect');
    const lp = el.querySelector('#ck-lp'), rp = el.querySelector('#ck-rp');
    if (document.activeElement !== lp) lp.value = cfg.localPort || 7890;
    if (document.activeElement !== rp) rp.value = cfg.remotePort || 7890;
    el.querySelectorAll('#ck-proto .seg-btn').forEach((b) => b.classList.toggle('active', b.dataset.proto === (cfg.proxyType === 'socks5' ? 'socks5' : 'http')));
    const wd = s.wireDrop || {}, mcpOn = !!(cfg.mcpEnabled || (s.mcp && s.mcp.listening));
    el.querySelector('#ck-wd').className = 'ck-comp' + (wd.reverseActive ? ' on' : '');
    el.querySelector('#ck-wd-sub').textContent = wd.reverseActive ? `USB :${wd.port || cfg.wireDropPort || 7895}` : tr('cockpit_wiredrop_open');
    el.querySelector('#ck-socks').className = 'ck-comp' + (cfg.socksPort > 0 ? ' cyan' : '');
    el.querySelector('#ck-socks-sub').textContent = cfg.socksPort > 0 ? `:${(cfg.localPort || 7890) + 1}` : tr('cockpit_off');
    el.querySelector('#ck-mcp').className = 'ck-comp' + (mcpOn ? ' on' : '');
    el.querySelector('#ck-mcp-sub').textContent = mcpOn ? `:${cfg.mcpPort || 8787}` : tr('cockpit_off');
    if (!statsData || !statsData.traffic) return;
    const t = statsData.traffic;
    el.querySelector('#ck-kpi-traf').textContent = fmtBytes((t.bytesDown || 0) + (t.bytesUp || 0));
    el.querySelector('#ck-kpi-sub').textContent = el.querySelector('#ck-wave-txt').textContent = `↓ ${fmtBytes(t.bytesDown)} · ↑ ${fmtBytes(t.bytesUp)}`;
    el.querySelector('#ck-kpi-req').textContent = String(t.requests || 0);
    el.querySelector('#ck-kpi-ok').textContent = `${t.requests ? (((t.requests - (t.errors || 0)) / t.requests) * 100).toFixed(1) : '100'}% OK`;
    const probes = ((statsData.tunnel && statsData.tunnel.probeHistory) || []).slice(-16);
    el.querySelector('#ck-kpi-lat').textContent = probes.length ? `${probes[probes.length - 1].ms} ms` : '—';
    const spark = el.querySelector('#ck-spark');
    if (probes.length < 2) spark.innerHTML = '<line x1="2" y1="18" x2="78" y2="18" stroke="var(--zf-border-strong)" stroke-width="1.5" stroke-dasharray="3 3"/>';
    else { const mx = Math.max(10, ...probes.map((p) => p.ms || 0)); spark.innerHTML = `<polyline fill="none" stroke="var(--zf-emerald)" stroke-width="2" points="${probes.map((p, i) => `${(2 + (i / (probes.length - 1)) * 76).toFixed(1)},${(24 - ((p.ms || 0) / mx) * 18).toFixed(1)}`).join(' ')}"/>`; }
    const mins = (t.minutes || []).slice(-20), wave = el.querySelector('#ck-wave');
    const base = '<defs><linearGradient id="wg" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="var(--zf-accent)" stop-opacity=".32"/><stop offset="100%" stop-color="var(--zf-accent)" stop-opacity="0"/></linearGradient></defs><line x1="0" y1="118" x2="600" y2="118" stroke="var(--zf-border)"/>';
    if (mins.length < 2) wave.innerHTML = base + '<path d="M0,116 L600,116" stroke="var(--zf-accent)" stroke-opacity=".4"/>';
    else {
      const md = Math.max(1024, ...mins.map((m) => m.bytesDown || 0));
      const pts = mins.map((m, i) => `${((i / (mins.length - 1)) * 600).toFixed(1)},${(114 - ((m.bytesDown || 0) / md) * 98).toFixed(1)}`).join(' L');
      wave.innerHTML = `${base}<path d="M${pts} L600,118 L0,118 Z" fill="url(#wg)"/><path d="M${pts}" fill="none" stroke="var(--zf-accent)" stroke-width="2"/>`;
    }
    const hosts = (t.hosts || []).slice(0, 4), maxB = Math.max(1, ...hosts.map((h) => h.bytes || 0));
    el.querySelector('#ck-hosts').innerHTML = hosts.length ? hosts.map((h) => `<div class="ck-host-row"><span class="mono" style="width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(h.host)}</span><span class="ck-host-bar"><span style="width:${Math.round(((h.bytes || 0) / maxB) * 100)}%"></span></span><span class="mono" style="width:64px;text-align:right;color:var(--zf-text-2)">${esc(fmtBytes(h.bytes))}</span></div>`).join('') : `<div style="font-size:12px;color:var(--zf-text-3)">${esc(tr('cockpit_no_traffic'))}</div>`;
  }

  function renderHistory(el, items = []) {
    el.innerHTML = `<div class="iv-wrap" style="max-width:740px"><div style="display:flex;align-items:center;gap:10px"><h1 style="font-size:18px;font-weight:600;margin-right:auto" data-i18n="history_title"></h1><input id="iv-hist-q" type="search" style="width:220px;height:30px;padding:0 10px;border-radius:8px;border:1px solid var(--zf-border);background:var(--zf-surface);color:var(--zf-text);outline:none" data-i18n-placeholder="history_search_ph"><button class="btn-soft-danger" id="iv-hist-clr" type="button" data-i18n="clear"></button></div><div class="iv-card" id="iv-hist-list" style="padding:6px"></div></div>`;
    const qInput = el.querySelector('#iv-hist-q'); qInput.value = histQuery;
    qInput.oninput = () => { histQuery = qInput.value; syncHistory(el, items); };
    el.querySelector('#iv-hist-clr').onclick = () => { if (confirm(ctx.tr('history_confirm_clear'))) window.electronAPI.clearHistory().then(() => syncHistory(el, [])).catch(() => {}); };
    ctx.i18n.applyDom(el); syncHistory(el, items);
  }

  function syncHistory(el, items) {
    const listEl = el && el.querySelector('#iv-hist-list');
    if (!listEl) return;
    const q = histQuery.trim().toLowerCase();
    const filtered = q ? items.filter((i) => (i.title || '').toLowerCase().includes(q) || (i.url || '').toLowerCase().includes(q)) : items;
    if (!filtered.length) { listEl.innerHTML = `<div class="downloads-empty">${esc(ctx.tr(items.length ? 'history_no_match' : 'history_empty'))}</div>`; return; }
    listEl.innerHTML = '';
    for (const item of filtered.slice(0, 200)) {
      const row = document.createElement('div'); row.className = 'hist-row';
      const time = item.timestamp ? new Date(item.timestamp).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
      row.innerHTML = `<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(item.title || item.url)}</span><span class="mono" style="font-size:11px;color:var(--zf-text-3)">${esc(time)}</span><button class="wd-mini del" type="button">×</button>`;
      row.onclick = () => ctx.navigate(item.url);
      row.querySelector('button').onclick = (e) => { e.stopPropagation(); window.electronAPI.deleteHistory(item.url).then((next) => syncHistory(el, next || [])).catch(() => {}); };
      listEl.appendChild(row);
    }
  }

  function renderStats(el, d) {
    el.innerHTML = `<div class="iv-wrap"><div style="display:flex;align-items:center;justify-content:space-between"><h1 style="font-size:18px;font-weight:600" data-i18n="stats_title"></h1><button class="btn-soft" id="iv-st-reset" type="button" data-i18n="stats_reset"></button></div><div class="iv-grid-2" id="iv-st-body"></div></div>`;
    el.querySelector('#iv-st-reset').onclick = () => window.electronAPI.resetStats().then(() => window.electronAPI.getStats()).then((n) => syncStats(el, n)).catch(() => {});
    ctx.i18n.applyDom(el); if (d) syncStats(el, d);
  }

  function syncStats(el, d) {
    const body = el && el.querySelector('#iv-st-body');
    if (!body || !d) return;
    const t = d.traffic || {}, tun = d.tunnel || {}, dl = d.downloads || {}, wd = d.wireDrop || {}, tr = ctx.tr;
    body.innerHTML = `
      <div class="iv-card"><div class="ck-kpi-lbl">${esc(tr('cockpit_traffic'))}</div><div class="ck-kpi-val mono">${esc(fmtBytes((t.bytesDown || 0) + (t.bytesUp || 0)))}</div><div class="ck-kpi-sub mono">↓ ${esc(fmtBytes(t.bytesDown))} · ↑ ${esc(fmtBytes(t.bytesUp))} · ${t.requests || 0} ${esc(tr('cockpit_requests'))}</div></div>
      <div class="iv-card"><div class="ck-kpi-lbl">ADB</div><div class="ck-kpi-val mono">${esc(tun.connected ? (tun.device || tr('stats_online')) : tr('stats_offline'))}</div><div class="ck-kpi-sub mono">127.0.0.1:${tun.localPort || 7890} · ${dl.total || 0} ${esc(tr('downloads'))}</div></div>
      <div class="iv-card"><div class="ck-kpi-lbl">${esc(tr('wd_title'))}</div><div class="ck-kpi-val mono">${wd.reverseActive ? tr('wd_reverse_on') : tr('wd_reverse_off')}</div><div class="ck-kpi-sub mono">:${wd.port || 7895} · ${wd.imageCount || 0} imgs</div></div>
      <div class="iv-card"><div class="ck-kpi-lbl">${esc(tr('cockpit_top_domains'))}</div><div style="margin-top:6px;font-size:12px" class="mono">${(t.hosts || []).slice(0, 4).map((h) => `${esc(h.host)} (${esc(fmtBytes(h.bytes))})`).join('<br>') || esc(tr('cockpit_no_traffic'))}</div></div>`;
  }

  function render(viewName, container, hostCtx, data) {
    ctx = hostCtx; currentView = viewName;
    if (viewName === 'newtab') renderNewTab(container);
    else if (viewName === 'wiredrop') renderWireDrop(container);
    else if (viewName === 'adb-status') renderCockpit(container);
    else if (viewName === 'history') { renderHistory(container, data || []); window.electronAPI.getHistory().then((l) => { if (currentView === 'history') syncHistory(container, l || []); }).catch(() => {}); }
    else if (viewName === 'stats') { renderStats(container, data); window.electronAPI.getStats().then((d) => { if (currentView === 'stats') syncStats(container, d); }).catch(() => {}); }
  }

  function sync(viewName, container, data) {
    if (!ctx || !container || currentView !== viewName) return;
    if (viewName === 'newtab') syncNewTab(container);
    else if (viewName === 'wiredrop') syncWireDrop(container);
    else if (viewName === 'adb-status') syncCockpit(container, data);
    else if (viewName === 'history' && Array.isArray(data)) syncHistory(container, data);
    else if (viewName === 'stats' && data) syncStats(container, data);
  }

  global.APB_VIEWS = { render, sync };
})(window);
