# 👻 GhostSignal — Emergency Text Over Sound

**When networks die, sound still travels.** GhostSignal sends short, verified
emergency messages between nearby devices using audible tones (binary FSK over
the Web Audio API). The acoustic link needs **no internet, no Wi-Fi, no
Bluetooth and no server** — just a speaker, a microphone, and a browser.
An optional bridge uploads heard messages to a small Node/Express server the
moment any device finds connectivity again.

![Protocol](https://img.shields.io/badge/protocol-FSK%201200%2F1600%2F2000%20Hz-38bdf8)
![Offline](https://img.shields.io/badge/offline--first-PWA-4ade80)
![Deps](https://img.shields.io/badge/frontend-zero%20dependencies-white)

---

## ✨ Features

- **Acoustic modem** — binary FSK, CRC-8 verified, Arabic + English (UTF-8).
- **Live signal visualiser** — three spectrum bars (1200 / 1600 / 2000 Hz)
  with signal level, approximate SNR and lock state, so you can *see* sync.
- **Mesh relay** — optional auto-relay re-broadcasts a valid packet once
  (TTL − 1, 800 ms delay, seen-ID set prevents loops).
- **Acoustic-to-Cloud Bridge** — a device with internet uploads every
  CRC-valid message it hears; the server de-duplicates by `messageId`, so two
  phones hearing the same whistle never double-post.
- **Live Incident Feed** — server messages stream in over Server-Sent Events
  with TTL/hop badges and **Pending Sync / Synced** status.
- **Store-and-Forward queue** — messages heard in airplane mode persist in
  `localStorage` and auto-upload on the `online` event, every 15 s, or via
  the *Sync now* button.
- **SOS beacon** — repeats `HELP` until stopped.
- **Receive alerts** — vibration + screen flash on verified messages.
- **Bilingual UI** — English / العربية with full RTL.
- **Session stats, JSON log export, one-tap protocol self-test.**
- **Offline-first PWA** — after the first load, the Service Worker serves the
  whole app with zero network. Installable on the home screen.

## 📡 The acoustic protocol

```
┌──────────────┬────────┬────────┬────────┬──────────────┬────────┐
│ Preamble     │ Msg ID │ TTL    │ Length │ Payload      │ CRC-8  │
│ 1600 Hz      │ 1 byte │ 1 byte │ 1 byte │ ≤ 48 bytes   │ 1 byte │
│ 360 ms       │        │        │        │ UTF-8        │        │
└──────────────┴────────┴────────┴────────┴──────────────┴────────┘
   bit 0 = 1200 Hz · bit 1 = 2000 Hz · MSB first
   bit duration: 120 ms (Normal) or 180 ms (Slow / noisy room)
   every tone has a 5 ms gain ramp in/out — no speaker clicks
```

**Receiver:** microphone with `echoCancellation / noiseSuppression /
autoGainControl` all **off** (browser DSP would eat the tones), an
`AnalyserNode` with `fftSize = 2048`, band-energy detection at the three
frequencies, preamble lock (1600 Hz dominant ≈ 220 ms), then each bit is
sampled at the **center of its window**. The header (3 bytes) is read first
so the receiver knows exactly how many payload + CRC bytes follow. Nothing
is displayed, relayed or bridged unless the CRC-8 checks out.

**Speed:** a `HELP` packet is 8 bytes = 64 bits ≈ **8.0 s** at 120 ms/bit
(≈ 11.9 s in Slow mode). That is the honest price of audible, robust FSK —
this is an emergency beacon, not a chat app.

**Range & limits (honest):** typically **1–5 m** indoors at comfortable
volume, less in noise, more in a quiet room with the speaker facing the mic.
Reverberation, cheap speakers and aggressive phone audio processing hurt.
Keep devices still, volume up, and use Slow mode in noisy rooms. Messages
are **not encrypted** — anyone in earshot with the app can decode them; that
is by design for rescue beacons. The 1-byte on-air ID can collide between
different senders, so the bridge ID fingerprints the payload text to keep
server de-duplication correct (relayed copies still dedupe, TTL excluded).

## 🧪 Run it locally

```bash
npm install        # installs Express (server only; the PWA has zero deps)
npm start          # http://localhost:3000  (PWA + bridge API + SSE feed)
npm test           # protocol unit tests (CRC, Arabic, 48-byte cap, dedupe IDs)
```

> 🎙️ Browsers only allow microphone access on **HTTPS or localhost**.
> Opening `index.html` as a `file://` page can transmit, but receiving
> needs `npm start` (localhost) or a deployed HTTPS URL.

## ✈️ Two-device airplane-mode demo (the money shot)

1. Open the deployed URL on **both phones** once while online (this caches
   the PWA), then enable **Airplane mode** on both.
2. Phone B: tap **START LISTENING**, allow the microphone.
3. Phone A: type `HELP` (or tap the preset) → **SEND VIA SOUND**. Watch
   Phone B's 1600 Hz bar lock, then the bits land and the verified message
   appears with a vibration + flash. It shows **⏳ Pending Sync**.
4. Optional mesh: enable **Auto-Relay** on Phone B and listen on a third
   device — the message hops once with TTL decremented.
5. Turn **Airplane mode off** on Phone B with the **Bridge** enabled: the
   queued message uploads within a second, flips to **☁️ Synced**, and
   appears live in the Incident Feed on every connected screen (SSE).

## 🚀 Deploy

### Render (PWA + bridge server, one service) — recommended
This repo ships a `render.yaml` Blueprint:
1. Push to GitHub → Render Dashboard → **New → Blueprint** → pick the repo.
2. Render creates the free `ghostsignal` web service (`npm install`,
   `npm start`, health check `/api/health`).
3. Open the `https://…onrender.com` URL on both phones. The bridge defaults
   to the same origin, so no configuration is needed.
   *(Free tier sleeps when idle — first load may take ~30 s to wake.)*

### GitHub Pages (static PWA only)
Push the folder and enable Pages (Settings → Pages → deploy from branch).
The acoustic send/receive/relay works fully; for the bridge, paste your
Render URL into **Bridge server URL** in the app (CORS is enabled server-side).

## 🗂️ Project layout

| File | Purpose |
|---|---|
| `index.html` | Responsive dark UI (hero, sender, receiver, mesh/bridge, feeds) |
| `styles.css` | Linear-inspired design system, high contrast, RTL-aware |
| `app.js` | Pure protocol layer + FSK modem, DSP receiver, relay, bridge, SSE, i18n |
| `sw.js` / `manifest.json` | Offline PWA shell + install metadata |
| `server.js` | Express bridge: static hosting, dedupe ingest, SSE feed, health |
| `render.yaml` | One-click Render Blueprint (free web service) |
| `tests/protocol.test.js` | Dependency-free Node unit tests |
| `icons/` | PWA icons (SVG + 192/512 PNG) |

## 🔌 Bridge API

```http
POST /api/messages   {"messageId":"gs-7-…","packetId":7,"text":"HELP","ttl":1}
                     → 201 {"stored":true}  ·  repeat → {"duplicate":true}
GET  /api/messages   → {"messages":[…latest 200…]}
GET  /api/stream     → text/event-stream (one JSON message per event)
GET  /api/health     → {"ok":true,"messages":n}
```

Server safeguards: 4 KB JSON cap, 48-byte text validation, 60 POST/min/IP
rate limit, 500-message FIFO cap. Storage is **in-memory by default**
(Render's free disk is ephemeral) — set `DATA_FILE=/path/messages.json` to
persist where a real disk exists. Treat the feed as a live incident board,
not a permanent archive.

## 🛟 Why sound?

Earthquakes, blackouts, festivals, ships, mines, stadiums — infrastructure
fails exactly when you need it most. Every phone already has a speaker and a
microphone. GhostSignal turns them into a last-resort mesh that a student
can explain line by line: three tones, one packet, one checksum.
