'use strict';

/**
 * 谷歌 Mac 远程（CRD）专用窗口
 *
 * 组成：
 *   - 外壳 BrowserWindow：沿用项目现有自定义标题栏（crd-shell-preload.js → titlebar-inject.js），
 *     窗口圆角/阴影/皮肤全部走现有体系，不新增第二套；
 *   - 内容区 WebContentsView：顶层 loadURL 到 Google 官方 CRD 页面（绝不用 iframe / webview 嵌入），
 *     使用独立持久分区 persist:<session_key>，登录态长期保留且与飞牛账号完全隔离；
 *   - 单例：重复点开只 restore()+focus()，不产生第二个窗口；
 *   - 不注入任何脚本到 CRD 页面，不读取或导出 Cookie / PIN / 会话令牌；
 *     v5.4.62 起仅注入一条纯视觉 clip-path CSS：让「窗口四角」同时裁切内容画面四角。
 */

const path = require('path');
const fs = require('fs');
const {
  BrowserWindow, WebContentsView, session, shell, dialog, app, screen, ipcMain,
} = require('electron');

const ALLOW_HOSTS = [
  'remotedesktop.google.com',
  'accounts.google.com',
  'remotedesktop-pa.googleapis.com',
  'www.gstatic.com',
];

// 仅放行 CRD 必需的四类权限；其余（定位/通知/USB/串口/蓝牙/HID 等）一律拒绝。
const ALLOW_PERMS = new Set(['clipboard-read', 'clipboard-sanitized-write', 'fullscreen', 'media']);

const SHELL_HTML = path.join(__dirname, 'crd-shell.html');
const SHELL_PRELOAD = path.join(__dirname, 'crd-shell-preload.js');
const GEO_FILE_NAME = 'crd-window-geo.json';

let crdWindow = null;
let crdView = null;
let shellBarHeight = 34;      // 标题栏实际高度（由壳页测量上报，默认 34）
let fsState = false;          // 窗口/页面是否处于全屏（全屏时隐藏标题栏、内容区铺满）
let geoKey = '';
let geoHooked = false;
let layoutTimer = null;
let externalPromptAt = new Map();
let lastShapeOpts = null;
let lastViewCorners = { top: 0, bottom: 0 };   // v5.4.62：最近一次「窗口四角」（画面裁切 / 新文档重注入用）
const viewClipState = new WeakMap();           // v5.4.62：view -> { key, css, seq }
const configuredSessions = new WeakSet();

function safeLog(log, level, evt, obj) {
  try { if (typeof log === 'function') log(level, 'crd', evt, obj || {}); } catch (_) {}
}

function hostAllowed(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h) return false;
  return ALLOW_HOSTS.some((allow) => h === allow || h.endsWith('.' + allow));
}

function isAllowedUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (['about:', 'blob:', 'data:'].includes(u.protocol)) return true;
    if (u.protocol !== 'https:') return false;
    return hostAllowed(u.hostname);
  } catch (_) {
    return false;
  }
}

function originAllowed(rawOrigin) {
  try {
    const u = new URL(String(rawOrigin || ''));
    return u.protocol === 'https:' && hostAllowed(u.hostname);
  } catch (_) {
    return false;
  }
}

/**
 * Chrome 兼容 UA（仅在实测确认 Google 提示浏览器不受支持时启用）。
 * 规则：大版本与 process.versions.chrome 一致，平台与当前操作系统一致，
 *      不伪装操作系统、不伪装浏览器品牌、不随机。
 */
function buildChromeUa() {
  const ver = String((process.versions && process.versions.chrome) || '124.0.0.0');
  if (process.platform === 'darwin') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36`;
  }
  if (process.platform === 'win32') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36`;
  }
  return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${ver} Safari/537.36`;
}

function shouldUseChromeUaFallback() {
  // 默认关闭（使用 Electron 原生 UA）；测试确认必需时设环境变量 FNOS_CRD_CHROME_UA=1 启用。
  return String(process.env.FNOS_CRD_CHROME_UA || '') === '1';
}

function geoFilePath() {
  try { return path.join(app.getPath('userData'), GEO_FILE_NAME); } catch (_) { return ''; }
}

function loadGeo(key) {
  try {
    if (!key) return null;
    const p = geoFilePath();
    if (!p || !fs.existsSync(p)) return null;
    const all = JSON.parse(fs.readFileSync(p, 'utf8')) || {};
    const g = all[key];
    if (!g || !(g.width > 200 && g.height > 150)) return null;
    try {
      const displays = screen.getAllDisplays().map((d) => d.workArea);
      const ok = displays.some((a) => g.x < a.x + a.width - 40 && g.x + g.width > a.x + 40
        && g.y < a.y + a.height - 30 && g.y + g.height > a.y + 20);
      if (!ok) return null;
    } catch (_) {}
    return {
      x: Math.round(g.x), y: Math.round(g.y),
      width: Math.round(g.width), height: Math.round(g.height),
      maximized: !!g.maximized,
    };
  } catch (_) { return null; }
}

function saveGeo(win, key) {
  try {
    if (!win || win.isDestroyed() || !key) return;
    let bounds = null;
    let maximized = false;
    try {
      maximized = win.isMaximized();
      bounds = maximized ? win.getNormalBounds() : win.getBounds();
    } catch (_) { bounds = null; }
    if (!bounds || !(bounds.width > 200 && bounds.height > 150)) return;
    const p = geoFilePath();
    if (!p) return;
    let all = {};
    try { all = JSON.parse(fs.readFileSync(p, 'utf8')) || {}; } catch (_) { all = {}; }
    if (fsState && win.isFullScreen()) {
      // 全屏状态不写入几何，保留上次窗口态 bounds
      if (all[key]) return;
    }
    all[key] = {
      x: Math.round(bounds.x), y: Math.round(bounds.y),
      width: Math.round(bounds.width), height: Math.round(bounds.height),
      maximized, savedAt: Date.now(),
    };
    fs.writeFileSync(p, JSON.stringify(all, null, 1), 'utf8');
  } catch (_) {}
}

function attachGeoPersistence(win, key) {
  let t = null;
  const schedule = () => {
    if (t) clearTimeout(t);
    t = setTimeout(() => { t = null; if (!fsState) saveGeo(win, key); }, 600);
  };
  try {
    ['resize', 'move', 'maximize', 'unmaximize', 'restore'].forEach((ev) => win.on(ev, schedule));
    win.on('close', () => { try { if (t) clearTimeout(t); saveGeo(win, key); } catch (_) {} });
  } catch (_) {}
}

function configureCrdSession(desc, log) {
  const partition = `persist:${desc.session_key}`;
  const crdSession = session.fromPartition(partition);
  try { crdSession.setProxy({ mode: 'system' }).catch(() => {}); } catch (_) {}
  try { if (configuredSessions.has(crdSession)) return crdSession; configuredSessions.add(crdSession); } catch (_) {}

  // 权限：仅在本 partition 生效，按域白名单逐个放行
  try {
    crdSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      let allow = false;
      try {
        const requestingUrl = (details && (details.requestingUrl || details.securityOrigin))
          || (wc && typeof wc.getURL === 'function' && wc.getURL()) || '';
        allow = ALLOW_PERMS.has(permission) && originAllowed(requestingUrl);
        if (!allow) {
          safeLog(log, 'info', 'crd.win.permission.deny', { permission: String(permission || ''), origin: originOf(requestingUrl) });
        }
      } catch (_) { allow = false; }
      try { callback(allow); } catch (_) {}
    });
  } catch (_) {}
  try {
    crdSession.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
      try {
        const origin = requestingOrigin
          || (details && details.securityOrigin)
          || (wc && typeof wc.getURL === 'function' && wc.getURL()) || '';
        const ok = ALLOW_PERMS.has(permission) && originAllowed(origin);
        return !!ok;
      } catch (_) { return false; }
    });
  } catch (_) {}
  return crdSession;
}

function originOf(raw) {
  try { return new URL(String(raw || '')).origin; } catch (_) { return ''; }
}

function focusIfExists() {
  if (crdWindow && !crdWindow.isDestroyed()) {
    try {
      if (crdWindow.isMinimized()) crdWindow.restore();
      if (!crdWindow.isVisible()) crdWindow.show();
      crdWindow.show();
      crdWindow.focus();
      if (typeof crdWindow.moveTop === 'function') crdWindow.moveTop();
    } catch (_) {}
    return true;
  }
  return false;
}

function layout(win, view) {
  try {
    if (!win || win.isDestroyed() || !view) return;
    const [w, h] = win.getContentSize();
    const bar = fsState ? 0 : Math.max(0, Math.min(80, shellBarHeight || 34));
    view.setBounds({ x: 0, y: bar, width: Math.max(1, w), height: Math.max(1, h - bar) });
  } catch (_) {}
}

function scheduleLayout(win, view) {
  if (layoutTimer) clearTimeout(layoutTimer);
  layout(win, view);
  layoutTimer = setTimeout(() => { layoutTimer = null; layout(win, view); }, 60);
}

// v5.4.62：「窗口四角」同时裁切 CRD 画面（顶部菜单栏 / 底部 Dock 所在内容区）的四角。
// 仅注入无副作用的视觉规则（clip-path，user origin），不注入脚本、不读页面数据。
function applyViewClip(view, rt, rb, log) {
  try {
    const top = Math.max(0, Math.round(Number(rt) || 0));
    const bot = Math.max(0, Math.round(Number(rb) || 0));
    lastViewCorners = { top, bottom: bot };
    if (process.platform !== 'win32') return;
    if (!view || !view.webContents || view.webContents.isDestroyed()) return;
    const wc = view.webContents;
    const css = (top || bot)
      ? `html{clip-path:inset(0 round ${top}px ${top}px ${bot}px ${bot}px)!important}`
      : '';
    const prev = viewClipState.get(view) || { key: null, css: '', seq: 0 };
    if (prev.css === css) return;
    const seq = prev.seq + 1;
    const prevKey = prev.key;
    viewClipState.set(view, { key: null, css, seq });
    const commit = () => {
      try {
        if (wc.isDestroyed() || !css) return;
        Promise.resolve(wc.insertCSS(css, { cssOrigin: 'user' })).then((key) => {
          if (!key) return;
          const cur = viewClipState.get(view);
          if (!cur || cur.seq !== seq) { try { Promise.resolve(wc.removeInsertedCSS(key)).catch(() => {}); } catch (_) {} return; }
          viewClipState.set(view, { key, css, seq });
          safeLog(log, 'info', 'crd.view.clip', { top, bottom: bot });
        }).catch(() => {});
      } catch (_) {}
    };
    if (prevKey) {
      try { Promise.resolve(wc.removeInsertedCSS(prevKey)).catch(() => {}).then(commit); } catch (_) { commit(); }
    } else {
      commit();
    }
  } catch (_) {}
}

function applyWinShape(win, opts) {
  try {
    if (!win || win.isDestroyed()) return;
    const log = opts && opts.log;
    if (win.isFullScreen() || fsState) {
      try { if (process.platform === 'win32' && typeof win.setShape === 'function') win.setShape([]); } catch (_) {}
      applyViewClip(crdView, 0, 0, log);
      safeLog(log, 'info', 'crd.win.shape', { fullscreen: true });
      return;
    }
    let corners = { top: 20, bottom: 20 };
    try {
      if (opts && typeof opts.getCorners === 'function') {
        const c = opts.getCorners() || {};
        corners = { top: Number(c.top) || 0, bottom: Number(c.bottom) || 0 };
      }
    } catch (_) {}
    const __b = win.getBounds();
    const __cb = win.getContentBounds();
    const dx = Math.max(0, Math.round(__b.x - __cb.x));
    const dy = Math.max(0, Math.round(__b.y - __cb.y));
    const W = Math.max(1, Math.round(__cb.width));
    const H = Math.max(1, Math.round(__cb.height));
    const rt = Math.min(corners.top, Math.floor(Math.min(W, H) / 2));
    const rb = Math.min(corners.bottom, Math.floor(Math.min(W, H) / 2));
    // v5.4.62：画面（菜单栏 / Dock）四角也按「窗口四角」裁切；再按平台套原生窗口轮廓
    applyViewClip(crdView, rt, rb, log);
    if (process.platform !== 'win32' || typeof win.setShape !== 'function') return;
    const rects = [];
    if (!rt && !rb) {
      rects.push({ x: dx, y: dy, width: W, height: H });
    } else {
      const band = (r, atBottom) => {
        for (let i = 0; i < r; i++) {
          const ddy = atBottom ? i : (r - i - 1);
          const ddx = Math.round(r - Math.sqrt(Math.max(0, r * r - ddy * ddy)));
          const y = (atBottom ? (H - r + i) : i) + dy;
          rects.push({ x: dx + ddx, y, width: Math.max(0, W - 2 * ddx), height: 1 });
        }
      };
      band(rt, false);
      if (H - rt - rb > 0) rects.push({ x: dx, y: dy + rt, width: W, height: H - rt - rb });
      band(rb, true);
    }
    win.setShape(rects);
    safeLog(log, 'info', 'crd.win.shape', { top: rt, bottom: rb, W, H, n: rects.length });
  } catch (_) {}
}

/**
 * 设置变更（窗口四角预览/保存）后重新套用窗口轮廓。
 * @param {{top:number,bottom:number}} [corners] 未传则按创建时的 getCorners() 重新读取
 */
function refreshShape(corners) {
  try {
    if (!crdWindow || crdWindow.isDestroyed()) return false;
    const o = (corners && typeof corners === 'object')
      ? { getCorners: () => corners, log: (lastShapeOpts && lastShapeOpts.log) || undefined }
      : lastShapeOpts;
    applyWinShape(crdWindow, o);
    return true;
  } catch (_) { return false; }
}

function makePromptExternal(win, desc, log) {
  return (rawUrl) => {
    let url = '';
    try { url = new URL(String(rawUrl || '')).toString(); } catch (_) { url = String(rawUrl || ''); }
    if (!/^https?:\/\//i.test(url)) {
      safeLog(log, 'info', 'crd.win.nav.blocked', { url: String(url).slice(0, 160) });
      return;
    }
    safeLog(log, 'info', 'crd.win.nav.blocked', { url: url.slice(0, 160) });
    const now = Date.now();
    const last = externalPromptAt.get(url) || 0;
    if (now - last < 3000) return;
    externalPromptAt.set(url, now);
    if (externalPromptAt.size > 50) externalPromptAt.clear();
    let host = '';
    try { host = new URL(url).hostname; } catch (_) {}
    if (!win || win.isDestroyed()) {
      shell.openExternal(url).catch(() => {});
      return;
    }
    const dlgOpts = {
      type: 'question',
      title: desc.window_title || '谷歌远程桌面',
      message: '已拦截不在允许范围内的链接',
      detail: `该链接（${host || url.slice(0, 80)}）不在谷歌远程桌面允许的域名白名单内，不能在此窗口打开。\n\n如需访问，可用系统默认浏览器打开。`,
      buttons: ['用系统默认浏览器打开', '取消'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
    };
    const box = (win && !win.isDestroyed()) ? dialog.showMessageBox(win, dlgOpts) : dialog.showMessageBox(dlgOpts);
    Promise.resolve(box).then((r) => {
      if (r && r.response === 0) shell.openExternal(url).catch(() => {});
    }).catch(() => {});
  };
}

function makeLoadErrorHandler(win, wc, desc, log) {
  let showing = false;
  const show = (kind, code, text, retry) => {
    if (showing || !win || win.isDestroyed()) return;
    showing = true;
    const isCrash = kind === 'crash';
    dialog.showMessageBox(win, {
      type: 'warning',
      title: desc.window_title || '谷歌远程桌面',
      message: isCrash ? '谷歌远程桌面页面进程异常退出' : '谷歌远程桌面页面加载失败',
      detail: isCrash
        ? `页面进程已退出（${String(text || 'unknown')}）。窗口不会自动跳转到其他地址。`
        : `无法加载 ${desc.crd_url}（${code}${text ? ' ' + text : ''}）。\n请检查本机网络能否访问谷歌服务。窗口不会自动跳转到其他地址。`,
      buttons: ['重试', '用系统默认浏览器打开', '关闭'],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    }).then((r) => {
      showing = false;
      const resp = r && r.response;
      if (resp === 0) { try { retry(); } catch (_) {} }
      else if (resp === 1) { shell.openExternal(desc.crd_url).catch(() => {}); }
    }).catch(() => { showing = false; });
  };
  return { show };
}

/**
 * 打开（或聚焦）CRD 专用窗口。
 * @param {object} desc 已清洗的 /api/launch 描述符
 * @param {{getCorners?:()=>{top:number,bottom:number}, log?:(level:string,tag:string,evt:string,obj:object)=>void}} [opts]
 */
function openCrdWindow(desc, opts) {
  if (!desc || desc.launch_mode !== 'electron_crd') throw new Error('INVALID_DESCRIPTOR');
  if (focusIfExists()) {
    safeLog(opts && opts.log, 'info', 'crd.win.focus', { sessionKey: String(desc.session_key || '') });
    return crdWindow;
  }

  const log = opts && opts.log;
  lastShapeOpts = opts || null;
  const crdSession = configureCrdSession(desc, log);
  const geo = loadGeo(desc.session_key);
  const width = geo ? geo.width : desc.window_size.width;
  const height = geo ? geo.height : desc.window_size.height;
  const isMac = process.platform === 'darwin';

  const win = new BrowserWindow({
    width,
    height,
    ...(geo ? { x: geo.x, y: geo.y } : {}),
    minWidth: 800,
    minHeight: 600,
    title: desc.window_title,
    show: false,
    frame: isMac,
    ...(isMac ? { titleBarStyle: 'hiddenInset' } : {}),
    transparent: !isMac,
    roundedCorners: isMac,
    backgroundColor: isMac ? '#14121b' : '#00000000',
    autoHideMenuBar: true,
    webPreferences: {
      preload: SHELL_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      backgroundThrottling: false,
      partition: 'persist:crd-shell',
    },
  });
  win.__fnCrdWindow = true;

  // 标题栏高度上报
  const onBarHeight = (event, h) => {
    try {
      if (event.sender !== win.webContents) return;
      const n = Number(h);
      if (Number.isFinite(n) && n >= 20 && n <= 80) {
        shellBarHeight = Math.round(n);
        scheduleLayout(win, crdView);
      }
    } catch (_) {}
  };
  try { ipcMain.on('crd-shell:bar-height', onBarHeight); } catch (_) {}

  const view = new WebContentsView({
    webPreferences: {
      partition: `persist:${desc.session_key}`,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      backgroundThrottling: false,
      webSecurity: true,
    },
  });
  try { view.setBackgroundColor('#14121b'); } catch (_) {}
  win.contentView.addChildView(view);
  crdWindow = win;
  crdView = view;
  fsState = false;
  shellBarHeight = 34;

  const wc = view.webContents;
  // v5.4.62：新文档就绪后重新注入画面四角裁切（insertCSS 只作用于当前文档），
  // 并把画面底色改透明，让裁出的画面角露出壳页/桌面，与其他应用的圆角观感一致。
  try {
    wc.on('dom-ready', () => {
      try {
        try { view.setBackgroundColor('#00000000'); } catch (_) {}
        const cur = viewClipState.get(view);
        if (cur) viewClipState.set(view, { key: null, css: '', seq: cur.seq + 1 });
        applyViewClip(view, lastViewCorners.top, lastViewCorners.bottom, log);
      } catch (_) {}
    });
  } catch (_) {}
  if (shouldUseChromeUaFallback()) {
    try { wc.setUserAgent(buildChromeUa()); } catch (_) {}
  }

  const promptExternal = makePromptExternal(win, desc, log);
  const loadErrors = makeLoadErrorHandler(win, wc, desc, log);

  // 导航白名单
  try {
    wc.setWindowOpenHandler(({ url: targetUrl }) => {
      // 一律不新建 Electron 子窗口：白名单内的 https 链接在当前专用窗口顶层加载（保持单例、标题栏统一）；
      // 白名单外链接拦截并提示，必要时用系统默认浏览器打开。
      if (isAllowedUrl(targetUrl) && /^https:/i.test(String(targetUrl))) {
        safeLog(log, 'info', 'crd.win.popup.inline', { url: String(targetUrl).slice(0, 160) });
        try { wc.loadURL(targetUrl); } catch (_) {}
        return { action: 'deny' };
      }
      if (!isAllowedUrl(targetUrl)) promptExternal(targetUrl);
      return { action: 'deny' };
    });
  } catch (_) {}
  try {
    wc.on('will-navigate', (event, targetUrl) => {
      if (!isAllowedUrl(targetUrl)) {
        event.preventDefault();
        promptExternal(targetUrl);
      }
    });
  } catch (_) {}
  try {
    wc.on('will-redirect', (event, targetUrl) => {
      if (!isAllowedUrl(targetUrl)) {
        event.preventDefault();
        promptExternal(targetUrl);
      }
    });
  } catch (_) {}

  try {
    wc.on('did-fail-load', (_e, code, descText, _failedUrl, isMainFrame) => {
      if (!isMainFrame) return;
      if (code === -3) return; // ERR_ABORTED：正常的中途重定向/替换
      safeLog(log, 'warn', 'crd.win.load-failed', { code: Number(code) || 0, text: String(descText || '').slice(0, 80) });
      try { if (!win.isDestroyed() && !win.isVisible()) win.show(); } catch (_) {}
      loadErrors.show('load', code, descText, () => { try { wc.loadURL(desc.crd_url); } catch (_) {} });
    });
  } catch (_) {}
  try {
    wc.on('render-process-gone', (_e, details) => {
      const reason = (details && details.reason) || 'unknown';
      safeLog(log, 'warn', 'crd.win.renderer-gone', { reason: String(reason).slice(0, 60) });
      loadErrors.show('crash', 0, reason, () => { try { wc.loadURL(desc.crd_url); } catch (_) {} });
    });
  } catch (_) {}

  // F11 全屏切换（内容区聚焦时）
  const attachF11 = (webContents) => {
    try {
      webContents.on('before-input-event', (event, input) => {
        try {
          if (input && input.type === 'keyDown' && String(input.key || '') === 'F11') {
            event.preventDefault();
            if (!win.isDestroyed()) win.setFullScreen(!win.isFullScreen());
          }
        } catch (_) {}
      });
    } catch (_) {}
  };
  attachF11(wc);
  attachF11(win.webContents);

  // 全屏状态统一处理：隐藏壳标题栏 + 内容区铺满
  const pushFullscreen = (on) => {
    try { if (win && !win.isDestroyed() && win.webContents) win.webContents.send('window:fullscreen-changed', { fullscreen: !!on }); } catch (_) {}
  };
  const setFs = (on) => {
    const next = !!on;
    if (fsState === next) { scheduleLayout(win, view); return; }
    fsState = next;
    pushFullscreen(fsState);
    scheduleLayout(win, view);
    if (!fsState) setTimeout(() => { try { scheduleLayout(win, view); } catch (_) {} }, 120);
  };
  try {
    win.on('enter-full-screen', () => setFs(true));
    win.on('leave-full-screen', () => setFs(false));
    wc.on('enter-html-full-screen', () => setFs(true));
    wc.on('leave-html-full-screen', () => setFs(false));
  } catch (_) {}

  // 尺寸变化 / 最大化 / 缩放
  const relayout = () => { scheduleLayout(win, view); applyWinShape(win, opts); };
  try {
    win.on('resize', relayout);
    win.on('maximize', relayout);
    win.on('unmaximize', relayout);
    win.on('restore', relayout);
    win.on('move', () => applyWinShape(win, opts));
    win.on('show', () => { applyWinShape(win, opts); scheduleLayout(win, view); });
  } catch (_) {}

  // 关闭：只销毁窗口，不清理 partition、不调用 clearStorageData
  win.on('closed', () => {
    try { ipcMain.removeListener('crd-shell:bar-height', onBarHeight); } catch (_) {}
    try { if (crdView === view) crdView = null; } catch (_) {}
    if (crdWindow === win) crdWindow = null;
    fsState = false;
    try { if (view.webContents && !view.webContents.isDestroyed()) view.webContents.close(); } catch (_) {}
  });

  win.once('ready-to-show', () => { try { scheduleLayout(win, view); } catch (_) {} });

  // 首帧就绪后再 show，避免白屏闪烁；壳页与 CRD 页面都就绪即显示（失败时也显示以便弹窗可见）
  let shown = false;
  let shellReady = false;
  let pageReady = false;
  let showTimer = null;
  const showNow = () => {
    if (shown || win.isDestroyed()) return;
    shown = true;
    try { layout(win, view); applyWinShape(win, opts); win.show(); win.focus(); } catch (_) {}
    try { if (geo && geo.maximized) win.maximize(); } catch (_) {}
    if (showTimer) { clearTimeout(showTimer); showTimer = null; }
  };
  const maybeShow = () => { if (shellReady && pageReady) showNow(); };
  try { win.webContents.once('did-finish-load', () => { shellReady = true; maybeShow(); }); } catch (_) {}
  try { win.once('ready-to-show', () => { shellReady = true; maybeShow(); }); } catch (_) {}
  try { wc.once('dom-ready', () => { pageReady = true; maybeShow(); }); } catch (_) {}
  try { wc.once('did-fail-load', () => { showNow(); }); } catch (_) {}
  showTimer = setTimeout(showNow, 8000);
  if (showTimer && showTimer.unref) showTimer.unref();

  // 壳页地址栏/标题
  try {
    win.loadFile(SHELL_HTML, { query: { title: String(desc.window_title || '谷歌远程桌面') } });
  } catch (_) {}

  // 顶层加载 CRD 官方页面（绝不用 iframe / webview）
  setTimeout(() => {
    try {
      if (!win.isDestroyed() && !wc.isDestroyed()) wc.loadURL(desc.crd_url);
    } catch (_) {}
  }, 0);

  // 持久化窗口几何
  try {
    attachGeoPersistence(win, desc.session_key);
  } catch (_) {}

  // 窗口创建时若加载失败由 did-fail-load 处理；不自动跳转其他地址
  safeLog(log, 'info', 'crd.win.open', {
    sessionKey: String(desc.session_key || ''),
    title: String(desc.window_title || ''),
    width: Number(width) || 0,
    height: Number(height) || 0,
  });

  // 页面加载后若仍在初始空白期，dom-ready 还会触发；不修改页面 DOM/CSS
  return win;
}

function getCrdWindow() {
  return (crdWindow && !crdWindow.isDestroyed()) ? crdWindow : null;
}

function resetShellBarHeight() {
  shellBarHeight = 34;
}

module.exports = {
  openCrdWindow,
  focusIfExists,
  getCrdWindow,
  refreshShape,
  isAllowedUrl,
  buildChromeUa,
  ALLOW_HOSTS,
  ALLOW_PERMS,
  resetShellBarHeight,
};
