import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';
import { TvManager } from './manager.js';
import { discoverTvs, probeHost } from './discovery.js';
import { getLocalInterfaces, getPrimaryLanIp } from './network.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const isVercel = () => Boolean(process.env.VERCEL);

function safeTokenEquals(a, b) {
  if (!a || !b || typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function extractBridgeToken(req) {
  const auth = req.headers?.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  try {
    const parsed = new URL(req.url || '/', 'http://localhost');
    const fromQuery = parsed.searchParams.get('token');
    if (fromQuery) return fromQuery.trim();
  } catch {
    // ignore malformed URL
  }
  return '';
}

export function isExternalOrTunneledRequest(req) {
  if (isVercel()) return false;
  if (process.env.BRIDGE_AUTH_REQUIRED === '1') return true;

  const host = String(req.headers?.host || '').toLowerCase();
  const origin = String(req.headers?.origin || '').trim();

  if (req.headers?.['cf-connecting-ip'] || req.headers?.['x-forwarded-host']) {
    return true;
  }
  if (
    host.includes('trycloudflare.com') ||
    host.includes('ngrok') ||
    host.includes('.ts.net')
  ) {
    return true;
  }
  if (origin) {
    try {
      const originHost = new URL(origin).host.toLowerCase();
      if (originHost && host && originHost !== host) {
        return true;
      }
    } catch {
      return true;
    }
  }
  return false;
}

export function createRemoteServer({
  port = Number(process.env.PORT) || 3000,
  storePath,
  attachWebSocket = !isVercel(),
} = {}) {
  const app = express();
  app.use(express.json({ limit: '512kb' }));

  const manager = new TvManager(storePath);

  // CORS for Vercel / external web app -> Home Bridge requests
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.headers['access-control-request-private-network']) {
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    next();
  });

  // Require Bridge Token for cross-origin or tunneled remote requests
  app.use('/api', (req, res, next) => {
    if (!isExternalOrTunneledRequest(req)) {
      return next();
    }
    const provided = extractBridgeToken(req);
    const expected = manager.store.getBridgeToken();
    if (!safeTokenEquals(provided, expected)) {
      return res.status(401).json({
        error: 'Invalid or missing Bridge Token. Copy the token printed in your home bridge terminal.',
      });
    }
    next();
  });

  app.use(express.static(PUBLIC_DIR));

  let server = null;
  let wss = null;
  let bridgeTunnelUrl = '';
  let bridgeVercelUrl = 'https://remote-murex.vercel.app';

  const setBridgeTunnelInfo = ({ tunnelUrl = '', vercelUrl = '' } = {}) => {
    bridgeTunnelUrl = String(tunnelUrl || '').trim().replace(/\/+$/, '');
    if (vercelUrl) {
      bridgeVercelUrl = String(vercelUrl).trim().replace(/\/+$/, '');
    }
  };

  const getBridgeMagicUrl = () => {
    if (!bridgeTunnelUrl) return '';
    const token = manager.store.getBridgeToken();
    return `${bridgeVercelUrl}/#bridge=${encodeURIComponent(bridgeTunnelUrl)}&token=${encodeURIComponent(token)}`;
  };

  // On cloud serverless (Vercel), pre-enable Demo TV + Demo DStv so the preview works out of the box
  let cloudDemoReady = null;
  const ensureCloudDemo = async () => {
    if (!isVercel()) return;
    if (!cloudDemoReady) {
      cloudDemoReady = (async () => {
        if (manager.store.listTvs().length === 0) {
          const demoTv = await manager.addOrUpdateTv({
            name: 'Hisense Demo TV',
            ip: '127.0.0.1',
            platform: 'demo',
          });
          await manager.connectTv(demoTv.id);
          manager.updateDstvConfig({ mode: 'demo' });
        }
      })().catch(() => {});
    }
    await cloudDemoReady;
  };

  // Bridge connectivity check endpoint
  app.get('/api/bridge/ping', (_req, res) => {
    res.json({
      ok: true,
      bridge: !isVercel(),
      isCloudHosted: isVercel(),
      lanIp: getPrimaryLanIp(),
      port: server?.address()?.port || port,
    });
  });

  // High-contrast phone QR pairing page (open http://localhost:3000/pair on your PC to scan cleanly)
  app.get('/pair', async (req, res) => {
    try {
      if (isVercel() || isExternalOrTunneledRequest(req)) {
        return res.redirect('/');
      }
      const actualPort = server?.address()?.port || port;
      const lanIp = getPrimaryLanIp();
      const lanUrl = `http://${lanIp}:${actualPort}`;
      const magicUrl = getBridgeMagicUrl();
      const targetUrl = magicUrl || lanUrl;
      const token = manager.store.getBridgeToken();

      const qrDataUrl = await QRCode.toDataURL(targetUrl, {
        errorCorrectionLevel: 'L',
        margin: 4,
        width: 340,
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });

      const title = magicUrl ? 'Scan to Link Vercel Remote to Home Wi-Fi' : 'Scan to Open Remote on Same Wi-Fi';
      const subtitle = magicUrl
        ? `Opens ${bridgeVercelUrl} already connected to your Home Bridge.`
        : `Make sure your phone is on the same Wi-Fi as this computer.`;

      res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Pair Phone — Hisense &amp; DStv Remote</title>
  <style>
    body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center; padding:24px; background:#0c0e11; color:#f2f4f7; font-family:Inter,system-ui,sans-serif; }
    .card { width:100%; max-width:440px; background:#16191f; border:1px solid rgba(255,255,255,0.12); border-radius:24px; padding:28px 24px; text-align:center; box-shadow:0 24px 60px rgba(0,0,0,0.6); }
    h1 { margin:0 0 8px; font-size:1.2rem; }
    p { margin:0 0 18px; color:#98a2b3; font-size:0.88rem; line-height:1.45; }
    .qr-box { display:inline-block; background:#ffffff; padding:14px; border-radius:18px; margin-bottom:18px; }
    .qr-box img { display:block; width:280px; height:280px; }
    .details { text-align:left; background:#101216; border:1px solid rgba(255,255,255,0.08); border-radius:14px; padding:12px 14px; font-size:0.78rem; display:flex; flex-direction:column; gap:8px; }
    .row-label { color:#98a2b3; font-size:0.7rem; text-transform:uppercase; letter-spacing:0.06em; }
    code { display:block; font-family:ui-monospace,SFMono-Regular,monospace; color:#e2e8f0; word-break:break-all; margin-top:2px; }
    .actions { margin-top:16px; display:flex; gap:10px; justify-content:center; }
    a.btn, button.btn { padding:10px 16px; border-radius:11px; border:1px solid rgba(255,255,255,0.14); background:#e5e7eb; color:#111318; font-weight:600; font-size:0.82rem; text-decoration:none; cursor:pointer; }
    a.btn.secondary { background:#232830; color:#f2f4f7; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${title}</h1>
    <p>${subtitle}</p>
    <div class="qr-box"><img src="${qrDataUrl}" alt="Scan QR Code with Phone Camera" /></div>
    <div class="details">
      ${
        magicUrl
          ? `<div><div class="row-label">Home Bridge URL</div><code>${bridgeTunnelUrl}</code></div>
             <div><div class="row-label">Bridge Token</div><code>${token}</code></div>`
          : `<div><div class="row-label">Same Wi-Fi URL</div><code>${lanUrl}</code></div>`
      }
    </div>
    <div class="actions">
      <a class="btn" href="${targetUrl}">Open Remote</a>
      <a class="btn secondary" href="/">Local UI</a>
    </div>
  </div>
</body>
</html>`);
    } catch (err) {
      res.status(500).send(err.message);
    }
  });

  // REST API
  app.get('/api/info', async (req, res) => {
    try {
      await ensureCloudDemo();
      const cloud = isVercel();
      const external = isExternalOrTunneledRequest(req);
      const actualPort = server?.address()?.port || port;
      const lanIp = getPrimaryLanIp();
      const hostHeader = req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || (cloud ? 'https' : 'http');
      const lanUrl = cloud && hostHeader ? `${proto}://${hostHeader}` : `http://${lanIp}:${actualPort}`;
      const magicUrl = !cloud && !external ? getBridgeMagicUrl() : '';
      const qrTargetUrl = magicUrl || lanUrl;
      const qrDataUrl = await QRCode.toDataURL(qrTargetUrl, {
        errorCorrectionLevel: 'L',
        margin: 4,
        width: 280,
        color: {
          dark: '#000000',
          light: '#FFFFFF',
        },
      });
      res.json({
        isCloudHosted: cloud,
        bridgeReady: !cloud,
        bridgeTunnelUrl: !cloud && !external ? bridgeTunnelUrl : '',
        lanIp,
        port: actualPort,
        lanUrl: magicUrl || lanUrl,
        qrTargetUrl,
        interfaces: cloud ? [] : getLocalInterfaces(),
        qrDataUrl,
        snapshot: manager.getSnapshot(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/discover', async (req, res) => {
    try {
      if (isVercel()) {
        return res.json({
          devices: [],
          cloudHosted: true,
          message:
            'Connect your Home Bridge (run "npm run bridge" on a computer on your home Wi-Fi) to scan your home Wi-Fi from Vercel.',
        });
      }
      const timeoutMs = Math.min(8000, Math.max(1000, Number(req.body?.timeoutMs) || 3200));
      const devices = await discoverTvs(timeoutMs);
      res.json({ devices });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/probe', async (req, res) => {
    try {
      const ip = String(req.body?.ip || '').trim();
      if (!ip) return res.status(400).json({ error: 'IP address is required' });
      if (isVercel()) {
        return res.json({
          ip,
          mac: null,
          detectedPlatform: null,
          cloudHosted: true,
          ports: { vidaa36669: false, vidaaTls: null, android6466: false, android6467: false },
        });
      }
      const result = await probeHost(ip, 1500);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/tvs', async (_req, res) => {
    await ensureCloudDemo();
    res.json(manager.getSnapshot());
  });

  app.post('/api/tvs', async (req, res) => {
    try {
      const body = req.body || {};
      if (isVercel() && body.platform !== 'demo') {
        return res.status(400).json({
          error:
            'Connect your Home Bridge first (run "npm run bridge" on your home Wi-Fi PC/Pi and paste the Bridge URL & Token) to control physical devices from Vercel.',
        });
      }
      const tv = await manager.addOrUpdateTv(body);
      if (body.connect !== false) {
        await manager.connectTv(tv.id);
      }
      res.json({ tv, snapshot: manager.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete('/api/tvs/:id', (req, res) => {
    const removed = manager.removeTv(req.params.id);
    res.json({ removed, snapshot: manager.getSnapshot() });
  });

  app.post('/api/tvs/disconnect', (_req, res) => {
    manager.disconnectTv();
    res.json({ snapshot: manager.getSnapshot() });
  });

  app.post('/api/tvs/:id/connect', async (req, res) => {
    try {
      const snapshot = await manager.connectTv(req.params.id);
      res.json({ snapshot });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/tvs/:id/wake', async (req, res) => {
    try {
      const result = await manager.wakeTv(req.params.id);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/pair', async (req, res) => {
    try {
      await manager.submitPin(req.body?.pin);
      res.json({ ok: true, snapshot: manager.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/dstv/config', async (req, res) => {
    try {
      await ensureCloudDemo();
      const dstv = manager.updateDstvConfig(req.body || {});
      res.json({ ok: true, dstv, snapshot: manager.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/dstv/switch', async (req, res) => {
    try {
      await ensureCloudDemo();
      await manager.switchTvToDstv(req.body?.target || 'input');
      res.json({ ok: true, snapshot: manager.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.post('/api/command', async (req, res) => {
    try {
      await ensureCloudDemo();
      const { type, key, direction, level, source, app: appName, text, channel } = req.body || {};
      switch (type) {
        case 'key':
          await manager.sendKey(key, direction);
          break;
        case 'volume':
          await manager.setVolume(level);
          break;
        case 'source':
          await manager.setSource(source);
          break;
        case 'app':
          await manager.launchApp(appName);
          break;
        case 'text':
          await manager.sendText(text);
          break;
        case 'wake':
          await manager.wakeTv();
          break;
        case 'dstv_key':
          await manager.sendDstvKey(key);
          break;
        case 'dstv_channel':
          await manager.tuneDstvChannel(channel);
          break;
        default:
          return res.status(400).json({ error: `Unknown command type: ${type}` });
      }
      res.json({ ok: true, snapshot: manager.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // Serve index.html for root
  app.get('/', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });

  // Express error guard so serverless invocations return clean JSON instead of crashing
  app.use((err, _req, res, _next) => {
    res.status(500).json({ error: err?.message || 'Internal server error' });
  });

  if (attachWebSocket) {
    server = http.createServer(app);
    wss = new WebSocketServer({ server, path: '/ws' });

    const broadcast = (payload) => {
      const raw = JSON.stringify(payload);
      for (const client of wss.clients) {
        if (client.readyState === 1) {
          client.send(raw);
        }
      }
    };

    manager.on('snapshot', (snapshot) => {
      broadcast({ type: 'snapshot', snapshot });
    });

    manager.on('pairing_required', (info) => {
      broadcast({ type: 'pairing_required', ...info });
    });

    wss.on('connection', (ws, req) => {
      if (isExternalOrTunneledRequest(req)) {
        const provided = extractBridgeToken(req);
        const expected = manager.store.getBridgeToken();
        if (!safeTokenEquals(provided, expected)) {
          ws.close(4401, 'Unauthorized bridge token');
          return;
        }
      }

      ws.send(JSON.stringify({ type: 'snapshot', snapshot: manager.getSnapshot() }));

      ws.on('message', async (buf) => {
        let msg;
        try {
          msg = JSON.parse(buf.toString('utf8'));
        } catch {
          return;
        }

        const ackId = msg.id || null;
        try {
          switch (msg.type) {
            case 'key':
              await manager.sendKey(msg.key, msg.direction);
              break;
            case 'volume':
              await manager.setVolume(msg.level);
              break;
            case 'source':
              await manager.setSource(msg.source);
              break;
            case 'app':
              await manager.launchApp(msg.app);
              break;
            case 'text':
              await manager.sendText(msg.text);
              break;
            case 'pin':
              await manager.submitPin(msg.pin);
              break;
            case 'wake':
              await manager.wakeTv(msg.tvId);
              break;
            case 'dstv_key':
              await manager.sendDstvKey(msg.key);
              break;
            case 'dstv_channel':
              await manager.tuneDstvChannel(msg.channel);
              break;
            default:
              throw new Error(`Unknown WebSocket command: ${msg.type}`);
          }
          ws.send(JSON.stringify({ type: 'ack', id: ackId, ok: true }));
        } catch (err) {
          ws.send(JSON.stringify({ type: 'ack', id: ackId, ok: false, error: err.message }));
        }
      });
    });
  }

  return { app, server, wss, manager, setBridgeTunnelInfo };
}

// Default Express app export for Vercel Express / Serverless compatibility
const defaultApp = createRemoteServer({ attachWebSocket: false }).app;
export default defaultApp;

// Start local Wi-Fi server when run directly (node src/server.js)
const isMain =
  !isVercel() &&
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server, manager } = createRemoteServer({ port, attachWebSocket: true });

  server.listen(port, host, async () => {
    await manager.init();
    const lanIp = getPrimaryLanIp();
    const lanUrl = `http://${lanIp}:${port}`;
    const bridgeToken = manager.store.getBridgeToken();
    console.log('\n=======================================================');
    console.log('  Hisense & DStv Wi-Fi Smart Remote');
    console.log('=======================================================');
    console.log(`  Local:        http://localhost:${port}`);
    console.log(`  Wi-Fi:        ${lanUrl}  <-- Open on your phone`);
    console.log(`  Bridge Token: ${bridgeToken}  <-- For Vercel Home Bridge`);
    console.log('  Tunnel cmd:   npm run bridge  (auto HTTPS tunnel for Vercel)');
    console.log('=======================================================\n');

    try {
      const asciiQr = await QRCode.toString(lanUrl, { type: 'terminal', small: true });
      console.log('Scan with your phone (on the same Wi-Fi):\n');
      console.log(asciiQr);
    } catch {
      // ignore QR terminal print error
    }
  });

  const cleanup = () => {
    manager.shutdown();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}
