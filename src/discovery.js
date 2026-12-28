import dgram from 'node:dgram';
import net from 'node:net';
import tls from 'node:tls';
import { Bonjour } from 'bonjour-service';
import { lookupMacForIp } from './wol.js';

const SSDP_ADDRESS = '239.255.255.250';
const SSDP_PORT = 1900;

/**
 * Probes a single TCP port to check whether it accepts connections.
 */
export function probeTcpPort(host, port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(open);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    socket.connect(port, host);
  });
}

/**
 * Probes whether port 36669 speaks TLS (modern VIDAA) or plain TCP (older VIDAA).
 */
export function probeTlsPort(host, port = 36669, timeoutMs = 1500) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (supportsTls) => {
      if (settled) return;
      settled = true;
      resolve(supportsTls);
    };

    const socket = tls.connect(
      {
        host,
        port,
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      () => {
        socket.destroy();
        finish(true);
      }
    );

    socket.once('timeout', () => {
      socket.destroy();
      finish(false);
    });
    socket.once('error', () => {
      socket.destroy();
      finish(false);
    });
  });
}

/**
 * Probes a specific TV IP address to auto-detect whether it runs VIDAA OS or Android TV / Google TV.
 */
export async function probeHost(ip, timeoutMs = 1500) {
  const [vidaaOpen, androidRemoteOpen, androidPairOpen] = await Promise.all([
    probeTcpPort(ip, 36669, timeoutMs),
    probeTcpPort(ip, 6466, timeoutMs),
    probeTcpPort(ip, 6467, timeoutMs),
  ]);

  let vidaaTls = null;
  if (vidaaOpen) {
    vidaaTls = await probeTlsPort(ip, 36669, timeoutMs);
  }

  const mac = await lookupMacForIp(ip);

  let detectedPlatform = null;
  if (androidRemoteOpen || androidPairOpen) {
    detectedPlatform = 'androidtv';
  } else if (vidaaOpen) {
    detectedPlatform = 'vidaa';
  }

  return {
    ip,
    mac,
    detectedPlatform,
    ports: {
      vidaa36669: vidaaOpen,
      vidaaTls,
      android6466: androidRemoteOpen,
      android6467: androidPairOpen,
    },
  };
}

/**
 * Discovers TVs on the same Wi-Fi using mDNS (Android TV / Google TV) and SSDP (Hisense / VIDAA).
 */
export async function discoverTvs(timeoutMs = 3500) {
  const foundByIp = new Map();

  const upsertFound = (item) => {
    if (!item.ip) return;
    const prev = foundByIp.get(item.ip);
    if (!prev) {
      foundByIp.set(item.ip, item);
      return;
    }
    foundByIp.set(item.ip, {
      ...prev,
      ...item,
      name: item.name && item.name !== item.ip ? item.name : prev.name,
      platform: item.platform !== 'unknown' ? item.platform : prev.platform,
    });
  };

  await Promise.allSettled([
    scanMdns(timeoutMs, upsertFound),
    scanSsdp(timeoutMs, upsertFound),
  ]);

  // Probe discovered hosts to confirm protocol & ports
  const devices = [...foundByIp.values()];
  await Promise.all(
    devices.map(async (dev) => {
      if (dev.platform === 'unknown' || !dev.ports) {
        const probe = await probeHost(dev.ip, 1000);
        dev.ports = probe.ports;
        if (probe.detectedPlatform) {
          dev.platform = probe.detectedPlatform;
        }
      }
    })
  );

  // Filter out non-TV devices that have neither Hisense branding nor supported TV ports
  return devices.filter((d) => {
    const label = `${d.name || ''} ${d.manufacturer || ''} ${d.model || ''}`.toLowerCase();
    const looksLikeTv =
      label.includes('hisense') ||
      label.includes('vidaa') ||
      label.includes('android') ||
      label.includes('google tv') ||
      label.includes('tv');
    const hasSupportedPort = Boolean(
      d.ports?.vidaa36669 || d.ports?.android6466 || d.ports?.android6467
    );
    return d.platform === 'androidtv' || d.platform === 'vidaa' || (looksLikeTv && hasSupportedPort);
  });
}

function scanMdns(timeoutMs, onDevice) {
  return new Promise((resolve) => {
    let bonjour;
    const browsers = [];
    try {
      bonjour = new Bonjour();

      // Android TV / Google TV Remote Protocol v2
      const atvBrowser = bonjour.find({ type: 'androidtvremote2' }, (service) => {
        const ip = pickIpv4(service.addresses);
        if (!ip) return;
        onDevice({
          ip,
          name: service.name || `Android TV (${ip})`,
          platform: 'androidtv',
          port: service.port || 6466,
          source: 'mDNS',
          manufacturer: service.txt?.md || 'Android TV / Google TV',
          model: service.txt?.fn || service.name || '',
        });
      });
      browsers.push(atvBrowser);

      // Google Cast (many Hisense Android TVs advertise here with model info)
      const castBrowser = bonjour.find({ type: 'googlecast' }, (service) => {
        const ip = pickIpv4(service.addresses);
        if (!ip) return;
        const friendly = service.txt?.fn || service.name || '';
        const model = service.txt?.md || '';
        const combined = `${friendly} ${model}`.toLowerCase();
        if (combined.includes('hisense') || combined.includes('tv') || combined.includes('vidaa')) {
          onDevice({
            ip,
            name: friendly || `Hisense TV (${ip})`,
            platform: 'unknown',
            source: 'mDNS',
            manufacturer: combined.includes('hisense') ? 'Hisense' : '',
            model,
          });
        }
      });
      browsers.push(castBrowser);
    } catch {
      resolve();
      return;
    }

    setTimeout(() => {
      try {
        browsers.forEach((b) => b.stop());
        bonjour?.destroy();
      } catch {
        // Ignore cleanup errors
      }
      resolve();
    }, timeoutMs);
  });
}

function scanSsdp(timeoutMs, onDevice) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const seenLocations = new Set();
    const pendingFetches = [];

    socket.on('error', () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      resolve();
    });

    socket.on('message', (msg, rinfo) => {
      const text = msg.toString('utf8');
      const headers = parseSsdpHeaders(text);
      const location = headers.location;
      const server = headers.server || '';
      const usn = headers.usn || '';
      const st = headers.st || '';

      const combined = `${server} ${usn} ${st}`.toLowerCase();
      const ip = rinfo.address;

      if (combined.includes('hisense') || combined.includes('vidaa')) {
        onDevice({
          ip,
          name: `Hisense TV (${ip})`,
          platform: 'vidaa',
          port: 36669,
          source: 'SSDP',
          manufacturer: 'Hisense',
        });
      }

      if (location && !seenLocations.has(location)) {
        seenLocations.add(location);
        const task = fetchSsdpDescription(location, ip)
          .then((info) => {
            if (info) onDevice(info);
          })
          .catch(() => {});
        pendingFetches.push(task);
      }
    });

    socket.bind(0, () => {
      const searchTargets = [
        'urn:schemas-upnp-org:device:MediaRenderer:1',
        'urn:dial-multiscreen-org:service:dial:1',
        'ssdp:all',
      ];
      for (const st of searchTargets) {
        const query = Buffer.from(
          [
            'M-SEARCH * HTTP/1.1',
            `HOST: ${SSDP_ADDRESS}:${SSDP_PORT}`,
            'MAN: "ssdp:discover"',
            'MX: 2',
            `ST: ${st}`,
            '',
            '',
          ].join('\r\n')
        );
        socket.send(query, 0, query.length, SSDP_PORT, SSDP_ADDRESS, () => {});
      }
    });

    setTimeout(async () => {
      try {
        socket.close();
      } catch {
        // ignore
      }
      await Promise.allSettled(pendingFetches);
      resolve();
    }, timeoutMs);
  });
}

async function fetchSsdpDescription(location, ip) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const res = await fetch(location, { signal: controller.signal });
    if (!res.ok) return null;
    const xml = await res.text();
    const friendlyName = extractXmlTag(xml, 'friendlyName');
    const manufacturer = extractXmlTag(xml, 'manufacturer');
    const modelName = extractXmlTag(xml, 'modelName');
    const combined = `${friendlyName} ${manufacturer} ${modelName}`.toLowerCase();
    if (
      !combined.includes('hisense') &&
      !combined.includes('vidaa') &&
      !combined.includes('smart tv') &&
      !combined.includes('android tv') &&
      !combined.includes('google tv')
    ) {
      return null;
    }

    return {
      ip,
      name: friendlyName || modelName || `Hisense TV (${ip})`,
      platform: combined.includes('vidaa') ? 'vidaa' : 'unknown',
      source: 'SSDP',
      manufacturer: manufacturer || (combined.includes('hisense') ? 'Hisense' : ''),
      model: modelName || '',
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseSsdpHeaders(raw) {
  const headers = {};
  for (const line of raw.split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim().toLowerCase();
    const value = line.slice(idx + 1).trim();
    headers[key] = value;
  }
  return headers;
}

function extractXmlTag(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}[^>]*>([^<]+)</${tag}>`, 'i'));
  return match ? match[1].trim() : '';
}

function pickIpv4(addresses = []) {
  for (const addr of addresses) {
    if (typeof addr === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(addr) && !addr.startsWith('127.')) {
      return addr;
    }
  }
  return null;
}
