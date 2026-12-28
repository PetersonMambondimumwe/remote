import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');

function defaultConfig() {
  return {
    clientId: `HisenseWebRemote_${crypto.randomBytes(4).toString('hex')}`,
    activeTvId: null,
    tvs: [],
  };
}

export class ConfigStore {
  constructor(filePath = CONFIG_PATH) {
    this.filePath = filePath;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
        return {
          ...defaultConfig(),
          ...parsed,
          tvs: Array.isArray(parsed.tvs) ? parsed.tvs : [],
        };
      }
    } catch {
      // Fall back to fresh config if corrupt
    }
    return defaultConfig();
  }

  _save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  getClientId() {
    if (!this.data.clientId) {
      this.data.clientId = defaultConfig().clientId;
      this._save();
    }
    return this.data.clientId;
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
      name: tvInput.name || (tvInput.platform === 'demo' ? 'Hisense Demo TV' : `Hisense TV (${tvInput.ip})`),
      ip: tvInput.ip || '127.0.0.1',
      platform: tvInput.platform || 'vidaa', // 'vidaa' | 'androidtv' | 'demo'
      mac: tvInput.mac || '',
      port: tvInput.port || (tvInput.platform === 'androidtv' ? 6466 : 36669),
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
