// Phone remote: a small web server on the local network.
// A phone on the same Wi-Fi opens the page, signs in with a 6-digit code,
// receives the player state as a live stream and sends control commands.
'use strict';
const http = require('http');
const os = require('os');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const qrcode = require('qrcode-generator');

const PORTS = [8765, 8766, 8767, 8768, 8769, 18765];
const COMMANDS = new Set(['toggle', 'play', 'pause', 'stop', 'next', 'prev', 'seek', 'nudge', 'vol', 'mute',
  'playItem', 'repeat', 'shuffle', 'view', 'sync', 'fadeStop']);

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      const virt = /vEthernet|VirtualBox|VMware|docker|utun|bridge|awdl|llw|Hyper-V|WSL/i.test(name);
      out.push({ address: a.address, name, score: (priv ? 2 : 0) + (virt ? -3 : 0) + (/^(en0|Wi-?Fi|wlan|Wireless)/i.test(name) ? 1 : 0) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

function createRemote({ pageFile, onCommand, onClients }) {
  let server = null, port = 0, pin = '';
  const clients = new Set();
  let snapshot = {}; // last full state, so a new phone gets everything at once
  const fails = new Map(); // ip -> { n, until }

  const page = () => { try { return fs.readFileSync(pageFile); } catch (e) { return Buffer.from('Remote page missing'); } };
  const ipOf = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  function authorized(req, url) {
    const ip = ipOf(req), f = fails.get(ip);
    if (f && f.until > Date.now()) return 'locked';
    const k = url.searchParams.get('k') || req.headers['x-key'] || '';
    const a = Buffer.from(String(k)), b = Buffer.from(pin);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) { fails.delete(ip); return 'ok'; }
    const n = (f ? f.n : 0) + 1;
    fails.set(ip, { n, until: n >= 8 ? Date.now() + 60000 : 0 });
    return 'bad';
  }
  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const notifyClients = () => { try { onClients && onClients(clients.size); } catch (e) {} };

  function handler(req, res) {
    let url;
    try { url = new URL(req.url, 'http://local'); } catch (e) { res.writeHead(400); return res.end(); }
    const p = url.pathname;
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
      return res.end(page());
    }
    if (req.method === 'GET' && p === '/icon.png') {
      try { res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=86400' }); return res.end(fs.readFileSync(path.join(path.dirname(pageFile), 'icon-192.png'))); }
      catch (e) { res.writeHead(404); return res.end(); }
    }
    if (!p.startsWith('/api/')) { res.writeHead(404); return res.end(); }
    const auth = authorized(req, url);
    if (auth === 'locked') return json(res, 429, { error: 'locked' });
    if (auth !== 'ok') return json(res, 401, { error: 'pin' });

    if (req.method === 'GET' && p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write('retry: 1500\n\n');
      res.write(`data: ${JSON.stringify(snapshot)}\n\n`);
      clients.add(res); notifyClients();
      const ka = setInterval(() => { try { res.write(': ka\n\n'); } catch (e) {} }, 15000);
      req.on('close', () => { clearInterval(ka); clients.delete(res); notifyClients(); });
      return;
    }
    if (req.method === 'GET' && p === '/api/check') return json(res, 200, { ok: true });
    if (req.method === 'POST' && p === '/api/cmd') {
      let body = '';
      req.on('data', (d) => { body += d; if (body.length > 4096) req.destroy(); });
      req.on('end', () => {
        let c;
        try { c = JSON.parse(body || '{}'); } catch (e) { return json(res, 400, { error: 'json' }); }
        if (!c || !COMMANDS.has(c.cmd)) return json(res, 400, { error: 'cmd' });
        const clean = { cmd: c.cmd };
        for (const k of ['t', 'd', 'v']) if (typeof c[k] === 'number' && isFinite(c[k])) clean[k] = c[k];
        for (const k of ['src', 'k']) if (typeof c[k] === 'string' && c[k].length < 80) clean[k] = c[k];
        try { onCommand(clean); } catch (e) {}
        json(res, 200, { ok: true });
      });
      return;
    }
    json(res, 404, { error: 'not found' });
  }

  function listen(i) {
    return new Promise((resolve, reject) => {
      if (i >= PORTS.length) return reject(new Error('ไม่มีพอร์ตว่างสำหรับรีโมต'));
      const s = http.createServer(handler);
      s.keepAliveTimeout = 5000;
      s.once('error', (e) => { if (e.code === 'EADDRINUSE' || e.code === 'EACCES') resolve(listen(i + 1)); else reject(e); });
      s.listen(PORTS[i], '0.0.0.0', () => { server = s; port = PORTS[i]; resolve(); });
    });
  }

  return {
    async start(usePin) {
      if (server) return this.info();
      pin = /^\d{6}$/.test(usePin || '') ? usePin : String(crypto.randomInt(0, 1e6)).padStart(6, '0');
      await listen(0);
      return this.info();
    },
    stop() {
      for (const c of clients) { try { c.end(); } catch (e) {} }
      clients.clear(); notifyClients();
      if (server) { try { server.close(); } catch (e) {} }
      server = null; port = 0;
    },
    newPin() { pin = String(crypto.randomInt(0, 1e6)).padStart(6, '0'); for (const c of clients) { try { c.end(); } catch (e) {} } clients.clear(); notifyClients(); return pin; },
    get pin() { return pin; },
    running: () => !!server,
    info() {
      if (!server) return { running: false };
      const addrs = lanAddresses();
      const urls = addrs.map((a) => ({ name: a.name, url: `http://${a.address}:${port}/` }));
      const main = urls[0] ? urls[0].url : `http://localhost:${port}/`;
      const link = `${main}#k=${pin}`;
      const q = qrcode(0, 'M'); q.addData(link); q.make();
      const svg = q.createSvgTag({ cellSize: 6, margin: 3, scalable: true });
      return { running: true, port, pin, url: main, link, urls, clients: clients.size, qr: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') };
    },
    push(state) {
      snapshot = { ...snapshot, ...state };
      if (!clients.size) return;
      const msg = `data: ${JSON.stringify(state)}\n\n`;
      for (const c of clients) { try { c.write(msg); } catch (e) {} }
    },
    clients: () => clients.size
  };
}

module.exports = { createRemote };
