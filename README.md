# Hisense Wi-Fi Smart TV Remote

A fast, tactile, mobile-first web remote control for **Hisense Smart TVs** running **VIDAA OS** or **Android TV / Google TV**, working entirely over your local home Wi-Fi network (no cloud account required).

## Features

- **Dual Hisense OS Support (Auto-Detect or Manual)**:
  - **VIDAA OS**: Connects directly to the TV's local MQTT broker on TCP port `36669` with automatic TLS/plain fallback, 4-digit on-screen PIN pairing, and optional mutual-TLS client certificate support for newer VIDAA U4/U6+ firmware.
  - **Android TV / Google TV**: Uses the native Android TV Remote Protocol v2 (TCP ports `6466` / `6467`) with persistent TLS certificate pairing, live volume/app telemetry, deep-link app launching, and native IME text input.
  - **Demo Mode**: Built-in simulated Hisense TV so you can test every button immediately.
- **Same Wi-Fi Auto-Discovery**: Scans your local Wi-Fi using **mDNS** (`_androidtvremote2._tcp`, `_googlecast._tcp`) and **SSDP / UPnP**, plus one-click IP port probing.
- **Instant Phone Access via QR Code**: Start the server on your PC, Mac, Linux machine, or Raspberry Pi and scan the QR code to open the remote on any phone or tablet on the same Wi-Fi (installable as a full-screen PWA via "Add to Home Screen").
- **Full Tactile Remote Controls**:
  - Power + **Wake-on-LAN** (turn the TV on from standby using its MAC address)
  - Precision Circular D-Pad + OK, Back, Home, Menu, Exit, Source, Settings
  - Hold-to-repeat Volume & Channel rockers + live Volume slider & Mute indicator
  - Media transport (Rewind, Play/Pause, Stop, Fast-Forward) & quick streaming keys (Netflix, YouTube, Prime Video, Disney+)
  - **Swipe Touchpad & Direct TV Keyboard** (type search queries on your phone keyboard)
  - **Numeric Keypad (`0–9`), Color Keys, Input Switcher & App Launcher**
  - Desktop keyboard shortcuts (`Arrow keys`, `Enter`, `Esc`/`Backspace`, `+`/`-`, `M`, `Space`)

---

## Quick Start (Same Wi-Fi)

### Requirements

- **Node.js 20+** (Node.js 22 recommended)
- Your computer/Pi, phone, and Hisense TV connected to the **same Wi-Fi network**

### 1. Install & Run

```bash
npm install
npm start
```

When started, the terminal prints your local Wi-Fi URL (for example `http://192.168.1.42:3000`) along with a **QR code**:

1. Open the URL in your desktop browser **or scan the QR code with your phone camera** (on the same Wi-Fi).
2. Click **Connect / TVs** → **Scan Wi-Fi** (or enter your TV's IP address manually and click **Detect**).
3. Enter the pairing PIN displayed on your Hisense TV screen. Pairing credentials are saved locally in `data/config.json` so you only pair once.

---

## Preparing Your Hisense TV

### For VIDAA OS Hisense TVs
1. Turn your TV **ON** and confirm it is connected to the same Wi-Fi network (`Settings → Network → Network Information` to see its IP and MAC address).
2. Enable **Wake on Wireless Network / Wake on LAN** in `Settings → Network` (if you want the **WAKE** button to power on the TV from standby).
3. Enable **Mobile Device Connection / Remote Control** under `Settings → System` (if present on your model).
4. **Note for newer VIDAA U4/U6+ firmware**: Some newer VIDAA models enforce mutual TLS (client certificates) on port `36669`. If your TV rejects the TLS handshake, you can paste your client certificate & private key PEM under **Advanced VIDAA TLS & Client Certificate Options** in the web UI, or place `client.crt` and `client.key` (or `rcm_certchain_pem.cer` and `rcm_pem_privkey.pkcs8`) inside the `certs/` directory.

### For Android TV / Google TV Hisense TVs (and DStv Streama)
1. Turn your TV or **DStv Streama** **ON** and make sure it is on the same Wi-Fi network (`Settings → Network & Internet` to view its IP address).
2. Scan Wi-Fi or enter the IP address, choose **Android TV / Google TV** or **DStv Streama**, and click **Save & Connect TV**.
3. A 6-character pairing code will appear on screen — enter it in the web app to complete pairing.

### Using the DStv Remote Tab
Open the **DStv** tab on the bottom dock to access authentic DStv Explora controls (**DStv** blue menu button, **TV Guide**, **Catch Up**, **Playlist**, **BoxOffice**, **PVR Rewind/Play/Pause/Stop/FF/REC**, direct 3-digit **Channel Jump**, and 1-tap South African channel presets like `101 M-Net`, `161 Mzansi Magic`, `201 SS Grandstand`, `202 SS PSL`, `203 SS Premier League`, `211 SS Rugby`, `403 eNCA`, `405 Newzroom Afrika`).

Tap the **⚙** icon inside the **DStv** tab to choose your control mode:
- **TV Passthrough (HDMI-CEC / DStv Stream App / Streama)**: Routes DStv commands and 3-digit channel tuning directly through your connected Hisense TV or DStv Streama, with 1-tap **Switch HDMI** and **Open App** buttons.
- **Wi-Fi IR Blaster (DStv Explora / HD Decoder)**: Connects to a local Wi-Fi IR blaster (Tasmota IR or HTTP JSON webhook for ESPHome / BroadLink bridge) using DStv Explora IR codes.
- **Demo DStv Explora**: Simulated DStv decoder for instant testing.

### Hosting on Vercel + Controlling Your Home Wi-Fi (Home Bridge)
Live Vercel deployment: **https://remote-murex.vercel.app/**

`src/server.js` exports the Express `app` as its default export for zero-config Vercel Express deployment (with static files served from `public/`). By default, Vercel runs in **Cloud Preview Mode** (Demo TV + Demo DStv).

To **scan your home Wi-Fi and control your real Hisense TV & DStv from `https://remote-murex.vercel.app/`**:
1. On a PC, laptop, or Raspberry Pi on your **home Wi-Fi**, run:
   ```bash
   npm run bridge
   ```
2. The terminal starts your local bridge, opens a free **Cloudflare HTTPS tunnel**, and prints:
   - Your **1-Click Link** (`https://remote-murex.vercel.app/#bridge=...&token=...`)
   - A **QR Code** to scan with your phone (opens Vercel already linked to your home Wi-Fi!)
   - Your **Bridge URL** (`https://xxxx.trycloudflare.com`) and private **Bridge Token** (`hr_...`) if you prefer pasting them manually under **Home Bridge**.
3. Once linked, all API and real-time WebSocket traffic is secured with your Bearer Bridge Token so only authorized devices can control your home TV & DStv.

---

## Development & Tests

```bash
# Run automated unit and end-to-end tests
npm test

# Run server with auto-reload during development
npm run dev

# Use a custom port
PORT=8080 npm start
```

## Project Structure

```text
├── public/
│   ├── index.html         # Mobile-first tactile remote UI + modals
│   ├── styles.css         # Matte industrial design system
│   ├── app.js             # WebSocket client, gestures, hold-to-repeat, discovery UI
│   ├── manifest.json      # PWA install manifest
│   └── icon.svg           # App icon
├── src/
│   ├── server.js          # Express HTTP + WebSocket bridge & QR banner
│   ├── manager.js         # Active TV session & credential coordinator
│   ├── discovery.js       # mDNS, SSDP & TCP/TLS port auto-detection
│   ├── wol.js             # Wake-on-LAN magic packet broadcaster
│   ├── network.js         # Local Wi-Fi IPv4 & subnet broadcast detection
│   ├── store.js           # Persistent local config store (data/config.json)
│   └── drivers/
│       ├── keys.js        # Unified key/source/app maps for VIDAA & Android TV
│       ├── vidaa.js       # Hisense VIDAA OS MQTT/TLS driver (:36669)
│       ├── androidtv.js   # Android TV / Google TV Remote v2 driver (:6466/:6467)
│       └── demo.js        # Simulated Hisense TV driver
└── test/
    └── remote.test.js     # Unit & end-to-end integration tests
```
