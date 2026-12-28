import os from 'node:os';

/**
 * Returns active non-internal IPv4 network interfaces with their subnet broadcast addresses.
 */
export function getLocalInterfaces() {
  const ifaces = os.networkInterfaces();
  const results = [];

  for (const [name, entries] of Object.entries(ifaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      results.push({
        name,
        address: entry.address,
        netmask: entry.netmask,
        mac: entry.mac,
        broadcast: computeBroadcast(entry.address, entry.netmask),
      });
    }
  }

  // Prefer common Wi-Fi / LAN interface names first
  results.sort((a, b) => scoreInterface(b) - scoreInterface(a));
  return results;
}

function scoreInterface(iface) {
  let score = 0;
  const n = iface.name.toLowerCase();
  if (n.startsWith('wlan') || n.startsWith('wi-fi') || n.startsWith('en0') || n.startsWith('wlp')) {
    score += 30;
  } else if (n.startsWith('eth') || n.startsWith('en') || n.startsWith('enp')) {
    score += 20;
  } else if (n.includes('docker') || n.includes('veth') || n.includes('br-') || n.includes('virbr') || n.includes('utun')) {
    score -= 50;
  }

  if (iface.address.startsWith('192.168.')) score += 15;
  else if (iface.address.startsWith('10.')) score += 10;
  else if (iface.address.startsWith('172.')) score += 5;

  return score;
}

export function computeBroadcast(ip, netmask) {
  const ipParts = ip.split('.').map(Number);
  const maskParts = netmask.split('.').map(Number);
  if (ipParts.length !== 4 || maskParts.length !== 4) {
    return '255.255.255.255';
  }
  return ipParts
    .map((octet, idx) => (octet | (~maskParts[idx] & 255)) & 255)
    .join('.');
}

export function getPrimaryLanIp() {
  const list = getLocalInterfaces();
  return list[0]?.address || '127.0.0.1';
}
