import dgram from 'node:dgram';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getLocalInterfaces } from './network.js';

const execFileAsync = promisify(execFile);

const MAC_REGEX = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/;
const MAC_EXTRACT_REGEX = /([0-9a-fA-F]{1,2}[:-]){5}[0-9a-fA-F]{1,2}/;

/**
 * Normalizes and validates a MAC address (returns uppercase AA:BB:CC:DD:EE:FF).
 */
export function normalizeMac(mac) {
  if (!mac || typeof mac !== 'string') return null;
  const parts = mac.trim().replace(/-/g, ':').split(':');
  if (parts.length !== 6) return null;
  const padded = parts.map((p) => p.padStart(2, '0').toUpperCase()).join(':');
  if (!MAC_REGEX.test(padded)) return null;
  if (padded === '00:00:00:00:00:00' || padded === 'FF:FF:FF:FF:FF:FF') return null;
  return padded;
}

/**
 * Parses a MAC address for a given IPv4 address from OS ARP / neighbor table output.
 */
export function parseMacFromArpOutput(output, ip) {
  if (!output || !ip) return null;
  const lines = String(output).split(/\r?\n/);
  const escapedIp = ip.replace(/\./g, '\\.');
  const ipBoundary = new RegExp(`(^|[^0-9.])${escapedIp}([^0-9.]|$)`);

  for (const line of lines) {
    if (!ipBoundary.test(line)) continue;
    const match = line.match(MAC_EXTRACT_REGEX);
    if (match) {
      const normalized = normalizeMac(match[0]);
      if (normalized) return normalized;
    }
  }
  return null;
}

/**
 * Attempts to auto-detect a TV's MAC address from the local OS ARP table (Linux, macOS, Windows).
 */
export async function lookupMacForIp(ip) {
  if (!ip || ip === '127.0.0.1' || ip === 'localhost') return null;

  const commands =
    process.platform === 'win32'
      ? [
          ['arp', ['-a', ip]],
          ['arp', ['-a']],
        ]
      : process.platform === 'darwin'
        ? [
            ['arp', ['-n', ip]],
            ['arp', ['-a']],
          ]
        : [
            ['ip', ['neigh', 'show', ip]],
            ['arp', ['-n', ip]],
            ['arp', ['-a']],
          ];

  for (const [cmd, args] of commands) {
    try {
      const { stdout } = await execFileAsync(cmd, args, { timeout: 1500 });
      const mac = parseMacFromArpOutput(stdout, ip);
      if (mac) return mac;
    } catch {
      // Try next ARP command
    }
  }

  return null;
}

/**
 * Builds the standard 102-byte Wake-on-LAN magic packet:
 * 6 bytes of 0xFF followed by 16 repetitions of the 6-byte target MAC.
 */
export function createMagicPacket(mac) {
  const normalized = normalizeMac(mac);
  if (!normalized) {
    throw new Error(`Invalid MAC address: ${mac}`);
  }
  const macBytes = Buffer.from(normalized.replace(/:/g, ''), 'hex');
  const packet = Buffer.alloc(6 + 16 * 6);
  packet.fill(0xff, 0, 6);
  for (let i = 0; i < 16; i += 1) {
    macBytes.copy(packet, 6 + i * 6);
  }
  return packet;
}

/**
 * Broadcasts Wake-on-LAN magic packets to wake a sleeping Hisense TV on the same Wi-Fi/LAN.
 */
export async function sendWakeOnLan(mac, { ip = null, count = 5, intervalMs = 150 } = {}) {
  const packet = createMagicPacket(mac);
  const broadcastTargets = new Set(['255.255.255.255']);
  for (const iface of getLocalInterfaces()) {
    if (iface.broadcast) broadcastTargets.add(iface.broadcast);
  }
  if (ip && /^\d+\.\d+\.\d+\.\d+$/.test(ip) && !ip.startsWith('127.')) {
    broadcastTargets.add(ip);
  }
  const ports = [9, 7];

  const socket = dgram.createSocket('udp4');
  await new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
        resolve();
      } catch (err) {
        reject(err);
      }
    });
  });

  try {
    for (let attempt = 0; attempt < count; attempt += 1) {
      for (const target of broadcastTargets) {
        for (const port of ports) {
          await new Promise((resolve) => {
            socket.send(packet, 0, packet.length, port, target, () => resolve());
          });
        }
      }
      if (attempt < count - 1) {
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
      }
    }
  } finally {
    socket.close();
  }

  return {
    mac: normalizeMac(mac),
    targets: [...broadcastTargets],
    ports,
  };
}
