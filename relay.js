// Phone remote over the internet (relay): works when the phone cannot reach the computer directly,
// e.g. campus Wi-Fi that isolates devices, the computer on wired LAN, or the phone on 4G/5G.
'use strict';
const { BROKERS, Mqtt, Box, newSecret, parseSecret } = require('./relay-core');

const PAGE = 'https://wudcc-web.github.io/studio-player/remote/';
const DYN_MS = 400;          // live state at most ~2.5 times per second (the phone animates in between)
const PHONE_TTL = 35000;     // a phone that has not said hello for this long is counted as gone

function createRelay({ onCommand, onClients, onStatus, brokers }) {
  const LIST = brokers && brokers.length ? brokers : BROKERS;
  let secret = '', room = '', box = null, client = null, broker = -1, status = 'off', running = false, retryT = null, retryN = 0;
  let snapshot = {}, pending = null, flushT = null;
  const phones = new Map(), seen = new Map();
  const topicA = () => `mrjomsp/${room}/a`, topicP = () => `mrjomsp/${room}/p`;
  const setStatus = (s) => { status = s; try { onStatus && onStatus(s); } catch (e) {} };
  const count = () => { const now = Date.now(); for (const [k, t] of phones) if (now - t > PHONE_TTL) phones.delete(k); return phones.size; };
  let lastCount = 0;
  const notify = () => { const n = count(); if (n !== lastCount) { lastCount = n; try { onClients && onClients(n); } catch (e) {} } };
  const sweep = setInterval(notify, 5000);

  async function send(obj) { if (!client || !box) return; try { client.publish(topicA(), await box.seal(obj)); } catch (e) {} }

  async function onMessage(topic, bytes) {
    if (topic !== topicP() || !box) return;
    let m;
    try { m = await box.open(bytes); } catch (e) { return; } // not ours / wrong key
    if (!m || typeof m !== 'object') return;
    const now = Date.now();
    if (typeof m.ts !== 'number' || Math.abs(now - m.ts) > 10 * 60000) return;
    if (m.n) { if (seen.has(m.n)) return; seen.set(m.n, now); if (seen.size > 2000) for (const [k, t] of seen) if (now - t > 11 * 60000) seen.delete(k); }
    const id = String(m.id || '').slice(0, 40);
    if (m.t === 'hello' && id) {
      const isNew = !phones.has(id);
      phones.set(id, now);
      if (isNew || m.full) send({ t: 's', d: { ...snapshot, at: Date.now() } }); else send({ t: 'k' });
      notify();
    } else if (m.t === 'bye' && id) { phones.delete(id); notify(); }
    else if (m.t === 'cmd' && m.c && typeof m.c.cmd === 'string') { if (id) phones.set(id, now); try { onCommand(m.c); } catch (e) {} }
  }

  async function connect() {
    clearTimeout(retryT);
    if (!running) return;
    setStatus('connecting');
    const order = broker >= 0 ? [broker, ...LIST.map((_, i) => i).filter((i) => i !== broker)] : LIST.map((_, i) => i);
    for (const i of order) {
      if (!running) return;
      const c = new Mqtt(LIST[i], { onMessage, onState: (s) => { if (s === 'down' && c === client) { client = null; setStatus('connecting'); retryT = setTimeout(connect, 1500); } } });
      c.subscribe(topicP());
      try {
        await c.connect();
        if (!running) { c.close(); return; }
        client = c; broker = i; retryN = 0; setStatus('up');
        send({ t: 's', d: { ...snapshot, at: Date.now() } });
        return;
      } catch (e) { try { c.close(); } catch (x) {} }
    }
    setStatus('error');
    retryT = setTimeout(connect, Math.min(30000, 3000 * ++retryN));
  }

  function flush() { flushT = null; if (pending) { const d = pending; pending = null; send({ t: 's', d }); } }

  return {
    async start(sec) {
      if (running) return this.info();
      try { parseSecret(sec); secret = sec; } catch (e) { secret = newSecret(); }
      const p = parseSecret(secret); room = p.room; box = await Box.create(p.key);
      running = true;
      await Promise.race([connect(), new Promise((r) => setTimeout(r, 15000))]);
      return this.info();
    },
    stop() {
      running = false; clearTimeout(retryT); clearTimeout(flushT); pending = null;
      if (client) { client.close(); client = null; }
      phones.clear(); notify(); setStatus('off');
    },
    async renew() { const was = running; this.stop(); secret = newSecret(); if (was) await this.start(secret); return secret; },
    get secret() { return secret; },
    clients: count,
    info() {
      return { status, secret, broker, brokerUrl: broker >= 0 ? LIST[broker] : '', link: secret ? `${PAGE}#s=${secret}&b=${Math.max(0, broker)}` : '' };
    },
    push(state) {
      snapshot = { ...snapshot, ...state };
      if (!count() || status !== 'up') return;
      pending = { ...(pending || {}), ...state };
      if (state.list || state.playlists) { clearTimeout(flushT); flush(); }
      else if (!flushT) flushT = setTimeout(flush, DYN_MS);
    },
    dispose() { this.stop(); clearInterval(sweep); }
  };
}

module.exports = { createRelay, PAGE };
