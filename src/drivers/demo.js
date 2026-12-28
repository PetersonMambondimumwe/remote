import EventEmitter from 'node:events';
import { DEFAULT_APPS, DEFAULT_SOURCES } from './keys.js';

/**
 * Simulated Hisense TV driver so users can test every button, pairing flow,
 * volume control, input switch, and text input without a physical TV nearby.
 */
export class DemoTvDriver extends EventEmitter {
  constructor(tvConfig) {
    super();
    this.tv = tvConfig;
    this.state = {
      connected: false,
      connecting: false,
      pairing: false,
      pairingFormat: '4-digit',
      pairingHint: '',
      powered: true,
      volume: 28,
      maxVolume: 100,
      muted: false,
      currentApp: 'HDMI 1',
      currentSource: 'HDMI 1',
      channel: 101,
      lastKey: '',
      lastText: '',
      sources: [...DEFAULT_SOURCES],
      apps: DEFAULT_APPS.map(({ id, name }) => ({ id, name })),
      error: null,
      protocolNote: 'Simulated Hisense TV (Demo Mode — PIN 1234)',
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
    this._updateState({
      connected: true,
      connecting: false,
      pairing: false,
      error: null,
    });
  }

  async submitPin(pin) {
    if (String(pin).trim() === '1234') {
      this._updateState({ pairing: false, connected: true, error: null });
    } else {
      throw new Error('Demo PIN is 1234');
    }
  }

  async sendKey(key) {
    if (!this.state.connected) throw new Error('Demo TV is disconnected');
    const patch = { lastKey: key };

    switch (key) {
      case 'power':
        patch.powered = !this.state.powered;
        break;
      case 'vol_up':
        patch.muted = false;
        patch.volume = Math.min(100, (this.state.volume ?? 25) + 2);
        break;
      case 'vol_down':
        patch.muted = false;
        patch.volume = Math.max(0, (this.state.volume ?? 25) - 2);
        break;
      case 'mute':
        patch.muted = !this.state.muted;
        break;
      case 'ch_up':
        patch.channel = (this.state.channel || 100) + 1;
        patch.currentSource = `TV Ch ${patch.channel}`;
        break;
      case 'ch_down':
        patch.channel = Math.max(1, (this.state.channel || 100) - 1);
        patch.currentSource = `TV Ch ${patch.channel}`;
        break;
      case 'home':
        patch.currentApp = 'VIDAA Home';
        patch.currentSource = 'VIDAA Home';
        break;
      case 'source': {
        const idx = this.state.sources.findIndex((s) => s.name === this.state.currentSource);
        const next = this.state.sources[(idx + 1) % this.state.sources.length];
        patch.currentSource = next.name;
        patch.currentApp = next.name;
        break;
      }
      default:
        break;
    }

    this._updateState(patch);
  }

  async setVolume(level) {
    const clamped = Math.max(0, Math.min(100, Math.round(Number(level))));
    this._updateState({ volume: clamped, muted: clamped === 0 });
  }

  async setSource(source) {
    const id = typeof source === 'object' ? source.id : String(source);
    const found = this.state.sources.find(
      (s) => s.id === id || s.key === id || s.name === id
    );
    const label = found ? found.name : id;
    this._updateState({ currentSource: label, currentApp: label });
  }

  async launchApp(appIdOrName) {
    const target = String(appIdOrName).toLowerCase();
    const found = DEFAULT_APPS.find((a) => a.id === target || a.name.toLowerCase() === target);
    const label = found ? found.name : appIdOrName;
    this._updateState({ currentApp: label, currentSource: label, powered: true });
  }

  async sendText(text) {
    this._updateState({ lastText: String(text || '') });
  }

  async wake() {
    this._updateState({ powered: true });
    return { simulated: true };
  }

  disconnect() {
    this._updateState({ connected: false, connecting: false, pairing: false });
  }
}
