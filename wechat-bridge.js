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
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

let electron = null;
try { electron = require('electron'); } catch (_) { electron = null; }

const HANDOFF_MS = 2000;
const CLIP_MS = 1000;      // v5.7：/api/clip/state 每 1s（clipwatch 采样本就 1s；端到端 ≤3s，AC-04/21）
const PICK_MS = 1000;
const UPLOAD_TIMEOUT_MS = 120000;   // v5.8（D7）：上传超时；进度卡 ttl 与之对齐（+15s 余量）
// v5.8（小欧 / D8）：上传超时按文件大小递增（8s/MB，下限 120s、上限 1h）——>20MB 慢网不再 120s 就超时
function uploadTimeoutFor(size) {
  const bytes = Number(size) || 0;
  return Math.max(UPLOAD_TIMEOUT_MS, Math.min(3600000, UPLOAD_TIMEOUT_MS + Math.ceil(bytes / 1048576) * 8000));
}
const FETCH_TIMEOUT = 6000;
const MAX_CLIP_BYTES = 20 * 1024 * 1024;
// v5.9（N3）：本地回声 TTL 15s → 5s。clipwatch 自身的回声窗是 [-2s, +3s]（echo.json age<=3s 跳过），
//   5s = 3s 窗口 + 2s 采样/poll 余量；超过 5s 微信侧再复制相同内容不再被误当回声跳过（按新内容同步）。
const LOCAL_ECHO_TTL_MS = 5000;
const DEFAULT_RELAY_DIRNAME = '微信助手';
// v5.8（D14）：discover 单端口探测超时 1s → 2s（容器/NAS 刚唤醒时 1s 常误判「连不上」）
const DISCOVER_TIMEOUT_MS = 2000;
// v5.8（D6）：kind:'clipIn' 的 phase 契约（与 webroot fnos-drop.js xferEvent 对齐）
//   pull / done / failed —— 进行中 / 完成 / 失败
//   apply-failed        —— 写入失败，自动重试中（webroot 显示「正在自动重试…」）
//   give-up             —— 连续 5 次失败，已放弃（webroot 显示「已放弃这条内容」）
//   recovered           —— kind:'clipMode' 从 legacy 恢复新版模式
const CLIP_PHASE = Object.freeze({
  PULL: 'pull', DONE: 'done', FAILED: 'failed', RETRY: 'apply-failed', GIVE_UP: 'give-up', RECOVERED: 'recovered',
});
function sha1Hex(buf) {
  try { return crypto.createHash('sha1').update(buf).digest('hex'); } catch (_) { return ''; }
}

/** 文件落地 / 同步提示：Windows 通知（点通知→在资源管理器里定位） */
function notify(title, body, onClick, opts) {
  // v5.13 SIM-01：同一提示 10 秒内不重复弹（防刷屏）
  try {
    const k = String(title) + '\u0000' + String(body || '');
    const t = Date.now();
    if (!notify._last) notify._last = {};
    if (notify._last[k] && (t - notify._last[k]) < 10000) return false;
    notify._last[k] = t;
  } catch (_) {}
  try {
    const N = electron && electron.Notification;
    if (N && (typeof N.isSupported !== 'function' || N.isSupported())) {
      const n = new N({ title: String(title), body: String(body || ''), silent: !!(opts && opts.silent) });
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

function fmtSize(n) {
  const v = Number(n) || 0;
  if (v >= 1024 * 1024 * 1024) return (v / (1024 * 1024 * 1024)).toFixed(1) + ' GB';
  if (v >= 1024 * 1024) return (v / (1024 * 1024)).toFixed(1) + ' MB';
  if (v >= 1024) return (v / 1024).toFixed(1) + ' KB';
  return v + ' B';
}

/**
 * v5.7（小劳）：把剪贴板失败原因/状态码翻译成「用户可读中文 + 下一步建议」（FR-F3 / AC-26 / AC-37）。
 * 已是中文可读文案时原样返回；未知英文原因返回原文 + 重试建议。
 * 同时被 main.js 通过 require('./wechat-bridge.js').describeClipReason 复用。
 */
function clipReasonText(code) {
  const c = String(code == null ? '' : code).trim();
  if (!c) return '未知原因：请重试一次；仍失败请打开助手面板查看传输历史';
  const s = c.toLowerCase();
  // v5.8（D9）：先翻译「已知纯中文哨兵」（历史/服务端可能直接回中文常量）
  if (s.includes('没找到微信窗口')) return '容器里没找到微信窗口（可能未登录或被关闭）：请在微信容器里登录并保持窗口打开';
  if (s.includes('写容器剪贴板失败')) return '容器剪贴板写入失败（xclip 异常）：请重试；仍失败请重启 NAS 上的微信容器';
  if (s.includes('容器未响应')) return '连不上微信容器（NAS 6082 无响应）：请确认 NAS 上的微信容器正在运行，且本机与 NAS 的 Tailscale/局域网连通';
  if (s.includes('请先在飞牛桌面里打开')) return '未找到微信窗口：请先在飞牛桌面里打开「微信」，再重试';
  // v5.8（D9）：已是中文可读文案（如「文件不存在…：备份404.docx」）必须原样返回，不能再被下面的数字规则误翻译
  if (/[\u4e00-\u9fa5]/.test(c)) return c;
  if (s.includes('give-up') || s.includes('give up')) return '连续 5 次处理失败，已放弃这条内容：请在微信里重新复制一次';
  if (s.includes('apply-failed')) return '写入本机剪贴板/中转目录失败，正在自动重试（最多 5 次）';
  // 状态码用字母数字边界匹配：避免把文件名里的 404/413 等数字当状态码
  const codeRe = (n) => new RegExp('(^|[^0-9a-z])' + n + '([^0-9a-z]|$)');
  if (s.includes('too-big') || s.includes('too large') || codeRe('413').test(s)) return '内容超过剪贴板 20MB 上限：请改用拖拽到窗口或「发送文件」按钮（走中转目录，不受 20MB 限制）';
  if (codeRe('401').test(s) || s.includes('unauthorized')) return '微信助手侧车拒绝了请求（401，访问令牌不匹配）：请在 NAS 端检查微信助手令牌配置';
  if (codeRe('409').test(s)) return '容器里没找到微信窗口（可能未登录或被关闭）：请在微信容器里登录并保持窗口打开';
  if (codeRe('415').test(s) || s.includes('must be raw png')) return '图片格式不被旧侧车接受（要求 PNG）：请升级 NAS 微信助手，或把图片另存为 PNG 后再试';
  if (codeRe('502').test(s)) return '容器剪贴板写入失败（xclip 异常）：请重试；仍失败请重启 NAS 上的微信容器';
  if (codeRe('404').test(s) || s.includes('not found') || s.includes('no such')) return 'NAS 微信助手接口不可用（404，版本过旧或文件已失效）：请升级 NAS 微信助手到 5.4+';
  if (s.includes('set-clipboard') || s.includes('clipboard-unsupported')) return '文件已保存到中转目录，但写入系统剪贴板失败：请在微信助手面板里打开中转目录手动拖出';
  if (s.includes('no-source') || s.includes('fetch-failed') || s.includes('file-fetch-fail')) return '微信侧文件下载失败（文件可能已被移动/删除或侧车不可读）：请重新在微信里复制一次';
  if (s.includes('write-clipboard-failed') || s.includes('to-local-fail')) return '写入本机剪贴板失败：请确认系统剪贴板可用（没有其它程序占用），稍后重试';
  if (s.includes('convert-failed') || s.includes('convert-throw')) return '图片解码/转 PNG 失败：请确认剪贴板里的是有效图片（可先另存为 PNG 再试）';
  if (s.includes('empty')) return '剪贴板为空：请先复制文件/图片/文字，再按 Ctrl+V';
  if (s.includes('timeout') || s.includes('abort') || s.includes('econn') || s.includes('fetch failed')) return '连不上微信容器（NAS 6082 无响应）：请确认 NAS 上的微信容器正在运行，且本机与 NAS 的 Tailscale/局域网连通';
  if (s.includes('no-bridge') || s.includes('no-window')) return '未找到微信窗口：请先在飞牛桌面里打开「微信」，再重试';
  if (s.includes('bad-url')) return '微信窗口还没加载完成：请等 2 秒后再重试';
  return c + '（请重试一次；仍失败请打开助手面板查看传输历史）';
}

/**
 * 在微信窗内弹可见进度/结果卡片（webroot 的 window.__wxProg 统一进度卡）。
 * webroot 的 xferEvent() 只处理 paste/upload/send/saveas，不处理 kind:'clipIn'，
 * 所以剪贴板下行的「降级 / 重试 / 放弃 / 写入成功」必须从桥这边直接驱动 __wxProg（FR-F5 / AC-26）。
 * 页面没有 __wxProg 时插入极简右下角浮层兜底（不依赖 webroot 版本）。
 */
function uiCard(win, o) {
  try {
    if (!win || (typeof win.isDestroyed === 'function' && win.isDestroyed())) return;
    const wc = win.webContents;
    if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return;
    const kind = String((o && o.kind) || 'show'); // show | done | fail
    const payload = {
      id: String((o && o.id) || 'clip-in'),
      title: String((o && o.title) || '剪贴板同步'),
      stage: String((o && o.stage) || ''),
      msg: String((o && o.msg) || ''),
      pct: (o && o.pct != null) ? Number(o.pct) : null,
      ttl: Number((o && o.ttl) || 12000),
      icon: kind === 'fail' ? 'fail' : kind,
    };
    const js = '(function(){var o=' + JSON.stringify(payload) + ';try{var P=window.__wxProg;if(P){var fn=o.icon==="fail"?(P.fail||P.show):(o.icon==="done"?(P.done||P.show):P.show);if(fn){fn({id:o.id,title:o.title,stage:o.stage,msg:o.msg,pct:o.pct==null?undefined:o.pct,ttl:o.ttl});return;}}}catch(e){}try{if(!document.body)return;var d=document.createElement("div");d.textContent=o.title+"："+o.stage+(o.msg?(" · "+o.msg):"");d.style.cssText="position:fixed;right:16px;bottom:16px;z-index:2147483647;max-width:440px;padding:10px 14px;border-radius:10px;background:"+(o.icon==="fail"?"#8b1e1e":(o.icon==="done"?"#1e3a2b":"#26323e"))+";color:#fff;font:13px/1.5 system-ui,\\"Microsoft YaHei\\",sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4);white-space:pre-wrap";document.body.appendChild(d);setTimeout(function(){try{d.remove()}catch(e){}},Math.min(o.ttl,15000));}catch(e){}})()';
    const p = wc.executeJavaScript(js, true);
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (_) {}
}

/** 系统通知；通知不可用（或平台不支持）时退回页面卡片，保证结果一定可见 */
function notifyOrCard(win, title, body) {
  const ok = notify(title, body, null);
  if (!ok) uiCard(win, { kind: 'done', id: 'clip-in', title: String(title || '剪贴板同步'), stage: String(body || ''), ttl: 5000 });
  return ok;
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

/** v5.9（N7）：异步执行外部命令（PowerShell / osascript），替代会冻结主进程 UI 的 spawnSync。
 *  @returns {Promise<{status:number, stderr:string, err:string}>} status=0 成功；超时=-2；启动失败=-1 */
function runCliAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; resolve(r); } };
    try {
      const cp = require('child_process');
      cp.execFile(cmd, args, {
        timeout: opts.timeout || 15000,
        windowsHide: opts.windowsHide !== false,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      }, (err, stdout, stderr) => {
        const se = String(stderr || '');
        if (err) {
          const status = typeof err.code === 'number' ? err.code : (err.killed ? -2 : -1);
          finish({ status, stderr: se || String((err && err.message) || err), err: String((err && err.message) || err) });
        } else {
          finish({ status: 0, stderr: se, err: '' });
        }
      });
    } catch (e) {
      finish({ status: -1, stderr: '', err: String((e && e.message) || e) });
    }
  });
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
    return { ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' };
  } finally {
    clearTimeout(timer);
  }
}

/** 从 <host> 自动嗅探接口端口（默认 6082 = P+2，P 由安装时的 wizard_port 决定） */
async function discover(host, overridePort) {
  const cands = [];
  if (overridePort) cands.push(Number(overridePort));
  for (let p = 6082; p <= 6102; p += 1) if (!cands.includes(p)) cands.push(p);
  // v5.7：并发探测。原来 21 个端口串行 ×900ms ≈ 19s，容器没起时用户按 Ctrl+V 会长时间没反应；
  // v5.8（D14）：单端口超时 1s → 2s（NAS 休眠唤醒/Tailscale 抖动时 1s 常误报「连不上」），并发后最坏 ≈2s。
  const probe = async (p) => {
    const r = await req(`http://${host}:${p}/health`, { timeout: DISCOVER_TIMEOUT_MS });
    return (r.ok && r.json && r.json.ok) ? { apiPort: p, webPort: p - 2 } : null;
  };
  const results = await Promise.all(cands.map((p) => probe(p).catch(() => null)));
  for (const x of results) if (x) return x;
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

// ==================== v5.7（小美）：失败分级 + 可读原因 + 下一步建议（FR-F3 / AC-36 / AC-37） ====================
/**
 * 把底层错误翻译成「可读原因 + 下一步建议」，所有 failed 回执都带 err/hint/level。
 * @param {string} phase upload|send|download|saveAs|open|poll
 * @param {{status?:number, err?:string, reason?:string, code?:string, tooBig?:boolean, limit?:string, noBridge?:boolean}} info
 */
function classifyFailure(phase, info) {
  const it = info || {};
  const raw = String(it.err || it.reason || it.message || '').slice(0, 300);
  const st = Number(it.status) || 0;
  const code = String(it.code || '').toUpperCase();
  let level = 'unknown';
  let err = '操作失败' + (raw ? '：' + raw : '');
  let hint = '请稍后重试；若持续失败，请打开助手面板查看传输历史，或重启飞牛客户端后再试。';
  if (phase === 'send' && st === 502 && raw) {
    // v5.9（2026-12-18）：/api/send 的 502 是侧车「没把文件挂进微信输入框」，不是容器没起来 ——
    // 有 raw（侧车 job.msg）时按微信侧失败报，别再说「微信容器未运行」
    // v5.10.1（2026-12-18）：放到 too-big 之前 —— 侧车的「无法发送超过 1G」不能被误判成 20MB 上传超限
    level = 'wechat';
    err = '微信没有完成发送：' + raw;
    hint = /1\s?G/i.test(raw)
      ? '微信单文件上限 1 GB，请压缩或分卷后再发。'
      : '请确认微信已登录、窗口在前台并打开了一个聊天，然后再点一次重试。';
  } else if (it.tooBig || st === 413 || /too[- ]?big|too large|超过|超限/i.test(raw)) {
    level = 'too-big';
    err = '文件超过大小限制（' + (it.limit || '20MB') + '）';
    hint = '请压缩或拆分文件后再发送；大文件可走 NAS 中转目录传输。';
  } else if (it.noBridge || /no-bridge|no-win/i.test(String(it.reason || '') + ' ' + String(it.err || ''))) {
    level = 'bridge';
    err = '微信本机对接桥未启动（微信窗口没打开）';
    hint = '请先在飞牛桌面打开「微信」窗口，等微信画面出现后再重试。';
  } else if (st === 401 || st === 403 || code === 'EACCES' || code === 'EPERM') {
    level = 'permission';
    err = '没有权限访问（' + (st ? 'HTTP ' + st : '权限不足') + '）';
    hint = '请检查中转目录是否存在、当前用户有没有写入权限；可在助手面板「中转设置」换一个可写目录。';
  } else if (st === 502 || st === 503 || st === 504) {
    level = 'container';
    err = '微信容器未运行或未就绪（HTTP ' + st + '）';
    hint = '请到飞牛应用中心确认「微信」容器已启动并完成登录，然后重试。';
  } else if (st === 404) {
    level = 'notfound';
    err = '微信容器里找不到这个文件（HTTP 404）';
    hint = '请等文件传输完成后再试，或在微信里重新发送该文件。';
  } else if (st >= 500) {
    level = 'container';
    err = '微信容器内部出错（HTTP ' + st + '）';
    hint = '请稍后重试；可到飞牛应用中心查看「微信」容器是否正常运行。';
  } else if (st >= 400) {
    err = '微信服务拒绝了请求（HTTP ' + st + (raw ? '：' + raw : '') + '）';
    hint = '请稍后重试；若持续失败请在助手面板查看传输历史。';
  } else if (code === 'ENOSPC') {
    level = 'io';
    err = '本机磁盘空间不足，写不进去了';
    hint = '请清理本机磁盘（或在助手面板换一个磁盘上的中转目录）后重试。';
  } else if (code === 'ENOENT') {
    level = 'io';
    err = '文件不存在（可能已被移动或删除）';
    hint = '请确认文件还在，或重新选择文件后再试。';
  } else if (code === 'ECONNREFUSED' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || code === 'ENOTFOUND'
    || code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'EAI_AGAIN'
    || /fetch failed|aborted|timeout|socket|network|connect/i.test(raw) || (!st && raw)) {
    level = 'network';
    err = '连不上 NAS 上的微信服务（网络不通或微信容器未运行）';
    hint = '请确认 NAS 在线、Tailscale 已连接，并在飞牛应用中心确认「微信」容器已启动后重试。';
  } else if (!raw && !st) {
    err = '操作失败（没有拿到具体原因）';
  }
  return { level, err: String(err).slice(0, 200), hint, code, raw };
}

/**
 * v5.7：流式 multipart 上传（字节级进度、不把整个文件读进内存；大文件不 OOM）。
 * 与 sidecar /api/upload 的 parse_multipart 兼容：multipart/form-data，字段名 file。
 */
function uploadFileStream(urlStr, filePath, fileName, onProgress, timeout) {
  return new Promise((resolve) => {
    let st = null;
    try { st = fs.statSync(filePath); } catch (e) {
      return resolve({ ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' });
    }
    if (!st.isFile()) return resolve({ ok: false, status: 0, err: '不是一个普通文件' });
    let u = null;
    try { u = new URL(urlStr); } catch (e) { return resolve({ ok: false, status: 0, err: String((e && e.message) || e) }); }
    const boundary = '----wxbridge' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    const safeFn = String(fileName || 'file').replace(/["\r\n\\]/g, '_');
    const head = Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="' + safeFn + '"\r\nContent-Type: application/octet-stream\r\n\r\n', 'utf8');
    const tail = Buffer.from('\r\n--' + boundary + '--\r\n', 'utf8');
    const total = head.length + st.size + tail.length;
    let settled = false;
    const finish = (r) => { if (settled) return; settled = true; resolve(r); };
    let req = null;
    try {
      req = http.request({
        hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, method: 'POST',
        headers: { 'Content-Type': 'multipart/form-data; boundary=' + boundary, 'Content-Length': total },
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (_) {}
          finish({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, json });
        });
        res.on('error', (e) => finish({ ok: false, status: res.statusCode || 0, err: String((e && e.message) || e), code: (e && e.code) || '' }));
      });
    } catch (e) {
      return finish({ ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' });
    }
    req.setTimeout(timeout || 120000, () => {
      try { req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })); } catch (_) {}
    });
    req.on('error', (e) => finish({ ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' }));
    try {
      req.write(head);
      const rs = fs.createReadStream(filePath, { highWaterMark: 1 << 20 });
      let sent = 0;
      let lastEmit = 0;
      rs.on('data', (chunk) => {
        sent += chunk.length;
        const now = Date.now();
        if (now - lastEmit > 120 || sent >= st.size) {
          lastEmit = now;
          try { if (typeof onProgress === 'function') onProgress(Math.min(sent, st.size), st.size); } catch (_) {}
        }
      });
      rs.on('error', (e) => {
        try { req.destroy(); } catch (_) {}
        finish({ ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' });
      });
      rs.on('end', () => { try { req.end(tail); } catch (_) {} });
      rs.pipe(req, { end: false });
    } catch (e) {
      finish({ ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' });
    }
  });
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

// v5.7：最近传输事件环（即使 NAS 断开也能在助手面板看最近历史）
const XFER_RECENT = [];
function recentXfers(limit) {
  const n = Number(limit);
  const arr = XFER_RECENT.slice((Number.isFinite(n) && n > 0) ? -n : -60);
  return arr.map((x) => Object.assign({}, x));
}

/** 进度广播：webContents.send('wechat:xfers', {id, name, done, total, pct, done:bool}) */
function sendXfers(win, payload) {
  try {
    if (payload && typeof payload === 'object') {
      XFER_RECENT.push(Object.assign({ ts: Date.now() }, payload));
      if (XFER_RECENT.length > 200) XFER_RECENT.splice(0, XFER_RECENT.length - 200);
    }
  } catch (_) {}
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
      rs.on('error', (e) => { try { ws.destroy(); } catch (_) {} finish({ ok: false, err: String((e && e.message) || e), code: (e && e.code) || '' }); });
      ws.on('error', (e) => { try { rs.destroy(); } catch (_) {} finish({ ok: false, err: String((e && e.message) || e), code: (e && e.code) || '' }); });
      ws.on('finish', () => { emit(100, { finished: true }); finish({ ok: true, bytes: done, total }); });
      rs.pipe(ws);
    } catch (e) {
      finish({ ok: false, err: String((e && e.message) || e), code: (e && e.code) || '' });
    }
  });
}

/** 另存为：弹本机保存框 → 流式复制（带进度）→ 返回 {ok, dst} */
async function saveAs(srcPath, win) {
  const src = String(srcPath || '');
  const name = src ? path.basename(src) : 'file';
  const id = 'save-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const fail = (reason, code) => {
    const c = classifyFailure('saveAs', { err: String(reason || 'failed'), code: code || '' });
    sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'failed', err: c.err, hint: c.hint, level: c.level, raw: c.raw });
    log('warn', 'saveas.fail', { src, reason: String(reason || ''), hint: c.hint });
    try { notify('另存为失败', c.err + '\n' + c.hint); } catch (_) {}
    return { ok: false, reason: c.err, hint: c.hint, level: c.level, code: c.code };
  };
  if (!src) return fail('没有选择要保存的文件（路径为空）');
  try {
    if (!fs.existsSync(src)) return fail('文件不存在（可能已被移动或删除）');
    if (!fs.statSync(src).isFile()) return fail('目标不是一个普通文件');
  } catch (e) { return fail(String((e && e.message) || e), (e && e.code) || ''); }
  const cfg = getConfig();
  sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'dialog' }); // 300ms 内有反馈
  let res = null;
  try {
    const parent = (win && win.webContents && !win.isDestroyed()) ? win : undefined;
    const opts = { title: '另存为', defaultPath: path.join(cfg.relayDir, name) };
    res = parent ? await electron.dialog.showSaveDialog(parent, opts) : await electron.dialog.showSaveDialog(opts);
  } catch (e) {
    return fail(String((e && e.message) || e), (e && e.code) || '');
  }
  if (!res || res.canceled || !res.filePath) {
    sendXfers(win, { id, kind: 'saveAs', name, pct: 0, phase: 'canceled' });
    log('info', 'saveas.canceled', { src });
    return { ok: false, canceled: true };
  }
  const dst = res.filePath;
  const dstName = path.basename(dst) || name;
  // 同路径保护：默认目标常与源（中转目录内的文件）相同；直接复制会截断源文件 → 视为已完成
  try {
    if (path.resolve(dst) === path.resolve(src)) {
      let bytes = 0;
      try { bytes = fs.statSync(src).size || 0; } catch (_) {}
      log('info', 'saveas.same-path', { src, dst });
      sendXfers(win, { id, kind: 'saveAs', name: dstName, pct: 100, phase: 'done', finished: true, done: bytes, total: bytes, dst });
      return { ok: true, dst, bytes, skipped: true };
    }
  } catch (_) {}
  sendXfers(win, { id, kind: 'saveAs', name: dstName, pct: 0, phase: 'copy', done: 0 });
  const r = await copyWithProgress(src, dst, win, { id, kind: 'saveAs', name: dstName, phase: 'copy' });
  if (!r.ok) {
    const c = classifyFailure('saveAs', { err: r.err || 'copy-failed', code: r.code || '' });
    sendXfers(win, { id, kind: 'saveAs', name: dstName, pct: 0, phase: 'failed', err: c.err, hint: c.hint, level: c.level, raw: c.raw });
    log('warn', 'saveas.fail', { src, dst, err: r.err || '', hint: c.hint });
    try { notify('另存为失败', c.err + '\n' + c.hint); } catch (_) {}
    return { ok: false, reason: c.err, hint: c.hint, level: c.level, code: c.code };
  }
  sendXfers(win, { id, kind: 'saveAs', name: dstName, pct: 100, phase: 'done', finished: true, done: r.bytes, total: r.total || r.bytes, dst });
  log('info', 'saveas.ok', { src, dst, bytes: r.bytes });
  return { ok: true, dst, bytes: r.bytes };
}

/** 打开（关联程序）/ 定位（资源管理器）
 *  v5.7：Electron 的 shell.openPath 返回「空串=成功 / 非空串=错误文案」，之前把错误文案丢掉了（silent）。
 *        现在返回可读原因 + 下一步建议（AC-16：无关联程序必须明确提示）。 */
function explainOpenError(msg, p) {
  const raw = String(msg || '').trim();
  const ext = (() => { try { return path.extname(String(p || '')).toLowerCase() || '该类型'; } catch (_) { return '该类型'; } })();
  if (/no application|not associated|没有.*关联|找不到.*关联|关联.*程序|Failed to open path|Failed to launch|找不到应用程序|没有默认应用/i.test(raw)) {
    return {
      level: 'no-assoc',
      err: '本机没有可打开「' + ext + '」文件的关联程序',
      hint: '请右键该文件 →「打开方式」选择一个程序并勾选「始终使用此应用」；或先安装对应软件后再试。',
      raw,
    };
  }
  if (/access is denied|拒绝访问|permission|EACCES|EPERM/i.test(raw)) {
    return { level: 'permission', err: '没有权限打开该文件', hint: '请检查文件是否被占用或只读，或在资源管理器中定位后手动打开。', raw };
  }
  if (/not found|不存在|ENOENT/i.test(raw)) {
    return { level: 'io', err: '文件不存在（可能已被移动或删除）', hint: '请重新在微信里接收该文件后再试。', raw };
  }
  return {
    level: 'unknown',
    err: '本机关联程序打开失败' + (raw ? '：' + raw.slice(0, 120) : ''),
    hint: '可在文件上右键选「在资源管理器中显示」后手动打开，或到系统设置里配置该类型的默认程序。',
    raw,
  };
}
async function openPath(p) {
  const abs = String(p || '');
  if (!abs) return { ok: false, err: '没有选择要打开的文件（路径为空）', hint: '请先在列表里选中文件再点「打开」。', level: 'unknown' };
  try {
    if (!fs.existsSync(abs)) return { ok: false, err: '文件不存在（可能已被移动或删除）', hint: '请重新在微信里接收该文件后再试。', level: 'io' };
    const msg = await electron.shell.openPath(abs);
    if (!msg) return { ok: true };
    const x = explainOpenError(msg, abs);
    log('warn', 'open.fail', { path: abs, level: x.level, msg: String(msg).slice(0, 200) });
    return { ok: false, err: x.err, hint: x.hint, level: x.level, raw: x.raw };
  } catch (e) {
    const x = explainOpenError(String((e && e.message) || e), abs);
    log('warn', 'open.throw', { path: abs, err: String((e && e.message) || e) });
    return { ok: false, err: x.err, hint: x.hint, level: x.level, raw: x.raw };
  }
}
// v5.9（N2）：定位文件失败不再返回裸 {err}（会被 classifyFailure 判成 network「连不上 NAS」），
//   自带可读原因 + 下一步建议 + 分级；文件不存在提前判（showItemInFolder 对不存在的路径不报错）。
function revealPath(p) {
  const abs = String(p || '');
  if (!abs) return { ok: false, err: '没有选择要定位的文件（路径为空）', hint: '请先在列表里选中文件再点「在资源管理器中显示」。', level: 'unknown' };
  try {
    if (!fs.existsSync(abs)) {
      return { ok: false, err: '文件不存在（可能已被移动或删除）', hint: '请重新在微信里接收该文件，或到本机中转目录确认文件还在后再试。', level: 'io' };
    }
  } catch (_) {}
  try {
    electron.shell.showItemInFolder(abs);
    return { ok: true };
  } catch (e) {
    const msg = String((e && e.message) || e || '');
    log('warn', 'reveal.fail', { path: abs.slice(0, 200), err: msg.slice(0, 200) });
    return {
      ok: false,
      err: '无法在资源管理器中显示该文件' + (msg ? '：' + msg : ''),
      hint: '可右键该文件 →「复制本机路径」，再到资源管理器地址栏粘贴打开；若文件已被移动，请重新接收后再试。',
      level: 'unknown',
    };
  }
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

/** v5.8（D2）：写图后读回校验 —— Electron 44 部分环境下 clipboard.write([ClipboardItem]) 会静默 no-op（不抛错也不写入）。
 *  @returns {Promise<true|false|null>} true=读回有图片；false=读回无图片（no-op）；null=无法校验（无 read API / 抛错） */
async function verifyClipboardHasImage(cb) {
  if (!cb || typeof cb.read !== 'function') return null;
  try {
    const items = await cb.read();
    const arr = Array.isArray(items) ? items : [];
    for (const it of arr) {
      const types = (it && Array.isArray(it.types)) ? it.types : [];
      const tm = types.find((t) => /^image\//i.test(String(t)));
      if (!tm) continue;
      try {
        const blob = await it.getType(tm);
        const b = blob ? Buffer.from(await blob.arrayBuffer()) : null;
        if (b && b.length) return true;
      } catch (_) {}
    }
    return false;
  } catch (_) {
    return null;
  }
}

async function writeLocalImage(buf, mime) {
  const cb = electron.clipboard;
  if (!cb) return false;
  const type = mime || 'image/png';
  const CI = (typeof globalThis.ClipboardItem === 'function') ? globalThis.ClipboardItem
    : (electron && typeof electron.ClipboardItem === 'function' ? electron.ClipboardItem : null);
  if (typeof cb.write === 'function' && CI) {
    try {
      const ret = await cb.write([new CI({ [type]: new Blob([buf], { type }) })]);
      if (ret === false) {
        log('warn', 'clip.write-api-rejected', { bytes: buf.length, type });
      } else {
        // v5.8（D2）：不能只看没抛错 —— 读回校验，静默 no-op 时继续走 writeImage / PowerShell 兜底
        const verified = await verifyClipboardHasImage(cb);
        if (verified === true) {
          log('info', 'clip.write-api-ok', { bytes: buf.length, type });
          return true;
        }
        if (verified === null) {
          log('info', 'clip.write-api-unverified', { bytes: buf.length, type });
          return true;
        }
        log('warn', 'clip.write-api-noop', { bytes: buf.length, type });
      }
    } catch (e) {
      log('warn', 'clip.write-throw', { err: String(e && e.message) });
    }
  }
  if (typeof cb.writeImage === 'function') {
    try {
      const ni = electron.nativeImage.createFromBuffer(buf);
      if (ni && !ni.isEmpty()) {
        cb.writeImage(ni);
        const verified = await verifyClipboardHasImage(cb);
        if (verified !== false) {
          log('info', 'clip.write-image-ok', { bytes: buf.length, unverified: verified === null });
          return true;
        }
        log('warn', 'clip.write-image-noop', { bytes: buf.length });
      }
    } catch (e) {
      log('warn', 'clip.write-image-throw', { err: String(e && e.message) });
    }
  }
  // 平台兜底：Electron 44 的 ClipboardItem 在部分环境不是全局构造器，
  // 这里直接用系统命令把 PNG 塞进剪贴板（Windows 走 .NET STA，macOS 走 osascript）。
  try {
    const tmpdir = require('os').tmpdir();
    const f = path.join(tmpdir, `fnos-wx-clip-${Date.now()}.png`);
    fs.writeFileSync(f, buf);
    if (process.platform === 'win32') {
      const fq = String(f).replace(/'/g, "''");
      const ps = `Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $img=[System.Drawing.Image]::FromFile('${fq}'); [System.Windows.Forms.Clipboard]::SetImage($img); $img.Dispose()`;
      // v5.9（N7）：改异步 execFile（原 spawnSync 会冻结主进程 UI 最长 15s）
      const r = await runCliAsync('powershell', ['-NoProfile', '-STA', '-Command', ps], { timeout: 15000, windowsHide: true });
      setTimeout(() => { try { fs.unlinkSync(f); } catch (_) {} }, 4000);
      if (r.status === 0) { log('info', 'clip.write-ps-ok', { bytes: buf.length }); return true; }
      log('warn', 'clip.write-ps-fail', { status: r.status, err: String((r.stderr || '') + '').slice(0, 200) });
      return false;
    }
    if (process.platform === 'darwin') {
      const script = `set the clipboard to (read (POSIX file "${f}") as «class PNGf»)`;
      const r = await runCliAsync('osascript', ['-e', script], { timeout: 15000 });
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

// v5.13 SIM-05：判断是否是「瞬时」HTTP 失败（网络层无 status / 5xx / 429 / 408）
function isTransientHttp(r) {
  const st = Number(r && r.status) || 0;
  if (!st) return true;
  return st >= 500 || st === 429 || st === 408;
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
    this._msgSeq = -1;        // v5.13 FR-N01：/api/msgwatch 序（-1=未对齐基线）
    this._msgBusy = false;
    this._msgSeen = {};       // FR-N04：同一会话 10s 内合并
    // v5.13 FR-N04：微信窗口获得焦点 → 清未读角标
    try { if (this.win && !this.win.isDestroyed()) this.win.on('focus', () => { try { if (typeof global.__wxUnreadClear === 'function') global.__wxUnreadClear(); } catch (_) {} }); } catch (_) {}
    this.startedAt = Date.now();
    this.lastAliveTs = 0;             // v5.7：最近一次成功连上侧车的时间
    this.lastErr = '';                // v5.7：最近一次连接失败的可读原因
    this.lastErrHint = '';
    this.dir = null;
    try {
      this.dir = getConfig().relayDir || defaultRelayDir();
    } catch (_) {
      this.dir = path.join(require('os').tmpdir(), DEFAULT_RELAY_DIRNAME);
    }
    // v5.4 剪贴板下行状态
    this.clipMode = 'unknown';        // unknown | state(新侧车) | legacy(旧侧车图片轮询)
    this.lastSeq = 0;                 // 已处理的容器剪贴板 seq
    this.lastLocalWriteSeq = 0;       // 仅记录/状态展示（v5.9 N4：不再用 seq 做回声跳过，回声一律按内容 sha1 判定）
    this.localWriteTs = 0;            // 最近一次本机写入时间（仅状态/日志用；v5.8 起不再用它跳过拉取）
    // v5.9（N3）：回声按「内容 sha1」识别，TTL 5s（见 LOCAL_ECHO_TTL_MS）；命中后一次性消费（删除）
    this._localEchoHashes = new Map(); // hash(lower) -> ts
    this.busyClipIn = false;
    this._seqFailSeq = 0;             // 当前应用失败的 seq（有限重试计数）
    this._seqFailN = 0;
    this._clipStartSeq = 0;           // v5.6：已发过 pull 开始事件的 seq
    this._clipFailEmitSeq = 0;        // v5.6：已发过 pull 失败事件的 seq（去重）
    this._legacyFailEmitHash = '';    // v5.6：旧侧车写图失败的 hash 去重
    // v5.7（小劳）：失败可见提示 / 放弃计数 / 网络中断提示 / 首次对齐 / seq 重置
    this._clipInitDone = false;       // 首次对齐基线（>30s 的历史内容不覆盖本机剪贴板）
    this._legacyInitDone = false;     // v5.8（D5）：legacy 模式首次对齐（>30s 的历史图不覆盖本机剪贴板）
    this._legacyProbeTs = 0;          // v5.8（D8）：legacy 模式探测 /api/clip/state 是否恢复的时间戳
    this._clipInErrWarned = false;    // v5.8（D7）：pollClipIn catch 刷屏去重
    this._clipInErrN = 0;
    this._netFailN = 0;
    this._netWarned = false;
    this._legacyFailHash = '';
    this._legacyFailN = 0;
    this._outFailN = 0;
    this._outWarned = false;
    this._uiProgTs = {};
  }

  /** v5.8（D1/D4）+ v5.9（N3）：记录本机写入内容（及侧车回的 hash）为「本地回声」，
   *  LOCAL_ECHO_TTL_MS（5s）内命中即跳过；命中后删除条目（一次性消费，不长期吞同内容） */
  _rememberLocalEcho(h) {
    const k = String(h || '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(k)) return;
    const now = Date.now();
    this._localEchoHashes.set(k, now);
    for (const [key, ts] of this._localEchoHashes) {
      if (now - ts > LOCAL_ECHO_TTL_MS) this._localEchoHashes.delete(key);
    }
  }
  _isLocalEchoHash(h) {
    const k = String(h || '').toLowerCase();
    if (!k) return false;
    const ts = this._localEchoHashes.get(k);
    if (!ts) return false;
    if (Date.now() - ts > LOCAL_ECHO_TTL_MS) { this._localEchoHashes.delete(k); return false; }
    // v5.9（N3）：消费一次即删（同一内容后续再被微信侧复制视为新内容；文本仍有 cur===t 静默兜底）
    this._localEchoHashes.delete(k);
    return true;
  }

  start() {
    if (this.closed) return;
    log('info', 'bridge.start', { host: this.host, apiPort: this.apiPort, dir: this.dir });
    this.timers.push(setInterval(() => this.pollHandoff(), HANDOFF_MS));
    this.timers.push(setInterval(() => this.pollClipIn(), CLIP_MS));
    this.timers.push(setInterval(() => this.pollClipOut(), CLIP_MS));
    this.timers.push(setInterval(() => this.pollPickFile(), PICK_MS));
    // v5.13 FR-N：新消息提示（NAS 侧 atspi 会话列表变化）
    this.timers.push(setInterval(() => this.pollMsgWatch(), 3000));
    // 首次立即各跑一遍（不等一个间隔）
    setTimeout(() => { this.pollHandoff(); this.pollClipIn(); }, 800);
    setTimeout(() => { this.pollMsgWatch(); }, 2200);
    // v5.9（小欧 / D1+AC-31）：心跳随桥启动——正常开窗路径（__appLoadTarget did-finish-load → startFor）
    // 也经过这里，WxAssist.exe 才能在所有开窗方式下检测到桥并让位（此前只在 __wxStartBridge 手动调，
    // 正常开窗不经过它 → 心跳文件不出现 → 剪贴板双写）。
    try { startAliveHeartbeat(); } catch (_) {}
  }

  // ---- v5.13 FR-N01~N05：新消息提示（NAS 侧 /api/msgwatch 长轮询）----
  async pollMsgWatch() {
    if (this._msgBusy || this.closed) return;
    this._msgBusy = true;
    try {
      const q = (this._msgSeq >= 0) ? ('?seq=' + this._msgSeq + '&wait=15') : '?wait=0';
      const r = await req(this.base + '/api/msgwatch' + q, { timeout: 20000 });
      if (this.closed || !r.ok || !r.json || !r.json.ok) return;
      const j = r.json;
      try { if (typeof global.__wxMsgWatchState === 'function') global.__wxMsgWatchState(j.watch !== false, j.err || ''); } catch (_) {}
      try { this._msgCur = String(j.cur || ''); } catch (_) {}   // FR-N05：当前会话名（atspi SELECTED 列表项）
      const seq = Number(j.seq) || 0;
      if (this._msgSeq < 0) { this._msgSeq = seq; return; }   // 首次只对齐基线（不补弹历史）
      const before = this._msgSeq;
      this._msgSeq = seq;
      if (seq <= before) return;
      const evs = Array.isArray(j.events) ? j.events : [];
      for (const e of evs) { try { this.onMsgEvent(e); } catch (_) {} }
    } catch (_) {} finally { this._msgBusy = false; }
  }

  onMsgEvent(e) {
    const name = String((e && e.name) || '微信');
    const preview = ((e && e.lines) || []).filter(Boolean)[0] || '有新消息';
    // v5.13 FR-N02/N08：消息提示总开关（托盘「新消息提示」）、勿扰时段、提示音开关
    let __cfg = { on: true, sound: true, dnd: false, preview: true, volume: 100, aud: false, native: false };
    try { if (typeof global.__wxNotifyCfg === 'function') { const c = global.__wxNotifyCfg() || {}; __cfg = { on: c.on !== false, sound: c.sound !== false, dnd: !!c.dnd, preview: c.preview !== false, volume: Number(c.volume) || 0, aud: !!c.aud, native: !!c.native }; } } catch (_) {}
    if (!__cfg.on || __cfg.dnd) { try { log('info', 'msgwatch.suppressed', { name: name.slice(0, 60), why: !__cfg.on ? 'notify-off' : 'dnd' }); } catch (_) {} return; }
    // FR-N05：微信窗口在前台时——当前会话就是来消息的会话（或读不到会话名）才不提示；在别的会话照常提示
    try {
      const w = electron.BrowserWindow.getFocusedWindow();
      if (w && !w.isDestroyed()) {
        const u = String(w.webContents.getURL() || '');
        if (u.indexOf(':6081') >= 0 || u.indexOf(':6080') >= 0) {
          const cur = String(this._msgCur || '').trim();
          if (!cur || cur === name) return;
        }
      }
    } catch (_) {}
    const now = Date.now();
    if (this._msgSeen[name] && (now - this._msgSeen[name]) < 10000) return;   // FR-N04 合并
    this._msgSeen[name] = now;
    const self = this;
    log('info', 'msgwatch.event', { name: name.slice(0, 60), preview: preview.slice(0, 80), sound: !!__cfg.sound, aud: !!__cfg.aud, native: !!__cfg.native });
    // FR-N02：自己的提示音（可调音量）；FR-N03 容器内微信自己在出声 / FR-N06 本机原生微信在跑 → 只有气泡不响
    if (__cfg.sound) { try { if (typeof global.__wxPlayNotifySound === 'function') global.__wxPlayNotifySound(__cfg.volume); } catch (_) {} }
    const __shown = notify('微信新消息 · ' + name, __cfg.preview ? preview : '有新消息', () => {
      try { if (self.win && !self.win.isDestroyed()) { if (self.win.isMinimized()) self.win.restore(); self.win.show(); self.win.focus(); } } catch (_) {}
    }, { silent: true });
    if (__shown) { try { if (typeof global.__wxUnreadBump === 'function') global.__wxUnreadBump(name); } catch (_) {} }
  }

  stop() {
    if (this.closed) return;   // v5.9（小欧 / N2）：防重复 stop（win closed + stopAll）导致心跳误停
    this.closed = true;
    for (const t of this.timers) { try { clearInterval(t); } catch (_) {} }
    this.timers = [];
    log('info', 'bridge.stop', { host: this.host, apiPort: this.apiPort });
    // v5.9（小欧 / N2）：心跳随桥停止——最后一个桥停了才清心跳文件（多桥引用计数用 anyBridge 判定），
    // 关微信窗 / stopAll 后不再每 20s 续写时间戳让 WxAssist 永久让位
    try { if (!anyBridge()) stopAliveHeartbeat(); } catch (_) {}
  }

  // —— v5.7：剪贴板可见反馈助手（所有「原来只写日志」的失败点都改走这里）——
  uiCard(o) { uiCard(this.win, o); }

  /** 节流更新进行中卡片（同一 id 400ms 内不重复刷） */
  uiProg(id, title, stage, pct, msg, ttl) {
    const now = Date.now();
    const last = this._uiProgTs[id] || 0;
    if (pct != null && pct < 100 && now - last < 400) return;
    this._uiProgTs[id] = now;
    uiCard(this.win, { kind: 'show', id, title, stage, pct, msg, ttl: ttl || 90000 });
  }

  /** 失败可见提示：页面失败卡（__wxProg.fail，含中文原因+建议）+ 系统通知 + xfers 记录 + 日志 */
  uiFail(id, title, stage, reason, extra) {
    const why = clipReasonText(reason);
    const text = stage ? (stage + '：' + why) : why;
    // v5.8（D6）：统一 phase='failed'（不再发 webroot 不认识的 'ui-failed'）；先发 xfers 再弹卡片，减少竞态
    try {
      sendXfers(this.win, Object.assign({ id: id || 'clip-in', kind: 'clipIn', via: 'clip', phase: CLIP_PHASE.FAILED, err: why }, extra || {}));
    } catch (_) {}
    this.uiCard({ kind: 'fail', id: id || 'clip-in', title: title || '剪贴板同步', stage: text, ttl: 15000 });
    try { notify(title || '剪贴板同步失败', text, null); } catch (_) {}
    return why;
  }

  /** 旧侧车降级（FR-C6 / AC-25）：必须面板/卡片/通知可见，不能只写日志 */
  enterLegacy(reason) {
    if (this.clipMode === 'legacy') return;
    this.clipMode = 'legacy';
    this._legacyInitDone = false;
    this._legacyProbeTs = Date.now();   // v5.8（D8）：刚降级不立刻重探测，5s 后再探
    const r = String(reason || 'sidecar-404');
    log('info', 'clip.mode-legacy', { reason: r });
    sendXfers(this.win, { kind: 'clipMode', mode: 'legacy', reason: r, pct: 0, phase: 'degraded' });
    const stage = '已降级为旧版模式：仅支持图片自动同步';
    const msg = 'NAS 微信助手为旧版本（无 /api/clip/state）：文字/文件剪贴板不可用，请升级 NAS 微信助手到 5.4+';
    uiCard(this.win, { kind: 'fail', id: 'clip-mode', title: '剪贴板同步降级', stage, msg, ttl: 15000 });
  }

  /** v5.8（D8）：legacy 模式定时探测 /api/clip/state，侧车升级/恢复后自动切回新版模式 */
  async _tryRecoverStateMode() {
    const now = Date.now();
    if (now - (this._legacyProbeTs || 0) < 5000) return false;
    this._legacyProbeTs = now;
    const probe = await req(`${this.base}/api/clip/state`, { timeout: 2500 });
    const pj = probe.json;
    if (!probe.ok || !pj || pj.seq == null || !Number.isFinite(Number(pj.seq))) return false;
    this.clipMode = 'state';
    this._clipInitDone = false;   // 切回后走 state 模式自己的首次对齐 / seq 校验逻辑
    this._legacyInitDone = false;
    log('info', 'clip.mode-recovered', { seq: Number(pj.seq) });
    sendXfers(this.win, { kind: 'clipMode', mode: 'state', pct: 100, phase: CLIP_PHASE.RECOVERED, finished: true });
    this.uiCard({ kind: 'done', id: 'clip-mode', title: '剪贴板同步已恢复', stage: '已切回新版模式 ✓ 文字/图片/文件同步全部可用', ttl: 5000 });
    return true;
  }

  // ① 远端双击/另存为 → 本机落地并打开
  // v5.6：改为流式下载 + 进度（wechat:xfers kind:'download' via:'handoff'）+ 成功/失败回执，
  //       大文件不再整块进内存，且打开/通知结果一并记入日志与完成事件。
  async pollHandoff() {
    if (this.closed || this.busyHandoff) return;
    this.busyHandoff = true;
    try {
      const r = await req(`${this.base}/api/handoff`);
      if (r.ok) { this.lastAliveTs = Date.now(); this.lastErr = ''; this.lastErrHint = ''; }
      else { const c = classifyFailure('poll', { status: r.status, err: r.err }); this.lastErr = c.err; this.lastErrHint = c.hint; this.lastAliveTs = 0; }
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
        const nm = safeName(it.name);
        const xid = 'hoff-' + String(it.id != null ? it.id : Date.now()) + '-' + Math.random().toString(36).slice(2, 6);
        const emit = (extra) => sendXfers(this.win, Object.assign({ id: xid, kind: 'download', via: 'handoff', name: nm }, extra || {}));
        const url = `${this.base}${it.url || `/api/handoff/file?id=${encodeURIComponent(it.id)}`}`;
        const dst = uniquePath(this.dir, nm);
        const sizeHint = Number(it.size) || 0;
        emit({ pct: 0, phase: 'download', done: 0, total: sizeHint });
        let f = null;
        try {
          f = await downloadTo(url, dst, {
            timeout: 600000,
            onProgress: (done, total) => {
              const tot = total || sizeHint;
              emit({ phase: 'download', done, total: tot, pct: tot ? Math.min(100, Math.round((done * 100) / tot)) : 0 });
            },
          });
        } catch (e) { f = { ok: false, status: 0, err: String((e && e.message) || e), code: (e && e.code) || '' }; }
        if (!f || !f.ok || f.bytes == null) {
          try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}
          const c = classifyFailure('download', { status: f && f.status, err: (f && f.err) || '', code: f && f.code });
          emit({ phase: 'failed', pct: 0, err: c.err, hint: c.hint, level: c.level, raw: c.raw });
          log('warn', 'handoff.fail', { id: it.id, status: (f && f.status) || 0, err: f && f.err ? f.err : '', hint: c.hint });
          continue;
        }
        const bytes = f.bytes;
        const total = f.total || bytes;
        // v5.4.7：通知主进程弹「拖我到桌面」小卡片（这才是本机侧的真拖拽出口）
        try {
          if (typeof global.__wxOnIncoming === 'function') global.__wxOnIncoming(nm, dst);
        } catch (_) {}
        // v5.13 减法 v2（SIM-01 成功静默 + DEF-02）：落盘后不再弹成功通知、不再自动用关联程序打开
        let notified = false;
        let opened = false;
        let openErr = '';
        log('info', 'handoff.open', { name: nm, size: bytes, dst });
        emit({
          phase: 'done', pct: 100, done: bytes, total, finished: true, path: dst,
          notified, opened, openErr,
          openHint: openErr ? '可在助手面板「本机文件」里右键 →「打开方式」，或到系统设置配置该类型的默认程序。' : '',
        });
      }
    } catch (e) {
      log('warn', 'handoff.error', { err: String(e && e.message) });
    } finally {
      this.busyHandoff = false;
    }
  }

  // ② 微信 → 本机剪贴板（v5.4：/api/clip/state + /api/clip/pull；旧侧车自动降级）
  // v5.6：补全进度/回执——开始(pull) → 完成(done) / 失败(failed，按 seq 去重不刷屏)，
  //       kind:'clipIn' via:'clip' sub:'text'|'image'|'file'，与 apply* 内部的 wechat:xfers 并存。
  // v5.7（小劳）：三态文字/图片/文件 + 多文件 + 20MB 上限 + 回声抑制 + seq 重置；
  //       所有失败/降级/重试/放弃都有可见卡片+系统通知（AC-21~AC-26、FR-C1~C8、FR-F5）。
  async pollClipIn() {
    if (this.closed || this.busyClipIn) return { ok: false, changed: false, busy: true, action: 'busy' };
    this.busyClipIn = true;
    let failed = false;
    try {
      if (this.clipMode === 'legacy') return await this.pollClipInLegacy();
      // v5.13 SIM-02：长轮询 —— 已对齐基线后带上 lastSeq 让服务端最多挂 15 秒，seq 一变立刻返回
      const _lp = this.clipMode === 'state' && this._clipInitDone && this.lastSeq > 0;
      const st = _lp
        ? await req(`${this.base}/api/clip/state?seq=${this.lastSeq}&wait=15`, { timeout: 20000 })
        : await req(`${this.base}/api/clip/state`, { timeout: 4000 });
      if (!st.ok || !st.json || st.json.seq == null || !Number.isFinite(Number(st.json.seq))) {
        if (st.status === 404) {
          // 旧侧车没有新接口 → 降级（可见）回 v5.3 的图片轮询
          this.enterLegacy('sidecar-404');
          return await this.pollClipInLegacy();
        }
        // 网络不通 / 容器没起 / 401 等：连续 3 次才提示一次（避免偶发抖动刷屏），恢复后自动收掉
        this._netFailN += 1;
        const whyRaw = st.err || (st.status ? ('HTTP ' + st.status) : 'state-failed');
        log('warn', 'clip.state-fail', { n: this._netFailN, status: st.status || 0, err: st.err || '' });
        let notified = false;
        if (this._netFailN >= 3 && !this._netWarned) {
          this._netWarned = true;
          this.uiFail('clip-net', '剪贴板同步中断', '连不上微信侧车（将自动重试）', whyRaw);
          notified = true;
        }
        return { ok: false, changed: false, action: 'network', reason: whyRaw, seq: this.lastSeq, notified };
      }
      if (this._netWarned) {
        this._netWarned = false;
        this._netFailN = 0;
        log('info', 'clip.state-recovered', {});
        this.uiCard({ kind: 'done', id: 'clip-net', title: '剪贴板同步', stage: '连接已恢复 ✓', ttl: 3000 });
      } else {
        this._netFailN = 0;
      }
      if (this.clipMode !== 'state') { this.clipMode = 'state'; log('info', 'clip.mode-state', {}); }
      const seq = Number(st.json.seq) || 0;
      const stTs = Number(st.json.ts) || 0;
      const nowSec = Date.now() / 1000;
      if (!this._clipInitDone) {
        this._clipInitDone = true;
        // 首次对齐：侧车里 >30s 的历史内容不覆盖本机当前剪贴板，只记 seq（避免客户端启动就乱改剪贴板）
        if (seq > 0 && stTs && (nowSec - stTs) > 30) {
          this.lastSeq = seq;
          log('info', 'clip.init-skip-stale', { seq, age: Math.round(nowSec - stTs) });
          return { ok: true, changed: false, action: 'init-stale', seq };
        }
      }
      if (seq <= this.lastSeq) {
        if (seq < this.lastSeq) {
          // v5.8（D13）：侧车/容器重建后 seq 只要倒退就重置基线（原 seq+2<lastSeq 会卡住 seq 少 1~2 的全部内容）
          log('warn', 'clip.seq-reset', { from: this.lastSeq, to: seq });
          this.lastSeq = 0;
          this.lastLocalWriteSeq = 0;
          this._seqFailSeq = 0;
          this._seqFailN = 0;
          this._clipStartSeq = 0;
          this._clipFailEmitSeq = 0;
          if (seq <= 0 || (stTs && (nowSec - stTs) > 30)) { this.lastSeq = seq; return { ok: true, changed: false, action: 'seq-reset', seq }; }
        } else {
          return { ok: true, changed: false, action: 'up-to-date', seq }; // 已处理过
        }
      }
      // v5.8（D1/D4）：回声抑制改成「按内容 hash」识别本机刚写入的内容。
      //   原来的 localWriteTs 3s 时间窗会把微信侧在这 3s 内新复制的内容也一并跳过并推进 lastSeq（永久丢同步）。
      const stHash = String(st.json.hash || '').toLowerCase();
      if (stHash && this._isLocalEchoHash(stHash)) {
        this.lastSeq = seq;
        log('info', 'clip.pull-skip-echo-hash', { seq, hash: stHash });
        return { ok: true, changed: false, action: 'echo', seq };
      }
      // v5.9（N4）：原 `if (seq <= this.lastLocalWriteSeq)` 分支删除 ——
      //   lastLocalWriteSeq 仅在 seq<=lastSeq 时更新且随 seq 重置一起归零，走到这里必然 seq > lastSeq >= lastLocalWriteSeq，
      //   恒不成立（死分支）。本机写入的回声由上面的内容 hash（_localEchoHashes）判定，不依赖 seq。
      if (!st.json.kind || st.json.kind === 'none') { this.lastSeq = seq; return { ok: true, changed: false, action: 'none', seq }; }
      const kindHint = String(st.json.kind);
      const clipName = String(st.json.name || '');
      const sizeHint = Number(st.json.size) || 0;
      const cid = 'clip-' + seq;
      const kindLabel = (k) => (k === 'image' ? '图片' : (k === 'file' ? (clipName || '文件') : '文字'));
      if (this._clipStartSeq !== seq) {
        this._clipStartSeq = seq;
        sendXfers(this.win, { id: cid, kind: 'clipIn', via: 'clip', sub: kindHint, name: clipName, pct: 5, phase: 'pull' });
        this.uiProg('clip-in', '从微信同步剪贴板', '正在读取微信里的' + (kindHint === 'image' ? '图片' : (kindHint === 'file' ? '文件' : '文字')) + '…', 10, kindLabel(kindHint), 30000);
      }
      // 20MB 上限（FR-C8）：超大内容不拉回，直接跳过并给明确提示
      if ((kindHint === 'text' || kindHint === 'image') && sizeHint > MAX_CLIP_BYTES) {
        this.lastSeq = seq;
        this._clipFailEmitSeq = 0;
        log('warn', 'clip.too-big', { kind: kindHint, seq, size: sizeHint });
        sendXfers(this.win, { id: cid, kind: 'clipIn', via: 'clip', sub: kindHint, name: clipName, pct: 0, phase: CLIP_PHASE.FAILED, err: 'too-big' });
        this.uiFail('clip-in', '剪贴板同步已跳过', `微信里的${kindHint === 'image' ? '图片' : '文字'} ${fmtSize(sizeHint)} 超过 20MB 上限`, kindHint + '-too-big');
        return { ok: false, changed: false, action: 'skipped', reason: kindHint + '-too-big', seq, notified: true };
      }
      const pull = await req(`${this.base}/api/clip/pull?seq=${seq}`, { timeout: 30000 });
      if (!pull.ok || !pull.json) {
        const whyRaw = pull.err || (pull.status ? ('HTTP ' + pull.status) : 'pull-failed');
        log('warn', 'clip.pull-fail', { seq, status: pull.status, err: pull.err || '' });
        let notified = false;
        if (this._clipFailEmitSeq !== seq) {
          this._clipFailEmitSeq = seq;
          sendXfers(this.win, {
            id: cid, kind: 'clipIn', via: 'clip', sub: kindHint, name: clipName, pct: 0, phase: CLIP_PHASE.FAILED, err: whyRaw,
          });
          // 拉取失败下个周期会自动重试；给失败态卡片+原因+建议（不再只写日志）
          this.uiFail('clip-in', '剪贴板同步失败', '从微信拉取' + (kindHint === 'file' ? '文件' : (kindHint === 'image' ? '图片' : '文字')) + '失败（将自动重试）', whyRaw);
          notified = true;
        }
        return { ok: false, changed: false, action: 'pull-failed', reason: whyRaw, seq, notified };
      }
      const p = pull.json;
      if (p.stale) log('info', 'clip.pull-stale', { reqSeq: seq, gotSeq: Number(p.seq) || 0 });
      const pseq = Number(p.seq) || seq;
      const kind = String(p.kind || kindHint);
      if (kind === 'none') { this.lastSeq = Math.max(pseq, seq); return { ok: true, changed: false, action: 'none', seq: pseq }; }
      const pName = String(p.name || clipName || '');
      const label = kind === 'image' ? '图片' : (kind === 'file' ? (pName || '文件') : '文字');
      this.uiProg('clip-in', '从微信同步剪贴板', '正在写入本机' + label + '…', 60, pName, 30000);
      let ar = { ok: true };
      try {
        if (kind === 'text') ar = await this.applyClipText(String(p.text == null ? '' : p.text));
        else if (kind === 'image') ar = await this.applyClipImage(p);
        else if (kind === 'file') ar = await this.applyClipFiles(p);
      } catch (e) {
        ar = { ok: false, reason: String((e && e.message) || e) };
      }
      if (typeof ar === 'boolean') ar = { ok: ar };
      if (ar && ar.ok) {
        this.lastSeq = Math.max(pseq, seq);
        this._seqFailSeq = 0;
        this._seqFailN = 0;
        this._clipFailEmitSeq = 0;
        log('info', 'clip.pulled', { kind, seq: pseq, name: String(p.name || '').slice(0, 200) });
        // v5.8（D6）：只有真正写入成功才发 done；clipOk=false / 部分文件失败 → 发 failed（webroot 显示失败卡），
        //   不再「先发 done 再靠 uiCard 覆盖」，也避免 phase 与 err 语义打架。
        if (ar.clipOk === false) {
          // 文件已落盘但系统剪贴板没写进去（资源管理器 Ctrl+V 会粘不出）→ 必须明确失败提示
          const ewhy = ar.err || 'set-clipboard-failed';
          sendXfers(this.win, {
            id: cid, kind: 'clipIn', via: 'clip', sub: kind, name: pName, pct: 0, phase: CLIP_PHASE.FAILED, err: ewhy,
          });
          this.uiCard({ kind: 'fail', id: 'clip-in', title: '从微信同步剪贴板', stage: '文件已存到中转目录，但未能写入系统剪贴板', msg: clipReasonText(ewhy), ttl: 15000 });
          return { ok: false, changed: true, action: 'applied', partial: !!ar.partial, clipOk: false, kind, seq: pseq, reason: ewhy, notified: true };  // v5.9（N2）：partial 仅表示部分文件下载失败
        }
        if (ar.partial) {
          sendXfers(this.win, {
            id: cid, kind: 'clipIn', via: 'clip', sub: kind, name: pName, pct: 0, phase: CLIP_PHASE.FAILED, err: 'file-fetch-fail',
          });
          this.uiCard({ kind: 'fail', id: 'clip-in', title: '从微信同步剪贴板', stage: '有文件没拿到：' + String(ar.failedNames || '').slice(0, 180), msg: clipReasonText('file-fetch-fail'), ttl: 15000 });
          return { ok: false, changed: true, action: 'applied', partial: true, clipOk: true, kind, seq: pseq, reason: 'file-fetch-fail', notified: true };  // v5.9（N2）：partial=有文件没下载到（与剪贴板写入失败无关）
        }
        sendXfers(this.win, {
          id: cid, kind: 'clipIn', via: 'clip', sub: kind, name: pName, pct: 100, phase: CLIP_PHASE.DONE, finished: true, ok: true,
        });
        if (!ar.silent) {
          uiCard(this.win, { kind: 'done', id: 'clip-in', title: '从微信同步剪贴板', stage: '已写入本机剪贴板 ✓', msg: pName || label, ttl: 3200 });
        }
        return { ok: true, changed: true, action: 'applied', kind, seq: pseq, partial: false, clipOk: true, silent: !!ar.silent, notified: !ar.silent };  // v5.9（N2）：回执字段语义与 ar.partial/ar.clipOk 对齐
      } else if (ar && ar.permanent) {
        // 永久失败（超 20MB / 空内容 / 格式不支持）：不重试，推进 seq，明确提示
        this.lastSeq = Math.max(pseq, seq);
        this._seqFailSeq = 0;
        this._seqFailN = 0;
        this._clipFailEmitSeq = 0;
        log('warn', 'clip.pull-skip-permanent', { kind, seq: pseq, reason: ar.reason || '' });
        sendXfers(this.win, {
          id: cid, kind: 'clipIn', via: 'clip', sub: kind, name: pName, pct: 0, phase: CLIP_PHASE.FAILED, err: ar.reason || 'unsupported',
        });
        this.uiFail('clip-in', '剪贴板同步已跳过', `这条微信${label}无法写入本机剪贴板`, ar.reason || 'unsupported');
        return { ok: false, changed: false, action: 'skipped', reason: ar.reason || 'unsupported', kind, seq: pseq, notified: true };
      } else {
        // P1-5：应用失败（网络/写盘/写剪贴板）不推进 seq，下个周期重试；同 seq 连续 5 次放弃
        const reason = (ar && ar.reason) || 'apply-failed';
        if (this._seqFailSeq !== pseq) { this._seqFailSeq = pseq; this._seqFailN = 0; }
        this._seqFailN += 1;
        if (this._seqFailN === 1) {
          // v5.8（D6）：重试中用 webroot 认识的 phase='apply-failed'（原来误发 failed + err:'apply-failed'）
          sendXfers(this.win, {
            id: cid, kind: 'clipIn', via: 'clip', sub: kind, name: pName, pct: 0, phase: CLIP_PHASE.RETRY, err: 'apply-failed',
          });
          this.uiFail('clip-in', '剪贴板同步失败', `写入本机${label}失败（第 1/5 次，将自动重试）`, reason);
        }
        if (this._seqFailN >= 5) {
          log('warn', 'clip.pull-give-up', { kind, seq: pseq, attempts: this._seqFailN, reason });
          // v5.8（D6）：放弃用 phase='give-up'（与 webroot 契约一致）
          sendXfers(this.win, {
            id: cid, kind: 'clipIn', via: 'clip', sub: kind, name: pName, pct: 0, phase: CLIP_PHASE.GIVE_UP, err: reason,
          });
          this.uiFail('clip-in', '剪贴板同步已放弃', `连续 5 次写入本机${label}失败（不再自动重试）`, reason || 'give-up');
          this.lastSeq = Math.max(pseq, seq);
          this._seqFailSeq = 0;
          this._seqFailN = 0;
          return { ok: false, changed: false, action: 'give-up', reason, kind, seq: pseq, notified: true };
        }
        log('warn', 'clip.pull-apply-fail-retry', { kind, seq: pseq, attempt: this._seqFailN, reason });
        return { ok: false, changed: false, action: 'retry', reason, kind, seq: pseq, notified: this._seqFailN === 1 };
      }
    } catch (e) {
      failed = true;
      const msg = String((e && e.message) || e);
      this._clipInErrN += 1;
      // v5.8（D7）：pollClipIn 每 1s 一次，原来 catch 里每轮都 uiFail（失败卡+通知+日志）→ 每秒刷屏。
      //   同一轮故障只在首次提示，等一次完整成功的轮询后再复位。
      log('warn', 'clip.in-error', { n: this._clipInErrN, err: msg });
      let notified = false;
      if (!this._clipInErrWarned) {
        this._clipInErrWarned = true;
        this.uiFail('clip-in', '剪贴板同步异常', '处理微信剪贴板时出错（下个周期自动重试）', msg);
        notified = true;
      }
      return { ok: false, changed: false, action: 'error', reason: msg, notified };
    } finally {
      if (!failed) { this._clipInErrWarned = false; this._clipInErrN = 0; }
      this.busyClipIn = false;
    }
  }

  /** text → 本机剪贴板（Electron 44：readText/writeText 均返回 Promise，必须 await）
   *  v5.7：返回对象 {ok, permanent?, reason?, silent?}，让 pollClipIn 能区分永久失败/可重试/已完成。 */
  async applyClipText(text) {
    try {
      const t = String(text == null ? '' : text);
      if (!t) return { ok: false, permanent: true, reason: 'empty-text' };
      if (Buffer.byteLength(t, 'utf8') > MAX_CLIP_BYTES) {
        return { ok: false, permanent: true, reason: 'text-too-big' };
      }
      const cb = electron.clipboard;
      if (!cb || typeof cb.writeText !== 'function') return { ok: false, reason: 'write-clipboard-failed' };
      let cur = '';
      try { if (typeof cb.readText === 'function') cur = String((await cb.readText()) || ''); } catch (_) {}
      if (cur === t) { log('info', 'clip.text-same-skip', { chars: t.length }); return { ok: true, silent: true }; }
      await cb.writeText(t);
      // v5.13 SIM-01：成功静默（不再弹通知）
      this.broadcastSynced({ kind: 'text', name: '', size: t.length });
      return { ok: true };
    } catch (e) {
      log('warn', 'clip.text-write-fail', { err: String((e && e.message) || e) });
      return { ok: false, reason: 'write-clipboard-failed' };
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
    if (!buf || !buf.length) return { ok: false, reason: 'no-source' };
    // 侧车 data.png 通常是 PNG；若原始剪贴板格式是 bmp/jpeg 等（未转换成功），先转成 PNG 再写，
    // 避免 ClipboardItem 声明 image/png 但字节不是 PNG（Electron 44 写入会失败）。
    let mime = String((p && p.mime) || 'image/png');
    const isPng = buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    if (!isPng || !/^image\/png$/i.test(mime)) {
      try {
        const ni = electron.nativeImage.createFromBuffer(buf);
        const png = (ni && !ni.isEmpty()) ? ni.toPNG() : null;
        if (png && png.length) {
          log('info', 'clip.image-to-png', { from: mime, fromBytes: buf.length, toBytes: png.length });
          buf = png;
          mime = 'image/png';
        }
      } catch (e) {
        log('warn', 'clip.image-decode-throw', { err: String((e && e.message) || e), mime });
      }
    }
    if (buf.length > MAX_CLIP_BYTES) {
      log('warn', 'clip.image-too-big', { bytes: buf.length });
      return { ok: false, permanent: true, reason: 'image-too-big' };
    }
    // v5.8（D4）：内容级回声兜底 —— 本机刚 POST 给容器的图片（侧车未回 hash / 重新编码过）不写回本机剪贴板
    const inHash = sha1Hex(buf);
    if (inHash && this._isLocalEchoHash(inHash)) {
      log('info', 'clip.image-echo-skip', { bytes: buf.length, hash: inHash });
      return { ok: true, silent: true };
    }
    if (!/^image\/(png|jpeg|jpg|bmp|webp)$/i.test(mime)) mime = 'image/png';
    const ok = await writeLocalImage(buf, mime);
    if (!ok) { log('warn', 'clip.to-local-fail', { bytes: buf.length, mime }); return { ok: false, reason: 'write-clipboard-failed' }; }
    this.broadcastSynced({ kind: 'image', name: String((p && p.name) || ''), size: buf.length });
    return { ok: true };
  }

  /** file → 中转目录 + Set-Clipboard（多文件一次写入剪贴板）
   *  v5.4.1：逐文件流式落盘（downloadTo / copyWithProgress），边下边发 wechat:xfers 进度，
   *  大文件不再整体进内存；单个文件失败不推进 seq（pollClipIn 依返回值判断）。 */
  async applyClipFiles(p) {
    const paths = Array.isArray(p && p.paths) ? p.paths.filter(Boolean) : [];
    // v5.8（D3）：文件名解析不再按 ';' 拆分（Windows 文件名合法字符，如 report;final.pdf）。
    //   优先级：p.names[] > paths 的 basename > p.name（多文件用 ' | ' / 换行分隔；FileNameW 列表本来就是 \0 分隔）
    let names = [];
    if (p && Array.isArray(p.names)) names = p.names.map((s) => String(s == null ? '' : s).trim());
    else if (p && p.name) names = String(p.name).split(/\r?\n|\|/).map((s) => s.trim()).filter(Boolean);
    const items = Array.isArray(p && p.items) ? p.items.filter(Boolean) : [];
    const count = Math.max(paths.length, items.length, names.length, (p && p.data) ? 1 : 0);
    if (!count) return { ok: false, permanent: true, reason: 'empty' };
    // 中转目录可能刚在助手面板改过 → 每次落盘前取最新配置（AC-27/28 立即生效）
    try { const d = getConfig().relayDir; if (d) this.dir = d; } catch (_) {}
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (_) {}
    const saved = [];
    const failedNames = [];
    const batchId = 'dl-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
    this.uiProg('clip-in', '从微信同步剪贴板', `正在下载微信文件 (0/${count})…`, 5, String(names[0] || ''), 60000);
    for (let i = 0; i < count; i += 1) {
      const it = items[i] || {};
      // 名字优先级：item.name > paths 的 basename > names 列表按位取 > 单文件时的 p.name
      let rawName = String(it.name || '').trim();
      if (!rawName && paths[i]) rawName = path.basename(String(paths[i]));
      if (!rawName) rawName = String(names[i] || '').trim();
      if (!rawName && count === 1) rawName = String((p && p.name) || '').trim();
      if (!rawName) rawName = `wechat-file-${Date.now()}-${i}`;
      const dst = uniquePath(this.dir, safeName(rawName));
      const info = { id: batchId, kind: 'download', via: 'clip', name: safeName(rawName), index: i + 1, count, phase: 'download' };
      sendXfers(this.win, Object.assign({}, info, { pct: 0, phase: 'download' }));  // 300ms 内有反馈
      const r = await this.fetchClipFileTo(it, i, i === 0 ? (p && p.data) : null, p, dst, info);
      if (!r || !r.ok || r.bytes == null) {
        try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}
        const why = (r && r.err) || (r && r.status ? ('HTTP ' + r.status) : 'fetch-failed');
        sendXfers(this.win, Object.assign({}, info, { pct: 0, phase: 'failed', err: why }));
        log('warn', 'clip.file-fetch-fail', { name: rawName, status: (r && r.status) || 0, err: (r && r.err) || '' });
        failedNames.push(safeName(rawName));
        continue;
      }
      sendXfers(this.win, Object.assign({}, info, { pct: 100, phase: 'done', done: r.bytes, total: r.total || r.bytes }));
      this.uiProg('clip-in', '从微信同步剪贴板', `正在下载微信文件 (${i + 1}/${count})…`, Math.round(((i + 1) * 100) / count), `${safeName(rawName)} · ${fmtSize(r.bytes)}`, 60000);
      saved.push(dst);
    }
    if (!saved.length) return { ok: false, reason: 'file-fetch-failed' };
    const isWin = process.platform === 'win32';
    const clipOk = isWin ? await this.setWindowsClipboardFiles(saved) : false;
    if (!clipOk) log('warn', 'clip.set-files-fail', { n: saved.length, isWin });
    const namesJoined = saved.map((f) => path.basename(f)).join('、');
    const locate = () => { try { electron.shell.showItemInFolder(saved[0]); } catch (_) {} };
    // v5.13 SIM-01：成功静默（写入剪贴板 / 落盘成功不再弹通知）；只有部分文件没下载到才提示
    if (failedNames.length) { try { notify('有文件没同步过来', failedNames.join('、'), locate); } catch (_) {} }
    this.broadcastSynced({
      kind: 'file', name: namesJoined, size: saved.length,
      // v5.9（N2）：原字段 partial: !clipOk 与 applyClipFiles 返回值/ pollClipIn 的 ar.partial（有文件没下载到）
      //   语义冲突 → 改名 clipWriteFailed（系统剪贴板写入失败）；partial 只保留「部分文件下载失败」语义
      ok: clipOk, clipWriteFailed: !clipOk,
      failedCount: failedNames.length, failedNames: failedNames.join('、'),
      err: clipOk ? '' : (isWin ? 'set-clipboard-failed' : 'clipboard-unsupported'),
    });
    return { ok: true, partial: failedNames.length > 0, failedNames: failedNames.join('、'), clipOk, err: clipOk ? '' : (isWin ? 'set-clipboard-failed' : 'clipboard-unsupported') };
  }

  /** 下载单个文件到 dst（流式，带进度）：data(base64) > url/urls > 宿主路径候选接口
   *  @param it   该项描述（可能是 pull 响应的 items[i]）
   *  @param pull 顶层 pull 响应（宿主路径数组在 pull.paths 上，单文件时字节可能在 pull.data） */
  async fetchClipFileTo(it, index, dataFirst, pull, dst, info) {
    const emit = (done, total) => {
      const pct = total ? Math.min(100, Math.round((done * 100) / total)) : 0;
      sendXfers(this.win, Object.assign({}, info, { done, total, pct, phase: 'download' }));
      // webroot 不处理 kind:'download' 的剪贴板事件 → 直接用 __wxProg 更新下载进度卡
      this.uiProg('clip-in', '从微信同步剪贴板', `正在下载 ${String((info && info.name) || '文件')} ${pct}%`, pct, (info && info.count > 1) ? `(${info.index}/${info.count})` : '', 60000);
    };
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

  /** v5.9（N7）：async（原 spawnSync 阻塞主进程 UI 最长 20s） */
  async setWindowsClipboardFiles(files) {
    try {
      if (process.platform !== 'win32') return false;
      const quoted = files.map((f) => "'" + String(f).replace(/'/g, "''") + "'").join(',');
      const r = await runCliAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', `Set-Clipboard -Path ${quoted}`], { timeout: 20000, windowsHide: true });
      if (r.status === 0) { log('info', 'clip.set-files-ok', { n: files.length }); return true; }
      log('warn', 'clip.set-files-fail', { status: r.status, err: String(r.stderr || '').slice(0, 200) });
    } catch (e) {
      log('warn', 'clip.set-files-throw', { err: String((e && e.message) || e) });
    }
    return false;
  }

  broadcastSynced(d) {
    const src = d || {};
    const ok = !(src.ok === false);
    // v5.8（D6）：失败时不能再发 phase='done' + finished:true（webroot 会直接弹完成卡，把失败提示盖掉）
    // v5.9（N2）：synced 事件不再带 partial（原 partial:!clipOk 与「部分文件下载失败」语义冲突），改由 clipWriteFailed 表示剪贴板写入失败
    sendXfers(this.win, Object.assign({ kind: 'synced', pct: 100 }, src, {
      phase: ok ? CLIP_PHASE.DONE : CLIP_PHASE.FAILED, finished: ok, ok,
    }));
  }

  /** 旧侧车兼容：v5.3 的「图片哈希轮询」（仅图片，无文字/文件） */
  async pollClipInLegacy() {
    try {
      // v5.8（D8）：legacy 模式每 5s 探测一次 /api/clip/state，侧车升级/恢复后自动切回新版模式（不再永久卡在降级）
      if (await this._tryRecoverStateMode()) {
        return { ok: true, changed: false, action: 'mode-recovered', seq: this.lastSeq, notified: true };
      }
      const m = await req(`${this.base}/api/clip/meta`);
      const h = (m.json && m.json.hash) || '';
      if (!h) return { ok: true, changed: false, action: 'none', seq: this.lastSeq };
      if (!this._legacyInitDone) {
        this._legacyInitDone = true;
        // v5.8（D5）+ v5.9（N5）：legacy 首次对齐 —— 旧侧车里 >30s 的历史图片不覆盖本机当前剪贴板，只记 hash（与 state 模式一致）。
        //   v5.9：旧侧车 meta 可能不带 ts（没写 state.ts）→ 无法判断新旧，按保守策略跳过首张（记 hash），避免启动即覆盖本机剪贴板
        const ts = Number((m.json && ((m.json.state && m.json.state.ts) || m.json.ts)) || 0);
        const age = ts > 0 ? (Date.now() / 1000 - ts) : null;
        if (!(age != null && age <= 30)) {
          this.lastClipHash = h;
          log('info', age == null ? 'clip.legacy-init-skip-unknown' : 'clip.legacy-init-skip-stale', { hash: h, age: age == null ? null : Math.round(age) });
          return { ok: true, changed: false, action: 'init-stale', seq: this.lastSeq };
        }
      }
      if (h === this.lastClipHash) return { ok: true, changed: false, action: 'up-to-date', seq: this.lastSeq };
      const img = await req(`${this.base}/api/clip/image`, { as: 'buf', timeout: 15000 });
      if (!img.ok || !img.buf || !img.buf.length) return { ok: false, changed: false, action: 'error', reason: 'image-fetch-failed', seq: this.lastSeq };
      const fpIn = imgFingerprint(img.buf);
      if (fpIn && fpIn === this.lastOutFp) {
        // 这就是我们刚推给微信的那张图，别又写回本机剪贴板（否则两侧来回弹）
        this.lastClipHash = h;
        log('info', 'clip.to-local-skip-echo', { fp: fpIn });
        return { ok: true, changed: false, action: 'echo', seq: this.lastSeq };
      }
      if (fpIn) this.lastInFp = fpIn;
      const lid = 'clip-legacy-' + h;
      if (img.buf.length > MAX_CLIP_BYTES) {
        this.lastClipHash = h;
        log('warn', 'clip.image-too-big', { bytes: img.buf.length });
        sendXfers(this.win, { id: lid, kind: 'clipIn', via: 'clip-legacy', sub: 'image', name: 'clipboard.png', pct: 0, phase: CLIP_PHASE.FAILED, err: 'image-too-big' });
        this.uiFail('clip-in', '剪贴板同步已跳过', `微信里的图片 ${fmtSize(img.buf.length)} 超过 20MB 上限`, 'image-too-big');
        return { ok: false, changed: false, action: 'skipped', reason: 'image-too-big', seq: this.lastSeq, notified: true };
      }
      const okWrite = await writeLocalImage(img.buf, 'image/png');
      if (!okWrite) {
        log('warn', 'clip.to-local-fail', { bytes: img.buf.length });
        if (this._legacyFailHash !== h) { this._legacyFailHash = h; this._legacyFailN = 0; }
        this._legacyFailN += 1;
        let notified = false;
        if (this._legacyFailN >= 5) {
          // v5.7：连续 5 次写剪贴板失败 → 放弃并推进 hash（AC-26 放弃必须可见）
          this.lastClipHash = h;
          log('warn', 'clip.legacy-give-up', { hash: h, attempts: this._legacyFailN });
          // v5.8（D6）：phase 用 give-up（与 webroot 契约统一）
          sendXfers(this.win, { id: lid, kind: 'clipIn', via: 'clip-legacy', sub: 'image', name: 'clipboard.png', pct: 0, phase: CLIP_PHASE.GIVE_UP, err: 'write-clipboard-failed' });
          this.uiFail('clip-in', '剪贴板同步已放弃', '旧版侧车图片连续 5 次写入本机剪贴板失败（不再自动重试）', 'write-clipboard-failed');
          this._legacyFailHash = '';
          this._legacyFailN = 0;
          return { ok: false, changed: false, action: 'give-up', reason: 'write-clipboard-failed', seq: this.lastSeq, notified: true };
        } else if (this._legacyFailEmitHash !== h || this._legacyFailN === 1) {
          this._legacyFailEmitHash = h;
          // v5.8（D6）：重试中用 apply-failed（webroot 显示「正在自动重试…」）
          sendXfers(this.win, { id: lid, kind: 'clipIn', via: 'clip-legacy', sub: 'image', name: 'clipboard.png', pct: 0, phase: CLIP_PHASE.RETRY, err: 'write-clipboard-failed' });
          this.uiFail('clip-in', '剪贴板同步失败', `写入本机剪贴板失败（第 ${this._legacyFailN}/5 次，将自动重试）`, 'write-clipboard-failed');
          notified = true;
        }
        return { ok: false, changed: false, action: 'retry', reason: 'write-clipboard-failed', seq: this.lastSeq, notified };
      }
      this.lastClipHash = h;
      this._legacyFailEmitHash = '';
      this._legacyFailHash = '';
      this._legacyFailN = 0;
      // 防回环：刚写进来的图不要立刻又被 pollClipOut 推回去（系统会重新编码，hash 永远不同 → 死循环）
      this.suppressOutUntil = Date.now() + 6000;
      log('info', 'clip.to-local', { bytes: img.buf.length, hash: h });
      sendXfers(this.win, { id: lid, kind: 'clipIn', via: 'clip-legacy', sub: 'image', name: 'clipboard.png', pct: 100, phase: CLIP_PHASE.DONE, finished: true, ok: true, bytes: img.buf.length });
      this.uiCard({ kind: 'done', id: 'clip-in', title: '从微信同步剪贴板', stage: '已写入本机剪贴板 ✓', msg: '图片 ' + fmtSize(img.buf.length), ttl: 3200 });
      this.broadcastSynced({ kind: 'image', name: 'clipboard.png', size: img.buf.length });
      return { ok: true, changed: true, action: 'applied', kind: 'image', silent: false, seq: this.lastSeq, notified: true };
    } catch (e) {
      log('warn', 'clip.in-error', { err: String(e && e.message) });
      return { ok: false, changed: false, action: 'error', reason: String((e && e.message) || e) };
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
      if (png.length > MAX_CLIP_BYTES) {
        // v5.7：超 20MB 不再静默 return，明确提示并给替代方案（FR-C8）
        if (!this._outWarned) {
          this._outWarned = true;
          log('warn', 'clip.out-too-big', { bytes: png.length });
          this.uiFail('clip-out', '本机图片未发送到微信', `本机剪贴板图片 ${fmtSize(png.length)} 超过 20MB 上限`, 'image-too-big');
        }
        return;
      }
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
        this._outFailN = 0;
        this._outWarned = false;
        if (fpOut) this.lastOutFp = fpOut;
        log('info', 'clip.to-wechat', { bytes: png.length, verified: (r.json && r.json.verified) || false });
        try {
          const meta = await req(`${this.base}/api/clip/meta`, { timeout: 4000 });
          const mh = (meta.json && meta.json.hash) || '';
          if (mh) this.lastClipHash = mh;
        } catch (_) {}
      } else {
        // v5.7：旧侧车自动推图失败不再只写日志；连续 5 次才提示一次，成功后自动复位
        this._outFailN += 1;
        const whyRaw = (r.json && r.json.reason) || r.err || (r.status ? ('HTTP ' + r.status) : 'push-failed');
        log('warn', 'clip.out-push-fail', { n: this._outFailN, status: r.status || 0, err: r.err || '' });
        if (this._outFailN >= 5 && !this._outWarned) {
          this._outWarned = true;
          this.uiFail('clip-out', '本机图片未能发送到微信', `连续 ${this._outFailN} 次推送本机剪贴板图片失败`, whyRaw);
        }
      }
    } catch (e) {
      log('warn', 'clip.out-error', { err: String(e && e.message) });
    }
  }

  // ③ 远端「发送文件」→ 本机文件对话框（同时充当客户端在线心跳）
  // v5.8（D1）：改用侧车真实契约 GET /api/pick（{ok,pending,age,dialogs}；/api/pickfile 恒 pending:false 是死路）。
  //   上升沿触发一次 → 先 POST /api/pick/cancel 关掉远端对话框（并清 pending，避免网页侧 pickTick 再弹一个框）
  //   → 再弹本机原生选择框；用户取消也有 pick/canceled 回执（D8/AC-35）。
  async pollPickFile() {
    if (this.closed || this._pickBusy) return;
    try {
      const r = await req(`${this.base}/api/pick`, { timeout: 3000 });
      const p = r.json || {};
      const pending = !!p.pending;
      if (!pending) { this._pickPendingPrev = false; return; }
      if (this._pickPendingPrev) return;          // 同一次 pending 只处理一次（/api/pick 无 ts 字段）
      this._pickPendingPrev = true;
      this._pickBusy = true;
      log('info', 'pick.pending', { age: p.age, dialogs: p.dialogs });
      sendXfers(this.win, { kind: 'pick', phase: 'dialog', name: '', pct: 0 });
      try { await req(`${this.base}/api/pick/cancel`, { method: 'POST', timeout: 4000 }); } catch (_) {}
      try {
        const files = await this.askFiles();
        if (files && files.length) {
          // v5.8：选完文件把「请选择…」卡收尾，随后由 upload/send 卡接管
          sendXfers(this.win, { kind: 'pick', phase: 'selected', name: path.basename(String(files[0])) || '', count: files.length, pct: 100 });
          await this.sendFiles(files);
        } else {
          // v5.7：用户取消 / 没选文件也要有明确结果（AC-35，不静默）
          sendXfers(this.win, { kind: 'pick', phase: 'canceled', name: '', pct: 0 });
          log('info', 'pick.canceled', {});
        }
      } finally {
        this._pickBusy = false;
      }
    } catch (e) {
      this._pickBusy = false;
      log('warn', 'pick.error', { err: String(e && e.message) });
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
  // v5.7：改为流式 multipart 上传（字节级进度、不整块读进内存），每个阶段都有 wechat:xfers 回执；
  //       失败回执带可读原因 err + 下一步建议 hint + 分级 level（AC-01/02/03/35/36/37）。
  async sendFiles(filePaths) {
    const list = (filePaths || []).filter(Boolean).map((x) => String(x));
    const names = [];
    const failed = [];
    const win = this.win || null;
    if (!list.length) {
      const c = classifyFailure('upload', { err: '没有可发送的文件' });
      sendXfers(win, { kind: 'upload', name: '', phase: 'failed', err: '没有可发送的文件', hint: '请重新选择要发送的文件后再试。', level: c.level });
      return { ok: false, uploaded: [], failed: [], reason: 'empty' };
    }
    for (let i = 0; i < list.length; i += 1) {
      const p = list[i];
      const nm = path.basename(p) || p;
      let size = 0;
      const base = { kind: 'upload', name: nm, index: i + 1, count: list.length, ttl: uploadTimeoutFor(size) + 15000 };
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) throw Object.assign(new Error('不是一个普通文件'), { code: 'EISDIR' });
        size = st.size || 0;
        base.ttl = uploadTimeoutFor(size) + 15000;   // v5.8（小欧 / D8）：拿到真实大小后按大小递增超时
      } catch (e) {
        const c = classifyFailure('upload', { err: String((e && e.message) || e), code: (e && e.code) || '' });
        sendXfers(win, Object.assign({}, base, { pct: 0, phase: 'failed', err: c.err, hint: c.hint, level: c.level, raw: c.raw }));
        log('warn', 'send.stat-fail', { name: p, err: String((e && e.message) || e), hint: c.hint });
        failed.push({ name: nm, reason: c.err, hint: c.hint, level: c.level });
        continue;
      }
      const startPct = Math.round((i * 100) / list.length);
      sendXfers(win, Object.assign({}, base, { pct: startPct, phase: 'uploading', done: 0, total: size }));
      let lastPct = startPct;
      const _upCb = (done, total) => {
        const frac = total ? Math.min(1, done / total) : 0;
        const pct = Math.round(((i + frac) * 100) / list.length);
        if (pct !== lastPct) {
          lastPct = pct;
          sendXfers(win, Object.assign({}, base, { pct, phase: 'uploading', done, total }));
        }
      };
      let up = await uploadFileStream(`${this.base}/api/upload?path=/`, p, nm, _upCb, uploadTimeoutFor(size));   // v5.8（小欧 / D8）：大文件上传超时按大小递增
      // v5.13 SIM-05：瞬时失败（网络错误 / 5xx / 429）自动重试 ≤2 次，用户无感
      for (let _tr = 0; _tr < 2 && !(up && up.ok) && isTransientHttp(up); _tr += 1) {
        log('info', 'send.upload-retry', { name: nm, try: _tr + 1, status: (up && up.status) || 0, err: (up && up.err) || '' });
        up = await uploadFileStream(`${this.base}/api/upload?path=/`, p, nm, _upCb, uploadTimeoutFor(size));
      }
      if (up && up.ok) {
        names.push(nm);
        log('info', 'send.uploaded', { name: nm, size });
        sendXfers(win, Object.assign({}, base, { pct: Math.round(((i + 1) * 100) / list.length), phase: 'uploaded', done: size, total: size }));
      } else {
        const c = classifyFailure('upload', {
          status: up && up.status,
          err: (up && up.err) || (up && up.json && up.json.reason) || '',
          code: up && up.code,
        });
        sendXfers(win, Object.assign({}, base, { pct: 0, phase: 'failed', err: c.err, hint: c.hint, level: c.level, raw: c.raw }));
        log('warn', 'send.upload-fail', { name: p, status: (up && up.status) || 0, err: (up && up.err) || '', hint: c.hint });
        failed.push({ name: nm, reason: c.err, hint: c.hint, level: c.level });
      }
    }
    let last = null;
    for (const nm of names) {
      // v5.4.64：侧车 /api/send 现在排队串行（v5.11.1）—— 前一个文件没送完，后一个要等；
      // 60s 会被误判成超时（还可能被 classifyFailure 报成「连不上微信容器」）→ 放宽到 180s
      last = await req(`${this.base}/api/send?name=${encodeURIComponent(nm)}`, { method: 'POST', timeout: 180000 });
      // v5.13 SIM-05：仅对明确 5xx 瞬时错误自动重试 ≤2 次（网络层错误不重试，避免重复入队）
      // v5.13（2026-12-28）：侧车说「已经动过微信（对话框开过）」的失败不再自动重试 —— 重试会再挂一份文件到输入框
      for (let _tr = 0; _tr < 2 && !(last && last.ok) && Number(last && last.status) >= 500 && !(last && last.json && last.json.retry === false); _tr += 1) {
        log('info', 'send.trigger-retry', { name: nm, try: _tr + 1, status: last && last.status });
        last = await req(`${this.base}/api/send?name=${encodeURIComponent(nm)}`, { method: 'POST', timeout: 180000 });
      }
      if (last && last.ok) {
        log('info', 'send.trigger', { name: nm, status: last.status });
        sendXfers(win, { kind: 'send', name: nm, pct: 100, phase: 'sent' });
      } else {
        const jmsg = (last && last.json && last.json.job && last.json.job.msg) || '';
        const c = classifyFailure('send', {
          status: last && last.status,
          err: jmsg || (last && last.err) || (last && last.json && last.json.reason) || '',
        });
        log('warn', 'send.trigger-fail', { name: nm, status: last && last.status, reason: c.raw, hint: c.hint });
        sendXfers(win, { kind: 'send', name: nm, pct: 0, phase: 'failed', err: c.err, hint: c.hint, level: c.level, raw: c.raw });
        failed.push({ name: nm, reason: c.err, hint: c.hint, level: c.level });
      }
    }
    const ok = !!(names.length && !failed.length);
    return {
      ok,
      uploaded: names,
      failed,
      last,
      reason: failed.length ? failed[0].reason : '',
      hint: failed.length ? failed[0].hint : '',
    };
  }

  async restoreWindows() {
    const r = await req(`${this.base}/api/win?act=restore`);
    log(r.ok ? 'info' : 'warn', 'win.restore', { status: r.status, windows: (r.json && r.json.windows) || [] });
    return r;
  }

  // —— v5.4 上行：本机剪贴板 → 容器（由 main 的 wechat:paste 调用）——

  /** 文字：POST /api/clip/text {text}（侧车写 xclip + ctrl+v 到微信）
   *  v5.7：客户端先做 20MB 上限检查（FR-C8）并返回明确 reason。 */
  async postText(text) {
    const t = String(text == null ? '' : text);
    if (!t) return { ok: false, status: 0, reason: 'empty' };
    const bytes = Buffer.byteLength(t, 'utf8');
    if (bytes > MAX_CLIP_BYTES) {
      log('warn', 'clip.text-to-wechat-too-big', { bytes });
      return { ok: false, status: 413, reason: 'text too large', json: { ok: false, reason: 'text too large', size: bytes } };
    }
    const r = await req(`${this.base}/api/clip/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: t }),
      timeout: 20000,
    });
    if (r.ok) {
      sendXfers(this.win, { kind: 'paste', name: '文字', pct: 100, phase: 'pasted', size: t.length, bytes });
      log('info', 'clip.text-to-wechat', { chars: t.length, bytes });
      this.__bumpLocalWrite(r.json, sha1Hex(Buffer.from(t, 'utf8')));
    } else {
      log('warn', 'clip.text-to-wechat-fail', { status: r.status || 0, err: r.err || '', reason: (r.json && r.json.reason) || '' });
    }
    return r;
  }

  /** 图片：POST /api/clip/image?name=x.png，body=raw png bytes
   *  v5.7：超过 20MB 返回 {ok:false,status:413,reason:'image too large'}（main 会翻成中文提示）。 */
  async postImage(buf, name) {
    if (!buf || !buf.length) return { ok: false, status: 0, reason: 'empty' };
    if (buf.length > MAX_CLIP_BYTES) {
      log('warn', 'clip.image-to-wechat-too-big', { bytes: buf.length });
      return { ok: false, status: 413, reason: 'image too large', json: { ok: false, reason: 'image too large', size: buf.length } };
    }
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
      this.__bumpLocalWrite(r.json, sha1Hex(buf));
    } else {
      log('warn', 'clip.image-to-wechat-fail', { status: r.status || 0, err: r.err || '', reason: (r.json && r.json.reason) || '' });
    }
    return r;
  }

  /** 记录「本机写入容器剪贴板」产生的回声（按内容 sha1，而不是按时间窗/seq 盲跳）。
   *  v5.8（D1/D4）：
   *   - 侧车 clip_paste 返回的 seq 是该时刻 clip_state 的 seq，不一定是本次写入的 seq（clipwatch 随后才采样）；
   *     用 seq 或 3s 时间窗跳过拉取会吞掉微信侧新复制的内容；
   *   - 改为记录「本次写入内容 sha1 + 侧车回的 hash」，pollClipIn 只跳过 hash 命中的那一条，其他 seq 正常拉取。
   *  v5.9（N4）：lastLocalWriteSeq 仅保留作状态/日志展示，不再参与跳过判断。 */
  __bumpLocalWrite(json, contentHash) {
    try {
      const seq = json && Number(json.seq);
      const h1 = String((json && json.hash) || '').toLowerCase();
      const h2 = String(contentHash || '').toLowerCase();
      if (h1) this._rememberLocalEcho(h1);
      if (h2) this._rememberLocalEcho(h2);
      this.localWriteTs = Date.now();
      if (Number.isFinite(seq) && seq > 0 && seq <= this.lastSeq) {
        this.lastLocalWriteSeq = Math.max(this.lastLocalWriteSeq, seq);
        log('info', 'clip.local-write-seq', { seq, suppressed: true, hash: h1 || h2 });
      } else {
        log('info', 'clip.local-write-echo', { seq: Number.isFinite(seq) ? seq : 0, lastSeq: this.lastSeq, hash: h1 || h2 });
      }
    } catch (_) {}
  }

  // —— v5.4 另存为（helper 面板 / 通知点击调用）——
  async saveAs(srcPath) {
    return saveAs(srcPath, this.win);
  }

  /** v5.7：桥状态快照（供助手面板显示桥状态 / 剪贴板模式，AC-38） */
  status() {
    const alive = !!this.lastAliveTs && (Date.now() - this.lastAliveTs < 10000);
    return {
      running: !this.closed,
      host: this.host,
      apiPort: this.apiPort,
      base: this.base,
      relayDir: this.dir,
      clipMode: this.clipMode || 'unknown',
      lastSeq: this.lastSeq || 0,
      lastLocalWriteSeq: this.lastLocalWriteSeq || 0,
      netWarned: !!this._netWarned,
      reachable: alive,
      startedAt: this.startedAt,
      lastAliveTs: this.lastAliveTs,
      lastErr: this.lastErr || '',
      lastErrHint: this.lastErrHint || '',
    };
  }
}

// —— 主进程侧登记表 ——
const bridges = new Map(); // winId -> WeChatBridge
const starting = new Map(); // winId -> Promise（v5.4.66：并发 startFor 去重，防止同一窗口挂两个桥）
let __lastDiscoverFail = null;   // v5.7：最近一次发现侧车失败（给助手面板显示原因）

async function startFor(win, host, opts = {}) {
  let p = null;
  try {
    if (!win || win.isDestroyed()) return null;
    const key = win.id;
    if (bridges.has(key)) return bridges.get(key);
    // v5.4.66：did-finish-load 与 粘贴/拖入/面板 等 IPC 会同时调 startFor；discover 是异步的，
    // 以前检查在 await 之前 → 两个调用方都通过检查 → 同窗挂两个桥（发送文件弹两个本机文件框、
    // 同一文件上传/发送两次、剪贴板图片发两次、收到文件卡片/落盘双份）。这里用 starting 表共享在途 Promise。
    if (starting.has(key)) return starting.get(key);
    p = (async () => {
      try {
        const found = await discover(host, opts.apiPort);
        if (!found) {
          __lastDiscoverFail = { ts: Date.now(), host: String(host || ''), message: '找不到 NAS 上的微信服务端口（6082 起）' };
          log('warn', 'bridge.discover-fail', { host });
          return null;
        }
        __lastDiscoverFail = null;
        if (win.isDestroyed()) return null;
        if (bridges.has(key)) return bridges.get(key);   // discover 期间已被别的路径建好
        const b = new WeChatBridge(win, host, found.apiPort);
        bridges.set(key, b);
        b.start();
        win.on('closed', () => {
          try { b.stop(); } catch (_) {}
          if (bridges.get(key) === b) bridges.delete(key);
        });
        return b;
      } catch (e) {
        log('warn', 'bridge.start-throw', { err: String(e && e.message) });
        return null;
      } finally {
        if (starting.get(key) === p) starting.delete(key);
      }
    })();
    starting.set(key, p);
    return p;
  } catch (e) {
    log('warn', 'bridge.start-throw', { err: String(e && e.message) });
    return null;
  }
}

function anyBridge() {
  for (const b of bridges.values()) if (!b.closed) return b;
  return null;
}

/** v5.7：桥状态 / 剪贴板模式 / 最近传输（供助手面板显示，AC-38） */
function bridgeStatus() {
  const br = anyBridge();
  let cfgDir = '';
  try { cfgDir = getConfig().relayDir; } catch (_) {}
  if (!br) {
    const c = __lastDiscoverFail
      ? classifyFailure('poll', { err: __lastDiscoverFail.message, code: 'ENETUNREACH' })
      : classifyFailure('poll', { reason: 'no-bridge' });
    return {
      ok: true,
      bridge: {
        running: false, host: '', apiPort: 0, clipMode: 'unknown', reachable: false,
        relayDir: cfgDir, lastAliveTs: 0, lastErr: c.err, lastErrHint: c.hint,
      },
      relayDir: cfgDir,
      clipboardMode: 'unknown',
      recent: recentXfers(60),
      ts: Date.now(),
    };
  }
  const st = br.status();
  return {
    ok: true,
    bridge: st,
    relayDir: st.relayDir || cfgDir,
    clipboardMode: st.clipMode || 'unknown',
    recent: recentXfers(60),
    ts: Date.now(),
  };
}

/** v5.7（小劳）：剪贴板状态快照（mode/lastSeq/relayDir/网络/降级），供 IPC wechat:clip-status 与面板用 */
function getClipStatus() {
  const br = anyBridge();
  if (!br) {
    return { ok: false, mode: 'none', reason: 'no-bridge', clipMode: 'unknown', lastSeq: 0, lastLocalWriteSeq: 0, relayDir: (() => { try { return getConfig().relayDir; } catch (_) { return ''; } })() };
  }
  return {
    ok: true,
    mode: br.clipMode || 'unknown',
    clipMode: br.clipMode || 'unknown',
    lastSeq: br.lastSeq || 0,
    lastLocalWriteSeq: br.lastLocalWriteSeq || 0,
    relayDir: br.dir || '',
    netWarned: !!br._netWarned,
    degraded: br.clipMode === 'legacy',
    degradedNote: br.clipMode === 'legacy' ? '旧侧车仅支持图片同步（文字/文件不可用）：请升级 NAS 微信助手到 5.4+' : '',
  };
}

function stopAll() {
  for (const b of bridges.values()) { try { b.stop(); } catch (_) {} }
  bridges.clear();
}

/** v5.4：双向传输历史（GET /api/transfers），供 helper 面板展示 */
async function listTransfers() {
  const b = anyBridge();
  if (!b) {
    const c = classifyFailure('poll', { reason: 'no-bridge' });
    return { ok: false, reason: c.err, err: c.err, hint: c.hint, level: c.level, items: [], local: recentXfers(60) };
  }
  const r = await req(`${b.base}/api/transfers`, { timeout: 6000 });
  const items = (r.json && (r.json.items || r.json.transfers)) || [];
  if (!r.ok) {
    const c = classifyFailure('poll', { status: r.status, err: r.err });
    return { ok: false, reason: c.err, err: c.err, hint: c.hint, level: c.level, items: [], local: recentXfers(60) };
  }
  return { ok: true, items, status: r.status, err: '' };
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
    const c = classifyFailure('poll', { err: String((e && e.message) || e), code: (e && e.code) || '' });
    out.ok = false;
    out.reason = c.err;
    out.hint = c.hint;
  }
  return out;
}

/** v5.7（小欧 / FR-D3 / AC-30）：本机中转目录占用（文件数 + 总字节 + 最近文件）
 *  v5.8（小欧 / D12）：改为递归统计（含子目录），与 NAS 侧 relay_usage 口径一致；
 *  符号链接不跟随（lstat，链接本身不当文件计）。 */
function relayWalkFiles(dir) {
  const out = [];
  const walk = (d, rel) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const p = path.join(d, e.name);
      const r = rel ? (rel + '/' + e.name) : e.name;
      let st = null;
      try { st = fs.lstatSync(p); } catch (_) { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) { walk(p, r); continue; }
      if (st.isFile()) out.push({ name: r, path: p, size: st.size || 0, mtime: Math.round(st.mtimeMs) });
    }
  };
  walk(dir, '');
  return out;
}

function relayUsage() {
  const cfg = getConfig();
  const dir = cfg.relayDir;
  const out = { ok: true, dir, files: 0, bytes: 0, items: [] };
  try {
    const all = relayWalkFiles(dir);
    out.files = all.length;
    out.bytes = all.reduce((n, x) => n + (x.size || 0), 0);
    all.sort((x, y) => y.mtime - x.mtime);
    out.items = all.slice(0, 50).map((x) => ({ name: x.name, size: x.size, mtime: x.mtime }));
  } catch (e) {
    const c = classifyFailure('poll', { err: String((e && e.message) || e), code: (e && e.code) || '' });
    out.ok = false;
    out.reason = c.err;
    out.hint = c.hint;
  }
  return out;
}

/** v5.7（小欧 / FR-D3 / AC-30）：一键清理本机中转目录（confirm=false 只预览；只删文件，保留目录骨架）
 *  v5.8（小欧 / D12）：递归清理（含子目录文件、收空子目录、保留根），与 NAS 侧 relay_clean 口径一致。 */
function relayClean(confirm) {
  const cfg = getConfig();
  const dir = cfg.relayDir;
  const out = { ok: true, dir, dry: !confirm, files: 0, bytes: 0, removed: 0, freed: 0 };
  try {
    const victims = relayWalkFiles(dir);
    out.files = victims.length;
    out.bytes = victims.reduce((n, x) => n + (x.size || 0), 0);
    if (!confirm) return out;
    for (const v of victims) {
      try { fs.unlinkSync(v.path); out.removed += 1; out.freed += v.size || 0; } catch (_) {}
    }
    // 收掉空子目录（保留中转根目录本身）
    const prune = (d, isRoot) => {
      let ents = [];
      try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
      for (const e of ents) {
        if (!e.isDirectory()) continue;
        const p = path.join(d, e.name);
        try {
          if (fs.lstatSync(p).isSymbolicLink()) continue;
        } catch (_) { continue; }
        prune(p, false);
        try { if (fs.readdirSync(p).length === 0) fs.rmdirSync(p); } catch (_) {}
      }
    };
    prune(dir, true);
    log('info', 'relay.clean', { dir, removed: out.removed, freed: out.freed });
    return out;
  } catch (e) {
    const c = classifyFailure('poll', { err: String((e && e.message) || e), code: (e && e.code) || '' });
    out.ok = false;
    out.reason = c.err;
    out.hint = c.hint;
    return out;
  }
}

/** v5.7（小欧 / FR-D5）：桥存活心跳文件——独立助手 WxAssist.exe 检测到它就自动让位（不双写剪贴板）。
 *  文件：%TEMP%/fnos-wechat-bridge.alive，内容为时间戳，桥在跑时每 20s 刷新。 */
const ALIVE_FILE = path.join(require('os').tmpdir(), 'fnos-wechat-bridge.alive');
let __aliveTimer = null;
function touchAlive() {
  try { fs.writeFileSync(ALIVE_FILE, String(Date.now()), 'utf8'); } catch (_) {}
}
function clearAlive() {
  try { fs.unlinkSync(ALIVE_FILE); } catch (_) {}
}
function startAliveHeartbeat() {
  touchAlive();
  if (!__aliveTimer) {
    __aliveTimer = setInterval(touchAlive, 20000);
    try { if (__aliveTimer.unref) __aliveTimer.unref(); } catch (_) {}
  }
}
// v5.8（小欧 / D14）：心跳文件只写不删 → 进程退出/停止时清掉，WxAssist 靠「时间戳新鲜度」判活不受残留误导
function stopAliveHeartbeat() {
  try { if (__aliveTimer) clearInterval(__aliveTimer); } catch (_) {}
  __aliveTimer = null;
  clearAlive();
}
try {
  process.on('exit', () => { try { clearAlive(); } catch (_) {} });
} catch (_) {}

/** v5.4.7：把侧车 outbox 里那份文件下到本机临时目录（后续 saveAs 弹资源管理器）
 *  v5.6：流式下载带进度与完成/失败回执（wechat:xfers kind:'download' via:'export'） */
async function fetchExport(id, name, winArg) {
  const br = anyBridge();
  if (!br) return { ok: false, reason: 'no-bridge' };
  const base = process.env.TEMP || process.env.TMP || require('os').tmpdir();
  const dir = path.join(base, 'wxdlq');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  const nm = safeName(String(name || 'wechat-file'));
  const xid = 'export-' + String(id || Date.now());
  const win = winArg || br.win || null;
  const emit = (extra) => sendXfers(win, Object.assign({ id: xid, kind: 'download', via: 'export', name: nm }, extra || {}));
  const dst = uniquePath(dir, nm);
  const url = `${br.base}/api/dlq/file?id=${encodeURIComponent(String(id || ''))}`;
  emit({ pct: 0, phase: 'download', done: 0, total: 0 });
  const r = await downloadTo(url, dst, {
    timeout: 600000,
    onProgress: (done, total) => emit({ phase: 'download', done, total, pct: total ? Math.min(100, Math.round((done * 100) / total)) : 0 }),
  });
  if (!r || !r.ok || r.bytes == null) {
    try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}
    const c = classifyFailure('download', { status: r && r.status, err: r && r.err, code: r && r.code });
    emit({ phase: 'failed', pct: 0, err: c.err, hint: c.hint, level: c.level, raw: c.raw });
    log('warn', 'export.fetch-fail', { id: String(id || ''), name: nm, status: (r && r.status) || 0, err: (r && r.err) || '', hint: c.hint });
    return { ok: false, reason: c.err, hint: c.hint, level: c.level, status: (r && r.status) || 0, err: (r && r.err) || '', code: r && r.code };
  }
  emit({ phase: 'done', pct: 100, done: r.bytes, total: r.total || r.bytes, finished: true, path: dst });
  return { ok: true, path: dst, bytes: r.bytes, total: r.total };
}

/** v5.4.7：侧车「另存为」导出队列（远端微信右键另存为 → 已落到 NAS outbox） */
async function listExports() {
  const b = anyBridge();
  if (!b) { const c = classifyFailure('poll', { reason: 'no-bridge' }); return { ok: false, reason: c.err, hint: c.hint, items: [] }; }
  const r = await req(`${b.base}/api/dlq`, { timeout: 6000 });
  const items = (r.json && r.json.items) || [];
  if (!r.ok) { const c = classifyFailure('poll', { status: r.status, err: r.err }); return { ok: false, items: [], status: r.status, err: c.err, hint: c.hint }; }
  return { ok: true, items, status: r.status, err: '' };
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
/** v5.7：拖出命中测试（与原 main.js 里的过滤/排序一致，抽出便于自测；AC-17/18/19） */
function pickBubbleHit(items, rx, ry) {
  const list = Array.isArray(items) ? items : [];
  const x = Number(rx) || 0;
  const y = Number(ry) || 0;
  return list
    .filter((it) => it && x >= it.x - 4 && x <= it.x + it.w + 4 && y >= it.y - 4 && y <= it.y + it.h + 4)
    .sort((a, b) => (a.w * a.h) - (b.w * b.h))[0] || null;
}

/** 预热：拖拽手势一开始就调用（不等结果），让侧车 at-spi 扫描提前跑起来 */
function warmBubbles() {
  try { Promise.resolve(listBubbles()).catch(() => {}); } catch (_) {}
}
async function __listBubblesOnce() {
  const br = anyBridge();
  if (!br) { const c = classifyFailure('dragout', { reason: 'no-bridge' }); return { ok: false, reason: c.err, hint: c.hint, level: c.level, items: [] }; }
  const r = await req(`${br.base}/api/bubbles`, { timeout: 25000 });
  const j = r.json || {};
  const ok = !!(r.ok && j.ok);
  if (!ok) {
    const c = classifyFailure('dragout', { status: r.status, err: r.err || '' });
    log('warn', 'drag.bubbles', { status: r.status, err: r.err || '', hint: c.hint });
    return { ok: false, items: j.items || [], screen: j.screen || [0, 0], status: r.status, err: c.err, hint: c.hint, level: c.level };
  }
  return { ok: true, items: j.items || [], screen: j.screen || [0, 0], status: r.status, err: '' };
}

/**
 * v5.5.0：图片/视频气泡取原文件——让远端微信自己「另存为」到侧车 outbox。
 * 远端 Linux 微信不发起 XDND，图片也没有文件名可查，只能走微信自己的右键另存为。
 */
async function saveBubble(x, y) {
  const br = anyBridge();
  if (!br) {
    // v5.8（D12）：no-bridge 也要带可读原因/建议/分级（否则 main 的 classifyFailure 会误判成 network）
    const c = classifyFailure('dragout', { reason: 'no-bridge' });
    return { ok: false, reason: 'no-bridge', err: c.err, hint: c.hint, level: c.level };
  }
  const px = Math.round(Number(x) || 0);
  const py = Math.round(Number(y) || 0);
  const win = br.win || null;
  const xid = 'bubble-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
  const emit = (extra) => sendXfers(win, Object.assign({ id: xid, kind: 'download', via: 'bubble', name: '图片/视频' }, extra || {}));
  emit({ pct: 0, phase: 'export', done: 0, total: 0 });
  const r = await req(`${br.base}/api/bubble/drag`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ x: px, y: py }),
    timeout: 120000,
  });
  const j = r.json || {};
  const ok = !!(r.ok && j.ok);
  log(ok ? 'info' : 'warn', 'save.bubble', { x: px, y: py, ok, reason: j.reason || '', name: j.name || '', size: j.size || 0, status: r.status, err: r.err || '' });
  if (ok) {
    const sz = Number(j.size) || 0;
    emit({ pct: 100, phase: 'done', finished: true, name: String(j.name || '图片/视频'), done: sz, total: sz, path: String(j.path || '') });
  } else {
    const c = classifyFailure('dragout', { status: r.status, err: j.reason || r.err || '' });
    emit({ pct: 0, phase: 'failed', err: c.err, hint: c.hint, level: c.level, raw: c.raw });
    return { ok: false, name: j.name || '', size: j.size || 0, path: j.path || '', reason: c.err, hint: c.hint, level: c.level, items: j.items || [] };
  }
  return { ok, name: j.name || '', size: j.size || 0, path: j.path || '', reason: '', items: j.items || [] };
}

/** v5.4.9：把远端某条消息文件下载到本机临时目录（供 webContents.startDrag 用）
 *  v5.6：流式进度 + 完成/失败回执（wechat:xfers kind:'download' via:'dragout'） */
/** v5.12.9（2026-12-26）：气泡 size 是人类可读串（"142.4M"）——原来 parseInt → 142，
 *  缓存永远不命中（149MB 每次重下 25s，拖出必失败）。解析成近似字节数，比较时留 2% 容差。 */
function parseSizeBytes(s) {
  if (typeof s === 'number' && isFinite(s)) return Math.max(0, Math.round(s));
  const m = String(s == null ? '' : s).trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*([KMGTP])?i?B?$/i);
  if (!m) return 0;
  const mul = { '': 1, K: 1024, M: 1048576, G: 1073741824, T: 1099511627776, P: 1125899906842624 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(parseFloat(m[1]) * mul);
}
const __msgFileInflight = new Map();
async function fetchMsgFile(name, size) {
  const br = anyBridge();
  if (!br) { const c = classifyFailure('dragout', { reason: 'no-bridge' }); return { ok: false, reason: c.err, hint: c.hint, level: c.level }; }
  const nm = safeName(String(name || 'wechat-file'));
  if (!nm) return { ok: false, reason: 'bad-name' };
  const base = process.env.TEMP || process.env.TMP || require('os').tmpdir();
  const dir = path.join(base, 'wxdrag');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_) {}
  const dst = path.join(dir, nm);
  let want = 0;
  try { want = parseSizeBytes(size); } catch (_) {}
  const ikey = dst.toLowerCase();
  const infl = __msgFileInflight.get(ikey);
  if (infl) return infl;
  const win = br.win || null;
  const xid = 'drag-' + nm;
  const emit = (extra) => sendXfers(win, Object.assign({ id: xid, kind: 'download', via: 'dragout', name: nm }, extra || {}));
  try {
    const st = fs.statSync(dst);
    const near = want ? Math.abs(st.size - want) <= Math.max(65536, want * 0.02) : st.size > 0;
    if (st.isFile() && near) {   // v5.8（D9）：want=0 且缓存为 0 字节也允许命中；v5.12.9：按近似大小命中
      emit({ pct: 100, phase: 'done', finished: true, done: st.size, total: st.size, path: dst, cached: true });
      return { ok: true, path: dst, bytes: st.size, cached: true };
    }
  } catch (_) {}
  emit({ pct: 0, phase: 'download', done: 0, total: want });
  const run = (async () => {
    const url = `${br.base}/api/msgfile?name=${encodeURIComponent(nm)}`;
    const r = await downloadTo(url, dst, {
      timeout: 600000,
      onProgress: (done, total) => {
        const tot = total || want;
        emit({ phase: 'download', done, total: tot, pct: tot ? Math.min(100, Math.round((done * 100) / tot)) : 0 });
      },
    });
    if (!r || !r.ok || r.bytes == null) {
      try { if (fs.existsSync(dst)) fs.unlinkSync(dst); } catch (_) {}
      const c = classifyFailure('dragout', { status: r && r.status, err: r && r.err, code: r && r.code });
      emit({ phase: 'failed', pct: 0, err: c.err, hint: c.hint, level: c.level, raw: c.raw });
      return Object.assign({}, r || {}, { ok: false, reason: c.err, hint: c.hint, level: c.level, code: c.code });
    }
    emit({ phase: 'done', pct: 100, done: r.bytes, total: r.total || r.bytes, finished: true, path: dst });
    return { ok: true, path: dst, bytes: r.bytes, total: r.total };
  })();
  __msgFileInflight.set(ikey, run);
  try { return await run; } finally { try { if (__msgFileInflight.get(ikey) === run) __msgFileInflight.delete(ikey); } catch (_) {} }
}

module.exports = {
  startFor, anyBridge, stopAll, discover, WeChatBridge,
  // v5.7（小美）：失败分级 / 桥状态 / 最近传输
  classifyFailure, bridgeStatus, recentXfers,
  // v5.7（小劳）：剪贴板失败原因翻译 + 剪贴板状态（供 main.js 粘贴失败提示 / 面板读取）
  describeClipReason: clipReasonText,
  getClipStatus,
  // v5.4 新增
  saveAs, openPath, revealPath, getConfig, setRelayDir, listTransfers, defaultRelayDir,
  // v5.4.6
  listLocal,
  // v5.7（小欧）：本机中转占用 / 一键清理 / 桥心跳（WxAssist 让位协调）
  relayUsage, relayClean, startAliveHeartbeat, stopAliveHeartbeat, clearAlive,
  // v5.4.7
  listExports, exportDone, fetchExport,
  // v5.4.9
  listBubbles, fetchMsgFile, warmBubbles, pickBubbleHit,
  // v5.5.0
  saveBubble,
  // v5.6：供 main.js 的队列/本地操作补发进度回执
  sendXfers,
};
