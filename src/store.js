import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');

function getDefaultConfigPath() {
  const dir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'hisense-remote-data')
    : path.join(ROOT_DIR, 'data');
  return path.join(dir, 'config.json');
}

function generateBridgeToken() {
  return `hr_${crypto.randomBytes(12).toString('hex')}`;
}

function defaultConfig() {
  return {
    clientId: `HisenseWebRemote_${crypto.randomBytes(4).toString('hex')}`,
    bridgeToken: generateBridgeToken(),
    activeTvId: null,
    tvs: [],
    dstv: {
      mode: 'tv_passthrough', // 'tv_passthrough' | 'ir_bridge' | 'demo'
      tvInput: 'HDMI1',
      irBridgeUrl: '',
      irProtocol: 'tasmota', // 'tasmota' | 'webhook'
      currentChannel: 101,
    },
  };
}

export class ConfigStore {
  constructor(filePath) {
    this._hasCustomPath = Boolean(filePath);
    this.filePath = filePath || getDefaultConfigPath();
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        const defaults = defaultConfig();
        return {
          ...defaults,
          ...parsed,
          bridgeToken: parsed.bridgeToken || defaults.bridgeToken,
          tvs: Array.isArray(parsed.tvs) ? parsed.tvs : [],
          dstv: {
            ...defaults.dstv,
            ...(parsed.dstv && typeof parsed.dstv === 'object' ? parsed.dstv : {}),
          },
        };
      }
    } catch {
      // Fall back to fresh config if corrupt or unreadable
    }
    return defaultConfig();
  }

  _save() {
    try {
      const targetPath =
        process.env.VERCEL && !this._hasCustomPath
          ? getDefaultConfigPath()
          : this.filePath;
      const dir = path.dirname(targetPath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      fs.writeFileSync(targetPath, JSON.stringify(this.data, null, 2), 'utf8');
    } catch {
      // In read-only serverless environments, keep state in memory without crashing
    }
  }

  getClientId() {
    if (!this.data.clientId) {
      this.data.clientId = defaultConfig().clientId;
      this._save();
    }
    return this.data.clientId;
  }

  getBridgeToken() {
    if (process.env.BRIDGE_TOKEN && process.env.BRIDGE_TOKEN.trim()) {
      return process.env.BRIDGE_TOKEN.trim();
    }
    if (!this.data.bridgeToken) {
      this.data.bridgeToken = generateBridgeToken();
      this._save();
    }
    return this.data.bridgeToken;
  }

  getDstvConfig() {
    return {
      ...defaultConfig().dstv,
      ...(this.data.dstv || {}),
    };
  }

  updateDstvConfig(patch = {}) {
    this.data.dstv = {
      ...this.getDstvConfig(),
      ...patch,
    };
    this._save();
    return this.getDstvConfig();
  }

  listTvs() {
    return this.data.tvs.map((tv) => this._sanitizeForClient(tv));
  }

  getTv(id) {
    return this.data.tvs.find((tv) => tv.id === id) || null;
  }

  getTvByIp(ip) {
    return this.data.tvs.find((tv) => tv.ip === ip) || null;
  }

  getActiveTvId() {
    return this.data.activeTvId;
  }

  setActiveTvId(id) {
    this.data.activeTvId = id;
    this._save();
  }

  upsertTv(tvInput) {
    const existing = tvInput.id
      ? this.getTv(tvInput.id)
      : tvInput.ip
        ? this.getTvByIp(tvInput.ip)
        : null;

    if (existing) {
      Object.assign(existing, {
        name: tvInput.name ?? existing.name,
        ip: tvInput.ip ?? existing.ip,
        platform: tvInput.platform ?? existing.platform,
        mac: tvInput.mac !== undefined ? tvInput.mac : existing.mac,
        port: tvInput.port ?? existing.port,
        tls: tvInput.tls !== undefined ? tvInput.tls : existing.tls,
        vidaaClientId: tvInput.vidaaClientId ?? existing.vidaaClientId,
        vidaaUsername: tvInput.vidaaUsername ?? existing.vidaaUsername,
        vidaaPassword: tvInput.vidaaPassword ?? existing.vidaaPassword,
        vidaaCertPem: tvInput.vidaaCertPem !== undefined ? tvInput.vidaaCertPem : existing.vidaaCertPem,
        vidaaKeyPem: tvInput.vidaaKeyPem !== undefined ? tvInput.vidaaKeyPem : existing.vidaaKeyPem,
        androidCert: tvInput.androidCert !== undefined ? tvInput.androidCert : existing.androidCert,
        updatedAt: new Date().toISOString(),
      });
      this._save();
      return existing;
    }

    const newTv = {
      id: tvInput.id || `tv_${crypto.randomBytes(5).toString('hex')}`,
      name:
        tvInput.name ||
        (tvInput.platform === 'demo'
          ? 'Hisense Demo TV'
          : tvInput.platform === 'dstv_streama'
            ? `DStv Streama (${tvInput.ip})`
            : `Hisense TV (${tvInput.ip})`),
      ip: tvInput.ip || '127.0.0.1',
      platform: tvInput.platform || 'vidaa', // 'vidaa' | 'androidtv' | 'dstv_streama' | 'demo'
      mac: tvInput.mac || '',
      port:
        tvInput.port ||
        (tvInput.platform === 'androidtv' || tvInput.platform === 'dstv_streama' ? 6466 : 36669),
      tls: tvInput.tls ?? 'auto', // 'auto' | 'tls' | 'plain'
      vidaaClientId: tvInput.vidaaClientId || `${this.getClientId()}$normal`,
      vidaaUsername: tvInput.vidaaUsername || 'hisenseservice',
      vidaaPassword: tvInput.vidaaPassword || 'multimqttservice',
      vidaaCertPem: tvInput.vidaaCertPem || '',
      vidaaKeyPem: tvInput.vidaaKeyPem || '',
      androidCert: tvInput.androidCert || null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.data.tvs.push(newTv);
    this._save();
    return newTv;
  }

  removeTv(id) {
    const before = this.data.tvs.length;
    this.data.tvs = this.data.tvs.filter((tv) => tv.id !== id);
    if (this.data.activeTvId === id) {
      this.data.activeTvId = this.data.tvs[0]?.id || null;
    }
    this._save();
    return this.data.tvs.length !== before;
  }

  _sanitizeForClient(tv) {
    return {
      id: tv.id,
      name: tv.name,
      ip: tv.ip,
      platform: tv.platform,
      mac: tv.mac || '',
      port: tv.port,
      tls: tv.tls || 'auto',
      hasAndroidCert: Boolean(tv.androidCert?.cert && tv.androidCert?.key),
      hasVidaaClientCert: Boolean(tv.vidaaCertPem && tv.vidaaKeyPem),
      vidaaClientId: tv.vidaaClientId,
      updatedAt: tv.updatedAt,
    };
  }
}
