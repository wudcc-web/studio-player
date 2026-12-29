// Download video or audio from a link (YouTube, Facebook, TikTok, Instagram, X and others)
// with yt-dlp + ffmpeg. The tools are fetched once into the app data folder on first use,
// so the installer stays small; yt-dlp keeps itself up to date.
'use strict';
const fs = require('fs');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const EXE = IS_WIN ? '.exe' : '';
const YT = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

function createDownloader({ dataDir, outDir, fetchImpl, onProgress }) {
  const BIN = path.join(dataDir, 'tools');
  const YTDLP = path.join(BIN, 'yt-dlp' + EXE);
  const FFMPEG = path.join(BIN, 'ffmpeg' + EXE);
  const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8', ELECTRON_RUN_AS_NODE: '1' };
  ENV.PATH = [BIN, process.env.PATH || ''].join(path.delimiter);
  const JS_RUNTIME = `node:${process.execPath}`; // Electron runs as Node for yt-dlp's YouTube signature solver
  const jobs = new Map();
  let setupP = null;

  const exists = (p) => fsp.stat(p).then(() => true, () => false);
  const emit = (j) => { try { onProgress({ id: j.id, status: j.status, stage: j.stage, percent: j.percent, speed: j.speed, eta: j.eta, title: j.title, file: j.file, error: j.error }); } catch (e) {} };
  function run(cmd, args, timeout = 120000) {
    return new Promise((resolve) => execFile(cmd, args, { env: ENV, timeout, windowsHide: true, maxBuffer: 32 << 20, encoding: 'utf8' },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: stdout || '', stderr: stderr || '' })));
  }
  async function download(url, dest, job, label, share) {
    const r = await fetchImpl(url);
    if (!r.ok) throw new Error(`ดาวน์โหลดเครื่องมือไม่สำเร็จ (HTTP ${r.status})`);
    const total = Number(r.headers.get('content-length')) || 0;
    const tmp = dest + '.part', out = fs.createWriteStream(tmp);
    let got = 0;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (!out.write(Buffer.from(value))) await new Promise((res) => out.once('drain', res));
      if (job && total) { job.stage = `${label} ${Math.round(got / total * 100)}%`; job.percent = share[0] + got / total * (share[1] - share[0]); emit(job); }
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    await fsp.rename(tmp, dest);
  }
  function findFile(dir, name) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { const f = findFile(p, name); if (f) return f; } else if (e.name === name) return p;
    }
    return null;
  }
  const extract = (zip, dir) => new Promise((res, rej) => {
    fs.mkdirSync(dir, { recursive: true });
    const [cmd, args] = IS_MAC ? ['/usr/bin/ditto', ['-x', '-k', zip, dir]] : ['tar', ['-xf', zip, '-C', dir]];
    execFile(cmd, args, { windowsHide: true, timeout: 300000 }, (e) => (e ? rej(new Error('แตกไฟล์เครื่องมือไม่สำเร็จ')) : res()));
  });
  const adhocSign = (f) => new Promise((res) => { if (!IS_MAC) return res(); execFile('/usr/bin/xattr', ['-c', f], () => execFile('/usr/bin/codesign', ['--force', '--sign', '-', f], () => res())); });

  async function setup(job) {
    await fsp.mkdir(BIN, { recursive: true });
    const tmp = path.join(BIN, 'tmp-' + Date.now());
    try {
      if (!(await exists(YTDLP))) {
        await download(YT + (IS_WIN ? 'yt-dlp.exe' : IS_MAC ? 'yt-dlp_macos' : 'yt-dlp_linux'), YTDLP, job, `กำลังติดตั้งเครื่องมือดาวน์โหลด (1/${IS_MAC ? 3 : 2})`, [0, 15]);
        if (!IS_WIN) await fsp.chmod(YTDLP, 0o755);
        await adhocSign(YTDLP);
      }
      if (!(await exists(FFMPEG)) || (IS_MAC && !(await exists(path.join(BIN, 'ffprobe'))))) {
        await fsp.mkdir(tmp, { recursive: true });
        if (IS_WIN) {
          const z = path.join(tmp, 'ff.zip');
          await download('https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip', z, job, 'กำลังติดตั้งตัวประมวลผลวิดีโอ (2/2)', [15, 95]);
          job.stage = 'กำลังเตรียมเครื่องมือ'; emit(job);
          await extract(z, path.join(tmp, 'x'));
          const dir = path.dirname(findFile(path.join(tmp, 'x'), 'ffmpeg.exe'));
          for (const f of fs.readdirSync(dir)) if (/\.(exe|dll)$/i.test(f) && f !== 'ffplay.exe') await fsp.copyFile(path.join(dir, f), path.join(BIN, f));
        } else if (IS_MAC) {
          const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
          for (const [i, tool] of ['ffmpeg', 'ffprobe'].entries()) {
            const z = path.join(tmp, tool + '.zip');
            await download(`https://ffmpeg.martin-riedl.de/redirect/latest/macos/${arch}/release/${tool}.zip`, z, job, `กำลังติดตั้งตัวประมวลผลวิดีโอ (${i + 2}/3)`, i ? [60, 95] : [15, 60]);
            await extract(z, path.join(tmp, tool));
            const dest = path.join(BIN, tool);
            await fsp.copyFile(findFile(path.join(tmp, tool), tool), dest);
            await fsp.chmod(dest, 0o755);
            await adhocSign(dest);
          }
        } else {
          throw new Error('ระบบนี้ต้องติดตั้ง ffmpeg เอง');
        }
      }
    } finally {
      fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
    }
    // keep yt-dlp current: sites change often
    const stamp = path.join(BIN, '.updated');
    const last = await fsp.stat(stamp).then((s) => s.mtimeMs, () => 0);
    if (Date.now() - last > 3 * 864e5) {
      job.stage = 'กำลังตรวจสอบเวอร์ชันเครื่องมือ'; emit(job);
      await run(YTDLP, ['-U'], 120000);
      await fsp.writeFile(stamp, String(Date.now())).catch(() => {});
    }
  }
  function ensureTools(job) {
    if (!setupP) setupP = setup(job).catch((e) => { setupP = null; throw e; });
    return setupP;
  }

  const cleanErr = (s) => String(s).replace(/^ERROR:\s*/, '').replace(/\[[^\]]+\]\s*[\w-]+:\s*/, '').trim();
  function friendly(msg) {
    const m = String(msg || '');
    if (/Unsupported URL|is not a valid URL|No video formats/i.test(m)) return 'ลิงก์นี้ไม่รองรับ หรือไม่มีวิดีโอในหน้านี้';
    if (/Private video|login|sign in|cookies|confirm your age|members-only/i.test(m)) return 'คลิปนี้เป็นแบบส่วนตัวหรือต้องเข้าสู่ระบบก่อนรับชม จึงดาวน์โหลดไม่ได้';
    if (/HTTP Error 404|not found|unavailable|removed/i.test(m)) return 'ไม่พบคลิป หรือคลิปถูกลบไปแล้ว';
    if (/getaddrinfo|Network|timed out|Connection|resolve/i.test(m)) return 'เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาตรวจสอบเครือข่ายแล้วลองอีกครั้ง';
    return m || 'ดาวน์โหลดไม่สำเร็จ';
  }
  const num = (s) => { const n = parseFloat(s ?? ''); return Number.isFinite(n) ? n : null; };

  async function start({ url, mode }) {
    const job = { id: crypto.randomUUID().slice(0, 8), url, mode, status: 'running', stage: 'กำลังเตรียมการ', percent: 0, speed: null, eta: null, title: '', file: '', error: '', child: null };
    jobs.set(job.id, job);
    emit(job);
    (async () => {
      try {
        await ensureTools(job);
        if (job.status === 'canceled') return;
        await fsp.mkdir(outDir, { recursive: true });
        job.stage = 'กำลังเชื่อมต่อ'; job.percent = 0; emit(job);
        const doneFile = path.join(os.tmpdir(), `sp-dl-${job.id}.txt`);
        const args = ['--ffmpeg-location', BIN, '--js-runtimes', JS_RUNTIME, '--color', 'never', '--newline', '--progress',
          '--progress-template', 'download:SPP|%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s|%(progress.fragment_index)s|%(progress.fragment_count)s',
          '--print', 'before_dl:SPT|%(title)s',
          '--no-mtime', '--no-playlist', '--retries', '10', '--fragment-retries', '10', '--concurrent-fragments', '4',
          '--windows-filenames', '-P', outDir, '-o', '%(title).120B [%(id)s].%(ext)s', '--print-to-file', 'after_move:filepath', doneFile];
        if (mode === 'audio') args.push('-f', 'ba/b', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
        else if (mode === 'best') args.push('-f', 'bv*+ba/b', '--merge-output-format', 'mp4/mkv');
        else args.push('-f', 'bv*+ba/b', '-S', 'vcodec:h264,res,acodec:aac', '--merge-output-format', 'mp4');
        args.push(url);
        let phase = 0;
        const errors = [];
        const child = spawn(YTDLP, args, { env: ENV, windowsHide: true });
        job.child = child;
        const onLine = (l) => {
          if (l.startsWith('SPT|')) { job.title = l.slice(4).trim(); emit(job); return; }
          if (l.startsWith('SPP|')) {
            const [, st, dl, tot, sp, eta, fi, fc] = l.split('|');
            const d = num(dl), t = num(tot), a = num(fi), b = num(fc);
            let p = t && d ? d / t * 100 : a && b ? a / b * 100 : null;
            if (st === 'finished') p = 100;
            if (p !== null) { p = Math.min(100, p); job.percent = mode === 'audio' ? p * 0.92 : phase <= 1 ? p * 0.88 : 88 + p * 0.08; }
            job.speed = num(sp); job.eta = num(eta); emit(job); return;
          }
          if (l.includes('[download] Destination:')) { phase++; job.stage = mode === 'audio' ? 'กำลังดาวน์โหลดเสียง' : phase <= 1 ? 'กำลังดาวน์โหลดวิดีโอ' : 'กำลังดาวน์โหลดเสียง'; emit(job); }
          else if (l.includes('has already been downloaded')) { job.stage = 'มีไฟล์นี้อยู่แล้ว'; job.percent = 96; emit(job); }
          else if (l.startsWith('[Merger]')) { job.stage = 'กำลังรวมภาพและเสียง'; job.percent = Math.max(job.percent, 96); emit(job); }
          else if (l.startsWith('[ExtractAudio]')) { job.stage = 'กำลังแปลงเป็น MP3'; job.percent = Math.max(job.percent, 93); emit(job); }
          else if (l.startsWith('ERROR')) errors.push(cleanErr(l));
        };
        for (const s of [child.stdout, child.stderr]) {
          s.setEncoding('utf8');
          let buf = '';
          s.on('data', (d) => { buf += d; const parts = buf.split(/\r\n|\n|\r/); buf = parts.pop() || ''; parts.forEach((p) => p.trim() && onLine(p)); });
          s.on('end', () => buf.trim() && onLine(buf));
        }
        const code = await new Promise((res) => { child.on('error', () => res(-1)); child.on('close', (c) => res(c ?? -1)); });
        job.child = null;
        if (job.status === 'canceled') return;
        const txt = await fsp.readFile(doneFile, 'utf8').catch(() => '');
        fsp.rm(doneFile, { force: true }).catch(() => {});
        const file = txt.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).pop();
        if (!file || !(await exists(file))) throw new Error(errors.pop() || (code === 0 ? 'ไม่พบไฟล์ที่ดาวน์โหลด' : 'ดาวน์โหลดไม่สำเร็จ'));
        Object.assign(job, { status: 'done', stage: 'ดาวน์โหลดเสร็จแล้ว', percent: 100, file, speed: null, eta: null });
        if (!job.title) job.title = path.basename(file).replace(/\.[^.]+$/, '').replace(/ \[[^\]]+\]$/, '');
        emit(job);
      } catch (e) {
        if (job.status === 'canceled') return;
        Object.assign(job, { status: 'error', stage: '', error: friendly(e && e.message) });
        emit(job);
      }
    })();
    return job.id;
  }
  function cancel(id) {
    const j = jobs.get(id);
    if (!j || j.status !== 'running') return;
    j.status = 'canceled'; j.stage = 'ยกเลิกแล้ว';
    if (j.child) { try { j.child.kill(); } catch (e) {} }
    emit(j);
  }
  async function readFile(file) {
    const real = path.resolve(file);
    if (!real.startsWith(path.resolve(outDir) + path.sep)) throw new Error('denied');
    return fsp.readFile(real);
  }
  return { start, cancel, readFile, outDir, cancelAll: () => { for (const id of jobs.keys()) cancel(id); } };
}

module.exports = { createDownloader };
