function ipToInt(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(p => isNaN(p) || p < 0 || p > 255)) return null;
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

function expandCIDR(baseIP, prefixLength) {
  const ipInt = ipToInt(baseIP);
  if (ipInt === null) return [];
  const mask = prefixLength === 0 ? 0 : (~(0xFFFFFFFF >>> prefixLength)) >>> 0;
  const networkInt = ipInt & mask;
  const total = Math.min(Math.pow(2, 32 - prefixLength) - 2, 254);
  const ips = [];
  for (let i = 1; i <= total; i++) {
    ips.push(intToIP(networkInt + i));
  }
  return ips;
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

function isVideoURL(urlStr) {
  const VIDEO_EXTENSIONS = new Set([
    '.mp4', '.m4v', '.mkv', '.avi', '.mov', '.wmv', '.flv', '.webm',
    '.m3u8', '.ts', '.3gp', '.ogv'
  ]);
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
  const VIDEO_MIME_PREFIXES = ['video/', 'application/vnd.apple.mpegurl', 'application/x-mpegurl'];
  const ct = contentType.toLowerCase().split(';')[0].trim();
  for (const prefix of VIDEO_MIME_PREFIXES) {
    if (ct.startsWith(prefix)) return true;
  }
  return false;
}

function assert(condition, message) {
  if (!condition) {
    console.error(`  ✘ FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`  ✓ PASS: ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual !== expected) {
    console.error(`  ✘ FAIL: ${message}`);
    console.error(`    Expected: ${JSON.stringify(expected)}`);
    console.error(`    Actual:   ${JSON.stringify(actual)}`);
    process.exitCode = 1;
  } else {
    console.log(`  ✓ PASS: ${message}`);
  }
}

function assertDeepEqual(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) {
    console.error(`  ✘ FAIL: ${message}`);
    console.error(`    Expected: ${e}`);
    console.error(`    Actual:   ${a}`);
    process.exitCode = 1;
  } else {
    console.log(`  ✓ PASS: ${message}`);
  }
}

console.log('\n=== IP Utility Functions ===\n');

assertEqual(ipToInt('192.168.1.1'), 3232235777, 'ipToInt: 192.168.1.1');
assertEqual(ipToInt('0.0.0.0'), 0, 'ipToInt: 0.0.0.0');
assertEqual(ipToInt('255.255.255.255'), 4294967295, 'ipToInt: 255.255.255.255');
assertEqual(ipToInt('invalid'), null, 'ipToInt: invalid string returns null');
assertEqual(ipToInt('256.1.1.1'), null, 'ipToInt: out of range returns null');

assertEqual(intToIP(3232235777), '192.168.1.1', 'intToIP: 3232235777');
assertEqual(intToIP(0), '0.0.0.0', 'intToIP: 0');
assertEqual(intToIP(4294967295), '255.255.255.255', 'intToIP: 4294967295');

assertEqual(expandCIDR('192.168.1.100', 24).length, 254, 'expandCIDR /24 yields 254 IPs');
assert(expandCIDR('192.168.1.100', 24).every(ip => ip.startsWith('192.168.1.')), 'expandCIDR /24 all in 192.168.1.x');
assert(expandCIDR('192.168.1.1', 24)[0] === '192.168.1.1', 'expandCIDR starts from 192.168.1.1 (network+1)');
assert(expandCIDR('10.0.0.1', 24)[0] === '10.0.0.1', 'expandCIDR /24 on 10.x.x.x starts from 10.0.0.1');

console.log('\n=== XML Parsing Functions ===\n');

const sampleDeviceXML = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaRenderer:1</deviceType>
    <friendlyName>Samsung TV - Living Room</friendlyName>
    <modelName>UN55NU7100</modelName>
    <UDN>uuid:1234-5678-90ab-cdef</UDN>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:AVTransport</serviceId>
        <controlURL>/upnp/control/AVTransport1</controlURL>
        <eventSubURL>/upnp/event/AVTransport1</eventSubURL>
        <SCPDURL>/AVTransport_1.xml</SCPDURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:RenderingControl</serviceId>
        <controlURL>/upnp/control/RenderingControl1</controlURL>
        <eventSubURL>/upnp/event/RenderingControl1</eventSubURL>
        <SCPDURL>/RenderingControl_1.xml</SCPDURL>
      </service>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ConnectionManager:1</serviceType>
        <serviceId>urn:upnp-org:serviceId:ConnectionManager</serviceId>
        <controlURL>/upnp/control/ConnectionManager1</controlURL>
        <eventSubURL>/upnp/event/ConnectionManager1</eventSubURL>
        <SCPDURL>/ConnectionManager_1.xml</SCPDURL>
      </service>
    </serviceList>
  </device>
</root>`;

assert(isLikelyUPnP(sampleDeviceXML), 'isLikelyUPnP: returns true for valid UPnP XML');
assert(!isLikelyUPnP('<html><body>hello</body></html>'), 'isLikelyUPnP: returns false for HTML');
assert(!isLikelyUPnP(''), 'isLikelyUPnP: returns false for empty string');
assert(!isLikelyUPnP('short'), 'isLikelyUPnP: returns false for short string');

assertEqual(extractDeviceName(sampleDeviceXML), 'Samsung TV - Living Room', 'extractDeviceName: Samsung TV');
assertEqual(extractModelName(sampleDeviceXML), 'UN55NU7100', 'extractModelName: UN55NU7100');
assertEqual(extractUDN(sampleDeviceXML), 'uuid:1234-5678-90ab-cdef', 'extractUDN');
assertEqual(extractDeviceType(sampleDeviceXML), 'urn:schemas-upnp-org:device:MediaRenderer:1', 'extractDeviceType: MediaRenderer');

assertEqual(
  extractServiceControlURL(sampleDeviceXML, 'AVTransport'),
  '/upnp/control/AVTransport1',
  'extractServiceControlURL: AVTransport'
);
assertEqual(
  extractServiceControlURL(sampleDeviceXML, 'RenderingControl'),
  '/upnp/control/RenderingControl1',
  'extractServiceControlURL: RenderingControl'
);
assertEqual(
  extractServiceControlURL(sampleDeviceXML, 'ConnectionManager'),
  '/upnp/control/ConnectionManager1',
  'extractServiceControlURL: ConnectionManager'
);
assertEqual(
  extractServiceControlURL(sampleDeviceXML, 'NonExistent'),
  null,
  'extractServiceControlURL: non-existent service returns null'
);

const sampleMediaServerXML = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <device>
    <deviceType>urn:schemas-upnp-org:device:MediaServer:1</deviceType>
    <friendlyName>MyMediaServer</friendlyName>
    <modelName>Plex</modelName>
    <UDN>uuid:abcd-1234</UDN>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:ContentDirectory:1</serviceType>
        <controlURL>/ContentDirectory/control</controlURL>
      </service>
    </serviceList>
  </device>
</root>`;

assertEqual(extractDeviceType(sampleMediaServerXML), 'urn:schemas-upnp-org:device:MediaServer:1', 'extractDeviceType: MediaServer');
assertEqual(extractServiceControlURL(sampleMediaServerXML, 'AVTransport'), null, 'MediaServer has no AVTransport (expected)');

console.log('\n=== URL Utility Functions ===\n');

assertEqual(resolveURL('/upnp/control/AVTransport1', 'http://192.168.1.100:5000'), 'http://192.168.1.100:5000/upnp/control/AVTransport1', 'resolveURL: absolute path');
assertEqual(resolveURL('http://other/desc.xml', 'http://192.168.1.100:5000'), 'http://other/desc.xml', 'resolveURL: full URL unchanged');
assertEqual(resolveURL('', 'http://base'), '', 'resolveURL: empty returns empty');

assertEqual(
  extractFilenameFromURL('http://example.com/videos/movie.mp4'),
  'movie.mp4',
  'extractFilenameFromURL: simple mp4'
);
assertEqual(
  extractFilenameFromURL('http://example.com/path/to/video.m3u8?token=abc'),
  'video.m3u8',
  'extractFilenameFromURL: m3u8 with query'
);
assertEqual(
  extractFilenameFromURL('http://example.com/'),
  'example.com',
  'extractFilenameFromURL: root path returns hostname'
);

assert(isVideoURL('http://example.com/video.mp4'), 'isVideoURL: .mp4');
assert(isVideoURL('http://example.com/stream.m3u8'), 'isVideoURL: .m3u8');
assert(isVideoURL('http://example.com/clip.ts'), 'isVideoURL: .ts');
assert(!isVideoURL('http://example.com/image.jpg'), 'isVideoURL: .jpg is not video');
assert(!isVideoURL('http://example.com/page.html'), 'isVideoURL: .html is not video');

assert(isVideoContentType('video/mp4'), 'isVideoContentType: video/mp4');
assert(isVideoContentType('video/mp4; codecs="avc1.64001e"'), 'isVideoContentType: video/mp4 with codecs');
assert(isVideoContentType('application/vnd.apple.mpegurl'), 'isVideoContentType: m3u8');
assert(!isVideoContentType('text/html'), 'isVideoContentType: text/html is not video');
assert(!isVideoContentType(null), 'isVideoContentType: null returns false');
assert(!isVideoContentType(''), 'isVideoContentType: empty string returns false');

console.log('\n=== Edge Cases ===\n');

assertEqual(expandCIDR('10.0.0.0', 32).length, 0, 'expandCIDR /32 yields 0 IPs');
assertEqual(expandCIDR('not-an-ip', 24).length, 0, 'expandCIDR: invalid IP returns []');

assertEqual(extractDeviceName('<foo><friendlyName>  My Device  </friendlyName></foo>'), 'My Device', 'extractDeviceName: trims whitespace');
assertEqual(extractDeviceName('<foo></foo>'), null, 'extractDeviceName: no match returns null');

assert(!isLikelyUPnP('<?xml version="1.0"?><note><to>Tove</to></note>'), 'isLikelyUPnP: short XML without upnp namespace');

const xmlWithNewlines = `<?xml version="1.0"?>
<root>
  <device>
    <friendlyName>TV with
Newline</friendlyName>
    <serviceList>
      <service>
        <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
        <controlURL>/ctrl/AVTransport</controlURL>
      </service>
    </serviceList>
  </device>
</root>`;

assertEqual(extractDeviceName(xmlWithNewlines), 'TV with\nNewline', 'extractDeviceName: handles multiline content');
assertEqual(extractServiceControlURL(xmlWithNewlines, 'AVTransport'), '/ctrl/AVTransport', 'extractServiceControlURL: handles multiline XML');

console.log('\n' + (process.exitCode ? '✘ Some tests FAILED' : '✓ All tests PASSED') + '\n');
