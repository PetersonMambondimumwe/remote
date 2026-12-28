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

export function createRemoteServer({ port = Number(process.env.PORT) || 3000, storePath } = {}) {
  const app = express();
  app.use(express.json({ limit: '512kb' }));
  app.use(express.static(PUBLIC_DIR));

  const manager = new TvManager(storePath);

  // REST API
  app.get('/api/info', async (req, res) => {
    try {
      const actualPort = server.address()?.port || port;
      const lanIp = getPrimaryLanIp();
      const lanUrl = `http://${lanIp}:${actualPort}`;
      const qrDataUrl = await QRCode.toDataURL(lanUrl, {
        margin: 1,
        width: 220,
        color: {
          dark: '#F3F4F6',
          light: '#16191E',
        },
      });
      res.json({
        lanIp,
        port: actualPort,
        lanUrl,
        interfaces: getLocalInterfaces(),
        qrDataUrl,
        snapshot: manager.getSnapshot(),
      });
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/discover', async (req, res) => {
    try {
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
      const result = await probeHost(ip, 1500);
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/tvs', (_req, res) => {
    res.json(manager.getSnapshot());
  });

  app.post('/api/tvs', async (req, res) => {
    try {
      const tv = await manager.addOrUpdateTv(req.body || {});
      if (req.body?.connect !== false) {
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

  app.post('/api/command', async (req, res) => {
    try {
      const { type, key, direction, level, source, app: appName, text } = req.body || {};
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
        default:
          return res.status(400).json({ error: `Unknown command type: ${type}` });
      }
      res.json({ ok: true, snapshot: manager.getSnapshot() });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });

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
          default:
            throw new Error(`Unknown WebSocket command: ${msg.type}`);
        }
        ws.send(JSON.stringify({ type: 'ack', id: ackId, ok: true }));
      } catch (err) {
        ws.send(JSON.stringify({ type: 'ack', id: ackId, ok: false, error: err.message }));
      }
    });
  });

  return { app, server, wss, manager };
}

// Start server when run directly
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';
  const { server, manager } = createRemoteServer({ port });

  server.listen(port, host, async () => {
    await manager.init();
    const lanIp = getPrimaryLanIp();
    const lanUrl = `http://${lanIp}:${port}`;
    console.log('\n=======================================================');
    console.log('  Hisense Wi-Fi Smart TV Remote');
    console.log('=======================================================');
    console.log(`  Local:    http://localhost:${port}`);
    console.log(`  Wi-Fi:    ${lanUrl}  <-- Open on your phone`);
    console.log('  Supports: VIDAA OS (MQTT :36669) & Android/Google TV (:6466)');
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
