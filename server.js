/* ============================================================================
   GhostSignal bridge server — Node.js + Express (the only dependency).
   Serves the static PWA and receives acoustic messages from bridge devices:
     POST /api/messages  store one message, de-duplicated by messageId
     GET  /api/messages  latest messages (newest last)
     GET  /api/stream    Server-Sent Events live incident feed
     GET  /api/health    liveness probe (Render health check)
   Storage is in-memory by default (Render free tier disk is ephemeral);
   set DATA_FILE=/path/messages.json to persist to a JSON file where a
   persistent disk exists. Treat the feed as a live demo board, not an archive.
   ========================================================================== */
'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const MAX_MESSAGES = 500;
const DATA_FILE = process.env.DATA_FILE || '';

/* ---- store: Map by messageId gives O(1) de-duplication ---- */
const byId = new Map();
if (DATA_FILE && fs.existsSync(DATA_FILE)) {
  try {
    for (const m of JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))) byId.set(m.messageId, m);
    console.log(`Loaded ${byId.size} messages from ${DATA_FILE}`);
  } catch (err) { console.warn('Could not load DATA_FILE:', err.message); }
}
let saveTimer = null;
function persist() {
  if (!DATA_FILE) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { fs.writeFileSync(DATA_FILE, JSON.stringify([...byId.values()])); }
    catch (err) { console.warn('Persist failed:', err.message); }
  }, 500);
}

/* ---- tiny per-IP rate limit for POSTs (60/min) ---- */
const hits = new Map();
function rateLimit(req, res, next) {
  const now = Date.now();
  const list = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  if (list.length >= 60) return res.status(429).json({ error: 'RATE_LIMITED' });
  list.push(now); hits.set(req.ip, list);
  next();
}

/* ---- CORS: the PWA may live on GitHub Pages while this API is on Render ---- */
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '4kb' }));           // payloads are ≤48 bytes on air
app.use(express.static(__dirname, { index: 'index.html', maxAge: '1h' }));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'ghostsignal', messages: byId.size, time: new Date().toISOString() });
});

app.get('/api/messages', (req, res) => {
  res.json({ messages: [...byId.values()].slice(-200) });
});

/* ---- SSE live feed ---- */
const sseClients = new Set();
app.get('/api/stream', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(': ghostsignal stream open\n\n');
  sseClients.add(res);
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { clearInterval(heartbeat); sseClients.delete(res); });
});
function broadcast(message) {
  const frame = `data: ${JSON.stringify(message)}\n\n`;
  for (const client of sseClients) client.write(frame);
}

/* ---- ingest one bridged acoustic message ---- */
app.post('/api/messages', rateLimit, (req, res) => {
  const { messageId, packetId, text, ttl, receivedAt } = req.body || {};
  if (typeof messageId !== 'string' || !messageId || messageId.length > 80) {
    return res.status(400).json({ error: 'BAD_MESSAGE_ID' });
  }
  if (typeof text !== 'string' || !text.trim()
      || Buffer.byteLength(text, 'utf8') > 48) {
    return res.status(400).json({ error: 'BAD_TEXT_MAX_48_BYTES' });
  }
  const ttlNum = Number.isInteger(ttl) && ttl >= 0 && ttl <= 10 ? ttl : 0;
  if (byId.has(messageId)) {
    return res.json({ stored: false, duplicate: true, message: byId.get(messageId) });
  }
  const message = {
    messageId,
    packetId: Number.isInteger(packetId) ? packetId : null,
    text: text.trim(),
    ttl: ttlNum,
    receivedAt: typeof receivedAt === 'string' ? receivedAt : new Date().toISOString(),
    storedAt: new Date().toISOString(),
    source: 'acoustic-bridge',
  };
  byId.set(messageId, message);
  while (byId.size > MAX_MESSAGES) byId.delete(byId.keys().next().value); // FIFO cap
  persist();
  broadcast(message);
  res.status(201).json({ stored: true, duplicate: false, message });
});

app.use((err, req, res, next) => {               // malformed JSON etc.
  if (err) return res.status(400).json({ error: 'BAD_REQUEST' });
  next();
});

app.listen(PORT, () => console.log(`GhostSignal listening on http://localhost:${PORT}`));
