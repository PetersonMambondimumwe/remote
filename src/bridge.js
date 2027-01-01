import { spawn, spawnSync } from 'node:child_process';
import QRCode from 'qrcode';
import { createRemoteServer } from './server.js';
import { getPrimaryLanIp } from './network.js';

const DEFAULT_VERCEL_URL = 'https://remote-murex.vercel.app';
const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const vercelUrl = String(process.env.VERCEL_URL || DEFAULT_VERCEL_URL)
  .trim()
  .replace(/\/+$/, '');

const { server, manager, setBridgeTunnelInfo } = createRemoteServer({ port, attachWebSocket: true });

let tunnelProc = null;
let printedTunnelBanner = false;

function hasGlobalCloudflared() {
  const probe = spawnSync('cloudflared', ['--version'], {
    stdio: 'ignore',
    shell: process.platform === 'win32',
  });
  return probe.status === 0;
}

function findTunnelCommand() {
  const tunnelArgs = ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'];
  if (hasGlobalCloudflared()) {
    return { cmd: 'cloudflared', args: tunnelArgs };
  }
  const isWin = process.platform === 'win32';
  return {
    cmd: isWin ? 'npx.cmd' : 'npx',
    args: ['--yes', 'cloudflared', ...tunnelArgs],
  };
}

function handleTunnelOutput(chunk, bridgeToken) {
  const text = chunk.toString('utf8');
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !printedTunnelBanner) {
    printedTunnelBanner = true;
    const bridgeUrl = match[0];
    const normalizedVercel = vercelUrl.startsWith('http') ? vercelUrl : `https://${vercelUrl}`;
    const magicLink = `${normalizedVercel}/#bridge=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(bridgeToken)}`;

    setBridgeTunnelInfo({ tunnelUrl: bridgeUrl, vercelUrl: normalizedVercel });

    console.log('\n=======================================================');
    console.log('  HOME BRIDGE IS LIVE — READY FOR VERCEL');
    console.log('=======================================================');
    console.log(`  Phone QR Page: http://localhost:${port}/pair  <-- Open on PC to scan clean QR`);
    console.log(`  Vercel App:    ${normalizedVercel}`);
    console.log(`  Bridge URL:    ${bridgeUrl}`);
    console.log(`  Bridge Token:  ${bridgeToken}`);
    console.log('-------------------------------------------------------');
    console.log(`  1-Click Link:  ${magicLink}`);
    console.log('=======================================================\n');

    QRCode.toString(magicLink, { type: 'terminal', small: true, errorCorrectionLevel: 'L' })
      .then((qr) => {
        console.log('Terminal QR (if hard to scan, open http://localhost:' + port + '/pair in your browser):\n');
        console.log(qr);
      })
      .catch(() => {});
  }
}

server.listen(port, host, async () => {
  await manager.init();
  const lanIp = getPrimaryLanIp();
  const bridgeToken = manager.store.getBridgeToken();

  console.log('\nStarting Hisense & DStv Home Bridge...');
  console.log(`  Local Wi-Fi:  http://${lanIp}:${port}`);
  console.log(`  Bridge Token: ${bridgeToken}`);
  console.log('  Opening secure Cloudflare HTTPS tunnel (Ctrl+C to stop)...\n');

  const { cmd, args } = findTunnelCommand();
  tunnelProc = spawn(cmd, args, {
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: process.platform === 'win32',
  });

  tunnelProc.stdout.on('data', (chunk) => handleTunnelOutput(chunk, bridgeToken));
  tunnelProc.stderr.on('data', (chunk) => handleTunnelOutput(chunk, bridgeToken));

  tunnelProc.on('error', (err) => {
    console.error('\nCould not start Cloudflare Tunnel automatically:', err.message);
    console.error('You can start it manually in a second terminal:');
    console.error(`  cloudflared tunnel --url http://127.0.0.1:${port}\n`);
  });

  tunnelProc.on('exit', (code) => {
    if (code && code !== 0 && !printedTunnelBanner) {
      console.error(`\nTunnel exited with code ${code}. Make sure you have internet access or run:`);
      console.error(`  cloudflared tunnel --url http://127.0.0.1:${port}\n`);
    }
  });
});

const cleanup = () => {
  if (tunnelProc && !tunnelProc.killed) {
    try {
      tunnelProc.kill();
    } catch {
      // ignore
    }
  }
  manager.shutdown();
  server.close(() => process.exit(0));
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
