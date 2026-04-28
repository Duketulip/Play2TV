const dgram = require('dgram');
const http = require('http');
const path = require('path');

const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const SSDP_TIMEOUT = 6000;
const HTTP_TIMEOUT = 3000;

const M_SEARCH = [
  'M-SEARCH * HTTP/1.1',
  'HOST: 239.255.255.250:1900',
  'MAN: "ssdp:discover"',
  'MX: 3',
  'ST: ssdp:all',
  '',
  ''
].join('\r\n');

function log(msg, data) {
  const line = data !== undefined ? `${msg} ${JSON.stringify(data)}` : msg;
  process.stderr.write(`[ssdp-scanner] ${line}\n`);
}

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

    process.stdin.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);

      if (msgLen < 0 && buf.length >= 4) {
        msgLen = buf.readUInt32LE(0);
        buf = buf.slice(4);
      }

      if (msgLen >= 0 && buf.length >= msgLen) {
        const payload = buf.slice(0, msgLen).toString('utf-8');
        process.stdin.removeAllListeners('data');
        try {
          resolve(JSON.parse(payload));
        } catch (e) {
          reject(new Error(`Invalid JSON: ${e.message}`));
        }
      }
    });

    process.stdin.on('error', (err) => {
      reject(err);
    });
  });
}

function discoverDevices() {
  return new Promise((resolve) => {
    const devices = new Map();
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });

    socket.on('message', (msg, rinfo) => {
      const response = msg.toString('utf-8');
      if (!response.includes('200 OK')) return;

      const locationMatch = response.match(/LOCATION:\s*(.*)/i);
      if (!locationMatch) return;

      const location = locationMatch[1].trim();
      const serverMatch = response.match(/SERVER:\s*(.*)/i);
      const usnMatch = response.match(/USN:\s*(.*)/i);
      const stMatch = response.match(/ST:\s*(.*)/i);

      const key = `${rinfo.address}:${rinfo.port}`;
      if (!devices.has(key)) {
        devices.set(key, {
          location,
          address: rinfo.address,
          port: rinfo.port,
          st: stMatch ? stMatch[1].trim() : '',
          usn: usnMatch ? usnMatch[1].trim() : '',
          server: serverMatch ? serverMatch[1].trim() : ''
        });
        log(`SSDP reply from ${key}: ${location}`);
      }
    });

    socket.on('error', (err) => {
      log(`Socket error: ${err.message}`);
    });

    socket.bind(0, () => {
      socket.addMembership(SSDP_ADDR);
      socket.setBroadcast(true);

      log(`Sending M-SEARCH to ${SSDP_ADDR}:${SSDP_PORT}`);
      socket.send(M_SEARCH, SSDP_PORT, SSDP_ADDR);

      for (let i = 0; i < 3; i++) {
        setTimeout(() => {
          socket.send(M_SEARCH, SSDP_PORT, SSDP_ADDR);
        }, (i + 1) * 1500);
      }

      setTimeout(() => {
        socket.close();
        log(`Discovery finished: ${devices.size} unique device(s)`);
        resolve(Array.from(devices.values()));
      }, SSDP_TIMEOUT);
    });
  });
}

async function fetchDeviceDescription(location) {
  try {
    const url = new URL(location);
    return new Promise((resolve) => {
      const opts = {
        hostname: url.hostname,
        port: url.port || 80,
        path: url.pathname,
        method: 'GET',
        timeout: HTTP_TIMEOUT
      };

      const req = http.get(opts, (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => resolve(data));
      });

      req.on('error', () => resolve(null));
      req.on('timeout', () => { req.destroy(); resolve(null); });
    });
  } catch {
    return null;
  }
}

function parseDeviceXML(xmlText, baseURL) {
  const extract = (tag) => {
    const m = xmlText.match(new RegExp(`<${tag}>([\\s\\S]*?)<\\/${tag}>`));
    return m ? m[1].trim() : '';
  };

  const deviceType = extract('deviceType');
  const friendlyName = extract('friendlyName');
  const modelName = extract('modelName');
  const udn = extract('UDN');

  const isMediaRenderer = deviceType.includes('MediaRenderer');
  const isMediaServer = deviceType.includes('MediaServer');

  const getServiceURL = (serviceName, urlType) => {
    const escaped = serviceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(
      '<service>[\\s\\S]*?' +
      `<serviceType>urn:schemas-upnp-org:service:${escaped}[^<]*<\\/serviceType>` +
      `[\\s\\S]*?<${urlType}>(.*?)<\\/${urlType}>[\\s\\S]*?<\\/service>`,
      'i'
    );
    const m = xmlText.match(pattern);
    return m ? m[1].trim() : '';
  };

  const resolveURL = (url) => {
    if (!url) return '';
    if (url.startsWith('http://') || url.startsWith('https://')) return url;
    if (url.startsWith('/')) return `${baseURL}${url}`;
    return `${baseURL}/${url}`;
  };

  const avTransportURL = resolveURL(getServiceURL('AVTransport', 'controlURL'));
  const rcURL = resolveURL(getServiceURL('RenderingControl', 'controlURL'));
  const connMgrURL = resolveURL(getServiceURL('ConnectionManager', 'controlURL'));

  if (!avTransportURL && !rcURL && !connMgrURL) return null;

  return {
    name: friendlyName || modelName || baseURL,
    ip: new URL(baseURL).hostname,
    port: parseInt(new URL(baseURL).port) || 80,
    udn,
    deviceType,
    isMediaRenderer,
    isMediaServer,
    avTransportURL,
    renderingControlURL: rcURL,
    connectionManagerURL: connMgrURL,
    baseURL
  };
}

async function main() {
  log('SSDP scanner started');

  try {
    const msg = await readMessage();
    log(`Received command: ${msg.type}`);

    if (msg.type !== 'SCAN') {
      sendMessage({ type: 'ERROR', payload: { message: `Unknown command: ${msg.type}` } });
      return;
    }

    const rawDevices = await discoverDevices();
    log(`Processing ${rawDevices.length} raw SSDP device(s)`);

    const result = [];

    for (const raw of rawDevices) {
      log(`Fetching description: ${raw.location}`);
      const xml = await fetchDeviceDescription(raw.location);
      if (!xml) {
        log(`Failed to fetch: ${raw.location}`);
        continue;
      }

      const baseURL = `${raw.location.match(/^https?:\/\/[^/]+/)[0]}`;
      const device = parseDeviceXML(xml, baseURL);
      if (device) {
        result.push(device);
        log(`Parsed device: ${device.name} (${device.ip}:${device.port})`);
      } else {
        log(`No DLNA services in: ${raw.location}`);
      }
    }

    log(`Returning ${result.length} device(s)`);
    sendMessage({ type: 'DEVICE_LIST', payload: { devices: result } });

  } catch (err) {
    log(`Fatal error: ${err.message}`);
    sendMessage({ type: 'ERROR', payload: { message: err.message } });
  }
}

main();
