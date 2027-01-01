const els = {
  statusLed: document.getElementById('status-led'),
  headerSubtitle: document.getElementById('header-tv-subtitle'),
  headerConnectLabel: document.getElementById('header-connect-label'),
  telemetryPlatform: document.getElementById('telemetry-platform'),
  telemetrySource: document.getElementById('telemetry-source'),
  telemetryVolValue: document.getElementById('telemetry-vol-value'),
  volumeSlider: document.getElementById('volume-slider'),
  inlineAlert: document.getElementById('inline-alert'),
  btnMute: document.getElementById('btn-mute'),
  btnWake: document.getElementById('btn-wake'),
  sourcesGrid: document.getElementById('sources-grid'),
  appsGrid: document.getElementById('apps-grid'),
  desktopSavedList: document.getElementById('desktop-saved-list'),
  modalSavedList: document.getElementById('modal-saved-list'),
  discoveredList: document.getElementById('discovered-list'),
  desktopLanUrl: document.getElementById('desktop-lan-url'),
  modalLanUrl: document.getElementById('modal-lan-url'),
  desktopQrImg: document.getElementById('desktop-qr-img'),
  modalQrImg: document.getElementById('modal-qr-img'),
  modalTvs: document.getElementById('modal-tvs'),
  modalQr: document.getElementById('modal-qr'),
  modalPin: document.getElementById('modal-pin'),
  pinHint: document.getElementById('pin-modal-hint'),
  pinInput: document.getElementById('input-pin-code'),
  pinError: document.getElementById('pin-error-text'),
  probeHint: document.getElementById('probe-result-hint'),
  formTitle: document.getElementById('add-tv-form-title'),
  inputId: document.getElementById('input-tv-id'),
  inputIp: document.getElementById('input-tv-ip'),
  inputName: document.getElementById('input-tv-name'),
  inputPlatform: document.getElementById('input-tv-platform'),
  inputMac: document.getElementById('input-tv-mac'),
  inputVidaaTls: document.getElementById('input-vidaa-tls'),
  inputVidaaCert: document.getElementById('input-vidaa-cert'),
  inputVidaaKey: document.getElementById('input-vidaa-key'),
  touchpad: document.getElementById('touchpad-surface'),
  touchpadFeedback: document.getElementById('touchpad-feedback'),
  tvKeyboardForm: document.getElementById('tv-keyboard-form'),
  tvTextInput: document.getElementById('tv-text-input'),
  cloudBanner: document.getElementById('cloud-preview-banner'),
  cloudBannerTitle: document.getElementById('cloud-banner-title'),
  cloudBannerDesc: document.getElementById('cloud-banner-desc'),
  modalBridgeStrip: document.getElementById('modal-bridge-strip'),
  modalBridgeStatus: document.getElementById('modal-bridge-status'),
  modalBridgeSub: document.getElementById('modal-bridge-sub'),
  modalBridge: document.getElementById('modal-bridge'),
  bridgeForm: document.getElementById('bridge-form'),
  inputBridgeUrl: document.getElementById('input-bridge-url'),
  inputBridgeToken: document.getElementById('input-bridge-token'),
  bridgeErrorText: document.getElementById('bridge-error-text'),
  btnConnectBridge: document.getElementById('btn-connect-bridge'),
  btnDisconnectBridge: document.getElementById('btn-disconnect-bridge'),
  dstvChNumber: document.getElementById('dstv-ch-number'),
  dstvChName: document.getElementById('dstv-ch-name'),
  dstvPvrState: document.getElementById('dstv-pvr-state'),
  dstvPresetsGrid: document.getElementById('dstv-presets-grid'),
  dstvSettingsForm: document.getElementById('dstv-settings-form'),
  dstvModeSelect: document.getElementById('dstv-mode-select'),
  dstvTvInputRow: document.getElementById('dstv-tv-input-row'),
  dstvTvInputSelect: document.getElementById('dstv-tv-input-select'),
  dstvIrFields: document.getElementById('dstv-ir-fields'),
  dstvIrProtocol: document.getElementById('dstv-ir-protocol'),
  dstvIrUrl: document.getElementById('dstv-ir-url'),
  dstvTuneForm: document.getElementById('dstv-tune-form'),
  dstvChannelInput: document.getElementById('dstv-channel-input'),
};

const BRIDGE_STORAGE_KEY = 'hisense_home_bridge_v1';

let ws = null;
let wsConnected = false;
let wsReconnectTimer = null;
let isCloudHosted = false;
let bridgeConfig = loadBridgeConfig();
let currentSnapshot = null;
let alertTimer = null;
let sliderDragging = false;
let cmdSeq = 0;

function normalizeBridgeUrl(raw) {
  const cleaned = String(raw || '').trim().replace(/\/+$/, '');
  if (!cleaned) return '';
  const parsed = new URL(cleaned);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Bridge URL must start with https:// or http://');
  }
  return parsed.origin;
}

function loadBridgeConfig() {
  try {
    const raw = localStorage.getItem(BRIDGE_STORAGE_KEY);
    if (!raw) return { url: '', token: '' };
    const parsed = JSON.parse(raw);
    return {
      url: typeof parsed?.url === 'string' ? parsed.url.replace(/\/+$/, '') : '',
      token: typeof parsed?.token === 'string' ? parsed.token.trim() : '',
    };
  } catch {
    return { url: '', token: '' };
  }
}

function saveBridgeConfig(url, token) {
  bridgeConfig = { url: url ? url.replace(/\/+$/, '') : '', token: String(token || '').trim() };
  try {
    if (bridgeConfig.url) {
      localStorage.setItem(BRIDGE_STORAGE_KEY, JSON.stringify(bridgeConfig));
    } else {
      localStorage.removeItem(BRIDGE_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function parseBridgeFromHash() {
  const hash = location.hash || '';
  if (!hash.includes('bridge=')) return false;
  try {
    const params = new URLSearchParams(hash.slice(1));
    const url = params.get('bridge');
    const token = params.get('token') || '';
    if (url) {
      const normalized = normalizeBridgeUrl(url);
      saveBridgeConfig(normalized, token);
      history.replaceState(null, '', location.pathname + location.search);
      return true;
    }
  } catch {
    // ignore invalid hash
  }
  return false;
}

function hasActiveBridge() {
  return Boolean(bridgeConfig.url);
}

function haptic(ms = 12) {
  if (navigator.vibrate) {
    try {
      navigator.vibrate(ms);
    } catch {
      // ignore
    }
  }
}

function showAlert(message, type = 'error', durationMs = 4000) {
  els.inlineAlert.textContent = message;
  els.inlineAlert.className = `inline-alert ${type === 'info' ? 'info' : ''}`;
  els.inlineAlert.hidden = false;
  clearTimeout(alertTimer);
  if (durationMs > 0) {
    alertTimer = setTimeout(() => {
      els.inlineAlert.hidden = true;
    }, durationMs);
  }
}

function hideAlert() {
  clearTimeout(alertTimer);
  els.inlineAlert.hidden = true;
}

async function api(url, options = {}) {
  const isAbsolute = /^https?:\/\//i.test(url);
  const fullUrl = isAbsolute ? url : `${bridgeConfig.url || ''}${url}`;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (bridgeConfig.url && bridgeConfig.token && !headers.Authorization) {
    headers.Authorization = `Bearer ${bridgeConfig.token}`;
  }

  const res = await fetch(fullUrl, {
    ...options,
    headers,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function sendCommand(payload) {
  haptic(10);
  const canUseWs = (!isCloudHosted || hasActiveBridge()) && ws && wsConnected && ws.readyState === WebSocket.OPEN;
  if (canUseWs) {
    const id = ++cmdSeq;
    ws.send(JSON.stringify({ id, ...payload }));
    return Promise.resolve();
  }
  return api('/api/command', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
    .then((res) => {
      if (res.snapshot) applySnapshot(res.snapshot);
    })
    .catch((err) => showAlert(err.message));
}

function closeWebSocket() {
  clearTimeout(wsReconnectTimer);
  wsReconnectTimer = null;
  wsConnected = false;
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch {
      // ignore
    }
    ws = null;
  }
}

function connectWebSocket() {
  closeWebSocket();
  if (isCloudHosted && !hasActiveBridge()) return;

  let wsUrl;
  if (hasActiveBridge()) {
    const base = new URL(bridgeConfig.url);
    const wsProto = base.protocol === 'https:' ? 'wss:' : 'ws:';
    const tokenQuery = bridgeConfig.token ? `?token=${encodeURIComponent(bridgeConfig.token)}` : '';
    wsUrl = `${wsProto}//${base.host}/ws${tokenQuery}`;
  } else {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    wsUrl = `${proto}//${location.host}/ws`;
  }

  const socket = new WebSocket(wsUrl);
  ws = socket;

  socket.addEventListener('open', () => {
    if (ws !== socket) return;
    wsConnected = true;
  });

  socket.addEventListener('message', (event) => {
    if (ws !== socket) return;
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'snapshot' && msg.snapshot) {
        applySnapshot(msg.snapshot);
      } else if (msg.type === 'pairing_required') {
        openPinModal(msg.hint, msg.format);
      } else if (msg.type === 'ack' && !msg.ok && msg.error) {
        showAlert(msg.error);
      }
    } catch {
      // ignore malformed messages
    }
  });

  socket.addEventListener('close', (ev) => {
    if (ws !== socket) return;
    wsConnected = false;
    if (ev.code === 4401) {
      showAlert('Home Bridge token rejected. Update your Bridge Token in Home Bridge settings.', 'error', 6000);
      return;
    }
    if (!isCloudHosted || hasActiveBridge()) {
      wsReconnectTimer = setTimeout(connectWebSocket, 2500);
    }
  });
}

function applySnapshot(snapshot) {
  currentSnapshot = snapshot;
  const tv = snapshot.activeTv;
  const st = snapshot.state || {};

  // Status LED & Header
  let ledState = 'idle';
  if (st.pairing) ledState = 'pairing';
  else if (st.connecting) ledState = 'connecting';
  else if (st.connected) ledState = 'connected';
  else if (st.error) ledState = 'error';

  els.statusLed.dataset.status = ledState;

  if (tv) {
    els.headerSubtitle.textContent = `${tv.name} · ${tv.ip}`;
    els.headerConnectLabel.textContent = st.connected ? 'Connected' : st.connecting ? 'Linking...' : 'Switch';
  } else {
    els.headerSubtitle.textContent = 'No TV connected';
    els.headerConnectLabel.textContent = 'Connect';
  }

  // Telemetry strip
  if (!tv) {
    els.telemetryPlatform.textContent = 'STANDBY';
    els.telemetrySource.textContent = 'Tap Connect to scan Wi-Fi or add TV';
    els.telemetryVolValue.textContent = '--';
  } else {
    const platLabel =
      tv.platform === 'androidtv'
        ? 'ANDROID TV'
        : tv.platform === 'dstv_streama'
          ? 'DSTV STREAMA'
          : tv.platform === 'demo'
            ? 'DEMO TV'
            : 'VIDAA OS';
    els.telemetryPlatform.textContent = st.connected
      ? st.powered === false
        ? `${platLabel} · SLEEP`
        : platLabel
      : `${platLabel} · OFFLINE`;

    const activeLabel = st.currentApp || st.currentSource || st.protocolNote || tv.ip;
    els.telemetrySource.textContent = st.pairing
      ? 'Waiting for PIN pairing...'
      : activeLabel;

    if (typeof st.volume === 'number') {
      els.telemetryVolValue.textContent = st.muted ? 'MUTE' : `VOL ${st.volume}`;
      els.volumeSlider.max = String(st.maxVolume || 100);
      if (!sliderDragging) {
        els.volumeSlider.value = String(st.volume);
      }
    } else {
      els.telemetryVolValue.textContent = st.muted ? 'MUTE' : '--';
    }
  }

  els.btnMute.classList.toggle('is-active', Boolean(st.muted));

  if (st.error) {
    showAlert(st.error, 'error', 6500);
  }

  if (st.pairing && els.modalPin.hidden) {
    openPinModal(st.pairingHint, st.pairingFormat);
  } else if (!st.pairing && !els.modalPin.hidden) {
    closeModal('modal-pin');
  }

  if (snapshot.dstv) {
    renderDstvState(snapshot.dstv);
  }
  renderSourcesAndApps(st);
  renderSavedLists(snapshot);
}

function renderDstvState(dstv) {
  els.dstvChNumber.textContent = `CH ${dstv.currentChannel || 101}`;
  els.dstvChName.textContent = dstv.channelName || `Channel ${dstv.currentChannel || 101}`;
  const badgeText =
    dstv.activeScreen && dstv.activeScreen !== 'Live TV'
      ? dstv.activeScreen
      : dstv.pvrState || 'Live TV';
  els.dstvPvrState.textContent = badgeText;
  els.dstvPvrState.classList.toggle('is-recording', dstv.pvrState === 'Recording');

  if (els.dstvSettingsForm.hidden) {
    els.dstvModeSelect.value = dstv.mode || 'tv_passthrough';
    els.dstvTvInputSelect.value = dstv.tvInput || 'HDMI1';
    els.dstvIrProtocol.value = dstv.irProtocol || 'tasmota';
    els.dstvIrUrl.value = dstv.irBridgeUrl || '';
    syncDstvSettingsVisibility();
  }

  const channels = dstv.channels || [];
  els.dstvPresetsGrid.innerHTML = '';
  for (const ch of channels.slice(0, 9)) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `dstv-preset-chip ${Number(dstv.currentChannel) === ch.number ? 'active' : ''}`;
    btn.innerHTML = `<span class="dstv-preset-num">${ch.number}</span><span class="dstv-preset-label">${ch.name}</span>`;
    btn.addEventListener('click', () => {
      sendCommand({ type: 'dstv_channel', channel: ch.number });
    });
    els.dstvPresetsGrid.appendChild(btn);
  }
}

function syncDstvSettingsVisibility() {
  const mode = els.dstvModeSelect.value;
  els.dstvTvInputRow.hidden = mode !== 'tv_passthrough';
  els.dstvIrFields.hidden = mode !== 'ir_bridge';
}

function renderSourcesAndApps(st) {
  const sources = st.sources?.length
    ? st.sources
    : [
        { id: '0', name: 'TV', key: 'TV' },
        { id: '1', name: 'HDMI 1', key: 'HDMI1' },
        { id: '2', name: 'HDMI 2', key: 'HDMI2' },
        { id: '3', name: 'HDMI 3', key: 'HDMI3' },
        { id: '4', name: 'HDMI 4', key: 'HDMI4' },
        { id: '5', name: 'AV', key: 'AV' },
      ];

  els.sourcesGrid.innerHTML = '';
  for (const src of sources) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'source-chip';
    btn.textContent = src.name;
    btn.addEventListener('click', () => {
      sendCommand({ type: 'source', source: src });
      showAlert(`Switched input to ${src.name}`, 'info', 2000);
    });
    els.sourcesGrid.appendChild(btn);
  }

  const apps = st.apps?.length
    ? st.apps
    : [
        { id: 'netflix', name: 'Netflix' },
        { id: 'youtube', name: 'YouTube' },
        { id: 'prime', name: 'Prime Video' },
        { id: 'disney', name: 'Disney+' },
        { id: 'dstv', name: 'DStv' },
        { id: 'showmax', name: 'Showmax' },
        { id: 'spotify', name: 'Spotify' },
      ];

  els.appsGrid.innerHTML = '';
  for (const app of apps) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'source-chip';
    btn.textContent = app.name;
    btn.addEventListener('click', () => {
      sendCommand({ type: 'app', app: app.id || app.name });
      showAlert(`Launching ${app.name}...`, 'info', 2000);
    });
    els.appsGrid.appendChild(btn);
  }
}

function renderSavedLists(snapshot) {
  const targets = [els.desktopSavedList, els.modalSavedList];
  for (const container of targets) {
    container.innerHTML = '';
    if (!snapshot.tvs || snapshot.tvs.length === 0) {
      const p = document.createElement('p');
      p.className = 'empty-note';
      p.textContent = 'No devices saved yet. Scan your Wi-Fi, add your Hisense TV or DStv Streama IP, or try Demo TV.';
      container.appendChild(p);
      continue;
    }

    for (const tv of snapshot.tvs) {
      const isActive = tv.id === snapshot.activeTvId;
      const isConnected = isActive && snapshot.state?.connected;
      const item = document.createElement('div');
      item.className = `tv-item ${isConnected ? 'active' : ''}`;

      const info = document.createElement('div');
      info.className = 'tv-item-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'tv-item-name';
      nameEl.textContent = tv.name;

      const metaEl = document.createElement('div');
      metaEl.className = 'tv-item-meta';
      const plat =
        tv.platform === 'androidtv'
          ? 'Android/Google TV'
          : tv.platform === 'dstv_streama'
            ? 'DStv Streama'
            : tv.platform === 'demo'
              ? 'Demo'
              : 'VIDAA OS';
      const wolTag = tv.platform !== 'demo' ? (tv.mac ? ' · WoL ready' : ' · No MAC') : '';
      metaEl.textContent = `${plat} · ${tv.ip}${wolTag}${isConnected ? ' · Connected' : ''}`;
      info.append(nameEl, metaEl);

      const actions = document.createElement('div');
      actions.className = 'tv-item-actions';

      const connectBtn = document.createElement('button');
      connectBtn.type = 'button';
      connectBtn.className = isConnected ? 'btn-secondary btn-compact' : 'btn-primary btn-compact';
      connectBtn.textContent = isConnected ? 'Disconnect' : 'Connect';
      connectBtn.addEventListener('click', async () => {
        try {
          if (isConnected) {
            const res = await api('/api/tvs/disconnect', { method: 'POST' });
            applySnapshot(res.snapshot);
          } else {
            const res = await api(`/api/tvs/${encodeURIComponent(tv.id)}/connect`, { method: 'POST' });
            applySnapshot(res.snapshot);
            closeModal('modal-tvs');
          }
        } catch (err) {
          showAlert(err.message);
        }
      });

      if (tv.platform !== 'demo') {
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn-ghost btn-compact';
        editBtn.textContent = 'Edit';
        editBtn.title = 'Edit TV IP / MAC address';
        editBtn.addEventListener('click', () => {
          openTvEditForm(tv);
        });
        actions.append(editBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-danger btn-compact';
      delBtn.textContent = '✕';
      delBtn.title = 'Remove device';
      delBtn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/tvs/${encodeURIComponent(tv.id)}`, { method: 'DELETE' });
          applySnapshot(res.snapshot);
        } catch (err) {
          showAlert(err.message);
        }
      });

      actions.append(connectBtn, delBtn);
      item.append(info, actions);
      container.appendChild(item);
    }
  }
}

function updateBridgeStatusUi() {
  const linked = hasActiveBridge();
  els.btnDisconnectBridge.hidden = !linked;

  if (linked) {
    els.cloudBanner.hidden = false;
    els.cloudBanner.classList.add('is-linked');
    els.cloudBannerTitle.textContent = 'Home Bridge Connected';
    els.cloudBannerDesc.textContent = `Controlling your home Wi-Fi via ${bridgeConfig.url}`;
    els.modalBridgeStrip.classList.add('is-linked');
    els.modalBridgeStatus.textContent = 'Home Bridge Linked';
    els.modalBridgeSub.textContent = bridgeConfig.url;
  } else if (isCloudHosted) {
    els.cloudBanner.hidden = false;
    els.cloudBanner.classList.remove('is-linked');
    els.cloudBannerTitle.textContent = 'Cloud Preview Mode (Vercel)';
    els.cloudBannerDesc.innerHTML =
      'Link your Home Bridge (run <code>npm run bridge</code> on your home Wi-Fi PC/Pi) to scan Wi-Fi and control your real Hisense TV &amp; DStv from Vercel.';
    els.modalBridgeStrip.classList.remove('is-linked');
    els.modalBridgeStatus.textContent = 'Vercel Cloud Preview (Demo)';
    els.modalBridgeSub.textContent = 'Tap Home Bridge to link your home Wi-Fi';
  } else {
    els.cloudBanner.hidden = true;
    els.modalBridgeStrip.classList.add('is-linked');
    els.modalBridgeStatus.textContent = 'Local Wi-Fi Server';
    els.modalBridgeSub.textContent = 'Directly connected to your home network';
  }
}

async function loadServerInfo() {
  try {
    const info = await api('/api/info');
    isCloudHosted = Boolean(info.isCloudHosted);
    updateBridgeStatusUi();

    els.desktopLanUrl.textContent = info.lanUrl;
    els.modalLanUrl.textContent = info.lanUrl;
    if (info.qrDataUrl) {
      els.desktopQrImg.src = info.qrDataUrl;
      els.modalQrImg.src = info.qrDataUrl;
    }
    if (info.snapshot) {
      applySnapshot(info.snapshot);
    }
    if (!isCloudHosted || hasActiveBridge()) {
      connectWebSocket();
    }
  } catch (err) {
    if (hasActiveBridge()) {
      showAlert(`Home Bridge unreachable (${err.message}). Check that "npm run bridge" is running or update your Bridge URL.`, 'error', 7000);
      updateBridgeStatusUi();
    } else {
      showAlert(`Server connection error: ${err.message}`);
    }
  }
}

async function scanWifiTvs(triggerButton) {
  const prevText = triggerButton ? triggerButton.textContent : '';
  if (triggerButton) {
    triggerButton.disabled = true;
    triggerButton.textContent = 'Scanning...';
  }
  els.discoveredList.innerHTML = '<p class="empty-note">Scanning local Wi-Fi (mDNS &amp; SSDP) for Hisense TVs...</p>';

  try {
    const data = await api('/api/discover', {
      method: 'POST',
      body: JSON.stringify({ timeoutMs: 3200 }),
    });
    const devices = data.devices || [];

    els.discoveredList.innerHTML = '';
    if (devices.length === 0) {
      const msg = data.cloudHosted
        ? data.message || 'Connect your Home Bridge first (tap Home Bridge above) to scan your home Wi-Fi from Vercel.'
        : 'No TVs found automatically. Make sure your Hisense TV is ON and on the same Wi-Fi, or enter its IP address below.';
      els.discoveredList.innerHTML = `<p class="empty-note">${msg}</p>`;
      return;
    }

    for (const dev of devices) {
      const item = document.createElement('div');
      item.className = 'tv-item';

      const info = document.createElement('div');
      info.className = 'tv-item-info';
      const nameEl = document.createElement('div');
      nameEl.className = 'tv-item-name';
      nameEl.textContent = dev.name || `Hisense TV (${dev.ip})`;
      const metaEl = document.createElement('div');
      metaEl.className = 'tv-item-meta';
      const plat = dev.platform === 'androidtv' ? 'Android/Google TV' : 'VIDAA OS';
      metaEl.textContent = `${plat} · ${dev.ip} (${dev.source || 'Wi-Fi'})`;
      info.append(nameEl, metaEl);

      const useBtn = document.createElement('button');
      useBtn.type = 'button';
      useBtn.className = 'btn-primary btn-compact';
      useBtn.textContent = 'Connect';
      useBtn.addEventListener('click', async () => {
        try {
          const res = await api('/api/tvs', {
            method: 'POST',
            body: JSON.stringify({
              name: dev.name,
              ip: dev.ip,
              platform: dev.platform === 'unknown' ? 'auto' : dev.platform,
              connect: true,
            }),
          });
          applySnapshot(res.snapshot);
          closeModal('modal-tvs');
          showAlert(`Connecting to ${dev.name || dev.ip}...`, 'info', 2500);
        } catch (err) {
          showAlert(err.message);
        }
      });

      item.append(info, useBtn);
      els.discoveredList.appendChild(item);
    }
  } catch (err) {
    els.discoveredList.innerHTML = `<p class="empty-note">Scan failed: ${err.message}</p>`;
  } finally {
    if (triggerButton) {
      triggerButton.disabled = false;
      triggerButton.textContent = prevText;
    }
  }
}

async function launchDemoTv() {
  try {
    const res = await api('/api/tvs', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Hisense Demo TV',
        ip: '127.0.0.1',
        platform: 'demo',
        connect: true,
      }),
    });
    applySnapshot(res.snapshot);
    closeModal('modal-tvs');
    showAlert('Demo Hisense TV connected — try every button!', 'info', 3000);
  } catch (err) {
    showAlert(err.message);
  }
}

// Modals
function openModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = false;
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.hidden = true;
}

function openPinModal(hint, format) {
  els.pinHint.textContent =
    hint ||
    (format === 'hex'
      ? 'Enter the 6-character pairing code shown on your Android TV / Google TV.'
      : 'Enter the 4-digit PIN displayed on your Hisense TV.');
  els.pinInput.placeholder = format === 'hex' ? 'A1B2C3' : '1234';
  els.pinInput.value = '';
  els.pinError.hidden = true;
  openModal('modal-pin');
  setTimeout(() => els.pinInput.focus(), 60);
}

// Button bindings with hold-to-repeat support
function bindRemoteButtons() {
  document.querySelectorAll('[data-key]').forEach((btn) => {
    const key = btn.dataset.key;
    const allowRepeat = btn.dataset.repeat === 'true';
    let holdTimer = null;
    let repeatTimer = null;
    let fired = false;

    const startPress = (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      fired = false;
      btn.classList.add('is-pressed');

      if (allowRepeat) {
        sendCommand({ type: 'key', key });
        fired = true;
        holdTimer = setTimeout(() => {
          repeatTimer = setInterval(() => {
            sendCommand({ type: 'key', key });
          }, 135);
        }, 380);
      }
    };

    const endPress = () => {
      btn.classList.remove('is-pressed');
      clearTimeout(holdTimer);
      clearInterval(repeatTimer);
      holdTimer = null;
      repeatTimer = null;
    };

    btn.addEventListener('pointerdown', startPress);
    btn.addEventListener('pointerup', endPress);
    btn.addEventListener('pointerleave', endPress);
    btn.addEventListener('pointercancel', endPress);

    btn.addEventListener('click', () => {
      if (!allowRepeat || !fired) {
        sendCommand({ type: 'key', key });
      }
      fired = false;
    });
  });

  // Quick streaming app buttons
  document.querySelectorAll('[data-app]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const app = btn.dataset.app;
      sendCommand({ type: 'app', app });
      showAlert(`Launching ${btn.textContent.trim()}...`, 'info', 2000);
    });
  });

  // Wake-on-LAN button
  els.btnWake.addEventListener('click', async () => {
    haptic(15);
    try {
      const res = await api('/api/command', {
        method: 'POST',
        body: JSON.stringify({ type: 'wake' }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      showAlert('Wake-on-LAN sent over Wi-Fi — waiting for TV to turn on...', 'info', 4000);
    } catch (err) {
      showAlert(err.message, 'error', 7000);
    }
  });

  // Volume slider
  els.volumeSlider.addEventListener('pointerdown', () => {
    sliderDragging = true;
  });
  els.volumeSlider.addEventListener('input', () => {
    els.telemetryVolValue.textContent = `VOL ${els.volumeSlider.value}`;
  });
  els.volumeSlider.addEventListener('change', () => {
    sliderDragging = false;
    sendCommand({ type: 'volume', level: Number(els.volumeSlider.value) });
  });
}

// Mode switcher tabs
function bindModeTabs() {
  const tabs = document.querySelectorAll('.mode-tab');
  const views = document.querySelectorAll('.remote-view');

  tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      haptic(8);
      const target = tab.dataset.target;
      tabs.forEach((t) => t.classList.toggle('active', t === tab));
      views.forEach((v) => v.classList.toggle('active', v.dataset.view === target));
    });
  });
}

// Touchpad gesture recognition
function bindTouchpad() {
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let activePointers = new Set();
  let multiTouch = false;

  const setFeedback = (text) => {
    els.touchpadFeedback.textContent = text;
  };

  els.touchpad.addEventListener('pointerdown', (e) => {
    els.touchpad.setPointerCapture(e.pointerId);
    activePointers.add(e.pointerId);
    if (activePointers.size >= 2) {
      multiTouch = true;
    } else {
      multiTouch = false;
      startX = e.clientX;
      startY = e.clientY;
      startTime = Date.now();
    }
  });

  els.touchpad.addEventListener('pointerup', (e) => {
    activePointers.delete(e.pointerId);
    if (activePointers.size > 0) return;

    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    const elapsed = Date.now() - startTime;
    const absX = Math.abs(dx);
    const absY = Math.abs(dy);

    if (multiTouch && absX < 30 && absY < 30) {
      sendCommand({ type: 'key', key: 'back' });
      setFeedback('Back');
      return;
    }

    if (absX < 18 && absY < 18 && elapsed < 320) {
      sendCommand({ type: 'key', key: 'ok' });
      setFeedback('OK / Select');
      return;
    }

    if (Math.max(absX, absY) >= 28) {
      if (absX > absY) {
        const key = dx > 0 ? 'right' : 'left';
        sendCommand({ type: 'key', key });
        setFeedback(dx > 0 ? '→ Right' : '← Left');
      } else {
        const key = dy > 0 ? 'down' : 'up';
        sendCommand({ type: 'key', key });
        setFeedback(dy > 0 ? '↓ Down' : '↑ Up');
      }
    }
  });

  els.touchpad.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
  });

  els.tvKeyboardForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = els.tvTextInput.value.trim();
    if (!text) return;
    sendCommand({ type: 'text', text });
    els.tvTextInput.value = '';
    showAlert(`Sent "${text}" to TV`, 'info', 2000);
  });
}

// Desktop keyboard shortcuts
function bindKeyboardShortcuts() {
  const map = {
    ArrowUp: 'up',
    ArrowDown: 'down',
    ArrowLeft: 'left',
    ArrowRight: 'right',
    Enter: 'ok',
    Escape: 'back',
    Backspace: 'back',
    '+': 'vol_up',
    '=': 'vol_up',
    '-': 'vol_down',
    m: 'mute',
    M: 'mute',
    ' ': 'play_pause',
  };

  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!els.modalTvs.hidden || !els.modalPin.hidden || !els.modalQr.hidden || !els.modalBridge.hidden) return;

    const mapped = map[e.key];
    if (!mapped) return;
    e.preventDefault();
    sendCommand({ type: 'key', key: mapped });
  });
}

function resetTvForm() {
  els.formTitle.textContent = 'Add TV Manually by IP';
  els.inputId.value = '';
  els.inputIp.value = '';
  els.inputName.value = '';
  els.inputPlatform.value = 'auto';
  els.inputMac.value = '';
  els.inputVidaaTls.value = 'auto';
  els.inputVidaaCert.value = '';
  els.inputVidaaKey.value = '';
}

function openTvEditForm(tv) {
  els.formTitle.textContent = `Edit ${tv.name}`;
  els.inputId.value = tv.id || '';
  els.inputIp.value = tv.ip || '';
  els.inputName.value = tv.name || '';
  els.inputPlatform.value = tv.platform || 'auto';
  els.inputMac.value = tv.mac || '';
  els.inputVidaaTls.value = tv.tls || 'auto';
  openModal('modal-tvs');
  setTimeout(() => els.inputMac.focus(), 80);
}

// Modal & Form Event Wiring
function bindModalsAndForms() {
  document.getElementById('btn-open-tvs').addEventListener('click', () => {
    resetTvForm();
    openModal('modal-tvs');
  });
  document.getElementById('desktop-add-tv-btn').addEventListener('click', () => {
    resetTvForm();
    openModal('modal-tvs');
  });
  document.getElementById('btn-open-qr').addEventListener('click', () => openModal('modal-qr'));

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.hidden = true;
    });
  });

  document.getElementById('btn-scan-wifi').addEventListener('click', (e) => scanWifiTvs(e.currentTarget));
  document.getElementById('desktop-scan-btn').addEventListener('click', () => {
    resetTvForm();
    openModal('modal-tvs');
    scanWifiTvs(document.getElementById('btn-scan-wifi'));
  });

  document.getElementById('desktop-demo-btn').addEventListener('click', launchDemoTv);
  document.getElementById('modal-demo-btn').addEventListener('click', launchDemoTv);

  // Auto-Detect IP OS probe
  document.getElementById('btn-probe-ip').addEventListener('click', async (e) => {
    const ip = els.inputIp.value.trim();
    if (!ip) {
      els.probeHint.textContent = 'Enter your TV IP address first.';
      return;
    }
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = '...';
    els.probeHint.textContent = `Probing ${ip} on ports 36669 & 6466...`;
    try {
      const res = await api('/api/probe', {
        method: 'POST',
        body: JSON.stringify({ ip }),
      });
      if (res.mac && !els.inputMac.value.trim()) {
        els.inputMac.value = res.mac;
      }
      const macNote = res.mac ? ` · MAC ${res.mac}` : '';
      if (res.detectedPlatform === 'androidtv') {
        els.inputPlatform.value = 'androidtv';
        els.probeHint.textContent = `Detected Android TV / Google TV on ${ip} (port 6466/6467 open${macNote})`;
      } else if (res.detectedPlatform === 'vidaa') {
        els.inputPlatform.value = 'vidaa';
        els.probeHint.textContent = `Detected Hisense VIDAA OS on ${ip} (port 36669 open, ${res.ports.vidaaTls ? 'TLS' : 'plain'}${macNote})`;
      } else {
        els.probeHint.textContent = `No remote port responded on ${ip}. Ensure TV is ON and on the same Wi-Fi.${macNote}`;
      }
    } catch (err) {
      els.probeHint.textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = 'Detect';
    }
  });

  // Add / Edit TV form
  document.getElementById('add-tv-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const submitBtn = document.getElementById('btn-save-connect');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Connecting...';
    try {
      const payload = {
        id: els.inputId.value.trim() || undefined,
        ip: els.inputIp.value.trim(),
        name: els.inputName.value.trim(),
        platform: els.inputPlatform.value,
        mac: els.inputMac.value.trim(),
        tls: els.inputVidaaTls.value,
        connect: true,
      };
      if (els.inputVidaaCert.value.trim()) {
        payload.vidaaCertPem = els.inputVidaaCert.value.trim();
      }
      if (els.inputVidaaKey.value.trim()) {
        payload.vidaaKeyPem = els.inputVidaaKey.value.trim();
      }
      const res = await api('/api/tvs', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      applySnapshot(res.snapshot);
      closeModal('modal-tvs');
      hideAlert();
      showAlert(`Saved ${res.tv.name} — connecting over Wi-Fi...`, 'info', 3000);
    } catch (err) {
      showAlert(err.message);
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Save & Connect TV';
    }
  });

  // PIN pairing form
  document.getElementById('pin-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = els.pinInput.value.trim();
    if (!pin) return;
    els.pinError.hidden = true;
    try {
      const res = await api('/api/pair', {
        method: 'POST',
        body: JSON.stringify({ pin }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      closeModal('modal-pin');
      showAlert('Pairing code sent to TV', 'info', 2500);
    } catch (err) {
      els.pinError.textContent = err.message;
      els.pinError.hidden = false;
    }
  });
}

function bindDstvControls() {
  document.querySelectorAll('[data-dstv-key]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.dstvKey;
      sendCommand({ type: 'dstv_key', key });
    });
  });

  document.getElementById('btn-toggle-dstv-settings').addEventListener('click', () => {
    els.dstvSettingsForm.hidden = !els.dstvSettingsForm.hidden;
    syncDstvSettingsVisibility();
  });

  els.dstvModeSelect.addEventListener('change', syncDstvSettingsVisibility);

  els.dstvSettingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const res = await api('/api/dstv/config', {
        method: 'POST',
        body: JSON.stringify({
          mode: els.dstvModeSelect.value,
          tvInput: els.dstvTvInputSelect.value,
          irProtocol: els.dstvIrProtocol.value,
          irBridgeUrl: els.dstvIrUrl.value.trim(),
        }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      els.dstvSettingsForm.hidden = true;
      showAlert(`DStv mode updated (${els.dstvModeSelect.options[els.dstvModeSelect.selectedIndex].text})`, 'info', 2500);
    } catch (err) {
      showAlert(err.message);
    }
  });

  document.getElementById('btn-dstv-switch-hdmi').addEventListener('click', async () => {
    try {
      await api('/api/dstv/config', {
        method: 'POST',
        body: JSON.stringify({ tvInput: els.dstvTvInputSelect.value }),
      });
      const res = await api('/api/dstv/switch', {
        method: 'POST',
        body: JSON.stringify({ target: 'input' }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      showAlert(`Switched TV to ${els.dstvTvInputSelect.value} (DStv)`, 'info', 2500);
    } catch (err) {
      showAlert(err.message);
    }
  });

  document.getElementById('btn-dstv-open-app').addEventListener('click', async () => {
    try {
      const res = await api('/api/dstv/switch', {
        method: 'POST',
        body: JSON.stringify({ target: 'app' }),
      });
      if (res.snapshot) applySnapshot(res.snapshot);
      showAlert('Launching DStv app on TV...', 'info', 2500);
    } catch (err) {
      showAlert(err.message);
    }
  });

  els.dstvTuneForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const channel = els.dstvChannelInput.value.trim();
    if (!channel) return;
    sendCommand({ type: 'dstv_channel', channel: Number(channel) });
    els.dstvChannelInput.value = '';
  });
}

function openBridgeModal() {
  els.inputBridgeUrl.value = bridgeConfig.url || '';
  els.inputBridgeToken.value = bridgeConfig.token || '';
  els.bridgeErrorText.hidden = true;
  els.btnDisconnectBridge.hidden = !hasActiveBridge();
  closeModal('modal-tvs');
  openModal('modal-bridge');
  setTimeout(() => els.inputBridgeUrl.focus(), 60);
}

function bindBridgeControls() {
  document.getElementById('btn-open-bridge-desktop').addEventListener('click', openBridgeModal);
  document.getElementById('btn-open-bridge-modal').addEventListener('click', openBridgeModal);

  els.bridgeForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    els.bridgeErrorText.hidden = true;
    els.btnConnectBridge.disabled = true;
    els.btnConnectBridge.textContent = 'Testing...';

    try {
      const normalizedUrl = normalizeBridgeUrl(els.inputBridgeUrl.value);
      const token = els.inputBridgeToken.value.trim();

      const res = await fetch(`${normalizedUrl}/api/bridge/ping`, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Bridge returned HTTP ${res.status}`);
      }

      saveBridgeConfig(normalizedUrl, token);
      closeModal('modal-bridge');
      showAlert('Home Bridge linked! Loading your home Wi-Fi devices...', 'info', 3000);
      await loadServerInfo();
    } catch (err) {
      els.bridgeErrorText.textContent = err.message || 'Could not reach Home Bridge URL.';
      els.bridgeErrorText.hidden = false;
    } finally {
      els.btnConnectBridge.disabled = false;
      els.btnConnectBridge.textContent = 'Connect Bridge';
    }
  });

  els.btnDisconnectBridge.addEventListener('click', async () => {
    closeWebSocket();
    saveBridgeConfig('', '');
    closeModal('modal-bridge');
    showAlert('Disconnected Home Bridge.', 'info', 2500);
    await loadServerInfo();
  });
}

// Init
const linkedFromHash = parseBridgeFromHash();
bindRemoteButtons();
bindDstvControls();
bindBridgeControls();
bindModeTabs();
bindTouchpad();
bindKeyboardShortcuts();
bindModalsAndForms();
loadServerInfo().then(() => {
  if (linkedFromHash && hasActiveBridge()) {
    showAlert('Home Bridge auto-linked from QR/link!', 'info', 3000);
  }
});
