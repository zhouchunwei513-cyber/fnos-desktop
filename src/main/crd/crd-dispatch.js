'use strict';

/**
 * CRD 应用点击分发：
 * 在「点击 FPK 应用 → 打开窗口」的既有入口之前插入一个探测分支：
 *
 *   1. 从入口 URL（或 appview anchor 解析出的真实入口）拿到 nasHost / servicePort；
 *      只对「显式服务端口、非 NAS 网关端口、根路径」的本机/私有地址/已知 NAS 主机进行探测，
 *      其他一切 URL 原样交回原逻辑；
 *   2. GET http://<nasHost>:<servicePort>/api/launch（1500ms 超时）；
 *   3. launch_mode === 'electron_crd' 且拿到远程描述符 → 打开 CRD 专用窗口（crd-window.js）；
 *   4. 请求失败 / 超时 / 404 / 非该模式 → 调用 openLegacy() 走原有打开逻辑，并写一条 warn 日志；
 *   5. 专用窗口创建失败 → 错误提示 + 「用系统默认浏览器打开」按钮，不自动跳转其他地址。
 *
 * 约束：不记录任何凭据；不改动原窗口逻辑；不做 iframe/webview 嵌入。
 */

const { dialog, shell } = require('electron');
const { resolveLaunchDescriptor, DEFAULT_TIMEOUT } = require('./fpk-launch-resolver');
const { openCrdWindow, getCrdWindow, refreshShape } = require('./crd-window');

const ROOT_PATHS = new Set(['', '/', '/index.html']);
const APPV_COMMON_PORTS = new Set([80, 443, 5666, 5667]);

const inflight = new Map(); // key: host:port → Promise<{desc, source}>

function noopLog() {}

function toSafeLog(log) {
  return typeof log === 'function' ? log : noopLog;
}

function normHost(host) {
  let h = String(host || '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  if (h.startsWith('::ffff:')) h = h.slice(7);
  return h;
}

function isPrivateOrLocalHost(host) {
  const h = normHost(host);
  if (!h) return false;
  if (h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1') return true;
  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h)) return true;
  if (/^169\.254\./.test(h)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(h)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h)) return true; // Tailscale CGNAT
  if (/^f[cd][0-9a-f]{2}:/i.test(h) || /^fe80:/i.test(h)) return true; // ULA / link-local v6
  return false;
}

function isKnownNasHost(host, knownHosts) {
  const h = normHost(host);
  if (!h) return false;
  for (const k of (Array.isArray(knownHosts) ? knownHosts : [])) {
    if (normHost(k) === h) return true;
  }
  return false;
}

function isRootUrl(u) {
  return ROOT_PATHS.has(String(u.pathname || ''));
}

/**
 * 把入口 URL 解析成候选的 launch 端点。
 * @returns {{kind:'direct', endpoint:{nasHost:string,servicePort:number,url:string}} |
 *           {kind:'appview', anchor:string} | null}
 */
function candidateFromUrl(rawUrl, knownHosts, excludedPorts) {
  let u;
  try { u = new URL(String(rawUrl || '')); } catch (_) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;

  // appview?anchor=<id> 中转：先用调用方提供的解析器换成真实入口
  if (/\/appview\/?$/i.test(String(u.pathname || ''))) {
    const anchor = u.searchParams.get('anchor');
    if (anchor) return { kind: 'appview', anchor: String(anchor) };
    return null;
  }

  if (!isRootUrl(u)) return null;
  if (!u.port) return null; // 无显式端口（80/443）是网关/普通网页，不探测
  const port = Number(u.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  const excluded = new Set((Array.isArray(excludedPorts) ? excludedPorts : []).map(Number).filter((n) => n > 0));
  for (const p of APPV_COMMON_PORTS) excluded.add(p);
  if (excluded.has(port)) return null;

  const host = normHost(u.hostname);
  if (!host) return null;
  if (!isKnownNasHost(host, knownHosts) && !isPrivateOrLocalHost(host)) return null;

  return { kind: 'direct', endpoint: { nasHost: u.hostname, servicePort: port, url: u.toString() } };
}

function showCrdFailureDialog(parent, desc, err, log) {
  const logFn = toSafeLog(log);
  const msg = String((err && err.message) || err || 'unknown').slice(0, 120);
  try { logFn('error', 'crd', 'crd.win.create-failed', { err: msg }); } catch (_) {}
  const opts = {
    type: 'error',
    title: (desc && desc.window_title) || '谷歌远程桌面',
    message: '谷歌远程桌面专用窗口打开失败',
    detail: `无法创建专用窗口（${msg}）。\n\n可先用系统默认浏览器打开谷歌远程桌面（仅作对照，不是内嵌窗口）。`,
    buttons: ['用系统默认浏览器打开', '取消'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
  let p;
  try {
    if (parent && !parent.isDestroyed()) p = dialog.showMessageBox(parent, opts);
    else p = dialog.showMessageBox(opts);
  } catch (_) {
    p = dialog.showMessageBox(opts);
  }
  Promise.resolve(p).then((r) => {
    if (r && r.response === 0) {
      try { shell.openExternal((desc && desc.crd_url) || 'https://remotedesktop.google.com/access').catch(() => {}); } catch (_) {}
    }
  }).catch(() => {});
}

function openCrd(desc, ctx, logFn) {
  try {
    const win = openCrdWindow(desc, {
      getCorners: (ctx && typeof ctx.getCorners === 'function') ? ctx.getCorners : undefined,
      log: logFn,
    });
    // v5.4.79：通知调用方（main.js）CRD 窗已建/已聚焦 —— 用于给 CRD 专用窗补建独立托盘图标
    try { if (win && ctx && typeof ctx.onCrdWindow === 'function') ctx.onCrdWindow(win); } catch (_) {}
    return !!win || !!getCrdWindow();
  } catch (err) {
    let parent = null;
    try { parent = (ctx && typeof ctx.getMainWindow === 'function') ? ctx.getMainWindow() : null; } catch (_) {}
    showCrdFailureDialog(parent, desc, err, logFn);
    return false;
  }
}

/**
 * 在原有 createAppWindow 之前调用。
 * 返回 true = 已接管（同步打开 CRD 窗口，或已发起异步探测并在结束时自行决定打开 CRD 或回调 openLegacy）；
 * 返回 false = 非候选，调用方立即走原有逻辑。
 */
function interceptCreateAppWindow(ctx) {
  const context = ctx || {};
  const rawUrl = context.url;
  const logFn = toSafeLog(context.log);
  let knownHosts = [];
  let excludedPorts = [];
  try { knownHosts = (typeof context.getNasHosts === 'function') ? context.getNasHosts() : []; } catch (_) {}
  try { excludedPorts = (typeof context.getExcludedPorts === 'function') ? context.getExcludedPorts() : []; } catch (_) {}

  const cand0 = candidateFromUrl(rawUrl, knownHosts, excludedPorts);
  if (!cand0) return false;

  const handleEndpoint = (endpoint, anchorLabel) => {
    const nasHost = endpoint.nasHost;
    const servicePort = endpoint.servicePort;
    const key = `${normHost(nasHost)}:${servicePort}`;
    let probe = inflight.get(key);
    if (!probe) {
      probe = resolveLaunchDescriptor({ nasHost, servicePort, url: endpoint.url }, {
        timeout: DEFAULT_TIMEOUT,
        log: logFn,
      }).finally(() => { try { inflight.delete(key); } catch (_) {} });
      inflight.set(key, probe);
    }
    probe.then((res) => {
      const desc = res && res.desc;
      const source = res && res.source;
      if (source === 'remote' && desc && desc.launch_mode === 'electron_crd') {
        try {
          logFn('info', 'crd', 'crd.launch.dispatch', {
            host: normHost(nasHost), port: servicePort, app: String(anchorLabel || '').slice(0, 60),
          });
        } catch (_) {}
        openCrd(desc, context, logFn);
        return;
      }
      // 请求失败 / 超时 / 404 / 非 electron_crd → 原有打开逻辑
      try {
        logFn('warn', 'crd', 'crd.launch.fallback', {
          host: normHost(nasHost), port: servicePort,
          source: String(source || ''),
          mode: String((desc && desc.launch_mode) || ''),
          err: String((res && res.error) || '').slice(0, 80),
        });
      } catch (_) {}
      try { if (typeof context.openLegacy === 'function') context.openLegacy(); } catch (e) { try { logFn('error', 'crd', 'crd.launch.fallback-open-failed', { err: String((e && e.message) || e).slice(0, 120) }); } catch (_) {} }
    }).catch((err) => {
      try { logFn('warn', 'crd', 'crd.launch.fallback', { host: normHost(nasHost), port: servicePort, err: String((err && err.message) || err).slice(0, 80) }); } catch (_) {}
      try { if (typeof context.openLegacy === 'function') context.openLegacy(); } catch (_) {}
    });
  };

  if (cand0.kind === 'direct') {
    handleEndpoint(cand0.endpoint, '');
    return true;
  }

  // appview 中转：只用同步可解析到的真实入口；解析不到或不是独立服务端口入口时
  // 直接交回原逻辑（保证其他应用/普通 appview 完全同步、行为不变）。
  if (cand0.kind === 'appview') {
    const anchor = cand0.anchor;
    let syncUrl = '';
    try { syncUrl = (typeof context.resolveSyncUrl === 'function') ? String(context.resolveSyncUrl(anchor) || '') : ''; } catch (_) {}
    if (!syncUrl) return false;
    const cand = candidateFromUrl(syncUrl, knownHosts, excludedPorts);
    if (!cand || cand.kind !== 'direct') return false;
    handleEndpoint(cand.endpoint, anchor);
    return true;
  }

  return false;
}

module.exports = {
  interceptCreateAppWindow,
  getCrdWindow,
  refreshShape,
  candidateFromUrl,
  isPrivateOrLocalHost,
  isKnownNasHost,
  normHost,
};
