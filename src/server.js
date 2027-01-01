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

export function createRemoteServer({
  port = Number(process.env.PORT) || 3000,
  storePath,
  attachWebSocket = !isVercel(),
} = {}) {
  const app = express();
  app.use(express.json({ limit: '512kb' }));
  app.use(express.static(PUBLIC_DIR));

  const manager = new TvManager(storePath);

  let server = null;
  let wss = null;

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

  // REST API
  app.get('/api/info', async (req, res) => {
    try {
      await ensureCloudDemo();
      const cloud = isVercel();
      const actualPort = server?.address()?.port || port;
      const lanIp = getPrimaryLanIp();
      const hostHeader = req.headers.host;
      const proto = req.headers['x-forwarded-proto'] || (cloud ? 'https' : 'http');
      const lanUrl = cloud && hostHeader ? `${proto}://${hostHeader}` : `http://${lanIp}:${actualPort}`;
      const qrDataUrl = await QRCode.toDataURL(lanUrl, {
        margin: 1,
        width: 220,
        color: {
          dark: '#F3F4F6',
          light: '#16191E',
        },
      });
      res.json({
        isCloudHosted: cloud,
        lanIp,
        port: actualPort,
        lanUrl,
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
            'Wi-Fi discovery requires running the server on your home Wi-Fi (npm start). Demo TV & Demo DStv work here on Vercel.',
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
            'Vercel cloud preview cannot reach private home Wi-Fi IPs. Run "npm start" on a PC/Mac/Pi on your home Wi-Fi to connect your real Hisense TV or DStv device, or use Demo Mode here.',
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

  // Serve index.html for root and unknown non-API GET routes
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

    wss.on('connection', (ws) => {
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

  return { app, server, wss, manager };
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
    console.log('\n=======================================================');
    console.log('  Hisense & DStv Wi-Fi Smart Remote');
    console.log('=======================================================');
    console.log(`  Local:    http://localhost:${port}`);
    console.log(`  Wi-Fi:    ${lanUrl}  <-- Open on your phone`);
    console.log('  Supports: Hisense VIDAA, Android/Google TV & DStv');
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
