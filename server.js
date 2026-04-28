const http = require('http');
const dgram = require('dgram');
const url = require('url');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const SSDP_TIMEOUT = 6000;
const DEFAULT_PROXY_PORT = 18888;

let proxyServer = null;
let proxyPort = DEFAULT_PROXY_PORT;

function log(msg, data) {
  const line = data !== undefined ? `${msg} ${JSON.stringify(data)}` : msg;
  process.stderr.write(`[play2tv-server] ${line}\n`);
}

// ---- Native Messaging Protocol ----

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  const buf = Buffer.from(json, 'utf-8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(buf.length, 0);
  process.stdout.write(Buffer.concat([header, buf]));
}

function readMessage() {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let msgLen = -1;

    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (msgLen < 0 && buf.length >= 4) {
        msgLen = buf.readUInt32LE(0);
        buf = buf.slice(4);
      }
      if (msgLen >= 0 && buf.length >= msgLen) {
        cleanup();
        try {
          resolve(JSON.parse(buf.slice(0, msgLen).toString('utf-8')));
        } catch (e) {
          reject(new Error(`Invalid JSON: ${e.message}`));
        }
      }
    };

    const onError = (err) => { cleanup(); reject(err); };
    const cleanup = () => {
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('error', onError);
    };

    process.stdin.on('data', onData);
    process.stdin.on('error', onError);
  });
}

// ---- SSDP Discovery (migrated from ssdp-scanner.js) ----

function discoverSSDPDevices() {
  return new Promise((resolve) => {
    const devices = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    const M_SEARCH = [
      'M-SEARCH * HTTP/1.1',
      'HOST: 239.255.255.250:1900',
      'MAN: "ssdp:discover"',
      'MX: 3',
      'ST: ssdp:all',
      '', ''
    ].join('\r\n');

    socket.on('message', (msg, rinfo) => {
      const response = msg.toString('utf-8');
      if (!response.includes('200 OK')) return;
      const locationMatch = response.match(/LOCATION:\s*(.*)/i);
      if (!locationMatch) return;
      const key = `${rinfo.address}:${rinfo.port}`;
      if (!devices.has(key)) {
        devices.set(key, {
          location: locationMatch[1].trim(),
          address: rinfo.address,
          port: rinfo.port
        });
      }
    });

    socket.on('error', () => {});

    socket.bind(0, () => {
      socket.addMembership(SSDP_ADDR);
      socket.setBroadcast(true);
      socket.send(M_SEARCH, SSDP_PORT, SSDP_ADDR);
      for (let i = 0; i < 3; i++) {
        setTimeout(() => socket.send(M_SEARCH, SSDP_PORT, SSDP_ADDR), (i + 1) * 1500);
      }
      setTimeout(() => {
        socket.close();
        resolve(Array.from(devices.values()));
      }, SSDP_TIMEOUT);
    });
  });
}

async function fetchDescription(location) {
  try {
    const u = new URL(location);
    return new Promise((resolve) => {
      const req = http.get({ hostname: u.hostname, port: u.port || 80, path: u.pathname, timeout: 3000 }, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => resolve(data));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  } catch { return null; }
}

function parseDeviceXML(xmlText) {
  const extract = (tag) => {
    const m = xmlText.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
    return m ? m[1].trim() : '';
  };
  const getServiceURL = (serviceName, urlType) => {
    const escaped = serviceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(
      '<service>[\\s\\S]*?' +
      `<serviceType>urn:schemas-upnp-org:service:${escaped}[^<]*<\\/serviceType>` +
      `[\\s\\S]*?<${urlType}>(.*?)<\\/${urlType}>[\\s\\S]*?<\\/service>`, 'i'
    );
    const m = xmlText.match(pattern);
    return m ? m[1].trim() : '';
  };

  const deviceType = extract('deviceType');
  const friendlyName = extract('friendlyName');
  const modelName = extract('modelName');
  const udn = extract('UDN');

  const baseURL = xmlText.match(/xmlns="(.*?)"/) ? '' : '';

  const resolveURL = (u) => {
    if (!u) return '';
    if (u.startsWith('http://') || u.startsWith('https://')) return u;
    return u;
  };

  const avTransportURL = resolveURL(getServiceURL('AVTransport', 'controlURL'));
  const rcURL = resolveURL(getServiceURL('RenderingControl', 'controlURL'));
  const connMgrURL = resolveURL(getServiceURL('ConnectionManager', 'controlURL'));

  if (!avTransportURL && !rcURL && !connMgrURL) return null;

  return {
    name: friendlyName || modelName || 'Unknown',
    udn,
    deviceType,
    isMediaRenderer: deviceType.includes('MediaRenderer'),
    isMediaServer: deviceType.includes('MediaServer'),
    avTransportURL,
    renderingControlURL: rcURL,
    connectionManagerURL: connMgrURL
  };
}

async function scanDevices() {
  const rawDevices = await discoverSSDPDevices();
  log(`SSDP found ${rawDevices.length} raw device(s)`);

  const results = [];
  for (const raw of rawDevices) {
    const xml = await fetchDescription(raw.location);
    if (!xml) continue;
    const device = parseDeviceXML(xml);
    if (device) {
      const u = new URL(raw.location);
      device.ip = u.hostname;
      device.port = parseInt(u.port) || 80;
      device.baseURL = `${u.protocol}//${u.host}`;
      device.avTransportURL = device.avTransportURL || `${device.baseURL}/upnp/control/AVTransport`;
      device.renderingControlURL = device.renderingControlURL || `${device.baseURL}/upnp/control/RenderingControl`;
      results.push(device);
    }
  }

  return results;
}

// ---- HTTP Proxy Server ----

function startProxyServer(port) {
  return new Promise((resolve, reject) => {
    try {
      proxyServer = http.createServer((req, res) => {
        const parsed = url.parse(req.url, true);
        const pathname = parsed.pathname;

        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', '*');

        if (req.method === 'OPTIONS') {
          res.writeHead(204);
          res.end();
          return;
        }

        if (pathname === '/proxy' || pathname === '/proxy/') {
          const targetURL = parsed.query.url;
          if (!targetURL) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Missing url parameter' }));
            return;
          }
          log(`Proxy request: ${targetURL.substring(0, 80)}...`);
          proxyRequest(targetURL, req, res);
        } else if (pathname === '/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ status: 'ok', port }));
        } else {
          res.writeHead(404);
          res.end('Not found');
        }
      });

      proxyServer.listen(port, '0.0.0.0', () => {
        log(`HTTP proxy server started on port ${port}`);
        resolve(port);
      });

      proxyServer.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
          log(`Port ${port} in use, trying ${port + 1}`);
          startProxyServer(port + 1).then(resolve).catch(reject);
        } else {
          reject(err);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

function proxyRequest(targetURL, clientReq, clientRes) {
  const options = url.parse(targetURL);
  options.headers = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Accept': '*/*',
    'Accept-Language': 'en-US,en;q=0.9',
    'Range': clientReq.headers.range || ''
  };

  if (clientReq.headers.range) {
    options.headers.Range = clientReq.headers.range;
  }

  const proxyReq = http.get(options, (proxyRes) => {
    const statusCode = proxyRes.statusCode || 200;
    const headers = { ...proxyRes.headers };
    headers['Access-Control-Allow-Origin'] = '*';

    clientRes.writeHead(statusCode, headers);

    let totalBytes = 0;
    proxyRes.on('data', (chunk) => {
      totalBytes += chunk.length;
      clientRes.write(chunk);
    });

    proxyRes.on('end', () => {
      log(`Proxy completed: ${(totalBytes / 1024 / 1024).toFixed(2)}MB transferred`);
      clientRes.end();
    });
  });

  proxyReq.on('error', (err) => {
    log(`Proxy error: ${err.message}`);
    if (!clientRes.headersSent) {
      clientRes.writeHead(502, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: err.message }));
    } else {
      clientRes.end();
    }
  });

  proxyReq.setTimeout(30000, () => {
    proxyReq.destroy();
    if (!clientRes.headersSent) {
      clientRes.writeHead(504, { 'Content-Type': 'application/json' });
      clientRes.end(JSON.stringify({ error: 'Proxy timeout' }));
    }
  });
}

function stopProxyServer() {
  if (proxyServer) {
    proxyServer.close();
    proxyServer = null;
    log('Proxy server stopped');
  }
}

// ---- SOAP/UPnP Control (migrated from dlna-controller.js) ----

function soapFetch(controlURL, soapAction, serviceType, soapBody) {
  return new Promise((resolve) => {
    try {
      const u = new URL(controlURL);
      const action = `"urn:schemas-upnp-org:service:${serviceType}:1#${soapAction}"`;

      const options = {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname,
        method: 'POST',
        headers: {
          'Content-Type': 'text/xml; charset="utf-8"',
          'SOAPACTION': action,
          'Content-Length': Buffer.byteLength(soapBody)
        },
        timeout: 5000
      };

      const req = http.request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          const errorMatch = data.match(/<errorCode>(\d+)<\/errorCode>/);
          resolve({ success: !errorMatch, status: res.statusCode, body: data });
        });
      });

      req.on('error', () => resolve({ success: false, error: 'Request failed' }));
      req.on('timeout', () => { req.destroy(); resolve({ success: false, error: 'Timeout' }); });
      req.write(soapBody);
      req.end();
    } catch {
      resolve({ success: false, error: 'Invalid URL' });
    }
  });
}

async function playURIviaTV(device, videoURL) {
  log(`TV play: ${device.name} ← ${videoURL.substring(0, 80)}...`);

  let result = await soapFetch(device.avTransportURL, 'SetAVTransportURI', 'AVTransport', `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:SetAVTransportURI xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
      <CurrentURI>${videoURL.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</CurrentURI>
      <CurrentURIMetaData></CurrentURIMetaData>
    </u:SetAVTransportURI>
  </s:Body>
</s:Envelope>`);

  if (!result.success) {
    return { success: false, phase: 'SetAVTransportURI', detail: result };
  }

  result = await soapFetch(device.avTransportURL, 'Play', 'AVTransport', `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:Play xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
      <Speed>1</Speed>
    </u:Play>
  </s:Body>
</s:Envelope>`);

  if (!result.success) {
    return { success: false, phase: 'Play', detail: result };
  }

  return { success: true };
}

async function pauseTV(device) {
  const result = await soapFetch(device.avTransportURL, 'Pause', 'AVTransport', `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:Pause xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
    </u:Pause>
  </s:Body>
</s:Envelope>`);
  return result.success;
}

async function stopTV(device) {
  const result = await soapFetch(device.avTransportURL, 'Stop', 'AVTransport', `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:Stop xmlns:u="urn:schemas-upnp-org:service:AVTransport:1">
      <InstanceID>0</InstanceID>
    </u:Stop>
  </s:Body>
</s:Envelope>`);
  return result.success;
}

async function setTVVolume(device, volume) {
  const vol = Math.max(0, Math.min(100, Math.round(volume)));
  const result = await soapFetch(device.renderingControlURL, 'SetVolume', 'RenderingControl', `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:SetVolume xmlns:u="urn:schemas-upnp-org:service:RenderingControl:1">
      <InstanceID>0</InstanceID>
      <Channel>Master</Channel>
      <DesiredVolume>${vol}</DesiredVolume>
    </u:SetVolume>
  </s:Body>
</s:Envelope>`);
  return result.success;
}

// ---- Command Handler ----

async function handleCommand(cmd) {
  log(`Command: ${cmd.type}`);

  switch (cmd.type) {

    case 'SCAN':
      const devices = await scanDevices();
      sendMessage({ type: 'DEVICE_LIST', payload: { devices } });
      break;

    case 'START_PROXY':
      try {
        const port = await startProxyServer(cmd.payload?.port || DEFAULT_PROXY_PORT);
        sendMessage({ type: 'PROXY_STARTED', payload: { port } });
      } catch (err) {
        sendMessage({ type: 'ERROR', payload: { message: `Failed to start proxy: ${err.message}` } });
      }
      break;

    case 'STOP_PROXY':
      stopProxyServer();
      sendMessage({ type: 'PROXY_STOPPED' });
      break;

    case 'PROXY_PLAY':
      if (!cmd.payload?.device || !cmd.payload?.url) {
        sendMessage({ type: 'ERROR', payload: { message: 'Missing device or url' } });
        break;
      }
      const proxyURL = `http://127.0.0.1:${proxyPort}/proxy?url=${encodeURIComponent(cmd.payload.url)}`;
      const result = await playURIviaTV(cmd.payload.device, proxyURL);
      sendMessage({
        type: result.success ? 'PLAYING' : 'ERROR',
        payload: result.success
          ? { device: cmd.payload.device.name, url: proxyURL }
          : { message: `Play failed [${result.phase}]` }
      });
      break;

    case 'TV_PLAY':
      if (!cmd.payload?.device || !cmd.payload?.url) {
        sendMessage({ type: 'ERROR', payload: { message: 'Missing device or url' } });
        break;
      }
      const directResult = await playURIviaTV(cmd.payload.device, cmd.payload.url);
      sendMessage({
        type: directResult.success ? 'PLAYING' : 'ERROR',
        payload: directResult.success
          ? { device: cmd.payload.device.name, url: cmd.payload.url }
          : { message: `Play failed [${directResult.phase}]` }
      });
      break;

    case 'TV_PAUSE':
      if (!cmd.payload?.device) {
        sendMessage({ type: 'ERROR', payload: { message: 'No device' } });
        break;
      }
      const paused = await pauseTV(cmd.payload.device);
      sendMessage({ type: paused ? 'PAUSED' : 'ERROR', payload: paused ? {} : { message: 'Pause failed' } });
      break;

    case 'TV_STOP':
      if (!cmd.payload?.device) {
        sendMessage({ type: 'ERROR', payload: { message: 'No device' } });
        break;
      }
      const stopped = await stopTV(cmd.payload.device);
      sendMessage({ type: stopped ? 'STOPPED' : 'ERROR', payload: stopped ? {} : { message: 'Stop failed' } });
      break;

    case 'TV_SET_VOLUME':
      if (!cmd.payload?.device) {
        sendMessage({ type: 'ERROR', payload: { message: 'No device' } });
        break;
      }
      const volSet = await setTVVolume(cmd.payload.device, cmd.payload.volume || 50);
      sendMessage({ type: volSet ? 'VOLUME_SET' : 'ERROR', payload: volSet ? { volume: cmd.payload.volume } : { message: 'Volume failed' } });
      break;

    case 'STATUS':
      sendMessage({ type: 'STATUS', payload: { proxyRunning: !!proxyServer, proxyPort } });
      break;

    default:
      sendMessage({ type: 'ERROR', payload: { message: `Unknown command: ${cmd.type}` } });
  }
}

// ---- Main ----

async function main() {
  log('play2TV server started');

  try {
    const port = await startProxyServer(DEFAULT_PROXY_PORT);
    sendMessage({ type: 'SERVER_READY', payload: { port } });
  } catch (err) {
    log(`Proxy server start failed (non-fatal): ${err.message}`);
    sendMessage({ type: 'SERVER_READY', payload: { port: 0, warning: err.message } });
  }

  while (true) {
    try {
      const cmd = await readMessage();
      await handleCommand(cmd);
    } catch (err) {
      log(`Read error: ${err.message}`);
      break;
    }
  }

  stopProxyServer();
  log('Server shutting down');
}

main();
