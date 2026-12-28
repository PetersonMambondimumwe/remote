import dgram from 'node:dgram';
import { getLocalInterfaces } from './network.js';

const MAC_REGEX = /^([0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$/;

/**
 * Normalizes and validates a MAC address (returns uppercase AA:BB:CC:DD:EE:FF).
 */
export function normalizeMac(mac) {
  if (!mac || typeof mac !== 'string') return null;
  const cleaned = mac.trim().replace(/-/g, ':').toUpperCase();
  if (!MAC_REGEX.test(cleaned)) return null;
  return cleaned;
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
export async function sendWakeOnLan(mac, { count = 3, intervalMs = 120 } = {}) {
  const packet = createMagicPacket(mac);
  const broadcastTargets = new Set(['255.255.255.255']);
  for (const iface of getLocalInterfaces()) {
    if (iface.broadcast) broadcastTargets.add(iface.broadcast);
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
