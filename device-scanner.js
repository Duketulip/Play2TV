const SCAN_CONFIG = {
  priorityPorts: [80, 5000, 2869, 9197, 1400, 6000, 8000, 10243, 9198, 5001, 8200, 8080, 7000],
  ephemeralPorts: Array.from({ length: 200 }, (_, i) => 49000 + i),
  paths: ['/description.xml', '/DeviceDescription.xml', '/upnp/device.xml', '/rootDesc.xml'],
  ipBatchSize: 50,
  portTimeoutMs: 1500,
  scanDeadline: 15000,
  maxIPs: 254
};

async function scanDevices(onProgress) {
  const log = getLogger('Scanner');
  log.info('=== Starting DLNA device scan ===');

  const deadline = Date.now() + SCAN_CONFIG.scanDeadline;

  const localInfo = await getLocalNetworkInfo();
  if (!localInfo) {
    log.warn('No suitable network interface found');
    return [];
  }
  log.info(`Local interface: ${localInfo.ip}/${localInfo.prefixLength}`);

  const subnetIPs = expandCIDR(localInfo.ip, localInfo.prefixLength).filter(ip => ip !== localInfo.ip);
  const targetIPs = subnetIPs.slice(0, SCAN_CONFIG.maxIPs);
  log.info(`Target range: ${targetIPs[0]} ~ ${targetIPs[targetIPs.length - 1]} (${targetIPs.length} IPs)`);

  if (onProgress) onProgress({ phase: 'scanning', targetIPs: targetIPs.length });

  const portStages = [
    { label: 'priority', ports: SCAN_CONFIG.priorityPorts },
    { label: 'ephemeral', ports: SCAN_CONFIG.ephemeralPorts }
  ];

  const allDevices = [];

  for (const stage of portStages) {
    if (Date.now() >= deadline) {
      log.warn('Deadline reached, stopping scan');
      break;
    }

    log.info(`[Stage:${stage.label}] Probing ${stage.ports.length} ports across ${targetIPs.length} IPs`);

    const stageResult = await sweepPorts(stage.ports, targetIPs, deadline, onProgress, log);

    for (const d of stageResult) {
      const key = d.udn || `${d.ip}:${d.port}`;
      if (!allDevices.some(existing => (existing.udn && existing.udn === d.udn) || (`${existing.ip}:${existing.port}` === key))) {
        allDevices.push(d);
        log.info(`[Stage:${stage.label}] Found: ${d.name} (${d.ip}:${d.port})`);
        if (onProgress) onProgress({ phase: 'found', device: d, total: allDevices.length });
      }
    }

    if (allDevices.length > 0) {
      log.info(`[Stage:${stage.label}] ${allDevices.length} device(s) found, stopping early`);
      break;
    }
  }

  log.info(`=== Scan complete: ${allDevices.length} DLNA device(s) found ===`);
  if (allDevices.length === 0) {
    log.warn('No DLNA devices found. Possible reasons:');
    log.warn('  1. TV is not on the same subnet');
    log.warn('  2. TV uses a non-standard DLNA port outside the probed range');
    log.warn('  3. TV firewall is blocking HTTP requests on UPnP ports');
  } else {
    for (const d of allDevices) {
      log.info(`  → ${d.name} (${d.ip}:${d.port}) ${d.isMediaRenderer ? '[MediaRenderer]' : d.isMediaServer ? '[MediaServer]' : '[Unknown]'}`);
    }
  }

  if (onProgress) onProgress({ phase: 'done', devices: allDevices });
  return allDevices;
}

async function sweepPorts(ports, targetIPs, deadline, onProgress, log) {
  const found = [];
  const totalIPs = targetIPs.length;

  for (const port of ports) {
    if (Date.now() >= deadline) break;
    if (found.length > 0) break;

    log.info(`  Sweeping port ${port}...`);

    for (let i = 0; i < totalIPs; i += SCAN_CONFIG.ipBatchSize) {
      if (Date.now() >= deadline) break;

      const batch = targetIPs.slice(i, i + SCAN_CONFIG.ipBatchSize);

      const batchResults = await Promise.allSettled(
        batch.map(ip => tryProbeDevice(ip, port, SCAN_CONFIG.paths, SCAN_CONFIG.portTimeoutMs))
      );

      for (const result of batchResults) {
        if (result.status === 'fulfilled' && result.value) {
          found.push(result.value);
        }
      }

      if (found.length > 0) break;
    }

    const scanPct = Math.round((ports.indexOf(port) + 1) / ports.length * 100);
    if (onProgress) {
      onProgress({
        phase: 'port_sweep',
        port,
        found: found.length,
        progress: `${scanPct}%`
      });
    }
  }

  return found;
}

async function tryProbeDevice(ip, port, paths, timeoutMs) {
  for (const path of paths) {
    try {
      const url = `http://${ip}:${port}${path}`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'User-Agent': 'play2TV/0.1' }
      });

      clearTimeout(timer);

      if (!response.ok) continue;

      const text = await response.text();
      if (!isLikelyUPnP(text)) continue;

      const device = parseDeviceXML(text, ip, port);
      if (device) return device;
    } catch {
      continue;
    }
  }
  return null;
}

async function getLocalNetworkInfo() {
  const log = getLogger('Scanner');
  try {
    const interfaces = await chrome.system.network.getNetworkInterfaces();
    log.info(`Network interfaces:`, interfaces.map(i => `${i.name}: ${i.address}`));

    const sorted = [...interfaces].sort((a, b) => {
      const aIsV4 = a.address.includes('.') ? 0 : 1;
      const bIsV4 = b.address.includes('.') ? 0 : 1;
      return aIsV4 - bIsV4;
    });

    const v4 = sorted.find(i =>
      i.address.includes('.') && !i.address.startsWith('127.') && !i.address.startsWith('169.254.')
    );

    if (!v4) {
      log.warn('No suitable IPv4 interface found');
      return null;
    }

    return {
      ip: v4.address,
      prefixLength: v4.prefixLength || 24
    };
  } catch (err) {
    log.error('Failed to get network interfaces', err);
    return null;
  }
}

function parseDeviceXML(xmlText, ip, port) {
  const baseURL = `http://${ip}:${port}`;
  const deviceType = extractDeviceType(xmlText);
  const isMediaRenderer = deviceType.includes('MediaRenderer');
  const isMediaServer = deviceType.includes('MediaServer');

  const avTransportURL = extractServiceControlURL(xmlText, 'AVTransport');
  const rcURL = extractServiceControlURL(xmlText, 'RenderingControl');
  const connMgrURL = extractServiceControlURL(xmlText, 'ConnectionManager');

  if (!avTransportURL && !rcURL && !connMgrURL) return null;

  const name = extractDeviceName(xmlText) || extractModelName(xmlText) || `${ip}:${port}`;
  const modelName = extractModelName(xmlText) || '';
  const udn = extractUDN(xmlText);

  return {
    name,
    ip,
    port,
    udn,
    deviceType,
    isMediaRenderer,
    isMediaServer,
    avTransportURL: resolveURL(avTransportURL, baseURL),
    renderingControlURL: resolveURL(rcURL, baseURL),
    connectionManagerURL: resolveURL(connMgrURL, baseURL),
    baseURL
  };
}
