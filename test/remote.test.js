import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { createMagicPacket, normalizeMac, parseMacFromArpOutput } from '../src/wol.js';
import { computeBroadcast } from '../src/network.js';
import { VIDAA_KEY_MAP, ANDROID_KEY_MAP } from '../src/drivers/keys.js';
import { DSTV_KEY_TO_TV_KEY, DSTV_IR_CODES, buildIrBridgeRequest } from '../src/drivers/dstv.js';
import { VidaaDriver } from '../src/drivers/vidaa.js';
import { createRemoteServer } from '../src/server.js';
import http from 'node:http';

test('Wake-on-LAN normalizes MAC, parses ARP output, and generates valid 102-byte magic packet', () => {
  assert.equal(normalizeMac('aa-bb-cc-dd-ee-ff'), 'AA:BB:CC:DD:EE:FF');
  assert.equal(normalizeMac('a:b:c:d:e:f'), '0A:0B:0C:0D:0E:0F');
  assert.equal(normalizeMac('invalid-mac'), null);

  // Windows arp -a format
  assert.equal(
    parseMacFromArpOutput('  192.168.1.50          a4-b1-c2-d3-e4-f5     dynamic', '192.168.1.50'),
    'A4:B1:C2:D3:E4:F5'
  );
  // macOS arp -n format with single-digit octets
  assert.equal(
    parseMacFromArpOutput('? (192.168.1.50) at a:b1:c:d3:e4:f5 on en0 ifscope [ethernet]', '192.168.1.50'),
    '0A:B1:0C:D3:E4:F5'
  );
  // Linux ip neigh format
  assert.equal(
    parseMacFromArpOutput('192.168.1.50 dev wlan0 lladdr 11:22:33:44:55:66 REACHABLE', '192.168.1.50'),
    '11:22:33:44:55:66'
  );

  const packet = createMagicPacket('AA:BB:CC:DD:EE:FF');
  assert.equal(packet.length, 102);
  for (let i = 0; i < 6; i += 1) {
    assert.equal(packet[i], 0xff);
  }
  const macBytes = Buffer.from('AABBCCDDEEFF', 'hex');
  for (let rep = 0; rep < 16; rep += 1) {
    assert.deepEqual(packet.subarray(6 + rep * 6, 6 + (rep + 1) * 6), macBytes);
  }
});

test('computeBroadcast computes subnet broadcast address accurately', () => {
  assert.equal(computeBroadcast('192.168.1.42', '255.255.255.0'), '192.168.1.255');
  assert.equal(computeBroadcast('10.0.12.5', '255.255.0.0'), '10.0.255.255');
});

test('all UI data-key buttons are mapped for both VIDAA and Android TV', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-key="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 25, 'Expected remote UI buttons with data-key');

  for (const key of keys) {
    assert.ok(VIDAA_KEY_MAP[key], `Missing VIDAA mapping for key "${key}"`);
    assert.notEqual(ANDROID_KEY_MAP[key], undefined, `Missing Android TV mapping for key "${key}"`);
  }
});

test('VIDAA driver parses pairing prompt, volume, state, and source list messages', () => {
  const driver = new VidaaDriver({
    id: 'tv_test',
    ip: '192.168.1.99',
    platform: 'vidaa',
    vidaaClientId: 'TestClient$normal',
  });

  let pairingEvent = null;
  driver.on('pairing_required', (info) => {
    pairingEvent = info;
  });

  driver._handleMessage('/remoteapp/mobile/TestClient$normal/ui_service/data/authentication', '{}');
  assert.equal(driver.getState().pairing, true);
  assert.equal(pairingEvent?.format, '4-digit');

  driver._handleMessage('/remoteapp/mobile/TestClient$normal/ui_service/data/authenticationcode', '{"result":1}');
  assert.equal(driver.getState().pairing, false);

  driver._handleMessage(
    '/remoteapp/mobile/broadcast/platform_service/actions/volumechange',
    '{"volume_type":0,"volume_value":42}'
  );
  assert.equal(driver.getState().volume, 42);

  driver._handleMessage(
    '/remoteapp/mobile/broadcast/ui_service/state',
    '{"statetype":"app","name":"YouTube"}'
  );
  assert.equal(driver.getState().currentApp, 'YouTube');
  assert.equal(driver.getState().powered, true);

  driver._handleMessage(
    '/remoteapp/mobile/TestClient$normal/ui_service/data/sourcelist',
    '[{"sourceid":"1","displayname":"HDMI 1","sourcename":"HDMI1"}]'
  );
  assert.equal(driver.getState().sources.length, 1);
  assert.equal(driver.getState().sources[0].name, 'HDMI 1');
});

test('Express + WebSocket bridge server end-to-end flow with Demo TV', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hisense-remote-test-'));
  const storePath = path.join(tmpDir, 'config.json');
  const { server, manager } = createRemoteServer({ port: 0, storePath });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Check /api/info & QR code
    const infoRes = await fetch(`${baseUrl}/api/info`);
    assert.equal(infoRes.status, 200);
    const info = await infoRes.json();
    assert.ok(info.lanUrl.startsWith('http://'));
    assert.ok(info.qrDataUrl.startsWith('data:image/png;base64,'));

    // 2. Add and connect Demo TV
    const addRes = await fetch(`${baseUrl}/api/tvs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Living Room Demo', platform: 'demo', connect: true }),
    });
    assert.equal(addRes.status, 200);
    const added = await addRes.json();
    assert.equal(added.snapshot.state.connected, true);
    assert.equal(added.snapshot.state.volume, 28);

    // 3. Connect via WebSocket and send vol_up + app launch
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const messages = [];
    await new Promise((resolve, reject) => {
      ws.once('open', resolve);
      ws.once('error', reject);
    });
    ws.on('message', (buf) => messages.push(JSON.parse(buf.toString('utf8'))));

    ws.send(JSON.stringify({ id: 1, type: 'key', key: 'vol_up' }));
    ws.send(JSON.stringify({ id: 2, type: 'app', app: 'netflix' }));
    ws.send(JSON.stringify({ id: 3, type: 'text', text: 'Inception' }));

    await new Promise((resolve) => setTimeout(resolve, 150));

    const acks = messages.filter((m) => m.type === 'ack');
    assert.equal(acks.length, 3);
    assert.ok(acks.every((a) => a.ok));

    const snap = manager.getSnapshot();
    assert.equal(snap.state.volume, 30);
    assert.equal(snap.state.currentApp, 'Netflix');
    assert.equal(snap.state.lastText, 'Inception');

    ws.close();

    // 4. Test DStv remote channel tuning & keys via REST + WebSocket
    const dstvCfgRes = await fetch(`${baseUrl}/api/dstv/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'tv_passthrough', tvInput: 'HDMI2' }),
    });
    assert.equal(dstvCfgRes.status, 200);
    const dstvCfg = await dstvCfgRes.json();
    assert.equal(dstvCfg.dstv.tvInput, 'HDMI2');

    const tuneRes = await fetch(`${baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'dstv_channel', channel: 201 }),
    });
    assert.equal(tuneRes.status, 200);
    const tuned = await tuneRes.json();
    assert.equal(tuned.snapshot.dstv.currentChannel, 201);
    assert.equal(tuned.snapshot.dstv.channelName, 'SS Grandstand');

    const recRes = await fetch(`${baseUrl}/api/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'dstv_key', key: 'record' }),
    });
    assert.equal(recRes.status, 200);
    const recData = await recRes.json();
    assert.equal(recData.snapshot.dstv.pvrState, 'Recording');

    // 5. Delete TV
    const delRes = await fetch(`${baseUrl}/api/tvs/${added.tv.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
    const delData = await delRes.json();
    assert.equal(delData.removed, true);
    assert.equal(delData.snapshot.tvs.length, 0);
  } finally {
    manager.shutdown();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('all UI data-dstv-key buttons are mapped for both TV passthrough and IR bridge', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const keys = [...html.matchAll(/data-dstv-key="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(keys.length >= 18, 'Expected DStv UI buttons with data-dstv-key');

  for (const key of keys) {
    assert.ok(DSTV_KEY_TO_TV_KEY[key], `Missing TV passthrough mapping for DStv key "${key}"`);
    assert.ok(DSTV_IR_CODES[key], `Missing IR code mapping for DStv key "${key}"`);
  }

  const tasmotaReq = buildIrBridgeRequest('http://192.168.1.80/', 'tasmota', 'dstv_menu');
  assert.equal(tasmotaReq.method, 'GET');
  assert.ok(tasmotaReq.url.startsWith('http://192.168.1.80/cm?cmnd='));

  const webhookReq = buildIrBridgeRequest('http://192.168.1.80/ir', 'webhook', 'record');
  assert.equal(webhookReq.method, 'POST');
  assert.equal(JSON.parse(webhookReq.body).device, 'dstv');
  assert.equal(JSON.parse(webhookReq.body).key, 'record');
});

test('Vercel Express entrypoint (src/server.js default export) handles / and /api/* cleanly without 500 errors', async () => {
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = '1';
  try {
    const { default: vercelApp } = await import(`../src/server.js?v=${Date.now()}`);
    const srv = http.createServer(vercelApp);
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const { port } = srv.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const homeRes = await fetch(`${baseUrl}/`);
      assert.equal(homeRes.status, 200);
      const html = await homeRes.text();
      assert.ok(html.includes('HISENSE'));
      assert.ok(html.includes('view-dstv'));

      const infoRes = await fetch(`${baseUrl}/api/info`);
      assert.equal(infoRes.status, 200);
      const info = await infoRes.json();
      assert.ok(info.snapshot.dstv);

      const discRes = await fetch(`${baseUrl}/api/discover`, { method: 'POST' });
      assert.equal(discRes.status, 200);

      const cmdRes = await fetch(`${baseUrl}/api/command`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'dstv_channel', channel: 203 }),
      });
      assert.equal(cmdRes.status, 200);
      const cmdData = await cmdRes.json();
      assert.equal(cmdData.snapshot.dstv.currentChannel, 203);
    } finally {
      await new Promise((resolve) => srv.close(resolve));
    }
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test('Home Bridge enforces CORS and Bearer/WebSocket token auth for cross-origin Vercel requests', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hisense-bridge-test-'));
  const storePath = path.join(tmpDir, 'config.json');
  const { server, manager } = createRemoteServer({ port: 0, storePath, attachWebSocket: true });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  const vercelOrigin = 'https://hisense-remote-demo.vercel.app';
  const token = manager.store.getBridgeToken();
  assert.ok(token.startsWith('hr_'));

  try {
    // 1. CORS preflight
    const preflight = await fetch(`${baseUrl}/api/bridge/ping`, {
      method: 'OPTIONS',
      headers: { Origin: vercelOrigin },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), vercelOrigin);

    // 2. Cross-origin request without token -> 401
    const unauth = await fetch(`${baseUrl}/api/bridge/ping`, {
      headers: { Origin: vercelOrigin },
    });
    assert.equal(unauth.status, 401);

    // 3. Cross-origin request with wrong token -> 401
    const wrong = await fetch(`${baseUrl}/api/bridge/ping`, {
      headers: { Origin: vercelOrigin, Authorization: 'Bearer hr_wrongtoken' },
    });
    assert.equal(wrong.status, 401);

    // 4. Cross-origin request with valid token -> 200
    const authed = await fetch(`${baseUrl}/api/bridge/ping`, {
      headers: { Origin: vercelOrigin, Authorization: `Bearer ${token}` },
    });
    assert.equal(authed.status, 200);
    const pingData = await authed.json();
    assert.equal(pingData.ok, true);
    assert.equal(pingData.bridge, true);

    // 5. Cross-origin WebSocket without token -> closed with 4401
    const badWs = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      headers: { Origin: vercelOrigin },
    });
    const badCloseCode = await new Promise((resolve) => {
      badWs.once('close', (code) => resolve(code));
    });
    assert.equal(badCloseCode, 4401);

    // 6. Cross-origin WebSocket with valid token -> receives snapshot
    const goodWs = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(token)}`, {
      headers: { Origin: vercelOrigin },
    });
    const firstMsg = await new Promise((resolve, reject) => {
      goodWs.once('message', (buf) => resolve(JSON.parse(buf.toString('utf8'))));
      goodWs.once('error', reject);
    });
    assert.equal(firstMsg.type, 'snapshot');
    goodWs.close();
  } finally {
    manager.shutdown();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
