import EventEmitter from 'node:events';
import { ConfigStore } from './store.js';
import { VidaaDriver } from './drivers/vidaa.js';
import { AndroidTvDriver } from './drivers/androidtv.js';
import { DemoTvDriver } from './drivers/demo.js';
import { DstvController } from './drivers/dstv.js';
import { sendWakeOnLan, normalizeMac, lookupMacForIp } from './wol.js';
import { probeHost } from './discovery.js';

function createDriver(tvConfig) {
  switch (tvConfig.platform) {
    case 'androidtv':
    case 'dstv_streama':
      return new AndroidTvDriver(tvConfig);
    case 'demo':
      return new DemoTvDriver(tvConfig);
    case 'vidaa':
    default:
      return new VidaaDriver(tvConfig);
  }
}

export class TvManager extends EventEmitter {
  constructor(storePath) {
    super();
    this.store = new ConfigStore(storePath);
    this.driver = null;
    this.activeTvId = this.store.getActiveTvId();
    this.dstv = new DstvController(this.store, this);
    this.dstv.on('state', () => {
      this.emit('snapshot', this.getSnapshot());
    });
  }

  async init() {
    if (this.activeTvId && this.store.getTv(this.activeTvId)) {
      await this.connectTv(this.activeTvId).catch(() => {});
    }
  }

  getSnapshot() {
    const activeTv = this.activeTvId ? this.store.getTv(this.activeTvId) : null;
    return {
      tvs: this.store.listTvs(),
      activeTvId: this.activeTvId,
      activeTv: activeTv ? this.store._sanitizeForClient(activeTv) : null,
      dstv: this.dstv.getState(),
      state: this.driver
        ? this.driver.getState()
        : {
            connected: false,
            connecting: false,
            pairing: false,
            pairingFormat: '4-digit',
            pairingHint: '',
            powered: false,
            volume: null,
            maxVolume: 100,
            muted: false,
            currentApp: '',
            currentSource: '',
            sources: [],
            apps: [],
            error: null,
            protocolNote: 'No TV selected',
          },
    };
  }

  async addOrUpdateTv(input) {
    let platform = input.platform || 'auto';
    let ip = (input.ip || '').trim();
    let detectedMac = null;

    if (platform === 'demo') {
      ip = ip || '127.0.0.1';
    } else {
      if (!ip) {
        throw new Error('Device IP address is required');
      }
      if (platform === 'auto') {
        const probe = await probeHost(ip, 1500);
        platform = probe.detectedPlatform || 'vidaa';
        detectedMac = probe.mac || null;
      }
    }

    let mac = input.mac ? normalizeMac(input.mac) : '';
    if (input.mac && !mac) {
      throw new Error('Invalid MAC address format. Expected AA:BB:CC:DD:EE:FF');
    }
    if (!mac && platform !== 'demo') {
      mac = detectedMac || (await lookupMacForIp(ip)) || '';
    }

    const existing = input.id ? this.store.getTv(input.id) : this.store.getTvByIp(ip);
    const finalMac = mac || existing?.mac || '';

    const saved = this.store.upsertTv({
      id: input.id,
      name: input.name?.trim() || undefined,
      ip,
      platform,
      mac: finalMac,
      port:
        input.port
          ? Number(input.port)
          : platform === 'androidtv' || platform === 'dstv_streama'
            ? 6466
            : 36669,
      tls: input.tls || 'auto',
      vidaaClientId: input.vidaaClientId?.trim() || undefined,
      vidaaCertPem: input.vidaaCertPem !== undefined ? input.vidaaCertPem : undefined,
      vidaaKeyPem: input.vidaaKeyPem !== undefined ? input.vidaaKeyPem : undefined,
    });

    this.emit('snapshot', this.getSnapshot());
    return this.store._sanitizeForClient(saved);
  }

  removeTv(id) {
    if (this.activeTvId === id) {
      this.disconnectTv();
    }
    const removed = this.store.removeTv(id);
    this.activeTvId = this.store.getActiveTvId();
    this.emit('snapshot', this.getSnapshot());
    return removed;
  }

  async connectTv(id) {
    const tv = this.store.getTv(id);
    if (!tv) {
      throw new Error('Saved device not found');
    }

    this._disposeDriver();

    this.activeTvId = tv.id;
    this.store.setActiveTvId(tv.id);

    const driver = createDriver(tv);
    this.driver = driver;

    driver.on('state', () => {
      this.emit('snapshot', this.getSnapshot());
    });

    driver.on('pairing_required', (info) => {
      this.emit('pairing_required', { tvId: tv.id, ...info });
    });

    driver.on('credentials_updated', (creds) => {
      this.store.upsertTv({ id: tv.id, ...creds });
      this.emit('snapshot', this.getSnapshot());
    });

    this.emit('snapshot', this.getSnapshot());
    await driver.connect();
    this.emit('snapshot', this.getSnapshot());
    return this.getSnapshot();
  }

  disconnectTv() {
    this._disposeDriver();
    this.emit('snapshot', this.getSnapshot());
  }

  _disposeDriver() {
    if (this.driver) {
      try {
        this.driver.removeAllListeners();
        this.driver.disconnect();
      } catch {
        // ignore
      }
      this.driver = null;
    }
  }

  async submitPin(pin) {
    if (!this.driver) throw new Error('No active device connection');
    await this.driver.submitPin(pin);
  }

  async sendKey(key, direction = 'short') {
    if (!this.driver) throw new Error('No TV connected. Select or add a TV first.');
    await this.driver.sendKey(key, direction);
  }

  async setVolume(level) {
    if (!this.driver) throw new Error('No TV connected.');
    await this.driver.setVolume(level);
  }

  async setSource(source) {
    if (!this.driver) throw new Error('No TV connected.');
    await this.driver.setSource(source);
  }

  async launchApp(app) {
    if (!this.driver) throw new Error('No TV connected.');
    await this.driver.launchApp(app);
  }

  async sendText(text) {
    if (!this.driver) throw new Error('No TV connected.');
    await this.driver.sendText(text);
  }

  async sendDstvKey(key) {
    await this.dstv.sendKey(key);
  }

  async tuneDstvChannel(channel) {
    await this.dstv.tuneChannel(channel);
  }

  updateDstvConfig(patch) {
    const state = this.dstv.updateConfig(patch);
    this.emit('snapshot', this.getSnapshot());
    return state;
  }

  async switchTvToDstv(target) {
    await this.dstv.switchTvToDstv(target);
  }

  async wakeTv(id = this.activeTvId) {
    const tv = id ? this.store.getTv(id) : null;
    if (!tv) throw new Error('No TV selected');
    if (this.driver && id === this.activeTvId && typeof this.driver.wake === 'function') {
      return this.driver.wake();
    }
    let mac = tv.mac;
    if (!mac) {
      mac = await lookupMacForIp(tv.ip);
      if (mac) {
        this.store.upsertTv({ id: tv.id, mac });
        this.emit('snapshot', this.getSnapshot());
      }
    }
    if (!mac) {
      throw new Error(
        'No MAC address saved for this TV. Click Edit on your TV to add its Wi-Fi MAC (TV Settings → Network → Network Information) and enable "Wake on Wireless Network".'
      );
    }
    return sendWakeOnLan(mac, { ip: tv.ip, count: 5, intervalMs: 150 });
  }

  shutdown() {
    this._disposeDriver();
  }
}
