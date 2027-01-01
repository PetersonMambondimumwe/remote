import { spawn } from 'node:child_process';
import QRCode from 'qrcode';
import { createRemoteServer } from './server.js';
import { getPrimaryLanIp } from './network.js';

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '0.0.0.0';
const vercelUrl = String(process.env.VERCEL_URL || '')
  .trim()
  .replace(/\/+$/, '');

const { server, manager } = createRemoteServer({ port, attachWebSocket: true });

let tunnelProc = null;
let printedTunnelBanner = false;

function findTunnelCommand() {
  const isWin = process.platform === 'win32';
  // Prefer npx cloudflared so users don't need a manual global install
  return {
    cmd: isWin ? 'npx.cmd' : 'npx',
    args: ['--yes', 'cloudflared', 'tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
  };
}

function handleTunnelOutput(chunk, bridgeToken) {
  const text = chunk.toString('utf8');
  const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
  if (match && !printedTunnelBanner) {
    printedTunnelBanner = true;
    const bridgeUrl = match[0];
    console.log('\n=======================================================');
    console.log('  HOME BRIDGE IS LIVE — READY FOR VERCEL');
    console.log('=======================================================');
    console.log(`  Bridge URL:   ${bridgeUrl}`);
    console.log(`  Bridge Token: ${bridgeToken}`);
    console.log('-------------------------------------------------------');
    console.log('  Open your Vercel URL -> tap "Home Bridge" -> paste the');
    console.log('  Bridge URL & Token above, then tap Connect Bridge.');

    if (vercelUrl) {
      const normalizedVercel = vercelUrl.startsWith('http') ? vercelUrl : `https://${vercelUrl}`;
      const magicLink = `${normalizedVercel}/#bridge=${encodeURIComponent(bridgeUrl)}&token=${encodeURIComponent(bridgeToken)}`;
      console.log('-------------------------------------------------------');
      console.log(`  1-Click Link: ${magicLink}`);
      console.log('=======================================================\n');
      QRCode.toString(magicLink, { type: 'terminal', small: true })
        .then((qr) => {
          console.log('Scan with your phone to open Vercel already linked to your home Wi-Fi:\n');
          console.log(qr);
        })
        .catch(() => {});
    } else {
      console.log('=======================================================\n');
      console.log('  Tip: Run with VERCEL_URL=https://your-app.vercel.app npm run bridge');
      console.log('       to also generate a 1-click QR code for your phone.\n');
    }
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
