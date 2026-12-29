// Relay transport shared by the desktop app (Node/Electron main) and the phone page (browser).
// The phone and the computer both connect OUT to a public MQTT broker over secure WebSocket,
// so it works on any network (campus Wi-Fi with client isolation, wired LAN, 4G/5G).
// Every message is end-to-end encrypted (AES-256-GCM); the key travels only inside the QR code
// (URL fragment), never to any server.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RelayCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  // brokers on port 443 first: campus firewalls usually allow only 80/443
  const BROKERS = [
    'wss://mqtt.eclipseprojects.io:443/mqtt',
    'wss://broker.emqx.io:8084/mqtt',
    'wss://broker.hivemq.com:8884/mqtt',
    'wss://test.mosquitto.org:8081/mqtt'
  ];
  const te = new TextEncoder(), td = new TextDecoder();
  const C = globalThis.crypto;

  // ---------- tiny MQTT 3.1.1 client (QoS 0) over WebSocket ----------
  function varLen(n) { const o = []; do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 128; o.push(b); } while (n > 0); return o; }
  function str(s) { const b = te.encode(s); return [b.length >> 8, b.length & 255, ...b]; }
  function packet(type, body) { const h = [type, ...varLen(body.length)]; const out = new Uint8Array(h.length + body.length); out.set(h); out.set(body, h.length); return out; }

  class Mqtt {
    constructor(url, { onMessage, onState, timeout = 8000 } = {}) {
      this.url = url; this.onMessage = onMessage || (() => {}); this.onState = onState || (() => {});
      this.timeout = timeout; this.ws = null; this.subs = new Set(); this.pid = 1; this.buf = new Uint8Array(0);
      this.ready = false; this.closed = false; this.ping = null;
    }
    connect() {
      return new Promise((resolve, reject) => {
        let done = false;
        const fail = (e) => { if (!done) { done = true; reject(e instanceof Error ? e : new Error(String(e))); } try { this.ws && this.ws.close(); } catch (x) {} };
        const t = setTimeout(() => fail(new Error('timeout')), this.timeout);
        let ws;
        try { ws = new WebSocket(this.url, ['mqtt']); } catch (e) { clearTimeout(t); return fail(e); }
        this.ws = ws; ws.binaryType = 'arraybuffer';
        ws.onopen = () => {
          const id = 'sp' + Math.random().toString(36).slice(2, 12);
          const body = [...str('MQTT'), 4, 0x02, 0, 40, ...str(id)];
          ws.send(packet(0x10, body));
        };
        ws.onerror = () => fail(new Error('network'));
        ws.onclose = () => {
          clearTimeout(t); clearInterval(this.ping); const was = this.ready; this.ready = false;
          if (!done) fail(new Error('closed'));
          else if (was && !this.closed) this.onState('down');
        };
        ws.onmessage = (ev) => {
          const d = new Uint8Array(ev.data); const nb = new Uint8Array(this.buf.length + d.length); nb.set(this.buf); nb.set(d, this.buf.length); this.buf = nb;
          for (;;) {
            if (this.buf.length < 2) break;
            let mul = 1, len = 0, i = 1, b;
            do { if (i >= this.buf.length) return; b = this.buf[i++]; len += (b & 127) * mul; mul *= 128; } while (b & 128);
            if (this.buf.length < i + len) break;
            const type = this.buf[0], p = this.buf.subarray(i, i + len); this.buf = this.buf.slice(i + len);
            if ((type & 0xf0) === 0x20) { // CONNACK
              if (p[1] !== 0) { fail(new Error('refused ' + p[1])); return; }
              clearTimeout(t); this.ready = true; done = true;
              this.ping = setInterval(() => { try { ws.send(new Uint8Array([0xc0, 0])); } catch (e) {} }, 25000);
              for (const s of this.subs) this._sub(s);
              this.onState('up'); resolve(this);
            } else if ((type & 0xf0) === 0x30) { // PUBLISH (QoS 0)
              const tl = (p[0] << 8) | p[1], topic = td.decode(p.subarray(2, 2 + tl));
              let off = 2 + tl; if (type & 0x06) off += 2;
              try { this.onMessage(topic, p.slice(off)); } catch (e) {}
            }
          }
        };
      });
    }
    _sub(topic) { const id = this.pid++ & 0xffff || 1; this.ws.send(packet(0x82, [id >> 8, id & 255, ...str(topic), 0])); }
    subscribe(topic) { this.subs.add(topic); if (this.ready) this._sub(topic); }
    publish(topic, bytes) {
      if (!this.ready) return false;
      const t = str(topic), body = new Uint8Array(t.length + bytes.length); body.set(t); body.set(bytes, t.length);
      try { this.ws.send(packet(0x30, body)); return true; } catch (e) { return false; }
    }
    close() { this.closed = true; clearInterval(this.ping); try { this.ws && this.ws.send(new Uint8Array([0xe0, 0])); this.ws && this.ws.close(); } catch (e) {} }
  }

  // ---------- encoding / encryption ----------
  const b64u = (u8) => { let s = ''; u8.forEach((c) => (s += String.fromCharCode(c))); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = (s) => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; const b = atob(s); return Uint8Array.from(b, (c) => c.charCodeAt(0)); };
  const hex = (u8) => Array.from(u8, (b) => b.toString(16).padStart(2, '0')).join('');
  async function pipeThrough(u8, stream) { const r = new Response(new Blob([u8]).stream().pipeThrough(stream)); return new Uint8Array(await r.arrayBuffer()); }
  const canZip = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';

  class Box {
    constructor(key) { this.key = key; }
    static async create(keyBytes) { return new Box(await C.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt'])); }
    async seal(obj) {
      let plain = te.encode(JSON.stringify(obj)), flag = 0;
      if (canZip && plain.length > 2048) { plain = await pipeThrough(plain, new CompressionStream('gzip')); flag = 1; }
      const msg = new Uint8Array(plain.length + 1); msg[0] = flag; msg.set(plain, 1);
      const iv = C.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await C.subtle.encrypt({ name: 'AES-GCM', iv }, this.key, msg));
      const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12); return out;
    }
    async open(bytes) {
      const pt = new Uint8Array(await C.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, this.key, bytes.subarray(12)));
      let body = pt.subarray(1);
      if (pt[0] === 1) body = await pipeThrough(body, new DecompressionStream('gzip'));
      return JSON.parse(td.decode(body));
    }
  }

  // Pairing secret = room id (16 bytes) + AES key (32 bytes); kept together as one string in the QR
  function newSecret() { return b64u(C.getRandomValues(new Uint8Array(48))); }
  function parseSecret(s) { const b = unb64u(s); if (b.length !== 48) throw new Error('bad secret'); return { room: hex(b.subarray(0, 16)), key: b.slice(16) }; }

  return { BROKERS, Mqtt, Box, newSecret, parseSecret, b64u, unb64u };
});
