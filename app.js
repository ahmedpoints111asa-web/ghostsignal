/* ============================================================================
   GhostSignal — emergency text over audible sound (binary FSK, Web Audio)
   ----------------------------------------------------------------------------
   Protocol (one packet, MSB first):
     [preamble 1600 Hz × 360 ms]
     [1 B message ID][1 B TTL/hops][1 B payload length ≤ 48][payload][1 B CRC-8]
     bit 0 = 1200 Hz · bit 1 = 2000 Hz · bit duration 120 ms (or 180 ms slow)
   The pure protocol functions at the top have no DOM/Web-Audio dependencies,
   so they are unit-tested in Node (tests/protocol.test.js) and reused by the
   in-page self-test. Everything below them is browser-only UI/DSP/bridge code.
   ========================================================================== */
'use strict';

/* ============================ 1. PROTOCOL (pure) ========================== */

const CONFIG = Object.freeze({
  FREQ_ZERO: 1200,        // Hz — bit 0
  FREQ_PREAMBLE: 1600,    // Hz — synchronisation tone
  FREQ_ONE: 2000,         // Hz — bit 1
  PREAMBLE_MS: 360,       // preamble length
  BIT_MS_NORMAL: 120,     // default bit duration
  BIT_MS_SLOW: 180,       // noisy-room bit duration
  MAX_PAYLOAD_BYTES: 48,  // UTF-8 payload cap (1 length byte, kept tiny)
  RAMP_MS: 5,             // gain attack/release per tone (anti-click)
  RELAY_DELAY_MS: 800,    // wait before re-broadcasting a relayed packet
});

/** CRC-8 (poly 0x07, init 0x00) over a byte array. Small enough to explain. */
function crc8(bytes) {
  let crc = 0x00;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc & 0x80) ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
    }
  }
  return crc;
}

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: true }) : null;

/** UTF-8 byte length of a string (what the 48-byte cap actually measures). */
function utf8Length(text) { return textEncoder.encode(text).length; }

/**
 * Build a packet: [id][ttl][len][payload…][crc8(id..payload)].
 * Throws on empty / oversized payload so callers can show a clear error.
 */
function encodePacket(text, { id = Math.floor(Math.random() * 256), ttl = 1 } = {}) {
  const payload = textEncoder.encode(String(text));
  if (payload.length === 0) throw new Error('EMPTY_MESSAGE');
  if (payload.length > CONFIG.MAX_PAYLOAD_BYTES) throw new Error('PAYLOAD_TOO_LONG');
  const body = [id & 0xff, ttl & 0xff, payload.length, ...payload];
  return Uint8Array.from([...body, crc8(body)]);
}

/**
 * Parse + verify a packet. Returns {id, ttl, text, crc} or throws
 * Error('CRC_MISMATCH' | 'BAD_LENGTH' | 'BAD_UTF8') — never returns junk.
 */
function decodePacket(bytes) {
  if (!bytes || bytes.length < 4) throw new Error('BAD_LENGTH');
  const [id, ttl, len] = bytes;
  if (len > CONFIG.MAX_PAYLOAD_BYTES || bytes.length !== 3 + len + 1) throw new Error('BAD_LENGTH');
  const expected = crc8(bytes.subarray(0, 3 + len));
  if (expected !== bytes[3 + len]) throw new Error('CRC_MISMATCH');
  let text;
  try { text = textDecoder.decode(bytes.subarray(3, 3 + len)); }
  catch { throw new Error('BAD_UTF8'); }
  return { id, ttl, text, crc: expected };
}

/** Bytes → bit array, most-significant bit first (matches the receiver). */
function bytesToBits(bytes) {
  const bits = [];
  for (const byte of bytes) for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
  return bits;
}

/** Bit array (MSB first) → bytes. Length must be a multiple of 8. */
function bitsToBytes(bits) {
  const out = new Uint8Array(bits.length / 8);
  bits.forEach((bit, i) => { if (bit) out[i >> 3] |= 1 << (7 - (i & 7)); });
  return out;
}

/**
 * Globally-unique bridge ID. The on-air ID is a single byte (0–255), so two
 * different messages can share it; fingerprinting the payload keeps server
 * de-duplication correct while re-hearings of the *same* packet still match.
 */
function bridgeMessageId(packet) {
  /* FNV-1a fingerprint of the text only — TTL is excluded on purpose, so a
     relayed copy (TTL decremented) still de-duplicates against the original. */
  let hash = 0x811c9dc5;
  for (const byte of textEncoder.encode(packet.text)) {
    hash ^= byte; hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `gs-${packet.id}-${hash.toString(16).padStart(8, '0')}`;
}

/* Node unit tests import the pure layer; browsers skip this entirely. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CONFIG, crc8, utf8Length, encodePacket, decodePacket, bytesToBits, bitsToBytes, bridgeMessageId };
}

/* ============================ 2. BROWSER APP ============================== */
if (typeof document !== 'undefined') {
  const $ = (id) => document.getElementById(id);
  const store = {
    get(k, fallback) { try { const v = localStorage.getItem('gs:' + k); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(k, v) { try { localStorage.setItem('gs:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  /* ---- i18n (EN / العربية RTL) ---- */
  const I18N = {
    en: { tagline:'Emergency text over sound — no network needed', net:'NET', mic:'MIC', bridge:'BRIDGE',
      heroTitle:'When networks die,<br />sound still travels.',
      heroSub:'Short verified messages between nearby devices — encoded in audible tones, relayed hop by hop, bridged to the cloud when any device finds a signal.',
      sendTitle:'Send via sound', msgLabel:'Short emergency message', sendBtn:'SEND VIA SOUND',
      sosBtn:'SOS beacon', stop:'Stop', rxTitle:'Receiver', signal:'Signal', lock:'Lock',
      micBtn:'START LISTENING', micStop:'STOP LISTENING', advTitle:'Mesh, bridge & advanced',
      relayLabel:'Auto-Relay (1 hop)', relayHint:'Re-broadcast valid messages once, TTL − 1',
      bridgeLabel:'Acoustic-to-Cloud Bridge', bridgeHint:'Upload heard messages to the server when online',
      serverLabel:'Bridge server URL (blank = same origin)', speedLabel:'Bit duration',
      volumeLabel:'Tone volume', syncBtn:'Sync now', selfTest:'Self-test',
      statSent:'Sent', statReceived:'Received', statRelayed:'Relayed', statErrors:'CRC errors', statSynced:'Synced',
      logTitle:'Heard messages', logEmpty:'Nothing heard yet. Start listening, then send from another device nearby.',
      feedTitle:'Live incident feed', feedEmpty:'Enable the bridge to see server messages live (SSE) plus your pending queue.' },
    ar: { tagline:'رسائل طوارئ بالصوت — بدون شبكة', net:'النت', mic:'الميك', bridge:'الجسر',
      heroTitle:'لما الشبكات تموت،<br />الصوت لسه بيوصل.',
      heroSub:'رسائل قصيرة موثّقة بين أجهزة قريبة — مشفّرة في نغمات مسموعة، بتتنقل قفزة قفزة، وتطلع للسحابة أول ما أي جهاز يلاقي إشارة.',
      sendTitle:'ابعت بالصوت', msgLabel:'رسالة طوارئ قصيرة', sendBtn:'ابعت بالصوت',
      sosBtn:'منارة SOS', stop:'إيقاف', rxTitle:'المستقبِل', signal:'الإشارة', lock:'القفل',
      micBtn:'ابدأ الاستماع', micStop:'أوقف الاستماع', advTitle:'الشبكة والجسر والإعدادات',
      relayLabel:'إعادة بث تلقائية (قفزة واحدة)', relayHint:'يعيد بث الرسائل الصحيحة مرة واحدة، TTL − 1',
      bridgeLabel:'جسر الصوت للإنترنت', bridgeHint:'يرفع الرسائل المسموعة للسيرفر عند توفر النت',
      serverLabel:'عنوان سيرفر الجسر (فارغ = نفس الموقع)', speedLabel:'مدة البت',
      volumeLabel:'مستوى الصوت', syncBtn:'زامن دلوقتي', selfTest:'اختبار ذاتي',
      statSent:'أُرسل', statReceived:'استُلم', statRelayed:'أُعيد بثه', statErrors:'أخطاء CRC', statSynced:'اتزامن',
      logTitle:'الرسائل المسموعة', logEmpty:'لسه ما سمعناش حاجة. شغّل الاستماع وابعت من جهاز قريب.',
      feedTitle:'لوحة الطوارئ اللحظية', feedEmpty:'فعّل الجسر عشان تشوف رسائل السيرفر لحظة بلحظة وطابور الانتظار.' },
  };
  let lang = store.get('lang', 'en');
  function applyLang() {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const v = I18N[lang][el.dataset.i18n]; if (v) el.innerHTML = v;
    });
    $('langBtn').textContent = lang === 'ar' ? 'English' : 'العربية';
    store.set('lang', lang);
  }
  $('langBtn').addEventListener('click', () => { lang = lang === 'ar' ? 'en' : 'ar'; applyLang(); refreshBadges(); });

  /* ---- state ---- */
  const stats = { sent: 0, received: 0, relayed: 0, errors: 0, synced: 0 };
  const seenIds = new Set();               // mesh loop protection (bridge IDs)
  let queue = store.get('queue', []);      // store-and-forward (Pending Sync)
  const feedItems = new Map();             // bridgeId -> feed record
  let audioCtx = null, micStream = null, analyser = null, rxTimer = null;
  let transmitting = false, sosOn = false, txNodes = null;
  let eventSource = null;

  const bitMs = () => Number($('bitDuration').value);
  const serverBase = () => {
    const v = $('serverUrl').value.trim().replace(/\/+$/, '');
    if (v) return v;
    return location.protocol.startsWith('http') ? location.origin : '';
  };
  const bridgeOn = () => $('bridgeToggle').checked;

  function ensureAudio() {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }
  function setStatus(el, text, cls = '') { el.textContent = text; el.className = 'status-line ' + cls; }
  function renderStats() {
    $('statSent').textContent = stats.sent; $('statReceived').textContent = stats.received;
    $('statRelayed').textContent = stats.relayed; $('statErrors').textContent = stats.errors;
    $('statSynced').textContent = stats.synced; $('queueCount').textContent = queue.length;
  }
  function refreshBadges() {
    const net = $('badgeNet');
    net.className = 'badge ' + (navigator.onLine ? 'on' : 'err');
    net.innerHTML = `● ${I18N[lang].net}: ${navigator.onLine ? 'ONLINE' : 'OFFLINE'}`;
    const mic = $('badgeMic');
    mic.className = 'badge ' + (micStream ? 'on' : 'off');
    mic.innerHTML = `● ${I18N[lang].mic}: ${micStream ? 'ON' : 'OFF'}`;
    const br = $('badgeBridge');
    br.className = 'badge ' + (bridgeOn() ? (navigator.onLine ? 'on' : 'warn') : 'off');
    br.innerHTML = `● ${I18N[lang].bridge}: ${bridgeOn() ? (navigator.onLine ? 'ON' : 'QUEUING') : 'OFF'}`;
    const rl = $('badgeRelay');
    rl.className = 'badge ' + ($('relayToggle').checked ? 'on' : 'off');
    rl.textContent = `● RELAY: ${$('relayToggle').checked ? 'ON' : 'OFF'}`;
  }

  /* ============================ 3. TRANSMITTER ============================ */
  /**
   * Play one packet as FSK tones. A single oscillator hops between
   * frequencies; the gain envelope ramps 5 ms in/out of every tone so the
   * speaker never clicks. Resolves when the last tone finishes.
   */
  function transmitPacket(bytes) {
    const ctx = ensureAudio();
    const ms = bitMs();
    const segments = [{ freq: CONFIG.FREQ_PREAMBLE, ms: CONFIG.PREAMBLE_MS }];
    for (const bit of bytesToBits(bytes)) {
      segments.push({ freq: bit ? CONFIG.FREQ_ONE : CONFIG.FREQ_ZERO, ms });
    }
    const totalMs = segments.reduce((a, s) => a + s.ms, 0);
    const osc = ctx.createOscillator(); osc.type = 'sine';
    const gain = ctx.createGain(); gain.gain.value = 0;
    osc.connect(gain).connect(ctx.destination);
    const peak = Number($('volume').value) / 100 * 0.9;
    const ramp = CONFIG.RAMP_MS / 1000;
    let t = ctx.currentTime + 0.05;
    const startAt = t;
    for (const seg of segments) {
      const dur = seg.ms / 1000;
      osc.frequency.setValueAtTime(seg.freq, t);
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(peak, t + ramp);            // attack
      gain.gain.setValueAtTime(peak, t + dur - ramp);
      gain.gain.linearRampToValueAtTime(0, t + dur);                // release
      t += dur;
    }
    transmitting = true; txNodes = { osc, gain };
    $('stopTxBtn').disabled = false; $('sendBtn').disabled = true;
    osc.start(startAt); osc.stop(t + 0.05);
    const progressTimer = setInterval(() => {
      const pct = Math.min(100, ((ctx.currentTime - startAt) * 1000 / totalMs) * 100);
      $('txProgress').style.width = pct + '%';
    }, 100);
    return new Promise((resolve) => {
      osc.onended = () => {
        clearInterval(progressTimer);
        $('txProgress').style.width = '0%';
        transmitting = false; txNodes = null;
        $('stopTxBtn').disabled = true; $('sendBtn').disabled = false;
        resolve();
      };
    });
  }
  function stopTransmit() {
    sosOn = false; $('sosBtn').classList.remove('active');
    if (txNodes) { try { txNodes.osc.stop(); } catch { /* already stopped */ } }
  }
  $('stopTxBtn').addEventListener('click', stopTransmit);

  async function sendText(text, ttl) {
    const bytes = encodePacket(text, { ttl });
    const id = bytes[0];
    setStatus($('txStatus'), `🔊 TX #${id} · TTL ${ttl} · ${bytes.length} B · ~${((CONFIG.PREAMBLE_MS + bytes.length * 8 * bitMs()) / 1000).toFixed(1)}s`);
    seenIds.add(bridgeMessageId(decodePacket(bytes))); // never relay our own echo
    await transmitPacket(bytes);
    stats.sent++; renderStats();
    setStatus($('txStatus'), `✅ Sent #${id} — “${text}”`, 'good');
    return id;
  }

  /* Sender UI: live UTF-8 byte counter + presets + SOS beacon. */
  function refreshCounter() {
    const n = utf8Length($('msgInput').value.trim());
    const c = $('byteCounter');
    c.textContent = `${n} / ${CONFIG.MAX_PAYLOAD_BYTES} B`;
    c.classList.toggle('over', n > CONFIG.MAX_PAYLOAD_BYTES);
    $('msgInput').classList.toggle('over', n > CONFIG.MAX_PAYLOAD_BYTES);
    $('sendBtn').disabled = transmitting || n === 0 || n > CONFIG.MAX_PAYLOAD_BYTES;
  }
  $('msgInput').addEventListener('input', refreshCounter);
  document.querySelectorAll('[data-preset]').forEach((b) =>
    b.addEventListener('click', () => { $('msgInput').value = b.dataset.preset; refreshCounter(); }));
  $('sendBtn').addEventListener('click', async () => {
    try { await sendText($('msgInput').value.trim(), Number($('ttlSelect').value)); }
    catch (e) { setStatus($('txStatus'), '⚠️ ' + e.message, 'bad'); }
  });
  $('sosBtn').addEventListener('click', async () => {
    if (sosOn) { stopTransmit(); setStatus($('txStatus'), 'SOS beacon stopped.'); return; }
    sosOn = true; $('sosBtn').classList.add('active');
    setStatus($('txStatus'), '🚨 SOS beacon repeating — tap again to stop.', 'bad');
    while (sosOn) {
      try { await sendText('HELP', Number($('ttlSelect').value)); } catch { break; }
      if (sosOn) await new Promise((r) => setTimeout(r, 2000));
    }
    $('sosBtn').classList.remove('active');
  });
  $('volume').addEventListener('input', () => { $('volumeVal').textContent = $('volume').value + '%'; });

  /* ============================= 4. RECEIVER ============================== */
  /**
   * Band energy around a target frequency from the AnalyserNode spectrum.
   * fftSize 2048 → bin width ≈ 23 Hz at 48 kHz, so ±1 bin ≈ ±35 Hz window.
   */
  const freqData = new Float32Array(1024);
  function bandEnergy(targetHz) {
    if (!analyser) return 0;
    analyser.getFloatFrequencyData(freqData);
    const binHz = audioCtx.sampleRate / analyser.fftSize;
    const center = Math.round(targetHz / binHz);
    let sum = 0, count = 0;
    for (let b = center - 1; b <= center + 1; b++) {
      if (b >= 0 && b < freqData.length) { sum += Math.pow(10, freqData[b] / 10); count++; }
    }
    return count ? sum / count : 0;
  }
  const energies = () => ({
    zero: bandEnergy(CONFIG.FREQ_ZERO),
    preamble: bandEnergy(CONFIG.FREQ_PREAMBLE),
    one: bandEnergy(CONFIG.FREQ_ONE),
  });
  /* Rolling noise floor (median-ish via slow EMA of the quietest band). */
  let noiseFloor = 1e-9;
  function updateMeters(e) {
    const signal = Math.max(e.zero, e.preamble, e.one);
    noiseFloor = Math.min(noiseFloor * 1.02 + 1e-12, Math.min(e.zero, e.one) || noiseFloor);
    const db = (v) => (10 * Math.log10(Math.max(v, 1e-12))).toFixed(0);
    $('signalDb').textContent = db(signal) + ' dB';
    $('snrDb').textContent = Math.max(0, db(signal) - db(noiseFloor)) + ' dB';
  }

  /* Live 3-bar spectrum so judges can SEE the lock happen. */
  function drawSpectrum(e) {
    const cv = $('spectrum'), g = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    g.clearRect(0, 0, W, H);
    g.strokeStyle = 'rgba(255,255,255,.07)';
    for (let i = 1; i < 4; i++) { g.beginPath(); g.moveTo(0, H * i / 4); g.lineTo(W, H * i / 4); g.stroke(); }
    const bars = [
      { v: e.zero, label: '1200', color: '#38bdf8' },
      { v: e.preamble, label: '1600', color: '#facc15' },
      { v: e.one, label: '2000', color: '#4ade80' },
    ];
    const bw = W / 5;
    bars.forEach((bar, i) => {
      const level = Math.max(0, Math.min(1, (10 * Math.log10(Math.max(bar.v, 1e-12)) + 95) / 55));
      const h = Math.max(4, level * (H - 46));
      const x = bw * (i * 1.5 + 0.55);
      const grad = g.createLinearGradient(0, H - 26 - h, 0, H - 26);
      grad.addColorStop(0, bar.color); grad.addColorStop(1, bar.color + '22');
      g.fillStyle = grad;
      g.beginPath(); g.roundRect(x, H - 26 - h, bw * 0.9, h, 8); g.fill();
      g.fillStyle = '#e5e7eb'; g.font = '700 17px system-ui'; g.textAlign = 'center';
      g.fillText(bar.label, x + bw * 0.45, H - 6);
      if (level > 0.55) { g.fillStyle = bar.color; g.beginPath(); g.arc(x + bw * 0.45, H - 40 - h, 5, 0, 7); g.fill(); }
    });
  }

  /**
   * Receiver state machine:
   *   IDLE ──(1600 Hz dominant ≥ ~220 ms)──▶ LOCKED ──(preamble ends)──▶
   *   sample each bit at the CENTER of its window, header first (3 bytes),
   *   then exactly (length + 1 CRC) more bytes. CRC gates everything.
   */
  let rxState = 'IDLE', preambleHits = 0, sampling = false;
  function setLock(state) { rxState = state; $('lockState').textContent = state; }

  async function sampleBits(count) {
    const bits = []; let confidence = 0;
    for (let i = 0; i < count; i++) {
      await new Promise((r) => setTimeout(r, i === 0 ? bitMs() / 2 : bitMs()));
      const e = energies();
      bits.push(e.one > e.zero ? 1 : 0);
      const hi = Math.max(e.one, e.zero), lo = Math.min(e.one, e.zero);
      confidence += hi / (hi + lo + 1e-12);
    }
    return { bits, confidence: count ? confidence / count : 0 };
  }

  async function receivePacket() {
    sampling = true; setLock('RECEIVING');
    try {
      const head = await sampleBits(24);                    // id + ttl + length
      const [id, ttl, len] = bitsToBytes(head.bits);
      if (len === 0 || len > CONFIG.MAX_PAYLOAD_BYTES) {
        throw Object.assign(new Error(`BAD_LENGTH len=${len}`), { id });
      }
      const rest = await sampleBits((len + 1) * 8);          // payload + CRC
      const bytes = Uint8Array.from([...bitsToBytes(head.bits), ...bitsToBytes(rest.bits)]);
      const packet = decodePacket(bytes);                    // throws on CRC fail
      packet.confidence = Math.round(((head.confidence + rest.confidence) / 2) * 100);
      onValidPacket(packet);
    } catch (err) {
      stats.errors++; renderStats();
      addLog({ error: true, text: `⚠️ Rejected packet — ${err.message}. Likely noise; move closer / use Slow mode.`, meta: [`ID ${err.id ?? '?'}`, timeNow()] });
      setStatus($('rxStatus'), `❌ CRC/length check failed (${err.message}) — message discarded.`, 'bad');
    } finally {
      sampling = false; preambleHits = 0; setLock(micStream ? 'LISTENING' : 'IDLE');
    }
  }

  function pollReceiver() {
    if (!analyser) return;
    const e = energies();
    drawSpectrum(e); updateMeters(e);
    if (sampling || transmitting) return;                    // ignore our own TX
    const dominant = e.preamble > 2.2 * Math.max(e.zero, e.one)
      && e.preamble > noiseFloor * 30;
    if (rxState === 'LISTENING' || rxState === 'IDLE') {
      if (dominant) {
        preambleHits++;
        if (preambleHits >= 11) setLock('LOCKED');           // ~220 ms of preamble
      } else preambleHits = 0;
    } else if (rxState === 'LOCKED' && !dominant) {
      receivePacket();                                       // preamble just ended
    }
  }

  async function toggleMic() {
    if (micStream) {
      micStream.getTracks().forEach((t) => t.stop());
      micStream = null; analyser = null;
      clearInterval(rxTimer); setLock('IDLE');
      $('micBtn').classList.remove('listening');
      $('micBtn').innerHTML = `🎧 <span>${I18N[lang].micBtn}</span>`;
      setStatus($('rxStatus'), 'Microphone off.');
      refreshBadges(); return;
    }
    try {
      const ctx = ensureAudio();
      micStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const source = ctx.createMediaStreamSource(micStream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.35;
      source.connect(analyser);
      rxTimer = setInterval(pollReceiver, 20);
      setLock('LISTENING');
      $('micBtn').classList.add('listening');
      $('micBtn').innerHTML = `⏹ <span>${I18N[lang].micStop}</span>`;
      setStatus($('rxStatus'), '🎧 Listening for 1600 Hz preamble…', 'good');
    } catch (err) {
      setStatus($('rxStatus'), '🎙️ Microphone blocked — allow mic access (HTTPS or localhost required).', 'bad');
    }
    refreshBadges();
  }
  $('micBtn').addEventListener('click', toggleMic);

  /* ====================== 5. LOG, FEED, RELAY, BRIDGE ===================== */
  const timeNow = () => new Date().toLocaleTimeString([], { hour12: false });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function addLog({ text, meta = [], error = false }) {
    $('logEmpty').style.display = 'none';
    const li = document.createElement('li');
    if (error) li.className = 'error';
    li.innerHTML = `<div class="msg">${esc(text)}</div>
      <div class="meta">${meta.map((m) => `<span class="pill">${esc(m)}</span>`).join('')}</div>`;
    $('logList').prepend(li);
  }

  function renderFeed() {
    const items = [...feedItems.values()]
      .sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt)).slice(0, 60);
    $('feedEmpty').style.display = items.length ? 'none' : '';
    $('feedList').innerHTML = items.map((m) => `
      <li class="${m.status === 'synced' ? 'synced' : 'pending'}">
        <div class="msg">${esc(m.text)}</div>
        <div class="meta">
          <span class="pill hops">TTL/hops ${esc(m.ttl)}</span>
          <span class="pill ${m.status === 'synced' ? 'synced' : 'pending'}">
            ${m.status === 'synced' ? '☁️ Synced' : '⏳ Pending Sync'}</span>
          <span class="pill">#${esc(m.packetId)}</span>
          <span>${esc(new Date(m.receivedAt).toLocaleString())}</span>
        </div>
      </li>`).join('');
    renderStats();
  }

  /** A CRC-valid packet arrived: alert, log, queue for bridge, maybe relay. */
  async function onValidPacket(packet) {
    const bid = bridgeMessageId(packet);
    const duplicate = seenIds.has(bid);
    seenIds.add(bid);
    stats.received++; renderStats();
    if (navigator.vibrate) navigator.vibrate([120, 60, 120]);
    $('flash').classList.add('on');
    setTimeout(() => $('flash').classList.remove('on'), 450);
    addLog({
      text: packet.text,
      meta: [`ID ${packet.id}`, `TTL ${packet.ttl}`, `CRC ✓`, `conf ${packet.confidence ?? '—'}%`,
             duplicate ? 'duplicate — ignored' : 'new', timeNow()],
    });
    setStatus($('rxStatus'), `✅ Verified message #${packet.id}: “${packet.text}”`, 'good');
    if (duplicate) return;                       // never re-bridge / re-relay twice

    /* Store-and-forward: persist first, upload whenever a network exists. */
    const record = {
      messageId: bid, packetId: packet.id, text: packet.text, ttl: packet.ttl,
      receivedAt: new Date().toISOString(), status: 'pending',
    };
    if (!queue.some((q) => q.messageId === bid)) { queue.push(record); store.set('queue', queue); }
    feedItems.set(bid, record); renderFeed();
    syncQueue();

    /* Mesh relay: one re-broadcast, TTL decremented, after a short delay. */
    if ($('relayToggle').checked && packet.ttl > 0 && !transmitting) {
      setStatus($('rxStatus'), `🔁 Relaying #${packet.id} in ${CONFIG.RELAY_DELAY_MS} ms (TTL ${packet.ttl} → ${packet.ttl - 1})…`);
      await new Promise((r) => setTimeout(r, CONFIG.RELAY_DELAY_MS));
      const relayBytes = encodePacket(packet.text, { id: packet.id, ttl: packet.ttl - 1 });
      await transmitPacket(relayBytes);
      stats.relayed++; renderStats();
      setStatus($('rxStatus'), `🔁 Relayed #${packet.id} with TTL ${packet.ttl - 1}.`, 'good');
    }
  }

  /* ---- Acoustic-to-Cloud bridge + store-and-forward sync ---- */
  let syncing = false;
  async function syncQueue() {
    if (syncing || !bridgeOn() || !navigator.onLine || !queue.length) { renderStats(); return; }
    const base = serverBase();
    if (!base) { setStatus($('bridgeStatus'), '⚠️ Set a bridge server URL first.', 'bad'); return; }
    syncing = true;
    try {
      for (const record of [...queue]) {
        const res = await fetch(base + '/api/messages', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(record),
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();           // {stored} or {duplicate:true}
        queue = queue.filter((q) => q.messageId !== record.messageId);
        store.set('queue', queue);
        const item = feedItems.get(record.messageId) || record;
        item.status = 'synced'; feedItems.set(record.messageId, item);
        stats.synced++;
        setStatus($('bridgeStatus'),
          data.duplicate ? `☁️ #${record.packetId} already on server (deduped).`
                         : `☁️ Synced #${record.packetId} to server.`, 'good');
        renderFeed();
      }
    } catch (err) {
      setStatus($('bridgeStatus'), `⏳ ${queue.length} message(s) queued — will retry when online. (${err.message})`, 'bad');
    } finally { syncing = false; renderStats(); refreshBadges(); }
  }
  $('syncBtn').addEventListener('click', syncQueue);
  window.addEventListener('online', () => { refreshBadges(); syncQueue(); connectFeed(); });
  window.addEventListener('offline', refreshBadges);
  setInterval(syncQueue, 15000);                 // periodic retry safety net

  /* ---- Live incident feed over Server-Sent Events ---- */
  function connectFeed() {
    if (eventSource) { eventSource.close(); eventSource = null; }
    $('feedDot').className = 'dot';
    if (!bridgeOn() || !navigator.onLine || !serverBase()) return;
    const base = serverBase();
    fetch(base + '/api/messages').then((r) => r.json()).then(({ messages = [] }) => {
      for (const m of messages) feedItems.set(m.messageId, { ...m, status: 'synced' });
      renderFeed();
    }).catch(() => { /* feed still works from local queue */ });
    eventSource = new EventSource(base + '/api/stream');
    eventSource.onopen = () => { $('feedDot').className = 'dot on'; };
    eventSource.onerror = () => { $('feedDot').className = 'dot'; };
    eventSource.onmessage = (ev) => {
      try {
        const m = JSON.parse(ev.data);
        if (m && m.messageId) { feedItems.set(m.messageId, { ...m, status: 'synced' }); renderFeed(); }
      } catch { /* heartbeat comments are not JSON */ }
    };
  }

  /* ---- settings persistence ---- */
  for (const id of ['relayToggle', 'bridgeToggle', 'serverUrl', 'bitDuration', 'ttlSelect']) {
    const el = $(id);
    const saved = store.get('set:' + id, null);
    if (saved !== null) { if (el.type === 'checkbox') el.checked = saved; else el.value = saved; }
    el.addEventListener('change', () => {
      store.set('set:' + id, el.type === 'checkbox' ? el.checked : el.value);
      refreshBadges();
      if (id === 'bridgeToggle' || id === 'serverUrl') { connectFeed(); syncQueue(); }
    });
  }

  /* ---- self-test + export ---- */
  $('selfTestBtn').addEventListener('click', () => {
    const cases = ['HELP', 'SAFE', 'محتاج مساعدة عاجلة', 'x'.repeat(48), '🚨 SOS 123'];
    const results = cases.map((text) => {
      try {
        const back = decodePacket(bitsToBytes(bytesToBits(encodePacket(text, { id: 7, ttl: 2 }))));
        return `${back.text === text ? '✅' : '❌'} ${utf8Length(text)}B “${text.slice(0, 18)}”`;
      } catch (e) { return `❌ ${e.message}`; }
    });
    const tampered = encodePacket('HELP', { id: 1, ttl: 1 }); tampered[3] ^= 0xff;
    let crcCaught = false;
    try { decodePacket(tampered); } catch { crcCaught = true; }
    results.push(`${crcCaught ? '✅' : '❌'} CRC-8 catches corruption`);
    setStatus($('bridgeStatus'), '🧪 ' + results.join(' · '),
      results.every((r) => r.startsWith('✅')) ? 'good' : 'bad');
  });
  $('exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({
      exportedAt: new Date().toISOString(), stats,
      queue, feed: [...feedItems.values()],
    }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = 'ghostsignal-log.json'; a.click();
    URL.revokeObjectURL(a.href);
  });

  /* ============================ 6. HERO WAVE ============================== */
  (function heroWave() {
    const cv = $('heroWave'); if (!cv) return;
    const g = cv.getContext('2d');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let t = 0;
    function frame() {
      const W = cv.width, H = cv.height, mid = H * 0.58;
      g.clearRect(0, 0, W, H);
      const glow = g.createRadialGradient(W * 0.78, mid, 10, W * 0.78, mid, 420);
      glow.addColorStop(0, 'rgba(94,106,210,.35)'); glow.addColorStop(1, 'transparent');
      g.fillStyle = glow; g.fillRect(0, 0, W, H);
      const waves = [
        { amp: 74, len: 0.011, speed: 0.9, color: 'rgba(56,189,248,.85)', width: 2.4 },
        { amp: 52, len: 0.017, speed: -1.3, color: 'rgba(129,140,248,.75)', width: 2 },
        { amp: 96, len: 0.006, speed: 0.55, color: 'rgba(255,255,255,.35)', width: 1.4 },
        { amp: 34, len: 0.028, speed: 1.9, color: 'rgba(74,222,128,.55)', width: 1.6 },
      ];
      for (const w of waves) {
        g.beginPath();
        for (let x = 0; x <= W; x += 4) {
          const envelope = Math.sin((x / W) * Math.PI) ** 1.4;   // fade at edges
          const y = mid + Math.sin(x * w.len + t * w.speed) * w.amp * envelope
                        + Math.sin(x * w.len * 2.7 - t * w.speed * 1.6) * w.amp * 0.22 * envelope;
          x === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
        }
        g.strokeStyle = w.color; g.lineWidth = w.width;
        g.shadowColor = w.color; g.shadowBlur = 14; g.stroke(); g.shadowBlur = 0;
      }
      /* travelling pulse dot = the packet riding the wave */
      const px = ((t * 90) % (W + 120)) - 60;
      const py = mid + Math.sin(px * 0.011 + t * 0.9) * 74 * Math.sin((px / W) * Math.PI) ** 1.4;
      g.fillStyle = '#fff'; g.shadowColor = '#38bdf8'; g.shadowBlur = 22;
      g.beginPath(); g.arc(px, py, 4.5, 0, 7); g.fill(); g.shadowBlur = 0;
      t += 0.016;
      if (!reduced && !document.hidden) requestAnimationFrame(frame);
      else if (!reduced) setTimeout(() => requestAnimationFrame(frame), 400);
    }
    frame();
  })();

  /* ================================ INIT ================================== */
  applyLang(); refreshCounter(); refreshBadges(); renderStats();
  for (const record of queue) feedItems.set(record.messageId, record);  // pending from last session
  renderFeed(); connectFeed(); syncQueue();
  drawSpectrum({ zero: 0, preamble: 0, one: 0 });
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* offline cache is progressive */ });
  }
}
