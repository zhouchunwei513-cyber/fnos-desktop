// 微信（飞牛版）本机对接桥 —— 按《微信对接文档》v1.8.0 实现
// v5.4（2026-12）：剪贴板双向重写（/api/clip/state + /api/clip/pull）、另存为（带进度）、
//                中转目录可配置（userData/wechat-bridge.json 的 relayDir 字段）。
// ---------------------------------------------------------------------------
// 容器里跑的是 Linux 版微信（noVNC 网页），它在 NAS 上开了三个端口：
//   P   = 6080  桌面画面（noVNC，客户端用应用窗打开）
//   P+1 = 6081  通话音频（WebSocket PCM）
//   P+2 = 6082  本文用到的全部 HTTP/JSON 接口（无鉴权，靠内网/Tailscale 隔离）
//
// 本模块在一个「微信窗口」的生命周期内常驻，做五件事：
//   ① 交接队列轮询：远端双击/另存为的文件 → 下载到 本机「下载/微信助手/<原名>」→ 用系统默认程序打开
//   ② 剪贴板下行（v5.4 新增）：每 2s GET /api/clip/state，seq 变化 → /api/clip/pull 并写本机剪贴板
//      text → clipboard.writeText；image → clipboard.write({image})；file → 落中转目录 + Set-Clipboard；
//      旧侧车（无 /api/clip/state，404）自动降级回 v5.3 的图片轮询（/api/clip/meta + /api/clip/image）
//   ③ 「发送文件」联动：远端点了微信工具栏的「发送文件」→ 弹本机的文件选择框 → 上传 → 触发发送
//   ④ 窗口找回：/api/win?act=restore
//   ⑤ 另存为 / 打开 / 定位 / 中转目录配置（供 helper 面板调用）
//
// 设计约束：所有网络请求都要超时（容器可能没起）、任何异常都不得影响主进程；
// 轮询间隔遵循文档建议（handoff 2s / clip 2s / pickfile 1s）。
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

let electron = null;
try { electron = require('electron'); } catch (_) { electron = null; }

const HANDOFF_MS = 2000;
const CLIP_MS = 2000;      // v5.4：/api/clip/state 每 2s（原图片轮询 3s）
const PICK_MS = 1000;
const FETCH_TIMEOUT = 6000;
const MAX_CLIP_BYTES = 20 * 1024 * 1024;
const DEFAULT_RELAY_DIRNAME = '微信助手';

/** 文件落地 / 同步提示：Windows 通知（点通知→在资源管理器里定位） */
function notify(title, body, onClick) {
  try {
    const N = electron && electron.Notification;
    if (N && (typeof N.isSupported !== 'function' || N.isSupported())) {
      const n = new N({ title: String(title), body: String(body || ''), silent: false });
      if (typeof onClick === 'function') { n.on('click', () => { try { onClick(); } catch (_) {} }); }
      n.show();
      return true;
    }
  } catch (_) {}
  return false;
}
function notifySaved(name, dst) {
  return notify('微信文件已保存到本机', String(name) + '\n' + String(dst), () => {
    try { electron.shell.showItemInFolder(dst); } catch (_) {}
  });
}
const log = (level, msg, params) => {
  try {
    require('./logger.js').log(level, 'wechat', msg, params ? { params } : undefined, global.__RUN_MODE__ || 'release');
  } catch (_) {
    // logger 不可用时静默
  }
};

/** 带超时的 fetch，返回 {ok,status,json,buf,text} */
async function req(url, opts = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch (_) {} }, opts.timeout || FETCH_TIMEOUT);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const as = opts.as || 'json';
    if (as === 'buf') {
      const buf = Buffer.from(await r.arrayBuffer());
      return { ok: r.ok, status: r.status, buf };
    }
    if (as === 'text') {
      const text = await r.text();
      return { ok: r.ok, status: r.status, text };
    }
    let json = null;
    try { json = await r.json(); } catch (_) { json = null; }
    return { ok: r.ok, status: r.status, json };
  } catch (e) {
    return { ok: false, status: 0, err: String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 流式下载到文件：边收边写，避免大文件整块进内存（任务书要求 >500MB 不 OOM、有进度）。
 * @returns {Promise<{ok:boolean,status?:number,bytes?:number,total?:number,err?:string}>}
 */
async function downloadTo(url, dst, opts = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => { try { ac.abort(); } catch (_) {} }, opts.timeout || 600000);
  try {
    const r = await fetch(url, { signal: ac.signal });
    if (!r.ok || !r.body) return { ok: false, status: r.status };
    const total = Number(r.headers.get('content-length')) || 0;
    let done = 0;
    let lastEmit = 0;
    const counter = new Transform({
      transform(chunk, _enc, cb) {
        done += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 150 || (total && done >= total)) {
          lastEmit = now;
          if (typeof opts.onProgress === 'function') { try { opts.onProgress(done, total); } catch (_) {} }
        }
        cb(null, chunk);
      },
    });
    const rs = (typeof Readable.fromWeb === 'function') ? Readable.fromWeb(r.body) : r.body;
    await pipeline(rs, counter, fs.createWriteStream(dst));
    return { ok: true, status: r.status, bytes: done, total };
  } catch (e) {
    return { ok: false, status: 0, err: String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

/** 从 <host> 自动嗅探接口端口（默认 6082 = P+2，P 由安装时的 wizard_port 决定） */
async function discover(host, overridePort) {
  const cands = [];
  if (overridePort) cands.push(Number(overridePort));
  for (let p = 6082; p <= 6102; p += 1) if (!cands.includes(p)) cands.push(p);
  for (const p of cands) {
    const r = await req(`http://${host}:${p}/health`, { timeout: 900 });
    if (r.ok && r.json && r.json.ok) return { apiPort: p, webPort: p - 2 };
  }
  return null;
}

function safeName(name) {
  const base = path.basename(String(name || 'file')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_');
  return base || 'file';
}

function uniquePath(dir, name) {
  let p = path.join(dir, name);
  if (!fs.existsSync(p)) return p;
  const ext = path.extname(name);
  const stem = path.basename(name, ext);
  for (let i = 1; i < 1000; i += 1) {
    p = path.join(dir, `${stem}(${i})${ext}`);
    if (!fs.existsSync(p)) return p;
  }
  return path.join(dir, `${stem}-${Date.now()}${ext}`);
}

// —— v5.4：中转目录配置（userData/wechat-bridge.json，字段 relayDir）——
function configFile() {
  try {
    const base = (electron && electron.app) ? electron.app.getPath('userData') : require('os').tmpdir();
    return path.join(base, 'wechat-bridge.json');
  } catch (_) {
    return path.join(require('os').tmpdir(), 'wechat-bridge.json');
  }
}
function defaultRelayDir() {
  try { return path.join(electron.app.getPath('downloads'), DEFAULT_RELAY_DIRNAME); }
  catch (_) { return path.join(require('os').tmpdir(), DEFAULT_RELAY_DIRNAME); }
}
function getConfig() {
  const cfg = { relayDir: '' };
  try {
    const raw = fs.readFileSync(configFile(), 'utf8');
    const j = JSON.parse(raw);
    if (j && typeof j === 'object' && typeof j.relayDir === 'string') cfg.relayDir = j.relayDir;
  } catch (_) { /* 文件不存在或损坏 → 用默认 */ }
  if (!cfg.relayDir) cfg.relayDir = defaultRelayDir();
  return cfg;
}
function setRelayDir(dir) {
  const d = String(dir || '').trim();
  if (!d) return { ok: false, reason: 'empty' };
  const cfg = getConfig();
  cfg.relayDir = d;
  try {
    fs.mkdirSync(d, { recursive: true });
    fs.mkdirSync(path.dirname(configFile()), { recursive: true });
    fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2), 'utf8');
    return { ok: true, relayDir: d };
  } catch (e) {
    return { ok: false, reason: String((e && e.message) || e) };
  }
}

/** 进度广播：webContents.send('wechat:xfers', {id, name, done, total, pct, done:bool}) */
function sendXfers(win, payload) {
  if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
  try {
    if (win.webContents && !win.webContents.isDestroyed()) win.webContents.send('wechat:xfers', payload);
  } catch (_) {}
}

/** 分块流式复制（大文件有进度；不能用 fs.copyFile —— 它没有进度回调） */
function copyWithProgress(src, dst, win, info) {
  return new Promise((resolve) => {
    let total = 0;
    try { total = fs.statSync(src).size; } catch (_) { total = 0; }
    let done = 0;
    let lastEmit = 0;
    const emit = (pct, extra) => sendXfers(win, Object.assign({}, info, { done, total, pct }, extra || {}));
    emit(0);
    let settled = false;
    const finish = (r) => { if (settled) return; settled = true; resolve(r); };
    try {
      const rs = fs.createReadStream(src, { highWaterMark: 1 << 20 });
      const ws = fs.createWriteStream(dst);
      rs.on('data', (chunk) => {
        done += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 120 || (total && done >= total)) {
          lastEmit = now;
          emit(total ? Math.min(100, Math.round((done * 100) / total)) : 0);
        }
      });
      rs.on('error', (e) => { try { ws.destroy(); } catch (_) {} finish({ ok: false, err: String((e && e.message) || e) }); });
      ws.on('error', (e) => { try { rs.destroy(); } catch (_) {} finish({ ok: false, err: String((e && e.message) || e) }); });
      ws.on('finish', () => { emit(100, { finished: true }); finish({ ok: true, bytes: done, total }); });
      rs.pipe(ws);
    } catch (e) {
      finish({ ok: false, err: String((e && e.message) || e) });
    }
  });
}

/** 另存为：弹本机保存框 → 流式复制（带进度）→ 返回 {ok, dst} */
async function saveAs(srcPath, win) {
  const src = String(srcPath || '');
  if (!src) return { ok: false, reason: 'empty-path' };
  try {
    if (!fs.existsSync(src)) return { ok: false, reason: 'not-exists' };
  } catch (e) { return { ok: false, reason: String((e && e.message) || e) }; }
  const cfg = getConfig();
  const name = path.basename(src);
  const id = 'save-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'dialog' }); // 300ms 内有反馈
  let res = null;
  try {
    const parent = (win && win.webContents && !win.isDestroyed()) ? win : undefined;
    const opts = { title: '另存为', defaultPath: path.join(cfg.relayDir, name) };
    res = parent ? await electron.dialog.showSaveDialog(parent, opts) : await electron.dialog.showSaveDialog(opts);
  } catch (e) {
    const reason = String((e && e.message) || e);
    sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'failed', err: reason });
    return { ok: false, reason };
  }
  if (!res || res.canceled || !res.filePath) {
    sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'canceled' });
    return { ok: false, canceled: true };
  }
  const dst = res.filePath;
  sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'copy' });
  const r = await copyWithProgress(src, dst, win, { id, kind: 'saveAs', name });
  if (!r.ok) {
    sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'failed', err: r.err || 'copy-failed' });
    log('warn', 'saveas.fail', { src, dst, err: r.err || '' });
    return { ok: false, reason: r.err || 'copy-failed' };
  }
  log('info', 'saveas.ok', { src, dst, bytes: r.bytes });
  return { ok: true, dst, bytes: r.bytes };
}

/** 打开（关联程序）/ 定位（资源管理器） */
async function openPath(p) {
  try { return { ok: !(await electron.shell.openPath(String(p || ''))), err: '' }; }
  catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
}
function revealPath(p) {
  try { electron.shell.showItemInFolder(String(p || '')); return { ok: true }; }
  catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
}


// —— 剪贴板图片读写：兼容 Electron 44 的新异步 W3C 风格 API（clipboard.read()/write(ClipboardItem[])）
//    以及旧版 readImage()/writeImage()。Electron 44 已删除 readImage/writeImage，
//    实测日志 `electron.clipboard.readImage is not a function` 就是这个原因。
// 图片「内容指纹」：按像素算，忽略 PNG 编码差异（系统剪贴板会重新编码，字节哈希必然不同 → 会死循环）
function imgFingerprint(buf) {
  try {
    const ni = electron.nativeImage.createFromBuffer(buf);
    if (!ni || ni.isEmpty()) return '';
    const small = ni.resize({ width: 32, height: 32, quality: 'good' });
    const bmp = small.toBitmap();
    if (!bmp || !bmp.length) return '';
    return crypto.createHash('sha1').update(bmp).digest('hex');
  } catch (_) {
    return '';
  }
}

let __clipDiagDone = false;
function __clipDiag() {
  if (__clipDiagDone) return;
  __clipDiagDone = true;
  const cb = electron.clipboard || {};
  log('info', 'clip.api', {
    read: typeof cb.read,
    readImage: typeof cb.readImage,
    write: typeof cb.write,
    writeImage: typeof cb.writeImage,
    globalCI: typeof globalThis.ClipboardItem,
    electronCI: typeof (electron.ClipboardItem),
    platform: process.platform,
  });
}

async function readLocalImage() {
  __clipDiag();
  const cb = electron.clipboard;
  if (!cb) return null;
  // 新 API：read() → ClipboardItem[]，每项带 types 与 getType()
  if (typeof cb.read === 'function') {
    try {
      const items = await cb.read();
      for (const it of items || []) {
        const types = (it && it.types) || [];
        const mime = types.find((t) => /^image\/(png|jpeg|jpg|bmp|webp)$/i.test(String(t)));
        if (!mime) continue;
        const blob = await it.getType(mime);
        const buf = Buffer.from(await blob.arrayBuffer());
        if (buf && buf.length) return { buf, mime };
      }
      return null;
    } catch (e) {
      log('warn', 'clip.read-throw', { err: String(e && e.message) });
      return null;
    }
  }
  // 旧 API 兜底
  if (typeof cb.readImage === 'function') {
    try {
      const img = cb.readImage();
      if (!img || img.isEmpty()) return null;
      const png = img.toPNG();
      if (png && png.length) return { buf: png, mime: 'image/png' };
    } catch (_) {}
  }
  return null;
}

async function writeLocalImage(buf, mime) {
  const cb = electron.clipboard;
  if (!cb) return false;
  const type = mime || 'image/png';
  const CI = (typeof globalThis.ClipboardItem === 'function') ? globalThis.ClipboardItem
    : (electron && typeof electron.ClipboardItem === 'function' ? electron.ClipboardItem : null);
  if (typeof cb.write === 'function' && CI) {
    try {
      await cb.write([new CI({ [type]: new Blob([buf], { type }) })]);
      log('info', 'clip.write-api-ok', { bytes: buf.length, type });
      return true;
    } catch (e) {
      log('warn', 'clip.write-throw', { err: String(e && e.message) });
    }
  }
  if (typeof cb.writeImage === 'function') {
    try {
      const ni = electron.nativeImage.createFromBuffer(buf);
      if (!ni.isEmpty()) { cb.writeImage(ni); return true; }
    } catch (_) {}
  }
  // 平台兜底：Electron 44 的 ClipboardItem 在部分环境不是全局构造器，
  // 这里直接用系统命令把 PNG 塞进剪贴板（Windows 走 .NET STA，macOS 走 osascript）。
  try {
    const tmpdir = require('os').tmpdir();
    const f = path.join(tmpdir, `fnos-wx-clip-${Date.now()}.png`);
    fs.writeFileSync(f, buf);
    const cp = require('child_process');
    if (process.platform === 'win32') {
      const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $img=[System.Drawing.Image]::FromFile('${f}'); [System.Windows.Forms.Clipboard]::SetImage($img); $img.Dispose()`;
      const r = cp.spawnSync('powershell', ['-NoProfile', '-STA', '-Command', ps], { timeout: 15000, windowsHide: true });
      setTimeout(() => { try { fs.unlinkSync(f); } catch (_) {} }, 4000);
      if (r.status === 0) { log('info', 'clip.write-ps-ok', { bytes: buf.length }); return true; }
      log('warn', 'clip.write-ps-fail', { status: r.status, err: String((r.stderr || '') + '').slice(0, 200) });
      return false;
    }
    if (process.platform === 'darwin') {
      const script = `set the clipboard to (read (POSIX file "${f}") as «class PNGf»)`;
      const r = cp.spawnSync('osascript', ['-e', script], { timeout: 15000 });
      setTimeout(() => { try { fs.unlinkSync(f); } catch (_) {} }, 4000);
      if (r.status === 0) { log('info', 'clip.write-mac-ok', { bytes: buf.length }); return true; }
      log('warn', 'clip.write-mac-fail', { status: r.status });
      return false;
    }
  } catch (e) {
    log('warn', 'clip.write-fallback-throw', { err: String(e && e.message) });
  }
  return false;
}

class WeChatBridge {
  constructor(win, host, apiPort) {
    this.win = win;
    this.host = host;
    this.apiPort = apiPort;
    this.base = `http://${host}:${apiPort}`;
    this.timers = [];
    this.busyHandoff = false;
    this.lastClipHash = '';
    this.lastPickTs = 0;
    this.lastPushedClipHash = '';
    this.suppressOutUntil = 0;
    this.lastInFp = '';
    this.lastOutFp = '';
    this.closed = false;
    this.dir = null;
    try {
      this.dir = getConfig().relayDir || defaultRelayDir();
    } catch (_) {
      this.dir = path.join(require('os').tmpdir(), DEFAULT_RELAY_DIRNAME);
    }
    // v5.4 剪贴板下行状态
    this.clipMode = 'unknown';        // unknown | state(新侧车) | legacy(旧侧车图片轮询)
    this.lastSeq = 0;                 // 已处理的容器剪贴板 seq
    this.lastLocalWriteSeq = 0;       // 本机 → 容器写入（/api/clip/*）造成的 seq，忽略回声
    this.localWriteTs = 0;            // 侧车未回 seq 时的兜底时间窗（3s 内不拉取）
    this.busyClipIn = false;
    this._seqFailSeq = 0;             // 当前应用失败的 seq（有限重试计数）
    this._seqFailN = 0;
  }

  start() {
    if (this.closed) return;
    log('info', 'bridge.start', { host: this.host, apiPort: this.apiPort, dir: this.dir });
    this.timers.push(setInterval(() => this.pollHandoff(), HANDOFF_MS));
    this.timers.push(setInterval(() => this.pollClipIn(), CLIP_MS));
    this.timers.push(setInterval(() => this.pollClipOut(), CLIP_MS));
    this.timers.push(setInterval(() => this.pollPickFile(), PICK_MS));
    // 首次立即各跑一遍（不等一个间隔）
    setTimeout(() => { this.pollHandoff(); this.pollClipIn(); }, 800);
  }

  stop() {
    this.closed = true;
    for (const t of this.timers) { try { clearInterval(t); } catch (_) {} }
    this.timers = [];
    log('info', 'bridge.stop', { host: this.host, apiPort: this.apiPort });
  }

  // ① 远端双击/另存为 → 本机落地并打开
  async pollHandoff() {
    if (this.closed || this.busyHandoff) return;
    this.busyHandoff = true;
    try {
      const r = await req(`${this.base}/api/handoff`);
      const items = (r.json && r.json.items) || [];
      if (!items.length) return;
      try { fs.mkdirSync(this.dir, { recursive: true }); } catch (_) {}
      for (const it of items) {
        // 跳过微信自己同步的数据库分片（.material/-wal/-shm/.db），它们会不断出现且没有打开价值
        const nmRaw = String(it.name || '');
        if (/\.material$/i.test(nmRaw) || /-(wal|shm)$/i.test(nmRaw) || /\.db$/i.test(nmRaw)) {
          // 取走但不落地（服务端取走即出队，否则每 2s 都会重复列出）
          try { await req(`${this.base}/api/handoff/file?id=${encodeURIComponent(it.id)}`, { as: 'buf', timeout: 15000 }); } catch (_) {}
          log('info', 'handoff.skip-db', { name: nmRaw });
          continue;
        }
        const url = `${this.base}${it.url || `/api/handoff/file?id=${encodeURIComponent(it.id)}`}`;
        const f = await req(url, { as: 'buf', timeout: 30000 });
        if (!f.ok || !f.buf || !f.buf.length) {
          log('warn', 'handoff.fail', { id: it.id, status: f.status, err: f.err || '' });
          continue;
        }
        const dst = uniquePath(this.dir, safeName(it.name));
        try {
          fs.writeFileSync(dst, f.buf);
        } catch (e) {
          log('warn', 'handoff.write-fail', { dst, err: String(e && e.message) });
          continue;
        }
        log('info', 'handoff.open', { name: safeName(it.name), size: f.buf.length, dst });
        // v5.4.7：通知主进程弹「拖我到桌面」小卡片（这才是本机侧的真拖拽出口）
        try {
          if (typeof global.__wxOnIncoming === 'function') global.__wxOnIncoming(safeName(it.name), dst);
        } catch (_) {}
        try {
          if (notifySaved(safeName(it.name), dst)) continue;   // 通知已弹出→不再自动打开
          const err = await electron.shell.openPath(dst);
          if (err) log('warn', 'handoff.openpath-err', { dst, err: String(err) });
        } catch (e) {
          log('warn', 'handoff.openpath-throw', { dst, err: String(e && e.message) });
        }
      }
    } catch (e) {
      log('warn', 'handoff.error', { err: String(e && e.message) });
    } finally {
      this.busyHandoff = false;
    }
  }

  // ② 微信 → 本机剪贴板（v5.4：/api/clip/state + /api/clip/pull；旧侧车自动降级）
  async pollClipIn() {
    if (this.closed || this.busyClipIn) return;
    this.busyClipIn = true;
    try {
      if (this.clipMode === 'legacy') return await this.pollClipInLegacy();
      // 探测 / 拉取 state
      const st = await req(`${this.base}/api/clip/state`, { timeout: 4000 });
      if (!st.ok || !st.json || st.json.seq == null || !Number.isFinite(Number(st.json.seq))) {
        if (st.status === 404) {
          // 旧侧车没有新接口 → 回落到 v5.3 的图片轮询（保证「微信复制图片→本机」仍然可用）
          log('info', 'clip.mode-legacy', { status: st.status });
          this.clipMode = 'legacy';
          return await this.pollClipInLegacy();
        }
        return; // 网络不通/容器没起：下个周期再试
      }
      this.clipMode = 'state';
      const seq = Number(st.json.seq) || 0;
      if (seq <= this.lastSeq) return;               // 已处理过（含本机自己写的回声）
      if (this.localWriteTs && Date.now() - this.localWriteTs < 3000) {
        // 侧车未给回 seq 时的兜底回声抑制：刚由本机 POST 进容器的内容，3s 内不拉回来
        this.lastSeq = seq;
        this.localWriteTs = 0;
        log('info', 'clip.pull-skip-local-write', { seq });
        return;
      }
      if (seq <= this.lastLocalWriteSeq) {           // 本机 → 容器写入的产物，别拉回来
        this.lastSeq = seq;
        log('info', 'clip.pull-skip-echo', { seq });
        return;
      }
      if (!st.json.kind || st.json.kind === 'none') { this.lastSeq = seq; return; }
      const kindHint = String(st.json.kind);
      const pull = await req(`${this.base}/api/clip/pull?seq=${seq}`, { timeout: 30000 });
      if (!pull.ok || !pull.json) {
        log('warn', 'clip.pull-fail', { seq, status: pull.status, err: pull.err || '' });
        return;
      }
      const p = pull.json;
      const pseq = Number(p.seq) || seq;
      const kind = String(p.kind || kindHint);
      let ok = false;
      if (kind === 'text') ok = await this.applyClipText(String(p.text == null ? '' : p.text));
      else if (kind === 'image') ok = await this.applyClipImage(p);
      else if (kind === 'file') ok = await this.applyClipFiles(p);
      else ok = true;   // 未知类型：没有可应用的内容，直接跳过（避免每 2s 重拉）
      if (ok) {
        this.lastSeq = pseq;
        this._seqFailSeq = 0;
        this._seqFailN = 0;
        log('info', 'clip.pulled', { kind, seq: pseq, name: String(p.name || '').slice(0, 200) });
      } else {
        // P1-5：应用失败（网络/写盘/写剪贴板）不推进 seq，下个周期重试；
        // 侧车 pull 幂等；同一 seq 连续失败 5 次才放弃，避免死循环。
        if (this._seqFailSeq !== pseq) { this._seqFailSeq = pseq; this._seqFailN = 0; }
        this._seqFailN += 1;
        if (this._seqFailN >= 5) {
          log('warn', 'clip.pull-give-up', { kind, seq: pseq, attempts: this._seqFailN });
          this.lastSeq = pseq;
          this._seqFailSeq = 0;
          this._seqFailN = 0;
        } else {
          log('warn', 'clip.pull-apply-fail-retry', { kind, seq: pseq, attempt: this._seqFailN });
        }
      }
    } catch (e) {
      log('warn', 'clip.in-error', { err: String(e && e.message) });
    } finally {
      this.busyClipIn = false;
    }
  }

  /** text → 本机剪贴板（Electron 44：readText/writeText 均返回 Promise，必须 await） */
  async applyClipText(text) {
    try {
      const t = String(text == null ? '' : text);
      if (!t) return false;
      const cb = electron.clipboard;
      if (!cb || typeof cb.writeText !== 'function') return false;
      let cur = '';
      try { if (typeof cb.readText === 'function') cur = String((await cb.readText()) || ''); } catch (_) {}
      if (cur === t) { log('info', 'clip.text-same-skip', { chars: t.length }); return true; }
      await cb.writeText(t);
      notify('已同步到本机剪贴板：文字', t.length > 120 ? t.slice(0, 120) + '…' : t, null);
      this.broadcastSynced({ kind: 'text', name: '', size: t.length });
      return true;
    } catch (e) {
      log('warn', 'clip.text-write-fail', { err: String((e && e.message) || e) });
      return false;
    }
  }

  /** image → 本机剪贴板（data 为 base64；兼容 sidecar 另给 url 的情况） */
  async applyClipImage(p) {
    let buf = null;
    if (p && p.data) {
      try { buf = Buffer.from(String(p.data), 'base64'); } catch (_) { buf = null; }
    }
    if ((!buf || !buf.length) && p && p.url) {
      const url = /^https?:/i.test(p.url) ? p.url : `${this.base}${p.url}`;
      const r = await req(url, { as: 'buf', timeout: 30000 });
      if (r.ok && r.buf && r.buf.length) buf = r.buf;
    }
    if (!buf || !buf.length) return false;
    if (buf.length > MAX_CLIP_BYTES) { log('warn', 'clip.image-too-big', { bytes: buf.length }); return false; }
    const ok = await writeLocalImage(buf, 'image/png');
    if (!ok) { log('warn', 'clip.to-local-fail', { bytes: buf.length }); return false; }
    notify('已同步到本机剪贴板：图片', `${Math.round(buf.length / 1024)} KB，任意位置 Ctrl+V 即可粘贴`, null);
    this.broadcastSynced({ kind: 'image', name: String((p && p.name) || ''), size: buf.length });
    return true;
  }

  /** file → 中转目录 + Set-Clipboard（多文件一次写入剪贴板）
   *  v5.4.1：逐文件流式落盘（downloadTo / copyWithProgress），边下边发 wechat:xfers 进度，
   *  大文件不再整体进内存；单个文件失败不推进 seq（pollClipIn 依返回值判断）。 */
  async applyClipFiles(p) {
    const paths = Array.isArray(p && p.paths) ? p.paths.filter(Boolean) : [];
    let names = [];
    if (p && p.name) names = String(p.name).split(/\r?\n|\||;\s*/).map((s) => s.trim()).filter(Boolean);
    const items = Array.isArray(p && p.items) ? p.items.filter(Boolean) : [];
    const count = Math.max(paths.length, items.length, names.length, (p && p.data) ? 1 : 0);
    if (!count) return false;
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (_) {}
    const saved = [];
    const batchId = 'dl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    for (let i = 0; i < count; i += 1) {
      const it = items[i] || {};
      // 名字优先级：item.name > name 列表按位取 > paths 的 basename > 单文件时的 p.name
      let rawName = String(it.name || names[i] || '').trim();
      if (!rawName && paths[i]) rawName = path.basename(String(paths[i]));
      if (!rawName && count === 1) rawName = String((p && p.name) || '').trim();
      if (!rawName) rawName = `wechat-file-${Date.now()}-${i}`;
      const dst = uniquePath(this.dir, safeName(rawName));
      const info = { id: batchId, kind: 'download', name: safeName(rawName), index: i + 1, count };
      sendXfers(this.win, Object.assign({}, info, { pct: 0, phase: 'download' }));  // 300ms 内有反馈
      const r = await this.fetchClipFileTo(it, i, i === 0 ? (p && p.data) : null, p, dst, info);
      if (!r || !r.ok || !r.bytes) {
        try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}
        sendXfers(this.win, Object.assign({}, info, { pct: 0, phase: 'failed', err: (r && r.err) || 'fetch-failed' }));
        log('warn', 'clip.file-fetch-fail', { name: rawName, status: (r && r.status) || 0, err: (r && r.err) || '' });
        continue;
      }
      sendXfers(this.win, Object.assign({}, info, { pct: 100, phase: 'done', done: r.bytes, total: r.total || r.bytes }));
      saved.push(dst);
    }
    if (!saved.length) return false;
    if (!this.setWindowsClipboardFiles(saved)) log('warn', 'clip.set-files-fail', { n: saved.length });
    notify('已同步到本机剪贴板：文件', saved.map((f) => path.basename(f)).join('、'), () => {
      try { electron.shell.showItemInFolder(saved[0]); } catch (_) {}
    });
    this.broadcastSynced({ kind: 'file', name: saved.map((f) => path.basename(f)).join('|'), size: saved.length });
    return true;
  }

  /** 下载单个文件到 dst（流式，带进度）：data(base64) > url/urls > 宿主路径候选接口
   *  @param it   该项描述（可能是 pull 响应的 items[i]）
   *  @param pull 顶层 pull 响应（宿主路径数组在 pull.paths 上，单文件时字节可能在 pull.data） */
  async fetchClipFileTo(it, index, dataFirst, pull, dst, info) {
    const emit = (done, total) => sendXfers(this.win, Object.assign({}, info, {
      done, total, pct: total ? Math.min(100, Math.round((done * 100) / total)) : 0, phase: 'download',
    }));
    try {
      const data = dataFirst || (it && it.data) || null;
      if (data) {
        const buf = Buffer.from(String(data), 'base64');
        if (!buf.length) return { ok: false };
        fs.writeFileSync(dst, buf);
        emit(buf.length, buf.length);
        return { ok: true, bytes: buf.length, total: buf.length };
      }
      const cands = [];
      const u1 = (it && it.url) || (pull && pull.url)
        || (pull && Array.isArray(pull.urls) ? pull.urls[index] : null);   // 侧车实际返回 urls（复数）
      if (u1) cands.push(/^https?:/i.test(u1) ? u1 : `${this.base}${u1}`);
      const hostPath = (it && it.path)
        || (it && Array.isArray(it.paths) ? it.paths[index] : null)
        || (pull && Array.isArray(pull.paths) ? pull.paths[index] : null)
        || (pull && typeof pull.path === 'string' ? pull.path : null);
      if (hostPath) {
        // 若侧车给的就是本机可读的 Windows 路径（本机自建中转等场景）→ 直接流式复制，免一次 HTTP
        if (/^[A-Za-z]:[\\/]/.test(String(hostPath))) {
          try {
            if (fs.existsSync(String(hostPath))) {
              const cp = await copyWithProgress(String(hostPath), dst, this.win, info);
              if (cp && cp.ok) return { ok: true, bytes: cp.bytes, total: cp.total };
              return { ok: false, err: (cp && cp.err) || 'copy-failed' };
            }
          } catch (_) {}
        }
        const q = encodeURIComponent(String(hostPath));
        cands.push(`${this.base}/api/file?path=${q}`);
        cands.push(`${this.base}/api/handoff/file?path=${q}`);
        cands.push(`${this.base}/api/clip/file?path=${q}`);
      }
      for (const u of cands) {
        const r = await downloadTo(u, dst, { timeout: 600000, onProgress: emit });
        if (r.ok && r.bytes > 0) return { ok: true, bytes: r.bytes, total: r.total || 0, status: r.status };
        try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}   // 失败候选留下的半截文件清掉
      }
    } catch (e) {
      log('warn', 'clip.file-fetch-throw', { err: String((e && e.message) || e) });
      return { ok: false, err: String((e && e.message) || e) };
    }
    return { ok: false, err: 'no-source' };
  }

  setWindowsClipboardFiles(files) {
    try {
      if (process.platform !== 'win32') return false;
      const cp = require('child_process');
      const quoted = files.map((f) => "'" + String(f).replace(/'/g, "''") + "'").join(',');
      const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Set-Clipboard -Path ${quoted}`], { timeout: 20000, windowsHide: true });
      if (r.status === 0) { log('info', 'clip.set-files-ok', { n: files.length }); return true; }
      log('warn', 'clip.set-files-fail', { status: r.status, err: String(r.stderr || '').slice(0, 200) });
    } catch (e) {
      log('warn', 'clip.set-files-throw', { err: String((e && e.message) || e) });
    }
    return false;
  }

  broadcastSynced(d) {
    sendXfers(this.win, Object.assign({ kind: 'synced' }, d || {}));
  }

  /** 旧侧车兼容：v5.3 的「图片哈希轮询」（仅图片，无文字/文件） */
  async pollClipInLegacy() {
    try {
      const m = await req(`${this.base}/api/clip/meta`);
      const h = (m.json && m.json.hash) || '';
      if (!h || h === this.lastClipHash) return;
      const img = await req(`${this.base}/api/clip/image`, { as: 'buf', timeout: 15000 });
      if (!img.ok || !img.buf || !img.buf.length) return;
      const fpIn = imgFingerprint(img.buf);
      if (fpIn && fpIn === this.lastOutFp) {
        // 这就是我们刚推给微信的那张图，别又写回本机剪贴板（否则两侧来回弹）
        this.lastClipHash = h;
        log('info', 'clip.to-local-skip-echo', { fp: fpIn });
        return;
      }
      if (fpIn) this.lastInFp = fpIn;
      const okWrite = await writeLocalImage(img.buf, 'image/png');
      if (!okWrite) { log('warn', 'clip.to-local-fail', { bytes: img.buf.length }); return; }
      this.lastClipHash = h;
      // 防回环：刚写进来的图不要立刻又被 pollClipOut 推回去（系统会重新编码，hash 永远不同 → 死循环）
      this.suppressOutUntil = Date.now() + 6000;
      log('info', 'clip.to-local', { bytes: img.buf.length, hash: h });
    } catch (e) {
      log('warn', 'clip.in-error', { err: String(e && e.message) });
    }
  }

  // ② 本机剪贴板 → 微信（v5.4 起仅旧侧车降级模式保留自动推图；新侧车由用户 Ctrl+V 显式触发）
  async pollClipOut() {
    if (this.closed) return;
    if (this.clipMode !== 'legacy') return;
    if (this.suppressOutUntil && Date.now() < this.suppressOutUntil) return;
    try {
      const img = await readLocalImage();
      if (!img || !img.buf || !img.buf.length) return;
      const png = img.buf;
      if (png.length > MAX_CLIP_BYTES) return;
      const fpOut = imgFingerprint(png);
      if (fpOut && fpOut === this.lastInFp) return; // 刚从微信拉下来的，别再推回去
      const h = crypto.createHash('sha1').update(png).digest('hex');
      if (h === this.lastPushedClipHash) return;
      const r = await req(`${this.base}/api/clip/image`, {
        method: 'POST',
        headers: { 'Content-Type': img.mime || 'image/png' },
        body: png,
        timeout: 15000,
      });
      if (r.ok) {
        this.lastPushedClipHash = h;
        if (fpOut) this.lastOutFp = fpOut;
        log('info', 'clip.to-wechat', { bytes: png.length, verified: (r.json && r.json.verified) || false });
        try {
          const meta = await req(`${this.base}/api/clip/meta`, { timeout: 4000 });
          const mh = (meta.json && meta.json.hash) || '';
          if (mh) this.lastClipHash = mh;
        } catch (_) {}
      }
    } catch (e) {
      log('warn', 'clip.out-error', { err: String(e && e.message) });
    }
  }

  // ③ 远端「发送文件」→ 本机文件对话框（同时充当客户端在线心跳）
  async pollPickFile() {
    if (this.closed) return;
    try {
      const r = await req(`${this.base}/api/pickfile`, { timeout: 3000 });
      const p = r.json || {};
      if (!p.pending || p.ts === this.lastPickTs) return;
      this.lastPickTs = p.ts;
      log('info', 'pickfile.pending', { ts: p.ts, title: p.title || '' });
      const files = await this.askFiles();
      if (files && files.length) await this.sendFiles(files);
      await req(`${this.base}/api/pickfile/ack`, { method: 'POST', timeout: 4000 });
    } catch (e) {
      log('warn', 'pickfile.error', { err: String(e && e.message) });
    }
  }

  async askFiles() {
    try {
      const parent = (this.win && !this.win.isDestroyed()) ? this.win : undefined;
      const res = parent
        ? await electron.dialog.showOpenDialog(parent, { title: '选择要发送到微信的文件', buttonLabel: '发送', properties: ['openFile', 'multiSelections'] })
        : await electron.dialog.showOpenDialog({ title: '选择要发送到微信的文件', buttonLabel: '发送', properties: ['openFile', 'multiSelections'] });
      if (res.canceled) return [];
      return res.filePaths || [];
    } catch (e) {
      log('warn', 'pickfile.dialog-error', { err: String(e && e.message) });
      return [];
    }
  }

  // ④ + ⑤ 上传并触发发送
  async sendFiles(filePaths) {
    const names = [];
    const list = (filePaths || []).filter(Boolean);
    for (let i = 0; i < list.length; i += 1) {
      const p = list[i];
      try {
        const buf = fs.readFileSync(p);
        // v5.4：进度反馈（helper 面板监听 wechat:xfers；上传是按文件整体发，故给「第 i/N 个」）
        sendXfers(this.win, { kind: 'upload', name: path.basename(p), index: i + 1, count: list.length, pct: Math.round((i * 100) / list.length), phase: 'uploading' });
        const fd = new FormData();
        fd.append('file', new Blob([buf]), path.basename(p));
        const up = await req(`${this.base}/api/upload?path=/`, {
          method: 'POST',
          body: fd,
          timeout: 120000,
          as: 'json',
        });
        if (up.ok) {
          const nm = path.basename(p);
          names.push(nm);
          log('info', 'send.uploaded', { name: nm, size: buf.length });
          sendXfers(this.win, { kind: 'upload', name: nm, index: i + 1, count: list.length, pct: Math.round(((i + 1) * 100) / list.length), phase: 'uploaded' });
        } else {
          log('warn', 'send.upload-fail', { name: p, status: up.status, err: up.err || '' });
          sendXfers(this.win, { kind: 'upload', name: path.basename(p), index: i + 1, count: list.length, pct: 0, phase: 'failed', err: up.err || ('HTTP ' + up.status) });
        }
      } catch (e) {
        log('warn', 'send.read-fail', { name: p, err: String(e && e.message) });
        sendXfers(this.win, { kind: 'upload', name: String(p), phase: 'failed', err: String(e && e.message) });
      }
    }
    let last = null;
    for (const nm of names) {
      last = await req(`${this.base}/api/send?name=${encodeURIComponent(nm)}`, { method: 'POST', timeout: 60000 });
      log(last.ok ? 'info' : 'warn', 'send.trigger', { name: nm, status: last.status, reason: (last.json && last.json.reason) || '' });
      sendXfers(this.win, { kind: 'send', name: nm, pct: last.ok ? 100 : 0, phase: last.ok ? 'sent' : 'failed' });
    }
    return { uploaded: names, last };
  }

  async restoreWindows() {
    const r = await req(`${this.base}/api/win?act=restore`);
    log(r.ok ? 'info' : 'warn', 'win.restore', { status: r.status, windows: (r.json && r.json.windows) || [] });
    return r;
  }

  // —— v5.4 上行：本机剪贴板 → 容器（由 main 的 wechat:paste 调用）——

  /** 文字：POST /api/clip/text {text}（侧车写 xclip + ctrl+v 到微信） */
  async postText(text) {
    const t = String(text == null ? '' : text);
    if (!t) return { ok: false, reason: 'empty' };
    const r = await req(`${this.base}/api/clip/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: t }),
      timeout: 20000,
    });
    if (r.ok) {
      sendXfers(this.win, { kind: 'paste', name: '文字', pct: 100, phase: 'pasted', size: t.length });
      log('info', 'clip.text-to-wechat', { chars: t.length });
      this.__bumpLocalWrite(r.json);
    } else {
      log('warn', 'clip.text-to-wechat-fail', { status: r.status, err: r.err || '', reason: (r.json && r.json.reason) || '' });
    }
    return r;
  }

  /** 图片：POST /api/clip/image?name=x.png，body=raw png bytes */
  async postImage(buf, name) {
    if (!buf || !buf.length) return { ok: false, reason: 'empty' };
    if (buf.length > MAX_CLIP_BYTES) return { ok: false, reason: 'too-big' };
    const nm = encodeURIComponent(String(name || `paste-${Date.now()}.png`));
    const r = await req(`${this.base}/api/clip/image?name=${nm}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: buf,
      timeout: 30000,
    });
    if (r.ok) {
      sendXfers(this.win, { kind: 'paste', name: String(name || '图片'), pct: 100, phase: 'pasted', size: buf.length });
      log('info', 'clip.image-to-wechat', { bytes: buf.length });
      this.__bumpLocalWrite(r.json);
    } else {
      log('warn', 'clip.image-to-wechat-fail', { status: r.status, err: r.err || '', reason: (r.json && r.json.reason) || '' });
    }
    return r;
  }

  /** 记录「本机写入容器剪贴板」产生的 seq，防止 pollClipIn 把自己写的内容又拉回来 */
  __bumpLocalWrite(json) {
    try {
      const seq = json && Number(json.seq);
      if (Number.isFinite(seq) && seq > 0) {
        this.lastLocalWriteSeq = Math.max(this.lastLocalWriteSeq, seq);
        this.lastSeq = Math.max(this.lastSeq, seq);
        log('info', 'clip.local-write-seq', { seq });
      } else {
        // 侧车没回 seq → 用时间窗兜底（3s 内不拉取）
        this.localWriteTs = Date.now();
      }
    } catch (_) {}
  }

  // —— v5.4 另存为（helper 面板 / 通知点击调用）——
  async saveAs(srcPath) {
    return saveAs(srcPath, this.win);
  }
}

// —— 主进程侧登记表 ——
const bridges = new Map(); // winId -> WeChatBridge

async function startFor(win, host, opts = {}) {
  try {
    if (!win || win.isDestroyed()) return null;
    if (bridges.has(win.id)) return bridges.get(win.id);
    const found = await discover(host, opts.apiPort);
    if (!found) {
      log('warn', 'bridge.discover-fail', { host });
      return null;
    }
    const b = new WeChatBridge(win, host, found.apiPort);
    bridges.set(win.id, b);
    b.start();
    win.on('closed', () => {
      try { b.stop(); } catch (_) {}
      bridges.delete(win.id);
    });
    return b;
  } catch (e) {
    log('warn', 'bridge.start-throw', { err: String(e && e.message) });
    return null;
  }
}

function anyBridge() {
  for (const b of bridges.values()) if (!b.closed) return b;
  return null;
}

function stopAll() {
  for (const b of bridges.values()) { try { b.stop(); } catch (_) {} }
  bridges.clear();
}

/** v5.4：双向传输历史（GET /api/transfers），供 helper 面板展示 */
async function listTransfers() {
  const b = anyBridge();
  if (!b) return { ok: false, reason: 'no-bridge', items: [] };
  const r = await req(`${b.base}/api/transfers`, { timeout: 6000 });
  const items = (r.json && (r.json.items || r.json.transfers)) || [];
  return { ok: !!r.ok, items, status: r.status, err: r.err || '' };
}

/** v5.4.6：列本机中转目录里的文件（面板「本机文件」列表：拖到桌面 / 双击打开 / 右键本机菜单） */
function listLocal(limit) {
  const cfg = getConfig();
  const dir = cfg.relayDir;
  const out = { ok: true, relayDir: dir, items: [] };
  try {
    const ents = fs.readdirSync(dir, { withFileTypes: true });
    const items = [];
    for (const d of ents) {
      if (!d.isFile()) continue;
      const p = path.join(dir, d.name);
      try {
        const st = fs.statSync(p);
        items.push({ name: d.name, path: p, size: st.size, mtime: Math.round(st.mtimeMs) });
      } catch (_) {}
    }
    items.sort((x, y) => y.mtime - x.mtime);
    const n = Number(limit);
    out.items = items.slice(0, (Number.isFinite(n) && n > 0) ? n : 60);
  } catch (e) {
    out.ok = false;
    out.reason = String((e && e.message) || e);
  }
  return out;
}

/** v5.4.7：把侧车 outbox 里那份文件下到本机临时目录（后续 saveAs 弹资源管理器） */
async function fetchExport(id, name) {
  const br = anyBridge();
  if (!br) return { ok: false, reason: 'no-bridge' };
  const base = process.env.TEMP || process.env.TMP || require('os').tmpdir();
  const dir = path.join(base, 'wxdlq');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  const nm = safeName(String(name || 'wechat-file'));
  const dst = uniquePath(dir, nm);
  const url = `${br.base}/api/dlq/file?id=${encodeURIComponent(String(id || ''))}`;
  const r = await downloadTo(url, dst, { timeout: 600000 });
  if (!r.ok) { try { fs.unlinkSync(dst); } catch (_) {} return r; }
  return { ok: true, path: dst, bytes: r.bytes, total: r.total };
}

/** v5.4.7：侧车「另存为」导出队列（远端微信右键另存为 → 已落到 NAS outbox） */
async function listExports() {
  const b = anyBridge();
  if (!b) return { ok: false, reason: 'no-bridge', items: [] };
  const r = await req(`${b.base}/api/dlq`, { timeout: 6000 });
  const items = (r.json && r.json.items) || [];
  return { ok: !!r.ok, items, status: r.status, err: r.err || '' };
}

/** v5.4.7：确认某条导出已处理完（本机已保存或用户取消），让侧车清掉 outbox 副本 */
async function exportDone(id) {
  const b = anyBridge();
  if (!b) return { ok: false, reason: 'no-bridge' };
  const r = await req(`${b.base}/api/dlq/done`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: String(id || '') }),
    timeout: 6000,
  });
  return { ok: !!r.ok, json: r.json || null, err: r.err || '' };
}

/** v5.4.9：远端微信「文件」气泡的屏幕坐标（AT-SPI），供本机做拖拽命中测试 */
let __bubbleInflight = null;
async function listBubbles() {
  if (__bubbleInflight) return __bubbleInflight;
  __bubbleInflight = __listBubblesOnce();
  try { return await __bubbleInflight; } finally { __bubbleInflight = null; }
}
/** 预热：拖拽手势一开始就调用（不等结果），让侧车 at-spi 扫描提前跑起来 */
function warmBubbles() {
  try { Promise.resolve(listBubbles()).catch(() => {}); } catch (_) {}
}
async function __listBubblesOnce() {
  const br = anyBridge();
  if (!br) return { ok: false, reason: 'no-bridge', items: [] };
  const r = await req(`${br.base}/api/bubbles`, { timeout: 25000 });
  const j = r.json || {};
  const ok = !!(r.ok && j.ok);
  if (!ok) log('warn', 'drag.bubbles', { status: r.status, err: r.err || '' });
  return { ok, items: j.items || [], screen: j.screen || [0, 0], status: r.status, err: r.err || '' };
}

/**
 * v5.5.0：图片/视频气泡取原文件——让远端微信自己「另存为」到侧车 outbox。
 * 远端 Linux 微信不发起 XDND，图片也没有文件名可查，只能走微信自己的右键另存为。
 */
async function saveBubble(x, y) {
  const br = anyBridge();
  if (!br) return { ok: false, reason: 'no-bridge' };
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);
  const r = await req(`${br.base}/api/bubble/drag`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ x: px, y: py }),
    timeout: 120000,
  });
  const j = r.json || {};
  const ok = !!(r.ok && j.ok);
  log(ok ? 'info' : 'warn', 'save.bubble', { x: px, y: py, ok, reason: j.reason || '', name: j.name || '', size: j.size || 0, status: r.status, err: r.err || '' });
  return { ok, name: j.name || '', size: j.size || 0, path: j.path || '', reason: j.reason || '', items: j.items || [] };
}

/** v5.4.9：把远端某条消息文件下载到本机临时目录（供 webContents.startDrag 用） */
async function fetchMsgFile(name, size) {
  const br = anyBridge();
  if (!br) return { ok: false, reason: 'no-bridge' };
  const nm = safeName(String(name || 'wechat-file'));
  if (!nm) return { ok: false, reason: 'bad-name' };
  const base = process.env.TEMP || process.env.TMP || require('os').tmpdir();
  const dir = path.join(base, 'wxdrag');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  const dst = path.join(dir, nm);
  let want = 0;
  try { want = parseInt(String(size || '0'), 10) || 0; } catch (_) {}
  try {
    const st = fs.statSync(dst);
    if (st.isFile() && st.size > 0 && (!want || st.size === want)) {
      return { ok: true, path: dst, bytes: st.size, cached: true };
    }
  } catch (_) {}
  const url = `${br.base}/api/msgfile?name=${encodeURIComponent(nm)}`;
  const r = await downloadTo(url, dst, { timeout: 600000 });
  if (!r.ok) { try { fs.unlinkSync(dst); } catch (_) {} return r; }
  return { ok: true, path: dst, bytes: r.bytes, total: r.total };
}

module.exports = {
  startFor, anyBridge, stopAll, discover, WeChatBridge,
  // v5.4 新增
  saveAs, openPath, revealPath, getConfig, setRelayDir, listTransfers, defaultRelayDir,
  // v5.4.6
  listLocal,
  // v5.4.7
  listExports, exportDone, fetchExport,
  // v5.4.9
  listBubbles, fetchMsgFile, warmBubbles,
  // v5.5.0
  saveBubble,
};
