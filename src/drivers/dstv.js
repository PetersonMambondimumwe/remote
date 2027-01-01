import EventEmitter from 'node:events';

/**
 * Popular South African DStv channels for 1-tap quick tuning.
 */
export const DSTV_CHANNELS = [
  { number: 101, name: 'M-Net', category: 'Entertainment' },
  { number: 103, name: '1Magic', category: 'Entertainment' },
  { number: 157, name: 'Moja Love', category: 'Local' },
  { number: 161, name: 'Mzansi Magic', category: 'Local' },
  { number: 194, name: 'SABC 1', category: 'Local' },
  { number: 201, name: 'SS Grandstand', category: 'Sport' },
  { number: 202, name: 'SS PSL', category: 'Sport' },
  { number: 203, name: 'SS Premier League', category: 'Sport' },
  { number: 205, name: 'SS LaLiga', category: 'Sport' },
  { number: 211, name: 'SS Rugby', category: 'Sport' },
  { number: 403, name: 'eNCA', category: 'News' },
  { number: 405, name: 'Newzroom Afrika', category: 'News' },
];

/**
 * Maps authentic DStv Explora / A9 remote buttons to unified TV / HDMI-CEC / Android TV keys.
 */
export const DSTV_KEY_TO_TV_KEY = {
  power: 'power',
  dstv_menu: 'home',
  tv_guide: 'guide',
  catch_up: 'blue',
  box_office: 'yellow',
  playlist: 'green',
  record: 'red',
  live_tv: 'exit',
  search: 'search',
  info: 'info',
  help: 'info',
  alt_audio: 'captions',
  subtitles: 'captions',
  up: 'up',
  down: 'down',
  left: 'left',
  right: 'right',
  ok: 'ok',
  back: 'back',
  exit: 'exit',
  ch_up: 'ch_up',
  ch_down: 'ch_down',
  vol_up: 'vol_up',
  vol_down: 'vol_down',
  mute: 'mute',
  play: 'play',
  pause: 'pause',
  play_pause: 'play_pause',
  stop: 'stop',
  rewind: 'rewind',
  fast_forward: 'fast_forward',
  red: 'red',
  green: 'green',
  yellow: 'yellow',
  blue: 'blue',
  '0': '0',
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  '9': '9',
};

/**
 * Standard MultiChoice DStv Explora (XMP-1) IR command codes for Wi-Fi IR blasters (Tasmota / ESPHome / Webhook).
 */
export const DSTV_IR_CODES = {
  power: '0x170F443E1A000C00',
  dstv_menu: '0x170F443E1A005400',
  tv_guide: '0x170F443E1A004700',
  catch_up: '0x170F443E1A008200',
  box_office: '0x170F443E1A008300',
  playlist: '0x170F443E1A008400',
  record: '0x170F443E1A003700',
  live_tv: '0x170F443E1A002800',
  search: '0x170F443E1A008500',
  info: '0x170F443E1A000F00',
  help: '0x170F443E1A002F00',
  alt_audio: '0x170F443E1A002300',
  subtitles: '0x170F443E1A002400',
  up: '0x170F443E1A005800',
  down: '0x170F443E1A005900',
  left: '0x170F443E1A005A00',
  right: '0x170F443E1A005B00',
  ok: '0x170F443E1A005C00',
  back: '0x170F443E1A008301',
  exit: '0x170F443E1A002800',
  ch_up: '0x170F443E1A002000',
  ch_down: '0x170F443E1A002100',
  vol_up: '0x170F443E1A001000',
  vol_down: '0x170F443E1A001100',
  mute: '0x170F443E1A000D00',
  play: '0x170F443E1A002C00',
  pause: '0x170F443E1A003000',
  play_pause: '0x170F443E1A002C00',
  stop: '0x170F443E1A003100',
  rewind: '0x170F443E1A002900',
  fast_forward: '0x170F443E1A002801',
  red: '0x170F443E1A006D00',
  green: '0x170F443E1A006E00',
  yellow: '0x170F443E1A006F00',
  blue: '0x170F443E1A007000',
  '0': '0x170F443E1A000000',
  '1': '0x170F443E1A000100',
  '2': '0x170F443E1A000200',
  '3': '0x170F443E1A000300',
  '4': '0x170F443E1A000400',
  '5': '0x170F443E1A000500',
  '6': '0x170F443E1A000600',
  '7': '0x170F443E1A000700',
  '8': '0x170F443E1A000800',
  '9': '0x170F443E1A000900',
};

export function lookupDstvChannelName(channelNumber) {
  const num = Number(channelNumber);
  const found = DSTV_CHANNELS.find((ch) => ch.number === num);
  return found ? found.name : `Channel ${num}`;
}

/**
 * Builds the HTTP request descriptor for sending a DStv command to a local Wi-Fi IR bridge.
 */
export function buildIrBridgeRequest(irBridgeUrl, protocol, key) {
  const baseUrl = String(irBridgeUrl || '').trim().replace(/\/+$/, '');
  if (!baseUrl) {
    throw new Error('Configure your Wi-Fi IR Bridge URL in DStv settings first.');
  }
  const code = DSTV_IR_CODES[key];
  if (!code) {
    throw new Error(`No DStv IR code mapped for key "${key}"`);
  }

  if (protocol === 'tasmota') {
    const payload = JSON.stringify({ Protocol: 'UNKNOWN', Bits: 64, Data: code, Repeat: 1 });
    const url = `${baseUrl}/cm?cmnd=${encodeURIComponent(`IRSend ${payload}`)}`;
    return { url, method: 'GET', headers: {}, body: null };
  }

  // Generic HTTP JSON webhook (ESPHome, Home Assistant, BroadLink HTTP bridge, etc.)
  return {
    url: baseUrl,
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ device: 'dstv', protocol: 'XMP-1', key, code }),
  };
}

/**
 * Coordinates DStv remote operations across:
 *  - tv_passthrough (HDMI-CEC / DStv Stream app on connected Hisense TV or DStv Streama)
 *  - ir_bridge (Wi-Fi IR Blaster like Tasmota / ESPHome / BroadLink bridge for Explora / HD Decoder)
 *  - demo (Simulated DStv Explora decoder)
 */
export class DstvController extends EventEmitter {
  constructor(store, tvManager) {
    super();
    this.store = store;
    this.tvManager = tvManager;
    const saved = store.getDstvConfig();
    this.digitBuffer = '';
    this.digitTimer = null;

    this.state = {
      mode: saved.mode || 'tv_passthrough',
      tvInput: saved.tvInput || 'HDMI1',
      irBridgeUrl: saved.irBridgeUrl || '',
      irProtocol: saved.irProtocol || 'tasmota',
      currentChannel: Number(saved.currentChannel) || 101,
      channelName: lookupDstvChannelName(saved.currentChannel || 101),
      pvrState: 'Live TV',
      activeScreen: 'Live TV',
      lastKey: '',
      channels: DSTV_CHANNELS,
    };
  }

  getState() {
    return { ...this.state };
  }

  _emitState(patch = {}) {
    Object.assign(this.state, patch);
    this.emit('state', this.getState());
  }

  updateConfig(patch = {}) {
    const allowed = {};
    if (patch.mode && ['tv_passthrough', 'ir_bridge', 'demo'].includes(patch.mode)) {
      allowed.mode = patch.mode;
    }
    if (typeof patch.tvInput === 'string' && patch.tvInput.trim()) {
      allowed.tvInput = patch.tvInput.trim();
    }
    if (typeof patch.irBridgeUrl === 'string') {
      allowed.irBridgeUrl = patch.irBridgeUrl.trim();
    }
    if (patch.irProtocol && ['tasmota', 'webhook'].includes(patch.irProtocol)) {
      allowed.irProtocol = patch.irProtocol;
    }

    const updated = this.store.updateDstvConfig(allowed);
    this._emitState({
      mode: updated.mode,
      tvInput: updated.tvInput,
      irBridgeUrl: updated.irBridgeUrl,
      irProtocol: updated.irProtocol,
    });
    return this.getState();
  }

  async sendKey(key) {
    const tvKey = DSTV_KEY_TO_TV_KEY[key];
    if (!tvKey) {
      throw new Error(`Unsupported DStv key: ${key}`);
    }

    const mode = this.state.mode;

    if (mode === 'ir_bridge') {
      await this._dispatchIr(key);
      this._applyLocalMirror(key);
      return;
    }

    if (mode === 'tv_passthrough') {
      const snap = this.tvManager.getSnapshot();
      if (!snap.activeTv) {
        throw new Error(
          'No TV or DStv Streama connected. Connect your TV (or switch DStv Mode to Demo or IR Bridge).'
        );
      }
      await this.tvManager.sendKey(tvKey);
      this._applyLocalMirror(key);
      return;
    }

    // Demo DStv Explora mode
    this._applyLocalMirror(key);
  }

  async tuneChannel(channelNumber) {
    const num = Number.parseInt(String(channelNumber).trim(), 10);
    if (!Number.isInteger(num) || num < 1 || num > 9999) {
      throw new Error('Enter a valid DStv channel number (e.g. 101, 201, 403).');
    }

    const digits = String(num).split('');
    const mode = this.state.mode;

    if (mode === 'tv_passthrough') {
      const snap = this.tvManager.getSnapshot();
      if (!snap.activeTv) {
        throw new Error('Connect your TV / DStv Streama first, or switch DStv Mode to Demo or IR Bridge.');
      }
      const delayMs = snap.activeTv.platform === 'demo' ? 10 : 180;
      for (const digit of digits) {
        await this.tvManager.sendKey(digit);
        await new Promise((r) => setTimeout(r, delayMs));
      }
      await this.tvManager.sendKey('ok');
    } else if (mode === 'ir_bridge') {
      for (const digit of digits) {
        await this._dispatchIr(digit);
        await new Promise((r) => setTimeout(r, 180));
      }
      await this._dispatchIr('ok');
    }

    this.store.updateDstvConfig({ currentChannel: num });
    this._emitState({
      currentChannel: num,
      channelName: lookupDstvChannelName(num),
      activeScreen: 'Live TV',
      pvrState: 'Live TV',
      lastKey: `CH ${num}`,
    });
  }

  async switchTvToDstv(target = 'input') {
    if (this.state.mode === 'demo') {
      this._emitState({ activeScreen: target === 'app' ? 'DStv Stream App' : `TV ${this.state.tvInput}` });
      return;
    }
    if (target === 'app') {
      await this.tvManager.launchApp('dstv');
      this._emitState({ activeScreen: 'DStv Stream App' });
    } else {
      await this.tvManager.setSource(this.state.tvInput || 'HDMI1');
      this._emitState({ activeScreen: `DStv (${this.state.tvInput || 'HDMI1'})` });
    }
  }

  async _dispatchIr(key) {
    const req = buildIrBridgeRequest(this.state.irBridgeUrl, this.state.irProtocol, key);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      const res = await fetch(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Wi-Fi IR Bridge returned HTTP ${res.status}`);
      }
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new Error('Wi-Fi IR Bridge timed out. Check its IP address on your home Wi-Fi.');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  _applyLocalMirror(key) {
    const patch = { lastKey: key };

    if (/^[0-9]$/.test(key)) {
      this.digitBuffer = (this.digitBuffer + key).slice(-3);
      clearTimeout(this.digitTimer);
      if (this.digitBuffer.length === 3) {
        const ch = Number(this.digitBuffer);
        this.digitBuffer = '';
        patch.currentChannel = ch;
        patch.channelName = lookupDstvChannelName(ch);
        patch.activeScreen = 'Live TV';
        this.store.updateDstvConfig({ currentChannel: ch });
      } else {
        this.digitTimer = setTimeout(() => {
          this.digitBuffer = '';
        }, 2500);
      }
    } else if (key === 'ch_up') {
      const next = this._stepChannel(1);
      patch.currentChannel = next;
      patch.channelName = lookupDstvChannelName(next);
      patch.activeScreen = 'Live TV';
      this.store.updateDstvConfig({ currentChannel: next });
    } else if (key === 'ch_down') {
      const prev = this._stepChannel(-1);
      patch.currentChannel = prev;
      patch.channelName = lookupDstvChannelName(prev);
      patch.activeScreen = 'Live TV';
      this.store.updateDstvConfig({ currentChannel: prev });
    } else if (key === 'dstv_menu') {
      patch.activeScreen = 'DStv Menu';
    } else if (key === 'tv_guide') {
      patch.activeScreen = 'TV Guide';
    } else if (key === 'catch_up') {
      patch.activeScreen = 'Catch Up';
    } else if (key === 'box_office') {
      patch.activeScreen = 'BoxOffice';
    } else if (key === 'playlist') {
      patch.activeScreen = 'My Playlist';
    } else if (key === 'search') {
      patch.activeScreen = 'Search';
    } else if (key === 'live_tv' || key === 'exit') {
      patch.activeScreen = 'Live TV';
      patch.pvrState = 'Live TV';
    } else if (key === 'pause') {
      patch.pvrState = 'Paused';
    } else if (key === 'play' || key === 'play_pause') {
      patch.pvrState = this.state.pvrState === 'Paused' ? 'Playing' : 'Paused';
    } else if (key === 'record') {
      patch.pvrState = this.state.pvrState === 'Recording' ? 'Live TV' : 'Recording';
    } else if (key === 'rewind') {
      patch.pvrState = 'Rewinding';
    } else if (key === 'fast_forward') {
      patch.pvrState = 'Fast-Forward';
    } else if (key === 'stop') {
      patch.pvrState = 'Live TV';
    }

    this._emitState(patch);
  }

  _stepChannel(delta) {
    const idx = DSTV_CHANNELS.findIndex((c) => c.number === this.state.currentChannel);
    if (idx !== -1) {
      const nextIdx = (idx + delta + DSTV_CHANNELS.length) % DSTV_CHANNELS.length;
      return DSTV_CHANNELS[nextIdx].number;
    }
    return Math.max(100, this.state.currentChannel + delta);
  }
}
