import EventEmitter from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mqtt from 'mqtt';
import { VIDAA_KEY_MAP, DEFAULT_APPS, DEFAULT_SOURCES } from './keys.js';
import { probeTlsPort } from '../discovery.js';
import { sendWakeOnLan, lookupMacForIp } from '../wol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CERTS_DIR = path.resolve(__dirname, '..', '..', 'certs');

function isStandbyNetworkError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('connack timeout') ||
    msg.includes('etimedout') ||
    msg.includes('ehostunreach') ||
    msg.includes('econnreset') ||
    msg.includes('econnrefused') ||
    msg.includes('socket hang up') ||
    msg.includes('connection closed')
  );
}

/**
 * Hisense VIDAA OS Driver (MQTT over TLS / TCP on port 36669).
 */
export class VidaaDriver extends EventEmitter {
  constructor(tvConfig) {
    super();
    this.tv = tvConfig;
    this.client = null;
    this.clientId = tvConfig.vidaaClientId || 'HisenseWebRemote$normal';
    this.disposed = false;
    this.pollTimer = null;
    this.wakeReconnectTimer = null;
    this.hasEverConnected = false;
    this.expectingStandby = false;
    this.lastProtocolLabel = 'VIDAA OS (MQTT :36669)';

    this.state = {
      connected: false,
      connecting: false,
      pairing: false,
      pairingFormat: '4-digit',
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
      protocolNote: this.lastProtocolLabel,
    };
  }

  getState() {
    return { ...this.state };
  }

  _updateState(patch) {
    Object.assign(this.state, patch);
    this.emit('state', this.getState());
  }

  _loadClientCertificates() {
    if (this.tv.vidaaCertPem && this.tv.vidaaKeyPem) {
      return {
        cert: this.tv.vidaaCertPem,
        key: this.tv.vidaaKeyPem,
      };
    }

    // Auto-detect optional client certificates placed in certs/
    const pairs = [
      ['client.crt', 'client.key'],
      ['client.pem', 'client.key'],
      ['hisense.crt', 'hisense.key'],
      ['rcm_certchain_pem.cer', 'rcm_pem_privkey.pkcs8'],
    ];

    for (const [certName, keyName] of pairs) {
      const certPath = path.join(CERTS_DIR, certName);
      const keyPath = path.join(CERTS_DIR, keyName);
      if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
        return {
          cert: fs.readFileSync(certPath, 'utf8'),
          key: fs.readFileSync(keyPath, 'utf8'),
        };
      }
    }
    return null;
  }

  async _ensureMacDetected() {
    if (this.tv.mac) return this.tv.mac;
    const detected = await lookupMacForIp(this.tv.ip);
    if (detected) {
      this.tv.mac = detected;
      this.emit('credentials_updated', { mac: detected });
    }
    return this.tv.mac || null;
  }

  async connect() {
    this.disposed = false;
    this.disconnect(false);

    const port = Number(this.tv.port) || 36669;
    this._updateState({ connecting: true, error: null });

    let useTls = true;
    if (this.tv.tls === 'plain') {
      useTls = false;
    } else if (this.tv.tls === 'tls') {
      useTls = true;
    } else {
      // Auto-detect TLS vs plain MQTT on port 36669
      useTls = await probeTlsPort(this.tv.ip, port, 1500);
    }

    const protocol = useTls ? 'mqtts' : 'mqtt';
    const url = `${protocol}://${this.tv.ip}:${port}`;
    const certs = useTls ? this._loadClientCertificates() : null;

    const options = {
      clientId: this.clientId,
      username: this.tv.vidaaUsername || 'hisenseservice',
      password: this.tv.vidaaPassword || 'multimqttservice',
      clean: true,
      connectTimeout: 7000,
      reconnectPeriod: 6000,
      keepalive: 30,
      protocolVersion: 4,
      ...(useTls
        ? {
            rejectUnauthorized: false,
            ...(certs ? { cert: certs.cert, key: certs.key } : {}),
          }
        : {}),
    };

    this.lastProtocolLabel = `VIDAA OS (${useTls ? 'MQTTS' : 'MQTT'} :${port}${certs ? ' + mTLS cert' : ''})`;
    this._updateState({
      protocolNote: this.lastProtocolLabel,
    });

    const client = mqtt.connect(url, options);
    this.client = client;

    client.on('connect', () => {
      if (this.disposed) return;
      this.hasEverConnected = true;
      this.expectingStandby = false;
      this._updateState({
        connected: true,
        connecting: false,
        powered: true,
        error: null,
        protocolNote: this.lastProtocolLabel,
      });

      // Automatically capture the TV's MAC address while it is awake for Wake-on-LAN
      this._ensureMacDetected().catch(() => {});

      const topics = [
        '/remoteapp/mobile/broadcast/#',
        `/remoteapp/mobile/${this.clientId}/#`,
      ];
      client.subscribe(topics, (err) => {
        if (err) {
          this.emit('log', { level: 'warn', message: `VIDAA subscribe warning: ${err.message}` });
        }
        this._requestInitialState();
      });

      this._startPolling();
    });

    client.on('message', (topic, payloadBuf) => {
      const raw = payloadBuf.toString('utf8').trim();
      this._handleMessage(topic, raw);
    });

    client.on('error', (err) => {
      if (this.disposed) return;
      const msg = String(err?.message || err || '');

      if (isStandbyNetworkError(err)) {
        if (this.expectingStandby || this.hasEverConnected || !this.state.powered) {
          this._updateState({
            connected: false,
            connecting: false,
            powered: false,
            error: null,
            protocolNote: 'VIDAA OS · Standby (tap WAKE or Power)',
          });
          return;
        }
        this._updateState({
          connected: false,
          connecting: false,
          powered: false,
          error:
            'TV is not responding on port 36669 (standby or unreachable). If the TV is off, tap WAKE or turn it on first.',
        });
        return;
      }

      const hint =
        msg.includes('alert') || msg.includes('SSL') || msg.includes('TLS')
          ? 'TLS handshake rejected. Newer VIDAA U4/U6+ TVs may require uploading a client certificate in TV settings.'
          : msg;
      this._updateState({
        connecting: false,
        error: hint,
      });
    });

    client.on('close', () => {
      if (this.disposed) return;
      this._stopPolling();
      if (this.expectingStandby || !this.state.powered) {
        this._updateState({
          connected: false,
          connecting: false,
          powered: false,
          error: null,
          protocolNote: 'VIDAA OS · Standby (tap WAKE or Power)',
        });
      } else {
        this._updateState({ connected: false, connecting: false });
      }
    });

    client.on('offline', () => {
      if (this.disposed) return;
      this._updateState({ connected: false });
    });
  }

  _startPolling() {
    this._stopPolling();
    this.pollTimer = setInterval(() => {
      if (this.client?.connected) {
        this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/gettvstate`, '0');
        this._publish(`/remoteapp/tv/platform_service/${this.clientId}/actions/getvolume`, '');
      }
    }, 10000);
  }

  _stopPolling() {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  _requestInitialState() {
    if (!this.client?.connected) return;
    this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/gettvstate`, '0');
    this._publish(`/remoteapp/tv/platform_service/${this.clientId}/actions/getvolume`, '');
    this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/sourcelist`, '');
    this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/applist`, '');
  }

  _handleMessage(topic, raw) {
    let data = null;
    try {
      if (raw.startsWith('{') || raw.startsWith('[')) {
        data = JSON.parse(raw);
      }
    } catch {
      // Keep raw string
    }

    if (topic.endsWith('/data/authentication') || topic.endsWith('/ui_service/data/authentication')) {
      this._updateState({
        pairing: true,
        pairingFormat: '4-digit',
        pairingHint: 'Enter the 4-digit PIN displayed on your Hisense TV screen.',
      });
      this.emit('pairing_required', {
        format: '4-digit',
        hint: this.state.pairingHint,
      });
      return;
    }

    if (topic.endsWith('/data/authenticationcode')) {
      const ok = data?.result === 1 || data?.result === 0 || data?.result === '1';
      if (ok) {
        this._updateState({ pairing: false, pairingHint: '', error: null });
        this._requestInitialState();
      } else {
        this._updateState({
          pairing: true,
          error: data?.info || 'Invalid PIN code. Check the 4-digit code on your TV and try again.',
        });
      }
      return;
    }

    if (topic.includes('volumechange') || topic.endsWith('/platform_service/data/volume')) {
      const vol =
        typeof data?.volume_value === 'number'
          ? data.volume_value
          : typeof data?.volume === 'number'
            ? data.volume
            : Number.isFinite(Number(raw))
              ? Number(raw)
              : null;
      const muted =
        data?.volume_type === 2
          ? Boolean(data?.volume_value)
          : typeof data?.muted === 'boolean'
            ? data.muted
            : this.state.muted;
      if (vol !== null && data?.volume_type !== 2) {
        this._updateState({ volume: vol, muted });
      } else {
        this._updateState({ muted });
      }
      return;
    }

    if (topic.endsWith('/ui_service/state')) {
      if (data && typeof data === 'object') {
        const isFakeSleep = data.statetype === 'fake_sleep_0' || data.statetype === 'off';
        if (isFakeSleep) {
          this.expectingStandby = true;
        }
        const appName = data.name || data.appname || '';
        const sourceName = data.sourcename || data.displayname || data.sourceid || '';
        this._updateState({
          powered: !isFakeSleep,
          currentApp: data.statetype === 'app' ? appName : '',
          currentSource: data.statetype === 'app' ? appName : String(sourceName || this.state.currentSource),
        });
      }
      return;
    }

    if (topic.endsWith('/data/sourcelist') && Array.isArray(data)) {
      const sources = data.map((item) => ({
        id: String(item.sourceid ?? item.id ?? ''),
        name: item.displayname || item.sourcename || `Source ${item.sourceid}`,
        key: (item.sourcename || item.displayname || '').replace(/\s+/g, ''),
      }));
      if (sources.length > 0) {
        this._updateState({ sources });
      }
      return;
    }

    if (topic.endsWith('/data/applist') && Array.isArray(data)) {
      const apps = data
        .filter((item) => item?.name)
        .slice(0, 24)
        .map((item) => ({
          id: String(item.appId || item.name).toLowerCase(),
          name: item.name,
          raw: item,
        }));
      if (apps.length > 0) {
        this._updateState({ apps });
      }
    }
  }

  _publish(topic, payload) {
    if (!this.client || !this.client.connected) {
      throw new Error('TV is in standby or offline. Tap WAKE to turn it on.');
    }
    const message = typeof payload === 'string' ? payload : JSON.stringify(payload);
    this.client.publish(topic, message);
  }

  async submitPin(pin) {
    const clean = String(pin || '').trim();
    if (!clean) throw new Error('PIN code is required');
    const numeric = /^\d+$/.test(clean) && !clean.startsWith('0') ? Number(clean) : clean;
    this._publish(
      `/remoteapp/tv/ui_service/${this.clientId}/actions/authenticationcode`,
      JSON.stringify({ authNum: numeric })
    );
  }

  async sendKey(key) {
    const mapped = VIDAA_KEY_MAP[key] || (String(key).startsWith('KEY_') ? key : null);
    if (!mapped) {
      throw new Error(`Unsupported VIDAA key: ${key}`);
    }

    if (key === 'power') {
      // If TV is asleep / disconnected, wake it via Wake-on-LAN instead of failing with MQTT timeout
      if (!this.client?.connected) {
        return this.wake();
      }
      if (!this.state.powered) {
        // TV is in fake_sleep_0 (MQTT still alive): send KEY_POWER and WoL if MAC is known
        this.expectingStandby = false;
        this._publish(`/remoteapp/tv/remote_service/${this.clientId}/actions/sendkey`, mapped);
        if (this.tv.mac) {
          sendWakeOnLan(this.tv.mac, { ip: this.tv.ip, count: 3, intervalMs: 120 }).catch(() => {});
        }
        return;
      }

      // Turning TV OFF -> enter standby gracefully so connack timeout won't show as an error
      this.expectingStandby = true;
      this._publish(`/remoteapp/tv/remote_service/${this.clientId}/actions/sendkey`, mapped);
      this._updateState({
        powered: false,
        error: null,
        protocolNote: 'VIDAA OS · Entering standby...',
      });
      return;
    }

    this._publish(`/remoteapp/tv/remote_service/${this.clientId}/actions/sendkey`, mapped);
  }

  async setVolume(level) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level))));
    this._publish(`/remoteapp/tv/platform_service/${this.clientId}/actions/changevolume`, String(clamped));
    this._updateState({ volume: clamped });
  }

  async setSource(source) {
    const sourceId = typeof source === 'object' ? source.id : String(source);
    const matched = this.state.sources.find(
      (s) => s.id === sourceId || s.key === sourceId || s.name === sourceId
    );
    const payload = {
      sourceid: matched ? matched.id : sourceId,
      sourcename: (matched ? matched.key || matched.name : sourceId).replace(/\s+/g, ''),
    };
    this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/changesource`, payload);
  }

  async launchApp(appIdOrName) {
    const target = String(appIdOrName).toLowerCase();
    const discovered = this.state.apps.find(
      (a) => a.id === target || a.name.toLowerCase() === target
    );
    if (discovered?.raw) {
      this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/launchapp`, discovered.raw);
      return;
    }

    const fallback = DEFAULT_APPS.find(
      (a) => a.id === target || a.name.toLowerCase() === target
    );
    const payload = fallback?.vidaaPayload || {
      name: appIdOrName,
      urlType: 37,
      storeType: 0,
      url: target,
    };
    this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/launchapp`, payload);
  }

  async sendText(text) {
    const str = String(text || '');
    if (!str) return;
    this._publish(`/remoteapp/tv/ui_service/${this.clientId}/actions/sendtext`, str);
  }

  async wake() {
    const mac = await this._ensureMacDetected();
    if (!mac) {
      throw new Error(
        'TV MAC address is needed to wake from standby. Edit your TV to add its Wi-Fi MAC (on TV: Settings → Network → Network Information) and enable "Wake on Wireless Network".'
      );
    }

    this.expectingStandby = false;
    this._updateState({
      connecting: true,
      error: null,
      protocolNote: `Waking TV via Wi-Fi (${mac})...`,
    });

    const result = await sendWakeOnLan(mac, {
      ip: this.tv.ip,
      count: 5,
      intervalMs: 150,
    });

    // If TV was in fake sleep with MQTT still open, also nudge KEY_POWER
    if (this.client?.connected && !this.state.powered) {
      try {
        this._publish(`/remoteapp/tv/remote_service/${this.clientId}/actions/sendkey`, 'KEY_POWER');
      } catch {
        // ignore
      }
    }

    // Re-initiate a clean connection after a brief delay so TLS/plain auto-detect runs once TV boots
    clearTimeout(this.wakeReconnectTimer);
    if (!this.client?.connected) {
      this.wakeReconnectTimer = setTimeout(() => {
        if (!this.disposed && !this.client?.connected) {
          this.connect().catch(() => {});
        }
      }, 3000);
    }

    return result;
  }

  disconnect(markDisposed = true) {
    if (markDisposed) this.disposed = true;
    this._stopPolling();
    clearTimeout(this.wakeReconnectTimer);
    this.wakeReconnectTimer = null;
    if (this.client) {
      try {
        this.client.end(true);
      } catch {
        // ignore
      }
      this.client = null;
    }
    if (markDisposed) {
      this._updateState({ connected: false, connecting: false, pairing: false });
    }
  }
}
