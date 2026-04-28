function getLogger(context) {
  return {
    info: (msg, data) => {
      console.log(`[play2TV:${context}] ${msg}`, data !== undefined ? data : '');
    },
    warn: (msg, data) => {
      console.warn(`[play2TV:${context}] ⚠ ${msg}`, data !== undefined ? data : '');
    },
    error: (msg, data) => {
      console.error(`[play2TV:${context}] ✘ ${msg}`, data !== undefined ? data : '');
    }
  };
}

function expandCIDR(baseIP, prefixLength) {
  const ipInt = ipToInt(baseIP);
  if (ipInt === null) return [];

  const mask = prefixLength === 0 ? 0 : (~(0xFFFFFFFF >>> prefixLength)) >>> 0;
  const networkInt = ipInt & mask;
  const hostBits = 32 - prefixLength;
  const total = Math.min(Math.pow(2, hostBits) - 2, 254);

  const ips = [];
  for (let i = 1; i <= total; i++) {
    const host = hostBits >= 32 ? i : i;
    const addr = networkInt + host;
    ips.push(intToIP(addr));
  }
  return ips;
}

function ipToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(p => isNaN(p) || p < 0 || p > 255)) {
    return null;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function intToIP(intVal) {
  return [
    (intVal >>> 24) & 0xFF,
    (intVal >>> 16) & 0xFF,
    (intVal >>> 8) & 0xFF,
    intVal & 0xFF
  ].join('.');
}

function extractDeviceName(xmlText) {
  const m = xmlText.match(/<friendlyName>([\s\S]*?)<\/friendlyName>/);
  return m ? m[1].trim() : null;
}

function extractModelName(xmlText) {
  const m = xmlText.match(/<modelName>([\s\S]*?)<\/modelName>/);
  return m ? m[1].trim() : null;
}

function extractUDN(xmlText) {
  const m = xmlText.match(/<UDN>([\s\S]*?)<\/UDN>/);
  return m ? m[1].trim() : '';
}

function extractDeviceType(xmlText) {
  const m = xmlText.match(/<deviceType>([\s\S]*?)<\/deviceType>/);
  return m ? m[1].trim() : '';
}

function isLikelyUPnP(xmlText) {
  if (!xmlText || xmlText.length < 80) return false;
  return xmlText.includes('urn:schemas-upnp-org') || xmlText.includes('<?xml');
}

function extractServiceControlURL(xmlText, serviceName) {
  const escaped = serviceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    '<service>[\\s\\S]*?' +
    '<serviceType>urn:schemas-upnp-org:service:' + escaped + '[^<]*<\\/serviceType>' +
    '[\\s\\S]*?<controlURL>(.*?)<\\/controlURL>[\\s\\S]*?<\\/service>',
    'i'
  );
  const m = xmlText.match(pattern);
  return m ? m[1].trim() : null;
}

function extractServiceEventURL(xmlText, serviceName) {
  const escaped = serviceName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(
    '<service>[\\s\\S]*?' +
    '<serviceType>urn:schemas-upnp-org:service:' + escaped + '[^<]*<\\/serviceType>' +
    '[\\s\\S]*?<eventSubURL>(.*?)<\\/eventSubURL>[\\s\\S]*?<\\/service>',
    'i'
  );
  const m = xmlText.match(pattern);
  return m ? m[1].trim() : null;
}

function resolveURL(url, baseURL) {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://')) return url;
  if (url.startsWith('/')) return `${baseURL}${url}`;
  return `${baseURL}/${url}`;
}

function extractFilenameFromURL(urlStr) {
  try {
    const url = new URL(urlStr);
    const path = url.pathname;
    const parts = path.split('/').filter(Boolean);
    return parts.length > 0 ? decodeURIComponent(parts[parts.length - 1]) : url.hostname;
  } catch {
    const parts = urlStr.split('/').filter(Boolean);
    return parts.length > 0 ? decodeURIComponent(parts[parts.length - 1]) : urlStr;
  }
}

const VIDEO_EXTENSIONS = new Set([
  '.mp4', '.m4v', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm',
  '.m3u8', '.ts', '.3gp', '.ogv'
]);

const VIDEO_MIME_PREFIXES = [
  'video/', 'application/vnd.apple.mpegurl', 'application/x-mpegurl'
];

function isVideoURL(urlStr) {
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
