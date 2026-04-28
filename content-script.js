(function () {
  const PANEL_ID = 'play2tv-panel';
  const MINIMIZED_ICON_ID = 'play2tv-minimized-icon';
  const STYLE_ID = 'play2tv-styles';

  let state = {
    visible: false,
    minimized: false,
    scanning: false,
    devices: [],
    devicesCached: false,
    selectedDevice: null,
    sniffedUrls: [],
    playing: false,
    activeTab: 'devices'
  };

  let dragState = null;

  const VIDEO_EXTENSIONS = new Set([
    '.mp4', '.m4v', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm',
    '.m3u8', '.ts', '.3gp', '.ogv'
  ]);
  const VIDEO_MIME_PREFIXES = ['video/', 'application/vnd.apple.mpegurl', 'application/x-mpegurl'];

  function isVideoURL(urlStr) {
    if (!urlStr) return false;
    const lower = urlStr.toLowerCase();
    try {
      const url = new URL(lower);
      const ext = url.pathname.match(/\.[a-z0-9]+$/);
      if (ext && VIDEO_EXTENSIONS.has(ext[0])) return true;
    } catch {
      for (const ext of VIDEO_EXTENSIONS) {
        if (lower.endsWith(ext)) return true;
      }
    }
    return false;
  }

  function isVideoContentType(contentType) {
    if (!contentType) return false;
    const ct = contentType.toLowerCase().split(';')[0].trim();
    for (const prefix of VIDEO_MIME_PREFIXES) {
      if (ct.startsWith(prefix)) return true;
    }
    return false;
  }

  function isLikelyPlayable(url, contentType) {
    const lower = url.toLowerCase();
    const unplayablePatterns = ['.m4s', 'chunk', 'segment', 'fragment', 'init.', 'part.', '.ts?'];
    for (const p of unplayablePatterns) {
      if (lower.includes(p)) return false;
    }
    if (contentType === 'manual' || contentType === 'page-scan' || contentType === 'unknown') {
      return isVideoURL(url);
    }
    return true;
  }

  const log = {
    info: (msg, data) => console.log(`[play2TV:Panel] ${msg}`, data !== undefined ? data : ''),
    warn: (msg, data) => console.warn(`[play2TV:Panel] ⚠ ${msg}`, data !== undefined ? data : ''),
    error: (msg, data) => console.error(`[play2TV:Panel] ✘ ${msg}`, data !== undefined ? data : '')
  };

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      #${PANEL_ID}, #${PANEL_ID} * { box-sizing: border-box; margin: 0; padding: 0; line-height: 1.4; }
      #${PANEL_ID} {
        all: initial; position: fixed; bottom: 24px; right: 24px; width: 380px; max-height: 520px;
        background: #1a1a2e; color: #e0e0e0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        font-size: 14px; border-radius: 12px; box-shadow: 0 8px 32px rgba(0,0,0,0.4);
        z-index: 2147483647; overflow: hidden; display: flex; flex-direction: column;
        user-select: none; border: 1px solid #2a2a4a;
      }
      #${PANEL_ID}.hidden { display: none !important; }
      #${PANEL_ID} .p-header {
        display: flex; align-items: center; justify-content: space-between;
        padding: 10px 14px; background: #16213e; cursor: grab; border-bottom: 1px solid #2a2a4a; flex-shrink: 0;
      }
      #${PANEL_ID} .p-header:active { cursor: grabbing; }
      #${PANEL_ID} .p-title { font-weight: 600; font-size: 14px; color: #e94560; display: flex; align-items: center; gap: 8px; }
      #${PANEL_ID} .p-title svg { width: 16px; height: 16px; fill: #e94560; }
      #${PANEL_ID} .p-header-actions { display: flex; gap: 4px; }
      #${PANEL_ID} .p-header-actions button {
        background: none; border: none; color: #888; cursor: pointer; padding: 2px 6px; border-radius: 4px; font-size: 15px; line-height: 1;
      }
      #${PANEL_ID} .p-header-actions button:hover { background: #2a2a4a; color: #fff; }
      #${PANEL_ID} .p-tabs {
        display: flex; background: #12122a; border-bottom: 1px solid #2a2a4a; flex-shrink: 0;
      }
      #${PANEL_ID} .p-tab {
        flex: 1; padding: 8px; text-align: center; cursor: pointer; font-size: 12px; color: #888;
        border-bottom: 2px solid transparent; transition: all 0.2s;
      }
      #${PANEL_ID} .p-tab:hover { color: #ccc; }
      #${PANEL_ID} .p-tab.active { color: #e94560; border-bottom-color: #e94560; }
      #${PANEL_ID} .p-body { padding: 10px 14px; overflow-y: auto; flex: 1; min-height: 120px; max-height: 320px; }
      #${PANEL_ID} .p-footer {
        padding: 8px 14px 10px; border-top: 1px solid #2a2a4a; flex-shrink: 0;
      }
      #${PANEL_ID} .p-status-bar {
        padding: 4px 14px; font-size: 11px; color: #666; text-align: center; flex-shrink: 0;
        background: #12122a; border-top: 1px solid #2a2a4a;
      }
      #${PANEL_ID} .p-btn {
        display: inline-flex; align-items: center; justify-content: center; gap: 4px;
        padding: 7px 14px; border: none; border-radius: 6px; cursor: pointer; font-size: 12px; font-weight: 500;
        transition: background 0.2s, opacity 0.2s;
      }
      #${PANEL_ID} .p-btn-primary { background: #e94560; color: #fff; width: 100%; }
      #${PANEL_ID} .p-btn-primary:hover { background: #d63851; }
      #${PANEL_ID} .p-btn-primary:disabled { opacity: 0.4; cursor: not-allowed; }
      #${PANEL_ID} .p-btn-secondary { background: #2a2a4a; color: #ccc; }
      #${PANEL_ID} .p-btn-secondary:hover { background: #3a3a5a; }
      #${PANEL_ID} .p-btn-small { padding: 5px 10px; font-size: 11px; background: #2a2a4a; color: #ccc; border: none; border-radius: 4px; cursor: pointer; }
      #${PANEL_ID} .p-btn-small:hover { background: #3a3a5a; }
      #${PANEL_ID} .p-btn-danger { background: #8a1a1a; color: #fff; }
      #${PANEL_ID} .p-btn-danger:hover { background: #a52020; }
      #${PANEL_ID} .p-device-list { list-style: none; }
      #${PANEL_ID} .p-device-item {
        display: flex; align-items: center; justify-content: space-between;
        padding: 8px 10px; margin-bottom: 4px; background: #16213e; border-radius: 6px;
        border: 1px solid #2a2a4a; cursor: pointer; transition: border-color 0.2s;
      }
      #${PANEL_ID} .p-device-item:hover { border-color: #e94560; }
      #${PANEL_ID} .p-device-item.selected { border-color: #e94560; background: #1e2a50; }
      #${PANEL_ID} .p-device-info { flex: 1; min-width: 0; }
      #${PANEL_ID} .p-device-name { font-weight: 500; font-size: 13px; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      #${PANEL_ID} .p-device-ip { font-size: 11px; color: #888; margin-top: 1px; }
      #${PANEL_ID} .p-device-badge { flex-shrink: 0; font-size: 10px; padding: 2px 6px; border-radius: 8px; background: #0f3460; color: #7ec8e3; margin-left: 6px; }
      #${PANEL_ID} .p-video-list { list-style: none; }
      #${PANEL_ID} .p-video-item {
        padding: 8px 10px; margin-bottom: 4px; background: #16213e; border-radius: 6px;
        border: 1px solid #2a2a4a; cursor: pointer; transition: border-color 0.2s;
      }
      #${PANEL_ID} .p-video-item:hover { border-color: #e94560; }
      #${PANEL_ID} .p-video-item .p-video-name { font-size: 12px; color: #fff; word-break: break-all; }
      #${PANEL_ID} .p-video-item .p-video-meta { font-size: 10px; color: #888; margin-top: 2px; }
      #${PANEL_ID} .p-video-item .p-video-play {
        display: inline-block; margin-top: 4px; padding: 2px 8px; background: #e94560; color: #fff;
        border-radius: 4px; font-size: 11px; text-align: center;
      }
      #${PANEL_ID} .p-remote { text-align: center; padding: 6px 0; }
      #${PANEL_ID} .p-remote .p-remote-device { font-size: 12px; color: #aaa; margin-bottom: 8px; }
      #${PANEL_ID} .p-remote .p-remote-state { font-size: 13px; color: #7ec8e3; margin-bottom: 10px; }
      #${PANEL_ID} .p-remote-controls { display: flex; gap: 8px; justify-content: center; margin-bottom: 10px; }
      #${PANEL_ID} .p-remote-controls button {
        width: 44px; height: 44px; border-radius: 50%; border: 2px solid #2a2a4a; background: #16213e;
        color: #fff; font-size: 18px; cursor: pointer; display: flex; align-items: center; justify-content: center;
        transition: all 0.2s;
      }
      #${PANEL_ID} .p-remote-controls button:hover { border-color: #e94560; background: #1e2a50; }
      #${PANEL_ID} .p-remote-controls button:disabled { opacity: 0.3; cursor: not-allowed; }
      #${PANEL_ID} .p-volume-section { display: flex; align-items: center; gap: 8px; justify-content: center; margin-top: 4px; }
      #${PANEL_ID} .p-volume-section label { font-size: 11px; color: #888; }
      #${PANEL_ID} .p-volume-section input[type=range] {
        width: 120px; height: 4px; -webkit-appearance: none; background: #2a2a4a; border-radius: 2px; outline: none;
      }
      #${PANEL_ID} .p-volume-section input[type=range]::-webkit-slider-thumb {
        -webkit-appearance: none; width: 14px; height: 14px; border-radius: 50%; background: #e94560; cursor: pointer;
      }
      #${PANEL_ID} .p-volume-section .p-vol-value { font-size: 12px; color: #ccc; min-width: 28px; text-align: right; }
      #${PANEL_ID} .p-empty { text-align: center; padding: 20px 0; color: #666; font-size: 12px; }
      #${PANEL_ID} .p-empty svg { width: 36px; height: 36px; fill: #333; margin-bottom: 8px; }
      #${PANEL_ID} .p-spinner {
        display: inline-block; width: 14px; height: 14px; border: 2px solid #444; border-top-color: #e94560;
        border-radius: 50%; animation: p-spin 0.8s linear infinite; vertical-align: middle;
      }
      @keyframes p-spin { to { transform: rotate(360deg); } }
      #${PANEL_ID} .p-error { color: #e94560; font-size: 12px; text-align: center; padding: 10px 0; }
      #${PANEL_ID} .p-success { color: #4caf50; font-size: 12px; text-align: center; padding: 4px 0; }
      #${MINIMIZED_ICON_ID} {
        all: initial; position: fixed; bottom: 24px; right: 24px; width: 44px; height: 44px;
        background: #e94560; border-radius: 50%; box-shadow: 0 4px 16px rgba(233,69,96,0.4);
        cursor: pointer; z-index: 2147483647; display: flex; align-items: center; justify-content: center;
        transition: transform 0.2s;
      }
      #${MINIMIZED_ICON_ID}:hover { transform: scale(1.1); }
      #${MINIMIZED_ICON_ID}.hidden { display: none !important; }
      #${MINIMIZED_ICON_ID} svg { width: 22px; height: 22px; fill: #fff; }
    `;
    document.head.appendChild(style);
    log.info('Styles injected');
  }

  function createPanel() {
    if (document.getElementById(PANEL_ID)) return;
    injectStyles();

    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    panel.className = 'hidden';
    panel.innerHTML = `
      <div class="p-header">
        <div class="p-title">
          <svg viewBox="0 0 24 24"><path d="M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h5v2h8v-2h5c1.1 0 1.99-.9 1.99-2L23 5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z"/></svg>
          play2TV
        </div>
        <div class="p-header-actions">
          <button id="p-btn-minimize" title="Minimize">─</button>
          <button id="p-btn-close" title="Close">✕</button>
        </div>
      </div>
      <div class="p-tabs">
        <div class="p-tab active" data-tab="devices">📡 Devices</div>
        <div class="p-tab" data-tab="videos">🎬 Videos</div>
        <div class="p-tab" data-tab="remote">🎮 Remote</div>
      </div>
      <div class="p-body" id="p-body"></div>
      <div class="p-footer" id="p-footer"></div>
      <div class="p-status-bar" id="p-status-bar">Ready</div>
    `;

    document.body.appendChild(panel);

    const minimizedIcon = document.createElement('div');
    minimizedIcon.id = MINIMIZED_ICON_ID;
    minimizedIcon.className = 'hidden';
    minimizedIcon.innerHTML = `<svg viewBox="0 0 24 24"><path d="M21 3H3c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h5v2h8v-2h5c1.1 0 1.99-.9 1.99-2L23 5c0-1.1-.9-2-2-2zm0 14H3V5h18v12z"/></svg>`;
    document.body.appendChild(minimizedIcon);

    log.info('Panel DOM created');
    bindEvents(panel, minimizedIcon);
    switchTab('devices');
    return panel;
  }

  function bindEvents(panel, minimizedIcon) {
    const header = panel.querySelector('.p-header');
    header.addEventListener('mousedown', startDrag);
    document.addEventListener('mousemove', onDrag);
    document.addEventListener('mouseup', endDrag);

    panel.querySelector('#p-btn-minimize').addEventListener('click', () => {
      log.info('Minimize');
      panel.classList.add('hidden');
      minimizedIcon.classList.remove('hidden');
      state.minimized = true;
      chrome.runtime.sendMessage({ type: 'PANEL_MINIMIZED' });
    });

    minimizedIcon.addEventListener('click', () => {
      minimizedIcon.classList.add('hidden');
      panel.classList.remove('hidden');
      state.minimized = false;
      chrome.runtime.sendMessage({ type: 'PANEL_RESTORED' });
    });

    panel.querySelector('#p-btn-close').addEventListener('click', () => {
      log.info('Close');
      destroy();
      chrome.runtime.sendMessage({ type: 'PANEL_CLOSED' });
    });

    panel.querySelectorAll('.p-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        const t = tab.dataset.tab;
        log.info(`Switch tab: ${t}`);
        switchTab(t);
      });
    });
  }

  function startDrag(e) {
    if (e.target.tagName === 'BUTTON') return;
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    dragState = {
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top
    };
  }

  function onDrag(e) {
    if (!dragState) return;
    const panel = document.getElementById(PANEL_ID);
    if (!panel) return;
    panel.style.left = `${e.clientX - dragState.offsetX}px`;
    panel.style.top = `${e.clientY - dragState.offsetY}px`;
    panel.style.bottom = 'auto';
    panel.style.right = 'auto';
  }

  function endDrag() {
    dragState = null;
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(`#${PANEL_ID} .p-tab`).forEach(t => {
      t.classList.toggle('active', t.dataset.tab === tabName);
    });

    if (tabName === 'devices') renderDevicesTab();
    else if (tabName === 'videos') renderVideosTab();
    else if (tabName === 'remote') renderRemoteTab();
  }

  function renderDevicesTab() {
    const body = document.querySelector(`#${PANEL_ID} #p-body`);
    const footer = document.querySelector(`#${PANEL_ID} #p-footer`);
    if (!body || !footer) return;

    if (state.devices.length === 0) {
      body.innerHTML = `
        <div class="p-empty">
          <div>Click below to scan for DLNA devices</div>
        </div>
      `;
    } else {
      const sourceLabel = state.devicesCached ? '(from cache - click scan to refresh)' : '(scanned)';
      let html = `<div style="font-size:11px;color:#888;margin-bottom:6px">${state.devices.length} device(s) ${sourceLabel}</div>`;
      html += '<ul class="p-device-list">';
      for (const d of state.devices) {
        const isSelected = state.selectedDevice && state.selectedDevice.udn === d.udn;
        const label = d.isMediaRenderer ? '📺 Renderer' : d.isMediaServer ? '📁 Server' : '📡 DLNA';
        html += `
          <li class="p-device-item ${isSelected ? 'selected' : ''}" data-udn="${d.udn || ''}">
            <div class="p-device-info">
              <div class="p-device-name">${escapeHTML(d.name)}</div>
              <div class="p-device-ip">${d.ip}:${d.port}</div>
            </div>
            <span class="p-device-badge">${label}</span>
          </li>
        `;
      }
      html += '</ul>';
      body.innerHTML = html;

      body.querySelectorAll('.p-device-item').forEach(el => {
        el.addEventListener('click', () => {
          const udn = el.dataset.udn;
          const device = state.devices.find(d => (d.udn || '') === udn);
          if (device) {
            state.selectedDevice = device;
            log.info(`Device selected: ${device.name}`);
            chrome.runtime.sendMessage({ type: 'SELECT_DEVICE', payload: { device } });
            renderDevicesTab();
            updateStatusBar(`Selected: ${device.name}`);
          }
        });
      });
    }

    footer.innerHTML = `
      <button class="p-btn p-btn-primary" id="p-btn-scan">
        ${state.scanning ? '<span class="p-spinner"></span> Scanning...' : '🔍 Scan DLNA Devices'}
      </button>
    `;
    footer.querySelector('#p-btn-scan').addEventListener('click', startScan);
  }

  function renderVideosTab() {
    const body = document.querySelector(`#${PANEL_ID} #p-body`);
    const footer = document.querySelector(`#${PANEL_ID} #p-footer`);
    if (!body || !footer) return;

    if (state.sniffedUrls.length === 0) {
      body.innerHTML = `
        <div class="p-empty">
          <div>No video streams detected</div>
          <div style="font-size:11px;color:#888;margin-top:4px">For YouTube/Bilibili: click "Reload Page" below</div>
        </div>
        <div id="p-sniff-stats" style="font-size:10px;color:#555;margin-bottom:6px;margin-top:8px">Sniffing stats: checking...</div>
      `;
    } else {
      const playableUrls = state.sniffedUrls.filter(v => isLikelyPlayable(v.url, v.contentType));
      const nonPlayableCount = state.sniffedUrls.length - playableUrls.length;
      let html = `<div style="font-size:11px;color:#888;margin-bottom:6px">${playableUrls.length} video(s) detected${nonPlayableCount > 0 ? ` (${nonPlayableCount} segment/chunk URL hidden)` : ''}</div>`;
      html += `<div id="p-sniff-stats" style="font-size:10px;color:#555;margin-bottom:6px">Sniffing stats: checking...</div>`;
      html += '<ul class="p-video-list">';
      for (const v of playableUrls) {
        const fmt = v.contentType && v.contentType !== 'unknown'
          ? v.contentType.replace('video/', '').split(';')[0]
          : v.url.match(/\.(\w+)(\?|$)/)?.[1] || '?';
        html += `
          <li class="p-video-item" data-url="${escapeHTML(v.url)}">
            <div class="p-video-name">${escapeHTML(v.filename)}</div>
            <div class="p-video-meta">${fmt.toUpperCase()} · ${v.url.length > 60 ? escapeHTML(v.url.substring(0, 60)) + '...' : escapeHTML(v.url)}</div>
            <div class="p-video-play">▶ Play on ${state.selectedDevice ? escapeHTML(state.selectedDevice.name) : 'select device'}</div>
          </li>
        `;
      }
      html += '</ul>';
      body.innerHTML = html;

      body.querySelectorAll('.p-video-item').forEach(el => {
        el.addEventListener('click', () => {
          const url = el.dataset.url;
          if (!state.selectedDevice) {
            updateStatusBar('⚠ Select a device first (Devices tab)');
            switchTab('devices');
            return;
          }
          playVideo(url);
        });
      });
    }

    footer.innerHTML = `
      <div style="display:flex;gap:6px">
        <button class="p-btn p-btn-secondary" id="p-btn-pick" style="flex:1">👆 Pick</button>
        <button class="p-btn p-btn-secondary" id="p-btn-paste" style="flex:1">📋 Paste</button>
        <button class="p-btn p-btn-secondary" id="p-btn-reload" style="flex:1">🔄 Reload</button>
      </div>
      <div id="p-paste-area" style="display:none;margin-top:6px;gap:4px;flex-direction:column">
        <input id="p-paste-input" type="text" placeholder="Paste video URL and press Enter"
          style="width:100%;padding:6px 8px;border:1px solid #2a2a4a;border-radius:4px;background:#16213e;color:#e0e0e0;font-size:12px;outline:none">
      </div>
      <div style="display:flex;gap:6px;margin-top:4px">
        <button class="p-btn p-btn-secondary" id="p-btn-refresh-sniff" style="flex:1">↻ Refresh</button>
        <button class="p-btn p-btn-secondary" id="p-btn-scan-page" style="flex:1">🔍 Deep Scan</button>
      </div>
    `;
    footer.querySelector('#p-btn-scan-page').addEventListener('click', scanPageForVideos);
    footer.querySelector('#p-btn-refresh-sniff').addEventListener('click', refreshSniffList);
    footer.querySelector('#p-btn-reload').addEventListener('click', () => {
      log.info('Setting auto-open flag and reloading page...');
      try { sessionStorage.setItem('play2tv_auto_open', '1'); } catch {}
      chrome.runtime.sendMessage({ type: 'RELOAD_TAB' });
    });
    footer.querySelector('#p-btn-pick').addEventListener('click', startPickMode);
    footer.querySelector('#p-btn-paste').addEventListener('click', togglePasteInput);
    const pasteInput = footer.querySelector('#p-paste-input');
    pasteInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && pasteInput.value.trim()) {
        addManualURL(pasteInput.value.trim());
        pasteInput.value = '';
        document.getElementById('p-paste-area').style.display = 'none';
      }
    });
    updateSniffStats();
    if (window._sniffStatsTimer) clearInterval(window._sniffStatsTimer);
    window._sniffStatsTimer = setInterval(updateSniffStats, 3000);
  }

  function togglePasteInput() {
    const area = document.getElementById('p-paste-area');
    const isVisible = area.style.display !== 'none';
    area.style.display = isVisible ? 'none' : 'flex';
    if (!isVisible) {
      setTimeout(() => area.querySelector('input').focus(), 100);
    }
  }

  function addManualURL(url) {
    const entry = {
      url,
      filename: extractFilenameFromURL(url),
      contentType: 'manual',
      timestamp: Date.now()
    };
    const exists = state.sniffedUrls.some(u => u.url === url);
    if (!exists) {
      state.sniffedUrls.push(entry);
      log.info(`Manual URL added: ${url}`);
      updateStatusBar(`✅ Added: ${entry.filename}`);
    } else {
      updateStatusBar('ℹ URL already in list');
    }
    renderVideosTab();
  }

  function startPickMode() {
    log.info('Starting picker mode...');
    updateStatusBar('👆 Click on a video or link on the page');

    const overlay = document.createElement('div');
    overlay.id = 'play2tv-picker-overlay';
    overlay.style.cssText = 'position:fixed;top:0;left:0;right:0;bottom:0;z-index:2147483646;cursor:crosshair';
    document.body.appendChild(overlay);

    const highlight = document.createElement('div');
    highlight.id = 'play2tv-picker-highlight';
    highlight.style.cssText = 'position:fixed;pointer-events:none;border:3px solid #e94560;background:rgba(233,69,96,0.1);z-index:2147483647;display:none;transition:all 0.1s';
    document.body.appendChild(highlight);

    const candidates = new Map();
    document.querySelectorAll('video, a[href], img[src]').forEach(el => {
      el.style.outline = 'none';
      candidates.set(el, el.style.outline);
    });

    function onMove(e) {
      const el = document.elementFromPoint(e.clientX, e.clientY);
      if (!el) { highlight.style.display = 'none'; return; }
      const target = el.closest('video, a[href]');
      if (!target) { highlight.style.display = 'none'; return; }
      const rect = target.getBoundingClientRect();
      highlight.style.display = 'block';
      highlight.style.left = rect.left + 'px';
      highlight.style.top = rect.top + 'px';
      highlight.style.width = rect.width + 'px';
      highlight.style.height = rect.height + 'px';
    }

    function onClick(e) {
      e.preventDefault();
      e.stopPropagation();
      const el = document.elementFromPoint(e.clientX, e.clientY);
      const target = el ? el.closest('video, a[href]') : null;
      if (!target) {
        updateStatusBar('ℹ No video element clicked');
      } else {
        let url = '';
        if (target.tagName === 'VIDEO') {
          url = target.currentSrc || target.src;
        } else if (target.tagName === 'A') {
          url = target.href;
        }
        if (url && url.startsWith('http')) {
          addManualURL(url);
          updateStatusBar(`✅ Picked: ${extractFilenameFromURL(url)}`);
          log.info(`Picker captured: ${url}`);
        } else {
          updateStatusBar('ℹ Selected element has no valid URL');
        }
      }
      cleanup();
    }

    function onKey(e) {
      if (e.key === 'Escape') { cleanup(); updateStatusBar('Picker cancelled'); }
    }

    function cleanup() {
      overlay.remove();
      highlight.remove();
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('keydown', onKey);
    }

    document.addEventListener('mousemove', onMove);
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey);
  }

  function refreshSniffList() {
    chrome.runtime.sendMessage({ type: 'GET_SNIFFED_URLS' }, (resp) => {
      if (resp && resp.type === 'SNIFFED_URLS') {
        state.sniffedUrls = resp.payload.urls || [];
        log.info(`Refreshed: ${state.sniffedUrls.length} URLs`);
        renderVideosTab();
      }
    });
  }

  function updateSniffStats() {
    const el = document.querySelector(`#${PANEL_ID} #p-sniff-stats`);
    if (!el) return;
    chrome.runtime.sendMessage({ type: 'GET_SNIFFING_STATS' }, (resp) => {
      if (resp && resp.type === 'SNIFFING_STATS') {
        const s = resp.payload.stats;
        el.textContent = `Sniffing: ${s.totalRequests} reqs inspected, ${s.videoRequests} video-like, ${s.sniffedCount} detected`;
      }
    });
  }

  function scanPageForVideos() {
    log.info('Scanning page for video sources...');
    updateStatusBar('⏳ Scanning page for videos...');
    const found = [];

    const videoEls = document.querySelectorAll('video');
    for (const v of videoEls) {
      const src = v.currentSrc || v.src;
      if (src && src.startsWith('http')) {
        found.push({ url: src, source: '<video>' });
      }
      const sources = v.querySelectorAll('source');
      for (const s of sources) {
        if (s.src && s.src.startsWith('http')) {
          found.push({ url: s.src, source: '<source>' });
        }
      }
    }

    const links = document.querySelectorAll('a[href]');
    const videoExts = ['.mp4', '.m3u8', '.ts', '.webm', '.mkv', '.avi', '.mov', '.flv', '.ogv'];
    for (const a of links) {
      const href = a.href;
      if (!href || !href.startsWith('http')) continue;
      const lower = href.toLowerCase();
      for (const ext of videoExts) {
        if (lower.includes(ext)) { found.push({ url: href, source: '<a>' }); break; }
      }
    }

    try {
      const resources = performance.getEntriesByType('resource');
      log.info(`Performance API: ${resources.length} network entries available`);
      for (const entry of resources) {
        const url = entry.name;
        if (!url || !url.startsWith('http')) continue;
        const initiator = entry.initiatorType || '';

        if (initiator === 'video') {
          found.push({ url, source: 'Performance(<video>)' });
        } else if (isVideoURL(url)) {
          found.push({ url, source: `Performance(ext: ${url.split('.').pop()})` });
        } else if ((initiator === 'fetch' || initiator === 'xmlhttprequest') && entry.transferSize > 500000) {
          const lower = url.toLowerCase();
          if (lower.includes('video') || lower.includes('mpeg') || lower.includes('media') || lower.includes('segment') || lower.includes('fragment') || lower.includes('dash') || lower.includes('chunk') || lower.includes('.ts?') || lower.includes('.m4s')) {
            found.push({ url, source: `Performance(stream: ${(entry.transferSize / 1024 / 1024).toFixed(1)}MB)` });
          }
        }
      }
    } catch (err) {
      log.warn('Performance API not available', err.message);
    }

    log.info(`Page scan: ${found.length} video(s) found`);
    let newCount = 0;
    for (const item of found) {
      const exists = state.sniffedUrls.some(u => u.url === item.url);
      if (!exists) {
        state.sniffedUrls.push({
          url: item.url,
          filename: extractFilenameFromURL(item.url),
          contentType: 'page-scan',
          timestamp: Date.now()
        });
        newCount++;
      }
    }

    if (newCount > 0) {
      updateStatusBar(`✅ Found ${newCount} new video(s)`);
      log.info(`Added ${newCount} new video URL(s) via page scan`);
    } else {
      updateStatusBar('ℹ No new videos found');
      log.info('Page scan found no new videos');
    }
    if (state.activeTab === 'videos') renderVideosTab();
  }

  function extractFilenameFromURL(urlStr) {
    try {
      const url = new URL(urlStr);
      const parts = url.pathname.split('/').filter(Boolean);
      return parts.length > 0 ? decodeURIComponent(parts[parts.length - 1]) : url.hostname;
    } catch {
      const parts = urlStr.split('/').filter(Boolean);
      return parts.length > 0 ? decodeURIComponent(parts[parts.length - 1]) : urlStr;
    }
  }

  function renderRemoteTab() {
    const body = document.querySelector(`#${PANEL_ID} #p-body`);
    const footer = document.querySelector(`#${PANEL_ID} #p-footer`);
    if (!body || !footer) return;

    if (!state.selectedDevice) {
      body.innerHTML = `
        <div class="p-empty">
          <div>No device selected</div>
          <div style="font-size:11px;color:#888;margin-top:4px">Go to Devices tab and select a TV</div>
        </div>
      `;
      footer.innerHTML = `<button class="p-btn p-btn-primary">📡 Go to Devices</button>`;
      footer.querySelector('button').addEventListener('click', () => switchTab('devices'));
      return;
    }

    const stateLabel = state.playing ? '▶ Playing' : '⏸ Paused';
    const deviceName = state.selectedDevice.name;

    body.innerHTML = `
      <div class="p-remote">
        <div class="p-remote-device">📺 ${escapeHTML(deviceName)}</div>
        <div class="p-remote-state" id="p-remote-state">${stateLabel}</div>
        <div class="p-remote-controls">
          <button id="p-rc-play" title="Play/Pause">${state.playing ? '⏸' : '▶'}</button>
          <button id="p-rc-stop" title="Stop">⏹</button>
        </div>
        <div class="p-volume-section">
          <label>🔊</label>
          <input type="range" id="p-rc-volume" min="0" max="100" value="50">
          <span class="p-vol-value" id="p-rc-vol-value">50</span>
        </div>
        <div id="p-remote-msg"></div>
      </div>
    `;

    footer.innerHTML = `<button class="p-btn p-btn-danger" id="p-rc-disconnect">Disconnect</button>`;
    footer.querySelector('#p-rc-disconnect').addEventListener('click', () => {
      state.selectedDevice = null;
      state.playing = false;
      updateStatusBar('Disconnected');
      switchTab('devices');
    });

    body.querySelector('#p-rc-play').addEventListener('click', () => {
      if (state.playing) {
        chrome.runtime.sendMessage({ type: 'PAUSE' }, (resp) => {
          if (resp && resp.type === 'PAUSED') {
            state.playing = false;
            renderRemoteTab();
            updateStatusBar('Paused');
          } else {
            updateStatusBar('⚠ Pause failed');
          }
        });
      } else {
        chrome.runtime.sendMessage({ type: 'RESUME' }, (resp) => {
          if (resp && resp.type === 'PLAYING') {
            state.playing = true;
            renderRemoteTab();
            updateStatusBar('Playing');
          } else {
            updateStatusBar('⚠ Resume failed');
          }
        });
      }
    });

    body.querySelector('#p-rc-stop').addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'STOP' }, (resp) => {
        if (resp && resp.type === 'STOPPED') {
          state.playing = false;
          renderRemoteTab();
          updateStatusBar('Stopped');
        } else {
          updateStatusBar('⚠ Stop failed');
        }
      });
    });

    const volSlider = body.querySelector('#p-rc-volume');
    const volDisplay = body.querySelector('#p-rc-vol-value');
    let volTimeout = null;
    volSlider.addEventListener('input', () => {
      volDisplay.textContent = volSlider.value;
      clearTimeout(volTimeout);
      volTimeout = setTimeout(() => {
        const vol = parseInt(volSlider.value);
        log.info(`Volume slider: ${vol}`);
        chrome.runtime.sendMessage({ type: 'SET_VOLUME', payload: { volume: vol } });
      }, 300);
    });
  }

  function playVideo(url) {
    if (!state.selectedDevice) return;

    log.info(`Playing: ${url} on ${state.selectedDevice.name}`);
    updateStatusBar(`⏳ Sending to ${state.selectedDevice.name}...`);

    chrome.runtime.sendMessage({
      type: 'PLAY_VIDEO',
      payload: { device: state.selectedDevice, url }
    }, (resp) => {
      if (resp && resp.type === 'PLAYING') {
        state.playing = true;
        log.info('Play success');
        updateStatusBar(`▶ Playing on ${state.selectedDevice.name}`);
        switchTab('remote');
      } else if (resp && resp.type === 'ERROR') {
        log.error('Play failed', resp.payload);
        updateStatusBar(`⚠ ${resp.payload.message}`);
      } else {
        log.error('Play failed (no response)');
        updateStatusBar('⚠ Play failed - no response');
      }
    });
  }

  function startScan() {
    if (state.scanning) return;
    state.scanning = true;
    renderDevicesTab();
    updateStatusBar('⏳ Scanning for DLNA devices...');
    log.info('Scan started');

    chrome.runtime.sendMessage({ type: 'SCAN_DEVICES' }, (resp) => {
      state.scanning = false;

      if (!resp || resp.type === 'ERROR') {
        const msg = resp?.payload?.message || 'Connection failed';
        log.error('Scan error', msg);
        updateStatusBar(`⚠ ${msg}`);
        renderDevicesTab();
        return;
      }

      state.devices = resp.payload.devices || [];
      state.devicesCached = !resp.payload.fresh;
      log.info(`Scan complete: ${state.devices.length} device(s)`);

      if (state.devices.length === 0) {
        updateStatusBar('⚠ No DLNA devices found');
      } else {
        updateStatusBar(`Found ${state.devices.length} device(s)`);
      }
      renderDevicesTab();
    });
  }

  function updateStatusBar(msg) {
    const bar = document.querySelector(`#${PANEL_ID} #p-status-bar`);
    if (bar) bar.textContent = msg;
  }

  function escapeHTML(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
  }

  function show() {
    const panel = document.getElementById(PANEL_ID);
    const icon = document.getElementById(MINIMIZED_ICON_ID);
    if (panel) panel.classList.remove('hidden');
    if (icon) icon.classList.add('hidden');
    state.visible = true;
    state.minimized = false;
  }

  function destroy() {
    const panel = document.getElementById(PANEL_ID);
    const icon = document.getElementById(MINIMIZED_ICON_ID);
    const style = document.getElementById(STYLE_ID);
    if (panel) panel.remove();
    if (icon) icon.remove();
    if (style) style.remove();
    if (window._sniffStatsTimer) clearInterval(window._sniffStatsTimer);
    state.visible = false;
    state.minimized = false;
  }

  function toggle() {
    const panel = document.getElementById(PANEL_ID);
    if (!panel) {
      createPanel();
      setTimeout(() => show(), 50);
      return;
    }
    if (state.minimized) {
      const icon = document.getElementById(MINIMIZED_ICON_ID);
      if (icon) icon.classList.add('hidden');
      panel.classList.remove('hidden');
      state.minimized = false;
      return;
    }
    if (panel.classList.contains('hidden')) show();
    else hide();
  }

  function hide() {
    const panel = document.getElementById(PANEL_ID);
    if (panel) panel.classList.add('hidden');
    state.visible = false;
  }

  chrome.runtime.onMessage.addListener((message) => {
    switch (message.type) {
      case 'TOGGLE_PANEL':
        toggle();
        break;
      case 'CLOSE_PANEL':
        destroy();
        break;
      case 'SNIFFED_URL':
        if (message.payload?.url) {
          const entry = message.payload.url;
          const exists = state.sniffedUrls.some(u => u.url === entry.url);
          if (!exists) {
            state.sniffedUrls.push(entry);
            log.info(`New video sniffed: ${entry.filename}`);
            if (state.activeTab === 'videos') renderVideosTab();
            updateStatusBar(`🎬 Video detected: ${entry.filename}`);
          }
        }
        break;
      case 'PAGE_NAVIGATED':
        log.info('Page navigated, clearing sniffed URLs');
        state.sniffedUrls = [];
        if (state.activeTab === 'videos') renderVideosTab();
        break;
      case 'PONG':
        break;
    }
  });

  log.info('Content script initialized');
  createPanel();

  chrome.runtime.sendMessage({ type: 'GET_CACHED_DEVICES' }, (resp) => {
    if (resp && resp.type === 'CACHED_DEVICES' && resp.payload.devices.length > 0) {
      state.devices = resp.payload.devices;
      state.devicesCached = true;
      log.info(`Loaded ${state.devices.length} cached device(s)`);
      const cachedSel = resp.payload.selectedDevice;
      if (cachedSel) {
        const match = state.devices.find(d => (d.udn && d.udn === cachedSel.udn) || (d.ip === cachedSel.ip && d.port === cachedSel.port));
        if (match) {
          state.selectedDevice = match;
          log.info(`Auto-selected cached device: ${match.name}`);
        }
      }
      if (state.activeTab === 'devices') renderDevicesTab();
    }
  });

  const shouldAutoOpen = (() => {
    try { return sessionStorage.getItem('play2tv_auto_open') === '1'; } catch { return false; }
  })();

  if (shouldAutoOpen) {
    log.info('Auto-open flag detected, showing panel immediately');
    try { sessionStorage.removeItem('play2tv_auto_open'); } catch {}
    show();
    chrome.runtime.sendMessage({ type: 'GET_SNIFFED_URLS' }, (resp) => {
      if (resp && resp.type === 'SNIFFED_URLS') {
        state.sniffedUrls = resp.payload.urls || [];
        log.info(`Loaded ${state.sniffedUrls.length} sniffed URLs after reload`);
        chrome.runtime.sendMessage({ type: 'PING' });
      }
      setTimeout(() => scanPageForVideos(), 500);
    });
  } else {
    setTimeout(() => show(), 100);
    chrome.runtime.sendMessage({ type: 'GET_SNIFFED_URLS' }, (resp) => {
      if (resp && resp.type === 'SNIFFED_URLS') {
        state.sniffedUrls = resp.payload.urls || [];
        log.info(`Loaded ${state.sniffedUrls.length} existing sniffed URLs`);
      }
      setTimeout(() => scanPageForVideos(), 300);
    });
  }

})();
