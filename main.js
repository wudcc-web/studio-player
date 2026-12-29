// Studio Player — native desktop shell (Electron)
const { app, BrowserWindow, Menu, dialog, shell, screen, ipcMain, net } = require('electron');
const { autoUpdater } = require('electron-updater');
const pkg = require('./package.json');
const pub = (pkg.build && pkg.build.publish && pkg.build.publish[0]) || {};
const RELEASES = `https://github.com/${pub.owner}/${pub.repo}/releases`;
const isMac = process.platform === 'darwin';
const MOD = isMac ? 'Cmd' : 'Ctrl';
const path = require('path');
const fs = require('fs');
const { createRemote } = require('./remote');
const { createRelay } = require('./relay');
const qrcode = require('qrcode-generator');
const { createDownloader } = require('./downloader');

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.setAppUserModelId('com.studioplayer.app');

if (!app.requestSingleInstanceLock()) { app.quit(); }

const BASE_W = 1440, BASE_H = 860;
const HEADER_H = 56, HEADER_BG = '#12171f';            // must match the page header           // design size: zoom 100%
const cfgFile = () => path.join(app.getPath('userData'), 'window.json');
let cfg = { autoScale: true, userZoom: 1 };
let win = null, allowClose = false;

function loadCfg() { try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(cfgFile(), 'utf8')) }; } catch (e) {} }
function saveCfg() {
  try {
    if (win && !win.isDestroyed()) { cfg.maximized = win.isMaximized(); if (!cfg.maximized && !win.isFullScreen()) cfg.bounds = win.getBounds(); }
    fs.writeFileSync(cfgFile(), JSON.stringify(cfg));
  } catch (e) {}
}

// Scale the whole interface with the window so everything stays visible without scrolling
function applyZoom() {
  if (!win || win.isDestroyed()) return;
  const [w, h] = win.getContentSize();
  let z = 1;
  if (cfg.autoScale) z = Math.min(w / BASE_W, h / BASE_H);
  z = Math.max(0.72, Math.min(1.8, z * (cfg.userZoom || 1)));
  const zf = Math.round(z * 100) / 100;
  win.webContents.setZoomFactor(zf);
  // keep the caption buttons the same height as the (zoomed) header, and tell the page the zoom
  if (!isMac && win.setTitleBarOverlay) { try { win.setTitleBarOverlay({ color: HEADER_BG, symbolColor: '#c9d3de', height: Math.round(HEADER_H * zf) }); } catch (e) {} }
  win.webContents.executeJavaScript(`document.documentElement.style.setProperty('--zf','${zf}')`).catch(() => {});
}
let zt = null;
const zoomSoon = () => { clearTimeout(zt); zt = setTimeout(applyZoom, 60); };

function stepZoom(d) { cfg.userZoom = d === 0 ? 1 : Math.max(0.5, Math.min(2, (cfg.userZoom || 1) * (d > 0 ? 1.1 : 1 / 1.1))); applyZoom(); saveCfg(); buildMenu(); }

const SITE = `https://${pub.owner}.github.io/${pub.repo}/`;
const pageClick = (sel) => { if (win && !win.isDestroyed()) win.webContents.executeJavaScript(`document.querySelector('${sel}')?.click()`).catch(() => {}); };
function about() { dialog.showMessageBox(win, { type: 'info', title: 'MR.JOM Studio Player', message: 'MR.JOM Studio Player ' + app.getVersion(), detail: 'ระบบเล่นเสียงและวิดีโอสำหรับงานพิธีการ งานแสดง และงานถ่ายทอด\n' + SITE }); }

function buildMenu() {
  const tpl = [
    ...(isMac ? [{ label: 'Studio Player', submenu: [
      { label: 'เกี่ยวกับ MR.JOM Studio Player', click: about },
      { label: 'ตรวจสอบการอัปเดต…', click: () => checkUpdate(true) },
      { type: 'separator' },
      { label: 'ซ่อน Studio Player', role: 'hide' }, { label: 'ซ่อนแอปอื่น', role: 'hideOthers' }, { label: 'แสดงทั้งหมด', role: 'unhide' },
      { type: 'separator' },
      { label: 'ออกจาก Studio Player', role: 'quit' } ] }] : []),
    { label: 'ไฟล์', submenu: [
      { label: 'ดาวน์โหลดจากลิงก์…', accelerator: 'CmdOrCtrl+L', click: () => pageClick('#bDl') },
      { label: 'รีโมตมือถือ…', click: () => pageClick('#bRemote') },
      { label: 'เปิดโฟลเดอร์ไฟล์ที่ดาวน์โหลด', click: () => { const d = path.join(app.getPath('downloads'), 'MR.JOM Studio Player'); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); } },
      { type: 'separator' },
      { label: 'โหลดหน้าต่างใหม่', accelerator: 'CmdOrCtrl+R', click: () => win && win.reload() },
      ...(isMac ? [{ type: 'separator' }, { label: 'ปิดหน้าต่าง', role: 'close' }] : [{ type: 'separator' }, { label: 'ออกจากโปรแกรม', accelerator: 'Alt+F4', role: 'quit' }]) ] },
    { label: 'แก้ไข', submenu: [
      { label: 'เลิกทำ', role: 'undo' }, { label: 'ทำซ้ำ', role: 'redo' }, { type: 'separator' },
      { label: 'ตัด', role: 'cut' }, { label: 'คัดลอก', role: 'copy' }, { label: 'วาง', role: 'paste' }, { label: 'เลือกทั้งหมด', role: 'selectAll' } ] },
    { label: 'มุมมอง', submenu: [
      { label: 'ปรับขนาดตามหน้าต่างอัตโนมัติ', type: 'checkbox', checked: !!cfg.autoScale, click: (m) => { cfg.autoScale = m.checked; applyZoom(); saveCfg(); } },
      { label: 'ขยายตัวอักษร/ส่วนต่างๆ', accelerator: 'CmdOrCtrl+=', click: () => stepZoom(1) },
      { label: 'ย่อตัวอักษร/ส่วนต่างๆ', accelerator: 'CmdOrCtrl+-', click: () => stepZoom(-1) },
      { label: 'ขนาดปกติ', accelerator: 'CmdOrCtrl+0', click: () => stepZoom(0) },
      { type: 'separator' },
      { label: 'เต็มจอ', accelerator: isMac ? 'Ctrl+Cmd+F' : 'F11', click: () => win && win.setFullScreen(!win.isFullScreen()) },
      { label: 'อยู่บนสุดเสมอ', type: 'checkbox', checked: !!cfg.onTop, click: (m) => { cfg.onTop = m.checked; win.setAlwaysOnTop(m.checked); saveCfg(); } },
      { type: 'separator' },
      { label: 'เครื่องมือนักพัฒนา', accelerator: isMac ? 'Alt+Cmd+I' : 'Ctrl+Shift+I', click: () => win && win.webContents.toggleDevTools() } ] },
    { label: 'ช่วยเหลือ', submenu: [
      { label: 'คีย์ลัด', click: () => dialog.showMessageBox(win, { type: 'info', title: 'คีย์ลัด', message: 'คีย์ลัด MR.JOM Studio Player',
        detail: 'Space เล่น/พัก · S หยุด · N ถัดไป · P ก่อนหน้า\n←/→ เลื่อน 5 วิ (Shift = 30 วิ) · ↑/↓ ระดับเสียง · M ปิดเสียง\nI ตั้ง In · O ตั้ง Out · V พรีวิวช่วง · Enter เล่นเพลงที่เลือก\nF เต็มจอวิดีโอ · ' + (isMac ? 'Ctrl+Cmd+F' : 'F11') + ' เต็มจอแอป · ' + MOD + ' +/− ขยาย/ย่อ · ' + MOD + ' 0 ขนาดปกติ' }) },
      { label: 'ตรวจสอบการอัปเดต…', click: () => checkUpdate(true) },
      { label: 'หน้าดาวน์โหลด', click: () => shell.openExternal(SITE) },
      { type: 'separator' },
      { label: 'เกี่ยวกับ', click: about } ] }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
}

function createWindow() {
  loadCfg();
  const wa = screen.getPrimaryDisplay().workAreaSize;
  const b = cfg.bounds || { width: Math.min(1440, wa.width), height: Math.min(900, wa.height) };
  win = new BrowserWindow({
    ...b, minWidth: 900, minHeight: 560, show: false,
    title: 'MR.JOM Studio Player', backgroundColor: '#0c0f14', autoHideMenuBar: true,
    // one-piece window: the app's own header is the title bar (native caption buttons drawn inside it)
    ...(isMac ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 20 } }
              : { titleBarStyle: 'hidden', titleBarOverlay: { color: HEADER_BG, symbolColor: '#c9d3de', height: HEADER_H } }),
    icon: path.join(__dirname, 'app', 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, spellcheck: false }
  });
  if (cfg.maximized) win.maximize();
  if (cfg.onTop) win.setAlwaysOnTop(true);
  buildMenu();
  win.loadFile(path.join(__dirname, 'app', 'index.html'));
  win.once('ready-to-show', () => { applyZoom(); win.show(); });
  win.webContents.on('did-finish-load', () => { applyZoom(); if (upd.state !== 'idle') sendUpd({}); });
  ['resize', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen'].forEach(ev => win.on(ev, zoomSoon));
  ['resize', 'move'].forEach(ev => win.on(ev, () => { clearTimeout(win._st); win._st = setTimeout(saveCfg, 400); }));
  // Ctrl + mouse wheel adjusts scale too
  win.webContents.on('zoom-changed', (e, dir) => stepZoom(dir === 'in' ? 1 : -1));
  // open external links in the default browser, never inside the app
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/.test(url)) shell.openExternal(url); } });
  // guard against closing the window by accident while something is on air
  win.on('close', async (e) => {
    saveCfg();
    if (allowClose) return;
    e.preventDefault();
    let playing = false;
    try { playing = await win.webContents.executeJavaScript("document.querySelector('#stateLbl')?.textContent==='กำลังเล่น'"); } catch (err) {}
    if (playing) {
      const r = await dialog.showMessageBox(win, { type: 'warning', buttons: ['ยกเลิก', 'ปิดโปรแกรม'], defaultId: 0, cancelId: 0, title: 'กำลังเล่นอยู่', message: 'ขณะนี้กำลังเล่นเสียงอยู่ ต้องการปิดโปรแกรมหรือไม่', detail: 'เสียงที่กำลังออกอากาศจะหยุดทันที' });
      if (r.response !== 1) return;
    }
    try { await win.webContents.executeJavaScript("dispatchEvent(new Event('pagehide'));true"); } catch (err) {}
    allowClose = true; win.close();
  });
}

// ---------- auto-update from GitHub Releases ----------
let upd = { state: 'idle' }, manualCheck = false;
function sendUpd(s) { upd = { ...upd, ...s }; if (win && !win.isDestroyed()) win.webContents.send('update:status', upd); }
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return false; };
async function macCheck(manual) {
  try {
    const r = await net.fetch(`https://api.github.com/repos/${pub.owner}/${pub.repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'StudioPlayer' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json(), v = String(j.tag_name || '').replace(/^v/, ''), dmg = (j.assets || []).find(a => /\.dmg$/i.test(a.name));
    if (v && dmg && newer(v, app.getVersion())) {
      sendUpd({ state: 'manual', version: v, url: dmg.browser_download_url });
      if (manual) installUpdate();
    } else {
      sendUpd({ state: 'latest' });
      if (manual) dialog.showMessageBox(win, { type: 'info', title: 'อัปเดต', message: 'คุณใช้เวอร์ชันล่าสุดแล้ว', detail: 'เวอร์ชัน ' + app.getVersion() });
    }
  } catch (e) {
    if (manual) dialog.showMessageBox(win, { type: 'warning', title: 'อัปเดต', message: 'ตรวจสอบการอัปเดตไม่สำเร็จ', detail: 'ตรวจสอบการเชื่อมต่ออินเทอร์เน็ต หรือดาวน์โหลดเองได้ที่\n' + SITE });
  }
}
function setupUpdater() {
  if (isMac) { setTimeout(() => checkUpdate(false), 8000); setInterval(() => checkUpdate(false), 4 * 3600 * 1000); return; }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('checking-for-update', () => sendUpd({ state: 'checking' }));
  autoUpdater.on('update-available', (i) => sendUpd({ state: 'downloading', version: i.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => sendUpd({ state: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-not-available', () => {
    sendUpd({ state: 'latest' });
    if (manualCheck) dialog.showMessageBox(win, { type: 'info', title: 'อัปเดต', message: 'คุณใช้เวอร์ชันล่าสุดแล้ว', detail: 'เวอร์ชัน ' + app.getVersion() });
    manualCheck = false;
  });
  autoUpdater.on('update-downloaded', (i) => { sendUpd({ state: 'ready', version: i.version }); manualCheck = false; });
  autoUpdater.on('error', (e) => {
    sendUpd({ state: 'error' });
    if (manualCheck) dialog.showMessageBox(win, { type: 'warning', title: 'อัปเดต', message: 'ตรวจสอบการอัปเดตไม่สำเร็จ', detail: 'ตรวจสอบการเชื่อมต่ออินเทอร์เน็ต หรือดาวน์โหลดเองได้ที่\n' + RELEASES });
    manualCheck = false;
  });
  setTimeout(() => checkUpdate(false), 8000);
  setInterval(() => checkUpdate(false), 4 * 3600 * 1000);
}
function checkUpdate(manual) {
  if (!app.isPackaged) { if (manual) dialog.showMessageBox(win, { type: 'info', message: 'โหมดพัฒนา: ไม่มีการตรวจสอบอัปเดต' }); return; }
  if (upd.state === 'ready') { if (manual) installUpdate(); return; }
  if (isMac) { if (upd.state === 'manual' && manual) return installUpdate(); return macCheck(manual); }
  manualCheck = manual;
  autoUpdater.checkForUpdates().catch(() => {});
}
async function installUpdate() {
  if (upd.state === 'manual') {
    const r = await dialog.showMessageBox(win, { type: 'info', buttons: ['ภายหลัง', 'ดาวน์โหลด'], defaultId: 1, cancelId: 0, title: 'มีเวอร์ชันใหม่',
      message: `MR.JOM Studio Player ${upd.version} พร้อมให้ดาวน์โหลด`, detail: 'เปิดไฟล์ .dmg ที่ดาวน์โหลด แล้วลาก Studio Player ไปแทนที่ในโฟลเดอร์ Applications\nคลังสื่อและเพลย์ลิสต์จะยังอยู่ครบถ้วน' });
    if (r.response === 1) shell.openExternal(upd.url);
    return;
  }
  if (upd.state !== 'ready') return;
  let playing = false;
  try { playing = await win.webContents.executeJavaScript("document.querySelector('#stateLbl')?.textContent==='กำลังเล่น'"); } catch (e) {}
  const r = await dialog.showMessageBox(win, { type: playing ? 'warning' : 'question', buttons: ['ภายหลัง', 'รีสตาร์ทและอัปเดต'], defaultId: playing ? 0 : 1, cancelId: 0,
    title: 'อัปเดตพร้อมติดตั้ง', message: `เวอร์ชัน ${upd.version} พร้อมติดตั้ง`,
    detail: (playing ? 'ขณะนี้กำลังเล่นเสียงอยู่ การรีสตาร์ทจะหยุดเสียงทันที\n' : '') + 'ถ้าเลือก "ภายหลัง" ระบบจะติดตั้งให้อัตโนมัติเมื่อปิดโปรแกรมครั้งถัดไป' });
  if (r.response !== 1) return;
  try { await win.webContents.executeJavaScript("dispatchEvent(new Event('pagehide'));true"); } catch (e) {}
  allowClose = true; autoUpdater.quitAndInstall(false, true);
}
ipcMain.handle('app:version', () => app.getVersion());
ipcMain.handle('app:menu', (e, pos) => { const m = Menu.getApplicationMenu(); if (m && win) m.popup({ window: win, ...(pos ? { x: Math.round(pos.x), y: Math.round(pos.y) } : {}) }); });
ipcMain.handle('update:check', () => checkUpdate(true));
ipcMain.handle('update:install', () => installUpdate());
ipcMain.handle('update:releases', () => shell.openExternal(SITE));

// ---------- phone remote: direct Wi-Fi (local server) + internet (encrypted relay) ----------
const toPage = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };
const qr = (text) => { const q = qrcode(0, 'M'); q.addData(text); q.make(); return 'data:image/svg+xml;base64,' + Buffer.from(q.createSvgTag({ cellSize: 6, margin: 3, scalable: true })).toString('base64'); };
let lanErr = '';
const sendClients = () => toPage('remote:clients', remote.clients() + relay.clients());
const remote = createRemote({
  pageFile: path.join(__dirname, 'app', 'remote.html'),
  onCommand: (c) => toPage('remote:cmd', c),
  onClients: sendClients
});
const relay = createRelay({
  brokers: process.env.SP_RELAY_BROKER ? [process.env.SP_RELAY_BROKER] : null,
  onCommand: (c) => toPage('remote:cmd', c),
  onClients: sendClients,
  onStatus: (st) => toPage('remote:relay', st)
});
let remoteOn = false;
function remoteInfo() {
  if (!remoteOn) return { running: false };
  const lan = remote.info(), rl = relay.info();
  return { running: true, clients: remote.clients() + relay.clients(), pin: lan.pin || cfg.remotePin,
    lan: lan.running ? { url: lan.url, urls: lan.urls, link: lan.link, qr: lan.qr } : { error: lanErr || 'เปิดการเชื่อมต่อผ่าน Wi-Fi ไม่สำเร็จ' },
    relay: { status: rl.status, link: rl.link, qr: rl.link ? qr(rl.link) : '' } };
}
async function remoteStart() {
  remoteOn = true; cfg.remote = true;
  try { const i = await remote.start(cfg.remotePin); cfg.remotePin = i.pin; lanErr = ''; } catch (e) { lanErr = String(e.message || e); }
  await relay.start(cfg.relaySecret); cfg.relaySecret = relay.secret;
  saveCfg();
  return remoteInfo();
}
ipcMain.handle('remote:start', async () => { try { return await remoteStart(); } catch (e) { return { running: false, error: String(e.message || e) }; } });
ipcMain.handle('remote:stop', () => { remoteOn = false; remote.stop(); relay.stop(); cfg.remote = false; saveCfg(); return { running: false }; });
ipcMain.handle('remote:info', () => remoteInfo());
ipcMain.handle('remote:newPin', async () => { if (remote.running()) cfg.remotePin = remote.newPin(); cfg.relaySecret = await relay.renew(); saveCfg(); sendClients(); return remoteInfo(); });
ipcMain.on('remote:state', (_e, s) => { if (s && typeof s === 'object') { remote.push(s); relay.push(s); } });

// ---------- download from a link ----------
let dl = null;
const downloader = () => dl || (dl = createDownloader({
  dataDir: app.getPath('userData'),
  outDir: path.join(app.getPath('downloads'), 'MR.JOM Studio Player'),
  fetchImpl: (u) => net.fetch(u, { headers: { 'User-Agent': 'StudioPlayer' } }),
  onProgress: (p) => toPage('dl:progress', p)
}));
ipcMain.handle('dl:start', (_e, o) => {
  const url = String(o && o.url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(url)) throw new Error('ลิงก์ไม่ถูกต้อง');
  return downloader().start({ url, mode: ['audio', 'best', 'compat'].includes(o.mode) ? o.mode : 'compat' });
});
ipcMain.handle('dl:cancel', (_e, id) => downloader().cancel(String(id)));
ipcMain.handle('dl:read', async (_e, file) => { const b = await downloader().readFile(String(file)); return new Uint8Array(b.buffer, b.byteOffset, b.byteLength); });
ipcMain.handle('dl:reveal', (_e, file) => { if (file) shell.showItemInFolder(String(file)); else { fs.mkdirSync(downloader().outDir, { recursive: true }); shell.openPath(downloader().outDir); } });

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.whenReady().then(() => { createWindow(); setupUpdater(); if (cfg.remote) remoteStart().catch(() => {}); });
app.on('before-quit', () => { try { remote.stop(); relay.dispose(); if (dl) dl.cancelAll(); } catch (e) {} });
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
