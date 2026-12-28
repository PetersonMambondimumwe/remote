import EventEmitter from 'node:events';
import {
  createAndroidRemote,
  RemoteDirection,
} from '@kud/androidtv-remote';
import {
  ANDROID_KEY_MAP,
  ANDROID_INPUT_KEY_MAP,
  DEFAULT_APPS,
  DEFAULT_SOURCES,
} from './keys.js';
import { sendWakeOnLan, lookupMacForIp } from '../wol.js';

/**
 * Hisense Android TV / Google TV Driver (Android TV Remote Protocol v2 on ports 6466/6467).
 */
export class AndroidTvDriver extends EventEmitter {
  constructor(tvConfig) {
    super();
    this.tv = tvConfig;
    this.remote = null;
    this.disposed = false;

    this.state = {
      connected: false,
      connecting: false,
      pairing: false,
      pairingFormat: 'hex',
      pairingHint: '',
      powered: true,
      volume: null,
      maxVolume: 100,
      muted: false,
      currentApp: '',
      currentSource: '',
      sources: [...DEFAULT_SOURCES],
      apps: DEFAULT_APPS.map(({ id, name }) => ({ id, name })),
      error: null,
      protocolNote: 'Android TV / Google TV (Remote v2 :6466)',
    };
  }

  getState() {
    return { ...this.state };
  }

  _updateState(patch) {
    Object.assign(this.state, patch);
    this.emit('state', this.getState());
  }

  async connect() {
    this.disposed = false;
    this.disconnect(false);

    this._updateState({ connecting: true, error: null });

    const options = {
      pairing_port: 6467,
      remote_port: Number(this.tv.port) || 6466,
      service_name: 'Hisense Wi-Fi Remote',
      manufacturer: 'Hisense',
      model: 'Wi-Fi Web Remote',
      debug: false,
      ...(this.tv.androidCert?.cert && this.tv.androidCert?.key
        ? { cert: this.tv.androidCert }
        : {}),
    };

    const remote = createAndroidRemote(this.tv.ip, options);
    this.remote = remote;

    remote.on('secret', () => {
      if (this.disposed) return;
      this._updateState({
        connecting: false,
        pairing: true,
        pairingFormat: 'hex',
        pairingHint: 'Enter the 6-character pairing code shown on your Android TV / Google TV screen.',
      });
      this.emit('pairing_required', {
        format: 'hex',
        hint: this.state.pairingHint,
      });
    });

    remote.on('ready', () => {
      if (this.disposed) return;
      const cert = remote.getCertificate();
      if (cert?.cert && cert?.key) {
        this.tv.androidCert = cert;
        this.emit('credentials_updated', { androidCert: cert });
      }
      if (!this.tv.mac) {
        lookupMacForIp(this.tv.ip)
          .then((mac) => {
            if (mac && !this.disposed) {
              this.tv.mac = mac;
              this.emit('credentials_updated', { mac });
            }
          })
          .catch(() => {});
      }
      this._updateState({
        connected: true,
        connecting: false,
        pairing: false,
        pairingHint: '',
        error: null,
      });
    });

    remote.on('powered', (isPowered) => {
      if (this.disposed) return;
      this._updateState({ powered: Boolean(isPowered) });
    });

    remote.on('volume', (vol) => {
      if (this.disposed) return;
      this._updateState({
        volume: typeof vol?.level === 'number' ? vol.level : this.state.volume,
        maxVolume: typeof vol?.maximum === 'number' && vol.maximum > 0 ? vol.maximum : 100,
        muted: Boolean(vol?.muted),
      });
    });

    remote.on('current_app', (pkg) => {
      if (this.disposed) return;
      this._updateState({
        currentApp: formatAndroidAppName(pkg),
        currentSource: formatAndroidAppName(pkg),
      });
    });

    remote.on('unpaired', () => {
      if (this.disposed) return;
      this.tv.androidCert = null;
      this.emit('credentials_updated', { androidCert: null });
      this._updateState({
        connected: false,
        pairing: false,
        error: 'TV unpaired this remote. Tap Connect to pair again.',
      });
    });

    remote.on('error', (err) => {
      if (this.disposed) return;
      const msg = err?.message || String(err);
      const hint = msg.includes('ECONNREFUSED')
        ? 'Could not reach Android TV Remote service (ports 6466/6467). Ensure TV is ON and on the same Wi-Fi.'
        : msg;
      this._updateState({
        connecting: false,
        error: hint,
      });
    });

    try {
      await remote.start();
    } catch (err) {
      if (!this.disposed) {
        this._updateState({
          connecting: false,
          connected: false,
          error: err?.message || 'Failed to connect to Android TV / Google TV',
        });
      }
    }
  }

  async submitPin(pin) {
    if (!this.remote) throw new Error('Not currently pairing with TV');
    const clean = String(pin || '').trim().toUpperCase();
    if (!clean) throw new Error('Pairing code is required');
    const accepted = this.remote.sendCode(clean);
    if (!accepted) {
      throw new Error('Pairing code was not accepted. Check the code on your TV screen and try again.');
    }
  }

  async sendKey(key, direction = 'short') {
    if (!this.remote || !this.state.connected) {
      if (key === 'power' && this.tv.mac) {
        return this.wake();
      }
      throw new Error('TV is not connected');
    }

    if (key === 'power') {
      this.remote.sendPower();
      return;
    }

    const code = ANDROID_KEY_MAP[key];
    if (code === undefined) {
      throw new Error(`Unsupported Android TV key: ${key}`);
    }

    const dir =
      direction === 'start_long'
        ? RemoteDirection.START_LONG
        : direction === 'end_long'
          ? RemoteDirection.END_LONG
          : RemoteDirection.SHORT;

    this.remote.sendKey(code, dir);
  }

  async setVolume(targetLevel) {
    if (!this.remote || !this.state.connected) {
      throw new Error('TV is not connected');
    }
    const max = this.state.maxVolume || 100;
    const desired = Math.max(0, Math.min(max, Math.round(Number(targetLevel))));
    if (typeof this.state.volume !== 'number') {
      throw new Error('Current volume is unknown; use Volume + / - buttons.');
    }
    const diff = desired - this.state.volume;
    const steps = Math.min(Math.abs(diff), 15);
    const key = diff > 0 ? 'vol_up' : 'vol_down';
    for (let i = 0; i < steps; i += 1) {
      await this.sendKey(key);
      await new Promise((r) => setTimeout(r, 45));
    }
  }

  async setSource(source) {
    if (!this.remote || !this.state.connected) {
      throw new Error('TV is not connected');
    }
    const keyName = (typeof source === 'object' ? source.key || source.name : String(source))
      .toUpperCase()
      .replace(/\s+/g, '');
    const code = ANDROID_INPUT_KEY_MAP[keyName] ?? ANDROID_KEY_MAP.source;
    this.remote.sendKey(code, RemoteDirection.SHORT);
  }

  async launchApp(appIdOrName) {
    if (!this.remote || !this.state.connected) {
      throw new Error('TV is not connected');
    }
    const target = String(appIdOrName).toLowerCase();
    const app = DEFAULT_APPS.find((a) => a.id === target || a.name.toLowerCase() === target);
    const link = app?.androidLink || (appIdOrName.startsWith('http') ? appIdOrName : null);
    if (!link) {
      throw new Error(`No deep link configured for app "${appIdOrName}"`);
    }
    this.remote.sendAppLink(link);
  }

  async sendText(text) {
    if (!this.remote || !this.state.connected) {
      throw new Error('TV is not connected');
    }
    const str = String(text || '');
    if (!str) return;
    this.remote.sendText(str);
  }

  async wake() {
    let mac = this.tv.mac;
    if (!mac) {
      mac = await lookupMacForIp(this.tv.ip);
      if (mac) {
        this.tv.mac = mac;
        this.emit('credentials_updated', { mac });
      }
    }
    if (!mac) {
      throw new Error('Add your TV MAC address in TV settings to wake it from standby via Wake-on-LAN.');
    }
    return sendWakeOnLan(mac, { ip: this.tv.ip, count: 5, intervalMs: 150 });
  }

  disconnect(markDisposed = true) {
    if (markDisposed) this.disposed = true;
    if (this.remote) {
      try {
        this.remote.stop();
      } catch {
        // ignore
      }
      this.remote = null;
    }
    if (markDisposed) {
      this._updateState({ connected: false, connecting: false, pairing: false });
    }
  }
}

function formatAndroidAppName(pkg) {
  if (!pkg) return '';
  const known = {
    'com.netflix.ninja': 'Netflix',
    'com.google.android.youtube.tv': 'YouTube',
    'com.amazon.amazonvideo.livingroom': 'Prime Video',
    'com.disney.disneyplus': 'Disney+',
    'com.spotify.tv.android': 'Spotify',
    'com.showmax.app': 'Showmax',
    'com.google.android.tvlauncher': 'Home',
    'com.google.android.apps.tv.launcherx': 'Google TV Home',
  };
  if (known[pkg]) return known[pkg];
  const parts = String(pkg).split('.');
  const last = parts[parts.length - 1] || pkg;
  return last.charAt(0).toUpperCase() + last.slice(1);
}
