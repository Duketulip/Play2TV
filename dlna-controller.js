const SOAP_TIMEOUT = 5000;

function buildSOAPEnvelope(bodyContent, serviceType) {
  return `<?xml version="1.0"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/">
  <s:Body>
    <u:${bodyContent} xmlns:u="urn:schemas-upnp-org:service:${serviceType}:1">
    </u:${bodyContent}>
  </s:Body>
</s:Envelope>`;
}

function buildSetAVTransportURI(videoURL) {
  const escapedURL = videoURL.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const xml = buildSOAPEnvelope('SetAVTransportURI', 'AVTransport');
  return xml.replace(
    '</u:SetAVTransportURI>',
    `<InstanceID>0</InstanceID><CurrentURI>${escapedURL}</CurrentURI><CurrentURIMetaData></CurrentURIMetaData>\n    </u:SetAVTransportURI>`
  );
}

function buildPlay() {
  const xml = buildSOAPEnvelope('Play', 'AVTransport');
  return xml.replace(
    '</u:Play>',
    `<InstanceID>0</InstanceID><Speed>1</Speed>\n    </u:Play>`
  );
}

function buildPause() {
  const xml = buildSOAPEnvelope('Pause', 'AVTransport');
  return xml.replace(
    '</u:Pause>',
    `<InstanceID>0</InstanceID>\n    </u:Pause>`
  );
}

function buildStop() {
  const xml = buildSOAPEnvelope('Stop', 'AVTransport');
  return xml.replace(
    '</u:Stop>',
    `<InstanceID>0</InstanceID>\n    </u:Stop>`
  );
}

function buildSetVolume(volume) {
  const vol = Math.max(0, Math.min(100, Math.round(volume)));
  const xml = buildSOAPEnvelope('SetVolume', 'RenderingControl');
  return xml.replace(
    '</u:SetVolume>',
    `<InstanceID>0</InstanceID><Channel>Master</Channel><DesiredVolume>${vol}</DesiredVolume>\n    </u:SetVolume>`
  );
}

function buildGetTransportInfo() {
  const xml = buildSOAPEnvelope('GetTransportInfo', 'AVTransport');
  return xml.replace(
    '</u:GetTransportInfo>',
    `<InstanceID>0</InstanceID>\n    </u:GetTransportInfo>`
  );
}

function buildGetVolume() {
  const xml = buildSOAPEnvelope('GetVolume', 'RenderingControl');
  return xml.replace(
    '</u:GetVolume>',
    `<InstanceID>0</InstanceID><Channel>Master</Channel>\n    </u:GetVolume>`
  );
}

async function sendSOAPAction(controlURL, soapAction, soapBody, serviceType, log) {
  const fullAction = `"urn:schemas-upnp-org:service:${serviceType}:1#${soapAction}"`;

  log.info(`SOAP ${soapAction} → ${controlURL}`);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SOAP_TIMEOUT);

    const response = await fetch(controlURL, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'text/xml; charset="utf-8"',
        'SOAPACTION': fullAction
      },
      body: soapBody
    });

    clearTimeout(timer);

    const text = await response.text();
    log.info(`SOAP ${soapAction} response: ${response.status}`, text.substring(0, 200));

    if (!response.ok && response.status !== 200) {
      return { success: false, status: response.status, body: text };
    }

    const errorMatch = text.match(/<errorCode>(\d+)<\/errorCode>/);
    if (errorMatch) {
      log.warn(`SOAP ${soapAction} returned UPnP error: ${errorMatch[1]}`);
      return { success: false, upnpError: parseInt(errorMatch[1]), body: text };
    }

    return { success: true, body: text };
  } catch (err) {
    log.error(`SOAP ${soapAction} failed: ${err.message}`);
    return { success: false, error: err.message };
  }
}

function parseTransportState(soapResponse) {
  if (!soapResponse || !soapResponse.body) return 'UNKNOWN';
  const m = soapResponse.body.match(/<TransportState>(.*?)<\/TransportState>/);
  return m ? m[1].trim() : 'UNKNOWN';
}

function parseCurrentVolume(soapResponse) {
  if (!soapResponse || !soapResponse.body) return -1;
  const m = soapResponse.body.match(/<CurrentVolume>(\d+)<\/CurrentVolume>/);
  return m ? parseInt(m[1]) : -1;
}

async function setAVTransportURI(device, videoURL, log) {
  log.info(`SetAVTransportURI: device=${device.name}, url=${videoURL}`);
  return sendSOAPAction(
    device.avTransportURL,
    'SetAVTransportURI',
    buildSetAVTransportURI(videoURL),
    'AVTransport',
    log
  );
}

async function play(device, log) {
  log.info(`Play: device=${device.name}`);
  return sendSOAPAction(
    device.avTransportURL,
    'Play',
    buildPlay(),
    'AVTransport',
    log
  );
}

async function pause(device, log) {
  log.info(`Pause: device=${device.name}`);
  return sendSOAPAction(
    device.avTransportURL,
    'Pause',
    buildPause(),
    'AVTransport',
    log
  );
}

async function stop(device, log) {
  log.info(`Stop: device=${device.name}`);
  return sendSOAPAction(
    device.avTransportURL,
    'Stop',
    buildStop(),
    'AVTransport',
    log
  );
}

async function setVolume(device, volume, log) {
  log.info(`SetVolume: device=${device.name}, volume=${volume}`);
  return sendSOAPAction(
    device.renderingControlURL,
    'SetVolume',
    buildSetVolume(volume),
    'RenderingControl',
    log
  );
}

async function getTransportInfo(device, log) {
  return sendSOAPAction(
    device.avTransportURL,
    'GetTransportInfo',
    buildGetTransportInfo(),
    'AVTransport',
    log
  );
}

async function getVolume(device, log) {
  return sendSOAPAction(
    device.renderingControlURL,
    'GetVolume',
    buildGetVolume(),
    'RenderingControl',
    log
  );
}

async function playURI(device, videoURL, log) {
  log.info(`=== playURI: ${device.name} ← ${videoURL} ===`);

  const setResult = await setAVTransportURI(device, videoURL, log);
  if (!setResult.success) {
    log.error('SetAVTransportURI failed', setResult);
    return { success: false, phase: 'SetAVTransportURI', detail: setResult };
  }

  const playResult = await play(device, log);
  if (!playResult.success) {
    log.error('Play failed', playResult);
    return { success: false, phase: 'Play', detail: playResult };
  }

  log.info(`=== playURI success: ${device.name} is now playing ===`);
  return { success: true };
}
