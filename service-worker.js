importScripts('utils.js', 'dlna-controller.js');

const NATIVE_HOST = 'com.play2tv.ssdp';
const SCAN_TIMEOUT = 15000;

const log = getLogger('ServiceWorker');
let activePanelTabId = null;
let nativePort = null;
let sniffedUrls = [];
let allDevices = [];
let selectedDevice = null;
let sniffingEnabled = false;
let sniffingStats = { totalRequests: 0, videoRequests: 0, sniffedCount: 0 };
let pendingReinjectTabs = new Set();

const DEVICE_CACHE_KEY = 'play2tv_cached_devices';
const SELECTED_DEVICE_KEY = 'play2tv_selected_device';

async function cacheDevices(devices) {
  try {
    await chrome.storage.local.set({ [DEVICE_CACHE_KEY]: { devices, timestamp: Date.now() } });
    log.info(`Cached ${devices.length} device(s) to storage`);
  } catch (err) {
    log.warn('Failed to cache devices', err.message);
  }
}

async function cacheSelectedDevice(device) {
  if (!device) return;
  try {
    await chrome.storage.local.set({ [SELECTED_DEVICE_KEY]: { device, timestamp: Date.now() } });
  } catch (err) {
    log.warn('Failed to cache selected device', err.message);
  }
}

async function loadCachedDevices() {
  try {
    const result = await chrome.storage.local.get([DEVICE_CACHE_KEY, SELECTED_DEVICE_KEY]);
    const data = result[DEVICE_CACHE_KEY];
    if (data && data.devices && data.devices.length > 0) {
      allDevices = data.devices;
      const age = Math.round((Date.now() - data.timestamp) / 60000);
      log.info(`Loaded ${allDevices.length} cached device(s) from ${age} min ago`);
    }
    const selData = result[SELECTED_DEVICE_KEY];
    if (selData && selData.device) {
      selectedDevice = selData.device;
      log.info(`Restored selected device: ${selectedDevice.name}`);
    }
    return { devices: allDevices, selectedDevice };
  } catch (err) {
    log.warn('Failed to load cached data', err.message);
  }
  return { devices: [], selectedDevice: null };
}

loadCachedDevices();

chrome.action.onClicked.addListener(async (tab) => {
  log.info(`Toolbar icon clicked, tab=${tab.id} url=${tab.url}`);

  if (!tab.id || !tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://')) {
    log.warn('Cannot inject into this page', { url: tab.url });
    return;
  }

  if (activePanelTabId === tab.id) {
    log.info('Panel already active, toggling');
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'TOGGLE_PANEL' });
    } catch (err) {
      log.warn('Content script not responding, re-injecting', err.message);
      await injectContentScript(tab.id);
    }
    return;
  }

  if (activePanelTabId !== null) {
    log.info(`Closing previous panel on tab ${activePanelTabId}`);
    try {
      await chrome.tabs.sendMessage(activePanelTabId, { type: 'CLOSE_PANEL' });
    } catch { }
    cleanupSniffing();
  }

  activePanelTabId = tab.id;
  await injectContentScript(tab.id);
  startSniffing(tab.id);
});

async function injectContentScript(tabId) {
  log.info(`Injecting content script into tab ${tabId}`);
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-script.js']
    });
    log.info('Content script injected successfully');
  } catch (err) {
    log.error('Failed to inject content script', err.message);
  }
}

function startSniffing(tabId) {
  log.info(`Starting webRequest sniffing for tab ${tabId}`);
  sniffingEnabled = true;

  const filters = { urls: ['http://*/*', 'https://*/*'] };
  sniffingStats = { totalRequests: 0, videoRequests: 0, sniffedCount: 0 };

  if (chrome.webRequest && chrome.webRequest.onBeforeRequest) {
    if (!chrome.webRequest.onBeforeRequest.hasListener(onBeforeRequest)) {
      chrome.webRequest.onBeforeRequest.addListener(onBeforeRequest, filters);
      log.info('onBeforeRequest registered (URL extension sniffing)');
    }
  }

  if (chrome.webRequest && chrome.webRequest.onHeadersReceived) {
    if (!chrome.webRequest.onHeadersReceived.hasListener(onHeadersReceived)) {
      chrome.webRequest.onHeadersReceived.addListener(
        onHeadersReceived,
        filters,
        ['responseHeaders', 'extraHeaders']
      );
      log.info('onHeadersReceived registered (Content-Type sniffing)');
    }
  }
}

function stopSniffing() {
  log.info('Stopping webRequest sniffing');
  sniffingEnabled = false;
  if (chrome.webRequest) {
    if (chrome.webRequest.onBeforeRequest.hasListener(onBeforeRequest)) {
      chrome.webRequest.onBeforeRequest.removeListener(onBeforeRequest);
    }
    if (chrome.webRequest.onHeadersReceived.hasListener(onHeadersReceived)) {
      chrome.webRequest.onHeadersReceived.removeListener(onHeadersReceived);
    }
  }
}

function cleanupSniffing() {
  sniffedUrls = [];
  stopSniffing();
}

function safeSendToPanel(msg) {
  if (!activePanelTabId) return Promise.resolve();
  return chrome.tabs.sendMessage(activePanelTabId, msg).catch(() => {});
}

function addSniffedURL(url, contentType) {
  if (!sniffingEnabled) return;
  sniffingStats.videoRequests++;
  const alreadySniffed = sniffedUrls.some(u => u.url === url);
  if (alreadySniffed) return;

  const filename = extractFilenameFromURL(url);
  const entry = { url, filename, contentType: contentType || 'unknown', timestamp: Date.now() };
  sniffedUrls.push(entry);
  sniffingStats.sniffedCount++;
  log.info(`Sniffed[${sniffingStats.sniffedCount}]: ${filename} (${contentType || 'by extension'})`);

  safeSendToPanel({
    type: 'SNIFFED_URL',
    payload: { url: entry, stats: sniffingStats }
  });
}

function onBeforeRequest(details) {
  if (!sniffingEnabled) return;
  sniffingStats.totalRequests++;
  if (!details.tabId || details.tabId !== activePanelTabId) return;
  if (details.url && isVideoURL(details.url)) {
    addSniffedURL(details.url, '');
  }
}

function onHeadersReceived(details) {
  if (!sniffingEnabled) return;
  sniffingStats.totalRequests++;
  if (!details.tabId || details.tabId !== activePanelTabId) return;

  let contentType = '';
  for (const header of (details.responseHeaders || [])) {
    if (header.name && header.name.toLowerCase() === 'content-type') {
      contentType = header.value || '';
      break;
    }
  }

  if (contentType && isVideoContentType(contentType)) {
    addSniffedURL(details.url, contentType);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  log.info(`Message: type=${message.type}`);

  switch (message.type) {

    case 'SCAN_DEVICES':
      handleScanDevices(sendResponse);
      return true;

    case 'SELECT_DEVICE':
      selectedDevice = message.payload.device;
      log.info(`Device selected: ${selectedDevice.name} (${selectedDevice.ip}:${selectedDevice.port})`);
      cacheSelectedDevice(selectedDevice);
      sendResponse({ type: 'OK' });
      break;

    case 'PLAY_VIDEO':
      handlePlayVideo(message.payload, sendResponse);
      return true;

    case 'PAUSE':
      handlePause(sendResponse);
      return true;

    case 'RESUME':
      handleResume(sendResponse);
      return true;

    case 'SET_VOLUME':
      handleSetVolume(message.payload.volume, sendResponse);
      return true;

    case 'GET_STATUS':
      handleGetStatus(sendResponse);
      return true;

    case 'STOP':
      handleStop(sendResponse);
      return true;

    case 'GET_SNIFFED_URLS':
      sendResponse({ type: 'SNIFFED_URLS', payload: { urls: sniffedUrls } });
      break;

    case 'GET_CACHED_DEVICES':
      sendResponse({ type: 'CACHED_DEVICES', payload: { devices: allDevices, selectedDevice } });
      break;

    case 'GET_SNIFFING_STATS':
      sendResponse({ type: 'SNIFFING_STATS', payload: { stats: sniffingStats } });
      break;

    case 'RELOAD_TAB':
      if (activePanelTabId) {
        log.info(`Reloading tab ${activePanelTabId}, panel will auto-restore via sessionStorage`);
        sniffedUrls = [];
        pendingReinjectTabs.add(activePanelTabId);
        chrome.tabs.reload(activePanelTabId);
      }
      sendResponse({ type: 'OK' });
      break;

    case 'PANEL_CLOSED':
      if (activePanelTabId && pendingReinjectTabs.has(activePanelTabId)) {
        log.info('Page reloading, keeping state for reinjection');
        return;
      }
      log.info('Panel closed, cleaning up');
      if (sender.tab && sender.tab.id === activePanelTabId) {
        activePanelTabId = null;
        cleanupSniffing();
      }
      break;

    case 'PANEL_MINIMIZED':
      log.info('Panel minimized (sniffing continues)');
      break;

    case 'PANEL_RESTORED':
      log.info('Panel restored');
      break;

    case 'PING':
      sendResponse({ type: 'PONG' });
      break;

    default:
      log.warn('Unknown message type', message.type);
      sendResponse({ type: 'ERROR', payload: { message: `Unknown: ${message.type}` } });
  }
});

async function handleScanDevices(sendResponse) {
  log.info('Connecting to native SSDP scanner...');

  try {
    const port = chrome.runtime.connectNative(NATIVE_HOST);
    nativePort = port;

    const result = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        port.disconnect();
        reject(new Error('Scan timeout: no response within 15s'));
      }, SCAN_TIMEOUT);

      port.onMessage.addListener((msg) => {
        clearTimeout(timeout);
        port.disconnect();
        resolve(msg);
      });

      port.onDisconnect.addListener(() => {
        clearTimeout(timeout);
        const err = chrome.runtime.lastError;
        reject(new Error(err ? `Native host error: ${err.message}` : 'Native host disconnected'));
      });

      port.postMessage({ type: 'SCAN' });
    });

    nativePort = null;

    if (result.type === 'ERROR') {
      log.error('Scanner error', result.payload);
      sendResponse({ type: 'ERROR', payload: { message: result.payload.message || 'Scan failed' } });
      return;
    }

    allDevices = result.payload.devices || [];
    log.info(`Found ${allDevices.length} device(s)`);
    for (const d of allDevices) {
      log.info(`  ${d.name} (${d.ip}:${d.port}) ${d.isMediaRenderer ? '[Renderer]' : ''}`);
    }
    cacheDevices(allDevices);
    sendResponse({ type: 'DEVICE_LIST', payload: { devices: allDevices, fresh: true } });

  } catch (err) {
    log.error('Scan failed', err.message);
    if (nativePort) { try { nativePort.disconnect(); } catch { } nativePort = null; }
    sendResponse({ type: 'ERROR', payload: { message: err.message } });
  }
}

async function handlePlayVideo(payload, sendResponse) {
  const device = payload.device || selectedDevice;
  const videoURL = payload.url;

  if (!device) {
    sendResponse({ type: 'ERROR', payload: { message: 'No device selected' } });
    return;
  }
  if (!videoURL) {
    sendResponse({ type: 'ERROR', payload: { message: 'No video URL' } });
    return;
  }

  log.info(`Play video: ${videoURL} → ${device.name}`);
  selectedDevice = device;

  const result = await playURI(device, videoURL, log);
  log.info(`Play result: ${result.success ? 'OK' : 'FAIL'}`, result);

  if (result.success) {
    sendResponse({ type: 'PLAYING', payload: { device: device.name, url: videoURL } });
  } else {
    let msg = 'Play failed';
    if (result.phase === 'SetAVTransportURI') msg = 'TV rejected the video URL (format may not be supported)';
    else if (result.phase === 'Play') msg = 'TV accepted URL but failed to start playback';
    log.error(msg, result);
    sendResponse({ type: 'ERROR', payload: { message: `${msg} [${result.phase}]` } });
  }
}

async function handlePause(sendResponse) {
  if (!selectedDevice) { sendResponse({ type: 'ERROR', payload: { message: 'No active playback' } }); return; }
  log.info('Pause');
  const r = await pause(selectedDevice, log);
  sendResponse({ type: r.success ? 'PAUSED' : 'ERROR', payload: r.success ? {} : { message: 'Pause failed' } });
}

async function handleResume(sendResponse) {
  if (!selectedDevice) { sendResponse({ type: 'ERROR', payload: { message: 'No active playback' } }); return; }
  log.info('Resume');
  const r = await play(selectedDevice, log);
  sendResponse({ type: r.success ? 'PLAYING' : 'ERROR', payload: r.success ? {} : { message: 'Resume failed' } });
}

async function handleSetVolume(volume, sendResponse) {
  if (!selectedDevice) { sendResponse({ type: 'ERROR', payload: { message: 'No active playback' } }); return; }
  log.info(`Set volume: ${volume}`);
  const r = await setVolume(selectedDevice, volume, log);
  sendResponse({ type: r.success ? 'VOLUME_SET' : 'ERROR', payload: r.success ? { volume } : { message: 'Volume failed' } });
}

async function handleGetStatus(sendResponse) {
  if (!selectedDevice) { sendResponse({ type: 'STATUS', payload: { state: 'STOPPED' } }); return; }

  const transportResult = await getTransportInfo(selectedDevice, log);
  const volResult = await getVolume(selectedDevice, log);

  const state = parseTransportState(transportResult);
  const volume = parseCurrentVolume(volResult);

  sendResponse({
    type: 'STATUS',
    payload: {
      state,
      volume: volume >= 0 ? volume : null,
      device: selectedDevice.name
    }
  });
}

async function handleStop(sendResponse) {
  if (!selectedDevice) { sendResponse({ type: 'ERROR', payload: { message: 'No active playback' } }); return; }
  log.info('Stop');
  const r = await stop(selectedDevice, log);
  sendResponse({ type: r.success ? 'STOPPED' : 'ERROR', payload: r.success ? {} : { message: 'Stop failed' } });
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId === activePanelTabId) {
    log.info(`Panel tab ${tabId} closed`);
    activePanelTabId = null;
    cleanupSniffing();
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (pendingReinjectTabs.has(tabId) && changeInfo.status === 'complete') {
    log.info(`Tab ${tabId} reloaded, notifying new content script...`);
    pendingReinjectTabs.delete(tabId);
    activePanelTabId = tabId;
    sniffedUrls = [];
    sniffingStats = { totalRequests: 0, videoRequests: 0, sniffedCount: 0 };
    setTimeout(() => {
      injectContentScript(tabId);
      startSniffing(tabId);
    }, 500);
  }
});

log.info('Service Worker initialized (sniffing + DLNA control loaded)');
