'use strict';
// v5.4（2026-12）：微信窗口 —— Ctrl/Cmd+V 捕获（wechat:paste）、右键菜单（wechat:menu）、
// helper 面板 API（window.fnosWechat：saveAs/openFile/revealFile/中转目录/传输历史/进度事件）。
const { contextBridge, ipcRenderer } = require('electron');
// v2.4.0（需求第一部分-3 / 2.5-1 / 2.6-2）：渲染进程统一日志 logger.js forRenderer——
// console 输出 + 经既有 fnos:media-log IPC 汇入主进程日志文件（不新增 IPC 事件，前置约定 2）。
// 禁止只打一句话不带参数和堆栈：关键节点日志均带 params / err.stack。
// v2.4.1 防御（真机反馈修复）：logger.js 加载失败不得阻断 preload 初始化——否则
// exposeInMainWorld('fnos')（登录 API）与标题栏注入全部失效。失败时降级为
// console + 直发 fnos:media-log 的轻量 stub。
const __rl = (() => {
  try {
    return require('./logger.js').forRenderer((d) => ipcRenderer.send('fnos:media-log', d), 'renderer');
  } catch (e) {
    try { console.warn('[FNOS] [renderer] logger.js unavailable, fallback stub', (e && e.message) || e); } catch (_) {}
    return {
      log: (level, module, msg, fields) => {
        try {
          const fn = console[level] || console.log;
          fn('[FNOS] [' + level + '] [renderer] [' + module + '] ' + msg, (fields && fields.params) || '');
        } catch (_) {}
      },
    };
  }
})();
// ---------------------- v2.4.7 程序内启动（后台模拟点击桌面图标，≡真实点击） ------------------
// 用户定案（2026-09-23）：点击桌面快捷方式 = 在隐藏主窗内模拟点击飞牛桌面应用图标启动应用
// （唯一等价链路：参数/解析/登录全由飞牛前端处理——appview?anchor 直开不等价，Lucky 实测
// "应用 lucky 不存在或未安装"）。飞牛应用两种窗口模式：A 独立跳出窗（前端 window.open →
// setWindowOpenHandler → createAppWindow）、B 桌面内嵌窗（iframe 窗口容器）；快捷方式统一
// 呈现"从主程序跳出的窗口"：点击后监测新增 iframe（模式 B）→ window.open(src) 转跳出窗。
// 图标 DOM 真相（fnnas 油猴帖实证）：div.cursor-pointer 容器 + img.semi-image-img（alt=显示名）。
// v2.7.0 r27：NAS 真入口注册表（preload 侧精简版，与 main __FNOS_ENTRY_TRUTH27 同源：
// trim-cli app entry list 实测）。d=0 表示 isDisplay=false 桌面无图标（文件关联/无 entry 应用），
// 模拟点击必 icon-not-found——命中即直开真入口，不再 150ms×40 盲等 6 秒。
const __FNOS_TRUTH27P = [
  { k: ['trim.docs', 'trim-docs', 'trim.docs.preview', 'trim-docs-preview', 'office文档'], p: '/docs/preview', d: 0 },
  { k: ['fn-ups-manager', 'fnupsmanager', 'ups电源管理'], p: '/cgi/ThirdParty/fn-ups-manager/index.cgi/', d: 0 },
  { k: ['trim.text-editor', 'trim-text-editor', 'trim.texteditor', '文本编辑器'], p: '/cgi/ThirdParty/trim.text-editor/index.cgi/', d: 0 },
  { k: ['trim.preview', 'trim-preview'], p: '/app/trim-preview/', d: 0 },
  { k: ['trim.iscsi', 'trim-iscsi'], p: '/iscsi/', d: 1 },
];
function __entryNorm27P(s) {
  try { return String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]/g, ''); } catch (_) { return ''; }
}
function __entryTruth27P(anchor, labels) {
  try {
    const nq = __entryNorm27P(anchor);
    const ls = Array.isArray(labels) ? labels.map(__entryNorm27P) : [];
    for (const t of __FNOS_TRUTH27P) {
      for (const k of t.k) {
        const nk = __entryNorm27P(k);
        if (!nk) continue;
        if (nq && nq.length >= 3 && (nq === nk || nq.indexOf(nk) >= 0 || nk.indexOf(nq) >= 0)) return t;
        for (const l of ls) { if (l && l.length >= 3 && (l === nk || l.indexOf(nk) >= 0 || nk.indexOf(l) >= 0)) return t; }
      }
    }
    return null;
  } catch (_) { return null; }
}
function __fnosFindIconNode(anchor, labels) {
  try {
    if (!anchor) return null;
    const key = String(anchor).toLowerCase().split(/[?#]/)[0].replace(/\/+$/, '');
    const keys = [key];
    try { const d = decodeURIComponent(key); if (d && d.toLowerCase() !== key) keys.push(d.toLowerCase()); } catch (_) {}
    // v2.6.0 r26（问题2）：keys 增加显示名（桌面图标 alt=显示名，如 "Office文档"/"UPS电源管理"）
    try { if (Array.isArray(labels)) { for (var __li = 0; __li < labels.length; __li++) { var __lt = String(labels[__li] || '').trim(); if (__lt) keys.push(__lt.toLowerCase()); } } } catch (_) {}
    const imgs = document.querySelectorAll('img.semi-image-img, img[alt], img[data-src], img[src]');
    // 两轮匹配：第 1 轮精确（alt 等于 anchor），第 2 轮模糊（alt/data-src 含 anchor）
    for (let pass = 0; pass < 2; pass++) {
      for (const img of imgs) {
        let hit = false;
        for (const k of keys) {
          if (!k) continue;
          const alt = String(img.getAttribute('alt') || img.getAttribute('title') || '').toLowerCase();
          const ds = String(img.getAttribute('data-src') || img.getAttribute('src') || '').toLowerCase();
          const ok = pass === 0 ? (alt === k) : ((alt && alt.indexOf(k) >= 0) || (ds && ds.indexOf(k) >= 0));
          if (ok) { hit = true; break; }
        }
        if (!hit) continue;
        let n = img;
        for (let up = 0; up < 10 && n; up++) {
          if (n.tagName === 'A' || n.tagName === 'BUTTON' || n.tagName === 'LI' ||
              (n.classList && (n.classList.contains('cursor-pointer') || n.classList.contains('semi-image')))) return n;
          n = n.parentElement;
        }
        return img;
      }
    }
  } catch (_) {}
  return null;
}
// v4.0.20（用户纠正 v4.0.19）：内嵌窗标题栏不再注入任何按钮。
// 飞牛的规则是「↻ 刷新 / ↗ 新标签」由应用自身决定有没有、而且是成对的；
// 没有这两钮的内嵌窗本身就是正常形态。我们额外补 ↗ 等于多画一个按钮，
// 所以移除 v4.0.19 的 __fnosEmbedPopoutBtn / __fnosEmbedPopoutWatch，
// 内嵌窗完全交回飞牛自己渲染（v4.0.19 起「不再自动转独立窗口」这一点保留）。

function __fnosLaunchByClick(appId, url, labels) {
  try {
    const anchor = String(appId || '').split(/[?#]/)[0].replace(/\/+$/, '');
    if (!anchor) return;
    let tries = 0;
    const attempt = () => {
      tries++;
      const node = __fnosFindIconNode(anchor, labels);
      if (!node) {
        // v2.7.0 r27（问题②根治）：isDisplay=false 文件关联应用（trim.docs/text-editor/preview）
        // 桌面根本没有图标（NAS entry 实测），盲等 6s 轮询必败——真值表命中且无桌面图标
        // （d=0）立即直开真入口（window.open→createAppWindow 跳出窗，≡r16 统一跳出呈现）。
        try {
          const __trP27 = __entryTruth27P(anchor, labels);
          if (__trP27 && !__trP27.d) {
            const __uP27 = String(location.origin || '').replace(/\/+$/, '') + __trP27.p;
            try { __rl.log('warn', 'launch', 'truth27-direct-open', { params: { anchor: anchor, url: String(__uP27).slice(0, 120) } }); } catch (_) {}
            try { window.open(String(__uP27), '_blank', 'fnos-anchor=' + encodeURIComponent(anchor)); } catch (_) {}
            return;
          }
        } catch (_) {}
        // 未命中（桌面未渲染/未登录）：150ms×40 重试；仍失败走 window.open 兜底
        // （既有通道 → createAppWindow 跳出窗；不再整页跳/静默）
        if (tries < 40) { setTimeout(attempt, 150); return; }
        try { __rl.log('warn', 'launch', 'icon-not-found fallback-window-open', { params: { anchor: anchor } }); } catch (_) {}
        try { if (url && /^https?:/i.test(String(url))) window.open(String(url), '_blank', 'fnos-anchor=' + encodeURIComponent(anchor)); } catch (_) {}
        return;
      }
      // 点击前记录 iframe 基线（模式 B 内嵌窗转跳出窗用）
      let base = null;
      try { base = new Set(); document.querySelectorAll('iframe').forEach(f => base.add(f)); } catch (_) {}
      try {
        node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      } catch (_) { try { node.click(); } catch (_) {} }
      try { __rl.log('info', 'launch', 'icon-clicked', { params: { anchor: anchor, tries: tries } }); } catch (_) {}
      // 监测新增 iframe（模式 B 桌面内嵌窗）→ window.open(src) 转"跳出的窗口"
      let polls = 0;
      const poll = () => {
        polls++;
        try {
          const news = [];
          document.querySelectorAll('iframe').forEach(f => { if (base && !base.has(f) && f && f.src) news.push(f); });
          if (news.length) {
            // v4.0.20：内嵌窗保持飞牛原样，一个按钮都不加、也不转独立窗口。
            // （v4.0.19 的 ↗ 注入已移除；旧版的强制转窗更早已移除。）
            try { __rl.log('info', 'launch', 'embed-kept', { params: { count: news.length, src: String(news[0].src).slice(0, 140) } }); } catch (_) {}
            return;
          }
        } catch (_) {}
        if (polls < 40) setTimeout(poll, 80);
      };
      setTimeout(poll, 80);
    };
    attempt();
  } catch (e) {
    try { __rl.log('error', 'launch', 'launch-by-click error', { err: e }); } catch (_) {}
  }
}
// v2.6.0 r26（问题1）：假窗控无感清除——document_start 即装聚组观察器，元素一进 DOM 即隐藏
// （首帧绘制前），彻底消除"能看到杀掉过程"的闪烁；聚组识别与主进程 frame-inject26 一致。
(function __fnosInstantHide26() {
  try {
    if (window.__fnosInstant26) return;
    window.__fnosInstant26 = 1;
    // v2.10.0 r30（问题1 根修）：清扫只在 --fnos-app-window 应用窗内生效——主窗整棵 frame 树
    //（web 桌面内嵌窗的真 —□✕ 与拖动手柄）全豁免；无旗标默认不杀（安全方向，宁漏不误杀）。
    try { if (!process || !process.argv || process.argv.indexOf('--fnos-app-window') < 0) return; } catch (_) { return; }
    // v3.0.9：进一步限定「当前页是 appview 中转页」——只有 appview 页自带飞牛桌面样式的假窗口
    // header 与窗控（— ✕）；真应用页（/apps/、/app/xxx、外部端口）一概不动。
    try { if (String(location.pathname || '').indexOf('/appview') < 0) return; } catch (_) { return; }
    var KEEP = '[data-fnos-tb],[id^=fnos-]';
    var CH = /^[\u2014_\u229F\u25A1\u25FB\u25A2\u2922\u2923\u2715Xx\u00D7\u00B7.,\-\/\\| ]{1,4}$/;
    var sweep = function () {
      try {
        var vw = window.innerWidth;
        var rows = {};
        var all = document.querySelectorAll('button,[role=button],a,span,i,div,svg');
        for (var k = 0; k < all.length; k++) {
          var e = all[k];
          try {
            if (!e.isConnected) continue;
            if (e.closest && e.closest(KEEP)) continue;
            if (e.getAttribute && e.getAttribute('data-fnos-killed26')) continue;
            var rc = e.getBoundingClientRect();
            if (rc.width < 4 || rc.width > 80 || rc.height < 4 || rc.height > 80) continue;
            if (rc.top < 0 || rc.top > 150) continue;
            if (vw - rc.right > 140 || rc.right > vw + 2) continue;
            var t = (e.textContent || '').trim();
            if (!(t === '' || CH.test(t))) continue;
            var hasSvg = !!(e.querySelector && e.querySelector('svg'));
            if (t === '' && !hasSvg) continue;
            var rk = Math.round(rc.top / 8);
            if (!rows[rk]) rows[rk] = [];
            rows[rk].push({ e: e, ch: t !== '' });
          } catch (_) {}
        }
        var rks = [];
        for (var rk0 in rows) { rks.push(+rk0); }
        rks.sort(function (a, b) { return a - b; });
        for (var rk3 = 0; rk3 < rks.length; rk3++) {
          try {
            // v3.0.9：只处理最顶部那一行（appview 假窗口 header 行）的 2~4 个无字图标/窗控按钮组
            if (rk3 > 0) break;
            var g = rows[rks[rk3]];
            var kill = !!(g && g.length >= 2 && g.length <= 4);
            if (kill) {
              for (var z = 0; z < g.length; z++) {
                try {
                  var ez = g[z].e;
                  if (ez.getAttribute && ez.getAttribute('data-fnos-killed26')) continue;
                  ez.setAttribute('data-fnos-killed26', '1');
                  ez.style.setProperty('display', 'none', 'important');
                } catch (_) {}
              }
            }
          } catch (_) {}
        }
      } catch (_) {}
    };
    sweep();
    try {
      var pend = false;
      var mo = new MutationObserver(function () {
        if (pend) return;
        pend = true;
        requestAnimationFrame(function () { pend = false; sweep(); });
      });
      mo.observe(document.documentElement || document, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden'] });
    } catch (_) {}
    try { document.addEventListener('DOMContentLoaded', sweep); window.addEventListener('load', sweep); } catch (_) {}
    try { setInterval(sweep, 2500); } catch (_) {}
  } catch (_) {}
})();

// v2.4.0（需求 2.5-1）：Main → Renderer：open-fpk-app，携带参数 appId。
// found:true  = 唤起成功，渲染进程后台模拟点击桌面图标启动应用（v2.4.7 用户定案，≡真实点击）；
// found:false = appId 对应 FPK 应用已删除/无法定位（需求 2.6-2），渲染进程弹窗提示（边界用例 7）。
ipcRenderer.on('open-fpk-app', (e, p) => {
  try {
    __rl.log('info', 'ipc', 'open-fpk-app recv', { params: p });
    if (p && p.found === false) {
      // 需求 2.6-2：appId 对应的 FPK 应用已删除 → 弹出提示（文案按需求固定）
      alert('找不到该应用，请重新创建快捷方式。');
    } else if (p && p.found && p.url && /^https?:/i.test(String(p.url))) {
        // v2.4.13 r15：窗口类型分支已在主进程执行（windowType 带值=已按标记开对应形态窗口），
        // 渲染进程不重复模拟点击；无 windowType（行为兜底路径）才走模拟点击自动适配（观测回填）。
        if (!p.windowType) {
          __rl.log('info', 'ipc', 'open-fpk-app launch-by-click', { params: { url: p.url, appId: p.appId } });
          try { __fnosLaunchByClick(p.appId, p.url, p.labels); } catch (navErr) {
            try { __rl.log('error', 'ipc', 'open-fpk-app launch error', { err: navErr }); } catch (_) {}
          }
        }
      }
    try { window.__fnosLastOpenApp = p; } catch (_) {}
  } catch (err) {
    try { __rl.log('error', 'ipc', 'open-fpk-app handler error', { err }); } catch (_) {}
  }
});

// 点播断流重新取流函数：由下方 installEmbeddedMpv IIFE 在同一隔离世界内赋值。
// 关键：不能把函数写进 contextBridge 暴露的对象（window.fnos.xxx.fn = ...）——
// contextIsolation 下暴露对象是冻结代理，运行时改写其属性会抛错并被 catch 吞掉，
// 导致主进程永远拿不到刷新函数（重新签名恒为 null）。这里用模块级变量 + 闭包活引用，
// 暴露的 __refreshMpvMedia 始终读取该变量的最新值。
let __mpvRefreshFn = null;
// v2.23.0：观看进度上报函数（同样用模块级变量 + 闭包活引用，理由同上）
let __mpvProgressFn = null;

// 安全地暴露给登录页/渲染页面使用。
contextBridge.exposeInMainWorld('fnos', {
  connect: (server) => ipcRenderer.invoke('auth:connect', { server }),
  loadLastServer: () => ipcRenderer.invoke('auth:load-history'),
  backToConnect: () => ipcRenderer.invoke('auth:back-to-connect'),
  removeHistory: (href) => ipcRenderer.invoke('auth:remove-history', { href }),
  platform: process.platform,
  version: '2.0.5',

  mpvPlay: (url, meta) => ipcRenderer.invoke('mpv:play', { url, title: (meta && meta.title) || '', isLive: !!(meta && meta.isLive) }),
  mpvEmbed: (payload) => ipcRenderer.invoke('mpv:embed', payload || {}),
  mpvClose: () => ipcRenderer.invoke('mpv:embed-close'),
  // 点播播放中途断流（飞牛签名链接约 10 分钟失效）时，由主进程经 executeJavaScript 回调：
  // 读取隔离世界内注册的刷新函数，重新走 play/info→media/range，返回新鲜签名地址。
  __refreshMpvMedia: () => {
    try { return Promise.resolve(typeof __mpvRefreshFn === 'function' ? __mpvRefreshFn() : null); }
    catch (e) { return Promise.resolve(null); }
  },
  // v2.23.0：观看进度上报（与飞牛网页端观看记录互通）。主进程把 mpv 当前播放位置传进来，
  // 这里在隔离世界内完成签名 + POST /v/api/v1/play/record（Cookie 由渲染进程自动携带）。
  __reportProgress: (body) => {
    try { return Promise.resolve(typeof __mpvProgressFn === 'function' ? __mpvProgressFn(body || {}) : null); }
    catch (e) { return Promise.resolve(null); }
  },
});

// ============================================================================
// 飞牛影视“点开即看”：网页 <video> 解不了（HEVC/10bit/4K/MKV）时，按参考客户端 fntv
// 的链路解析真实视频直链：
//   itemGuid(路由) → GET /v/api/v1/stream/list/<itemGuid>
//                 → Data.VideoStreams[0].MediaGUID
//                 → GET /v/api/v1/media/range/<mediaGUID>（带 Cookie + Authorization）
// 交给主进程在应用内嵌入 MPV 播放（--wid 覆盖视频区，不弹外部窗口）。网页能播的不动。
// 全程通过 fnMediaLog 上报结构化日志，便于诊断。
// ============================================================================
(function installEmbeddedMpv() {
  try {
    const log = (stage, extra) => {
      try { ipcRenderer.send('fnos:media-log', { stage, t: Date.now(), url: location.href, ...(extra || {}) }); } catch (_) {}
    };

    // v1.47.0 性能守卫：视频接管只在【飞牛影视/视频播放页】才有意义。
    // 文件管理、相册、设置、第三方大型 FPK 应用等窗口此前也会无条件 hook
    // fetch/XHR 并启动 subtree MutationObserver（任意 DOM 变更都全量
    // querySelectorAll('video')），在文件列表/重前端应用里造成持续 CPU 占用、卡顿。
    // 这里按路由判断：非视频页直接跳过整套拦截，进入视频页后（SPA 导航）再惰性启动。
    const VIDEO_PATH_RE = /\/v\/(?:video|movie|tv(?:\/episode|\/season)?|folder|media|live)\//i;
    let __installed = false;           // MutationObserver（DOM 监听）是否已惰性安装
    let __onVideoActivity = null;      // 网络钩子命中播放接口时的回调（惰性安装 DOM 监听）
    function isVideoRoute() {
      try {
        const p = location.pathname || '';
        if (VIDEO_PATH_RE.test(p)) return true;
        if (/\/v\/live\//.test(p)) return true;
        // 播放页可能带 media_guid / itemGuid 查询参数
        const sp = new URLSearchParams(location.search || '');
        if (sp.get('media_guid') || sp.get('itemGuid') || sp.get('item_guid')) return true;
        return false;
      } catch (_) { return false; }
    }

    // ---- fNOS API 签名（与参考客户端 fntv 完全一致：MD5(key_url_nonce_ts_md5(body)_secret)）----
    // 允许通过环境变量覆盖，避免将签名凭据硬编码在客户端脚本中（默认值仅为兼容旧版本回退）
    const FN_API_KEY = process.env.FN_API_KEY || 'NDzZTVxnRKP8Z0jXg1VAMonaG8akvh';
    const FN_API_SECRET = process.env.FN_API_SECRET || '16CCEB3D-AB42-077D-36A1-F355324E4237';
    // 纯 JS MD5（不依赖 Node 模块，sandbox preload 也可用），标准 RFC1321 实现
    function md5Hex(inputStr) {
      function toUtf8Bytes(str) {
        const out = [];
        for (let i = 0; i < str.length; i++) {
          let c = str.charCodeAt(i);
          if (c < 0x80) out.push(c);
          else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
          else if (c >= 0xd800 && c <= 0xdbff) {
            const c2 = str.charCodeAt(++i);
            c = 0x10000 + ((c & 0x3ff) << 10) + (c2 & 0x3ff);
            out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 0x3f), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
          } else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
        }
        return out;
      }
      const bytes = toUtf8Bytes(String(inputStr));
      const origLen = bytes.length;
      // 填充：0x80 + 0...0 + 64位长度（小端，低32位即可）
      bytes.push(0x80);
      while (bytes.length % 64 !== 56) bytes.push(0);
      const bitLenLo = (origLen * 8) >>> 0;
      const bitLenHi = Math.floor(origLen / 0x20000000);
      for (let i = 0; i < 4; i++) bytes.push((bitLenLo >>> (i * 8)) & 0xff);
      for (let i = 0; i < 4; i++) bytes.push((bitLenHi >>> (i * 8)) & 0xff);

      function toInt32(off) { return (bytes[off]) | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24); }
      const K = [0xd76aa478,0xe8c7b756,0x242070db,0xc1bdceee,0xf57c0faf,0x4787c62a,0xa8304613,0xfd469501,0x698098d8,0x8b44f7af,0xffff5bb1,0x895cd7be,0x6b901122,0xfd987193,0xa679438e,0x49b40821,0xf61e2562,0xc040b340,0x265e5a51,0xe9b6c7aa,0xd62f105d,0x02441453,0xd8a1e681,0xe7d3fbc8,0x21e1cde6,0xc33707d6,0xf4d50d87,0x455a14ed,0xa9e3e905,0xfcefa3f8,0x676f02d9,0x8d2a4c8a,0xfffa3942,0x8771f681,0x6d9d6122,0xfde5380c,0xa4beea44,0x4bdecfa9,0xf6bb4b60,0xbebfbc70,0x289b7ec6,0xeaa127fa,0xd4ef3085,0x04881d05,0xd9d4d039,0xe6db99e5,0x1fa27cf8,0xc4ac5665,0xf4292244,0x432aff97,0xab9423a7,0xfc93a039,0x655b59c3,0x8f0ccc92,0xffeff47d,0x85845dd1,0x6fa87e4f,0xfe2ce6e0,0xa3014314,0x4e0811a1,0xf7537e82,0xbd3af235,0x2ad7d2bb,0xeb86d391];
      const S = [7,12,17,22, 7,12,17,22, 7,12,17,22, 7,12,17,22, 5,9,14,20, 5,9,14,20, 5,9,14,20, 5,9,14,20, 4,11,16,23, 4,11,16,23, 4,11,16,23, 4,11,16,23, 6,10,15,21, 6,10,15,21, 6,10,15,21, 6,10,15,21];
      function rotl(x, c) { return (x << c) | (x >>> (32 - c)); }
      function add32(a, b) { return (a + b) & 0xffffffff; }
      let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
      for (let base = 0; base < bytes.length; base += 64) {
        const M = new Array(16);
        for (let j = 0; j < 16; j++) M[j] = toInt32(base + j * 4);
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
          let F, g;
          if (i < 16) { F = (B & C) | (~B & D); g = i; }
          else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
          else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
          else { F = C ^ (B | ~D); g = (7 * i) % 16; }
          F = add32(add32(F, A), add32(K[i], M[g]));
          A = D; D = C; C = B;
          B = add32(B, rotl(F, S[i]));
        }
        a0 = add32(a0, A); b0 = add32(b0, B); c0 = add32(c0, C); d0 = add32(d0, D);
      }
      function hexWord(w) {
        let h = '';
        for (let i = 0; i < 4; i++) { const b = (w >>> (i * 8)) & 0xff; h += ((b >> 4) & 0x0f).toString(16) + (b & 0x0f).toString(16); }
        return h;
      }
      return hexWord(a0) + hexWord(b0) + hexWord(c0) + hexWord(d0);
    }
    function randDigits() { return String(Math.floor(Math.random() * 900000) + 100000); }
    // apiPath: 形如 '/v/api/v1/play/info'；dataObj: POST body 对象（GET 传 undefined）
    function genAuthx(apiPath, dataObj) {
      try {
        const nonce = randDigits();
        const timestamp = Date.now(); // 毫秒，与 fntv TS 端一致
        const bodyStr = dataObj ? JSON.stringify(dataObj) : '';
        const signStr = [FN_API_KEY, apiPath, nonce, String(timestamp), md5Hex(bodyStr), FN_API_SECRET].join('_');
        return `nonce=${nonce}&timestamp=${timestamp}&sign=${md5Hex(signStr)}`;
      } catch (_) { return ''; }
    }

    const state = {
      token: '',
      itemGuid: '',      // 当前播放项 GUID（路由 / 接口推断）
      mediaGuid: '',     // 当前视频流 MediaGUID
      liveStreamUrl: '', // 网页内直播/流媒体实际播放地址（.m3u8/.flv/.../wp/m3u8 等），用于无 itemGuid 的直播页
      playLink: '',      // 飞牛直播转码网关要求的 Play-Link 头值（hls.js/flv.js 透传给 mpv）
      mediaTitle: '',    // 从飞牛业务接口/页面提取到的真实片名（force-media-title / 字幕 / 弹幕匹配用）
      baseOrigin: location.origin,
      handled: false,
      resolving: false,
      mpvAlways: false,  // v2.20.0：默认用 MPV 播放（所有视频直接交给 MPV）
      // v2.24.7：设置开关实时生效 + 用户主动关窗抑制（避免关掉后 0.2~1s 又被自动接管回来）
      mpvEnabled: true,
      mpvClosedAt: 0,
      mpvClosedGuid: '',
      epSwitchAt: 0,     // v2.20.0：最近一次「上一集/下一集」点击时刻（切集宽限窗口）
      lastTitle: ''
    };

    // 飞牛业务 API（取信息/上报类，绝不是可播放流）。直播真流要么是跨域运营商 m3u8，
    // 要么是 /wp/ 转码网关；/v/api/v1/play/record（播放记录上报）这类曾被误当成播放代理。
    function isFnosApiUrl(u) {
      if (!u || typeof u !== 'string') return false;
      if (/\/v\/api\//i.test(u)) return true;
      if (/\/api\/v\d+\//i.test(u)) return true;
      try {
        if (location.origin && u.indexOf(location.origin) === 0 && /\/(api|v\/api)\//i.test(u)) return true;
      } catch (_) {}
      return false;
    }
    // 严格的"播放代理"判定：/play/<段>，且 <段> 必须同时含数字与字母、长度≥8（真实流 ID/token），
    // 以此排除 /play/record、/play/info、/play/list 等纯单词业务接口。
    const STRICT_PLAY_PROXY_RE = /\/play\/(?=[^/?#]*[0-9])(?=[^/?#]*[a-zA-Z])[0-9a-zA-Z._-]{8,}(?:[?/]|$)/i;
    // 判断是否为可直接交给 mpv 的流媒体直链（HLS/FLV/MP4/fnos play 代理/转码网关等）
    function isPlayableStreamUrl(u) {
      if (!u || typeof u !== 'string') return false;
      if (/^blob:/i.test(u)) return false;       // MSE blob 无法直接给 mpv
      if (/^data:/i.test(u)) return false;
      if (isFnosApiUrl(u)) {
        // 飞牛 API 中只有媒体流代理可播；其余（play/record 等上报/信息接口）一律不是流
        return /\/v\/api\/v1\/(media\/range|stream)\b/i.test(u);
      }
      if (/\.m3u8(\?|$)/i.test(u)) return true;
      if (/\.flv(\?|$)/i.test(u)) return true;
      if (STRICT_PLAY_PROXY_RE.test(u)) return true;   // 真播放代理 /play/<长ID>
      // 飞牛影视网页内直播转码网关：${origin}/wp/m3u8?originalUrl=... 与 /wp/flv、/wp/download
      if (/\/wp\/(m3u8|flv|download|live|stream)\b/i.test(u)) return true;
      // 注意：不要匹配裸 .ts —— 那是 HLS 分片（如 IPTV 源 *.hls.ts），不能单独交给 mpv 播放
      if (/\.(mp4|mkv|aac|mpd)(\?|$)/i.test(u)) return true;
      return false;
    }
    // 清单打分：.m3u8/.flv 最高，wp 转码网关次之，严格 play 代理再次，模糊关键词最低。
    // 用于在 performance 资源里挑选"最像直播清单"的地址（避免被时间更新的业务接口挤掉）。
    function manifestScore(u) {
      if (!u) return 0;
      if (/\.m3u8(\?|$)/i.test(u)) return 100;
      if (/\.flv(\?|$)/i.test(u)) return 95;
      if (/\/wp\/(m3u8|flv|live|stream)\b/i.test(u)) return 80;
      if (/\.mpd(\?|$)/i.test(u)) return 70;
      if (STRICT_PLAY_PROXY_RE.test(u)) return 60;
      if (/[?&/](m3u8|hls|playlist|manifest)([?&=/_-]|$)/i.test(u)) return 40;
      if (/[?&/]live([?&=/_-]|$)/i.test(u)) return 20;
      return 0;
    }
    // 是否为"清单/整流"地址（用于从 performance 资源里识别直播清单；明确排除 .ts/.aac 分片与飞牛业务 API）
    function isManifestUrl(u) {
      if (!u || typeof u !== 'string') return false;
      if (/^blob:|^data:|^about:|^chrome/i.test(u)) return false;
      if (/\.ts(\?|$)/i.test(u) || /\.hls\.ts/i.test(u)) return false;      // HLS 视频分片
      if (/\.aac(\?|$)/i.test(u) || /\.m4s(\?|$)/i.test(u)) return false;    // 音频/分片
      if (isFnosApiUrl(u)) return false;   // 直播清单不走飞牛业务 API（play/record 等）
      return manifestScore(u) > 0;
    }
    function rememberStreamUrl(u) {
      try {
        // 绝不把飞牛业务 API（如 /v/api/v1/play/record 播放记录上报）记成直播流
        if (u && !isFnosApiUrl(u) && (isManifestUrl(u) || isPlayableStreamUrl(u))) {
          state.liveStreamUrl = u;
        }
      } catch (_) {}
    }

    // 兜底扫描：hls.js 可能在 Worker 线程发请求（主页面 fetch/XHR hook 抓不到），
    // 用 Performance Resource Timing 直接读取本页已加载过的所有网络资源，按打分挑出直播清单。
    // 对运营商 IPTV 这类"直连源"直播尤其有效（清单/分片都真实加载过）。
    function scanResourceEntries() {
      try {
        const entries = (window.performance && performance.getEntriesByType)
          ? performance.getEntriesByType('resource') : [];
        let best = '';
        let bestScore = 0;
        let bestStart = -1;
        for (const e of entries) {
          const u = e.name || '';
          const score = manifestScore(u);
          if (score <= 0) continue;
          if (isFnosApiUrl(u)) continue;                 // 排除 play/record 等业务接口
          if (/\.ts(\?|$)/i.test(u) || /\.hls\.ts/i.test(u)) continue;  // 排除分片
          const st = (e.startTime || 0) + (e.fetchStart || 0);
          // 分数高者胜；同分取发起时间最新（切台/重连后旧清单作废）
          if (score > bestScore || (score === bestScore && st > bestStart)) {
            bestScore = score; bestStart = st; best = u;
          }
        }
        if (best) {
          // 高分清单（.m3u8/.flv/wp 网关）总是覆盖；低分仅在当前无有效流时采纳
          const curScore = manifestScore(state.liveStreamUrl);
          if (bestScore >= 80 || !state.liveStreamUrl || isFnosApiUrl(state.liveStreamUrl) || curScore < bestScore) {
            state.liveStreamUrl = best;
          }
          return best;
        }
      } catch (_) {}
      return '';
    }
    // 飞牛直播 m3u8/flv 请求依赖 Play-Link 头（hls.js reqOptions.headers['Play-Link']）；
    // 网页用 fetch/XHR 发起清单/分片请求时一并捕获，交给 mpv 透传，否则转码网关 401/403。
    function rememberPlayLink(headersLike) {
      try {
        if (!headersLike) return;
        const get = typeof headersLike.get === 'function' ? (n) => headersLike.get(n) : null;
        const pl = get ? get('Play-Link') : (headersLike['Play-Link'] || headersLike['play-link'] || headersLike['playLink']);
        if (pl && typeof pl === 'string' && pl.length > 4) state.playLink = pl;
      } catch (_) {}
    }

    // ---------- 从路由推断 itemGuid / mediaGuid ----------
    // 飞牛 SPA 路由（新版）：/v/video/<itemGuid>?media_guid=<mediaGuid>
    // 兼容旧版：/v/movie/<guid>、/v/tv/<guid>、/v/tv/episode/<guid>、/v/tv/season/<guid>、/v/folder/<guid>
    function guidFromPath() {
      try {
        const m = location.pathname.match(/\/v\/(?:video|movie|tv(?:\/episode|\/season)?|folder|media)\/([0-9a-fA-F]{6,})/i);
        return m ? m[1] : '';
      } catch (_) { return ''; }
    }

    // 新版播放页 URL 直接带 media_guid（真实视频流 GUID），优先使用
    function mediaGuidFromQuery() {
      try {
        const sp = new URLSearchParams(location.search || '');
        const mg = sp.get('media_guid') || sp.get('mediaGuid') || '';
        return /^[0-9a-fA-F]{6,}$/.test(mg) ? mg : '';
      } catch (_) { return ''; }
    }

    function readTokenFromStorage() {
      try {
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i) || '';
          const v = localStorage.getItem(k) || '';
          if (/token|auth|jwt|session/i.test(k) && /^[A-Za-z0-9._-]{20,}$/.test(v)) { state.token = v; return; }
          try {
            const o = JSON.parse(v);
            const t = o && (o.token || o.access_token || o.accessToken || (o.data && o.data.token));
            if (t && typeof t === 'string' && t.length > 20) { state.token = t; return; }
          } catch (_) {}
        }
      } catch (_) {}
    }

    // 记录各种飞牛接口里出现的 GUID（多来源兜底）
    function rememberFromUrl(url) {
      try {
        if (!url) return;
        let m = url.match(/\/v\/api\/v1\/stream\/list\/([0-9a-fA-F-]{6,})/);
        if (m) { state.itemGuid = m[1]; return; }
        m = url.match(/\/v\/api\/v1\/stream(?:\?|\/)?/) || url.match(/MediaGUID=([0-9a-fA-F-]{6,})/);
        // POST /v/api/v1/stream 的 body 在 init 里，这里不处理
      } catch (_) {}
    }

    function captureAuth(headersLike) {
      try {
        if (!headersLike) return;
        const get = typeof headersLike.get === 'function' ? (n) => headersLike.get(n) : null;
        const auth = get ? get('Authorization') : (headersLike['Authorization'] || headersLike['authorization']);
        if (auth && typeof auth === 'string') state.token = auth.replace(/^Bearer\s+/i, '').trim();
      } catch (_) {}
    }

    function extractMediaGuid(json) {
      try {
        if (!json) return '';
        // fNOS 外层 {code,msg,data}；兼容直接返回 data
        const d = json.Data || json.data || json;
        // 1) play/info 直接返回 media_guid（snake_case）
        if (d && (d.media_guid || d.MediaGUID)) return d.media_guid || d.MediaGUID;
        // 2) stream/list 返回 video_streams[].media_guid（snake_case，参考客户端字段）
        const vs = d && (d.video_streams || d.VideoStreams);
        if (Array.isArray(vs) && vs.length) {
          for (const s of vs) {
            if (!s) continue;
            const mg = s.media_guid || s.MediaGUID || (s.guid && s.codec_type === 'video' ? s.media_guid : '');
            if (mg) return mg;
          }
          // 兜底：第一项的 media_guid
          if (vs[0] && (vs[0].media_guid || vs[0].MediaGUID)) return vs[0].media_guid || vs[0].MediaGUID;
        }
        // 3) PascalCase 兜底
        if (d && d.MediaGUID) return d.MediaGUID;
      } catch (_) {}
      return '';
    }

    // 从飞牛业务接口 JSON 里尽力提取真实片名（点播 play/info、stream/list、media 详情、直播频道信息）。
    // 页面 document.title 常固定为"飞牛影视"，而这些接口的 data 里通常带 name/title 字段。
    function extractMediaTitle(json) {
      try {
        if (!json || typeof json !== 'object') return '';
        const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
        const good = (s) => {
          const t = norm(s);
          if (t.length < 2 || t.length > 80) return false;
          if (/^(飞牛影视|飞牛|fnos|FNOS|登录|首页|加载中|loading|null|undefined)$/i.test(t)) return false;
          // 对白/字幕碎片过滤：媒体详情响应里常嵌套剧集/相关推荐/片段数组，其 title 可能是
          // 一句对白（如“你希望那样吗”）。片名几乎不含句读标点或句末语气词/疑问词。
          if (/[?？!！。，、；：“”"''…—]/.test(t)) return false;
          if (/[吗呢吧啊呀嘛哦哩么]+$/.test(t)) return false;
          // 纯数字/纯哈希/URL 片段
          if (/^[0-9a-fA-F-]{8,}$/.test(t)) return false;
          return true;
        };
        // 收集候选：键名含 name/title（排除 guid/url 等无关键），值为非空字符串
        const KEY_RE = /(^|_)(name|title|showname|seriesname|videoname|media_name|media_title|display_name|episode_name|channel_name|program_name)$/i;
        const hits = [];
        // 关键：只从“非数组上下文”的浅层对象取主片名。
        // 数组里（相关推荐/剧集列表/片段/演员）的 name/title 不是当前媒体的片名，必须跳过。
        const walk = (obj, depth, inArray) => {
          if (!obj || typeof obj !== 'object' || depth > 3) return;
          if (Array.isArray(obj)) { for (const it of obj) walk(it, depth + 1, true); return; }
          for (const k of Object.keys(obj)) {
            const v = obj[k];
            if (typeof v === 'string') {
              if (!inArray && KEY_RE.test(k) && good(v)) hits.push({ key: k, val: norm(v), depth });
            } else if (v && typeof v === 'object') {
              walk(v, depth + 1, inArray);
            }
          }
        };
        const d = (json.Data || json.data) ? (json.Data || json.data) : json;
        walk(d, 0, false);
        if (!hits.length) return '';
        // 优先级：精确键名 > 包含 media/video/series/episode > 其它；取最靠前的高优先级候选
        const score = (k) => {
          if (/^(name|title|showname|display_name)$/i.test(k)) return 5;
          if (/media_(name|title)|video_name|series_?name|episode_?name|video_?title/i.test(k)) return 4;
          if (/channel_?name|program_?name|live/i.test(k)) return 3;
          return 2;
        };
        hits.sort((a, b) => (score(b.key) - score(a.key)) || (a.depth - b.depth));
        return hits[0].val;
      } catch (_) { return ''; }
    }

    // 记住从接口响应里抓到的片名（去站点后缀后存入 state，供 embed payload 使用）
    function rememberMediaTitle(json) {
      try {
        const t = extractMediaTitle(json);
        if (t) {
          state.mediaTitle = t.replace(/\s*[-_|–—·]\s*(飞牛影视|飞牛|fnos|FNOS).*$/i, '').trim() || t;
        }
      } catch (_) {}
    }

    function hookFetch() {
      const origFetch = window.fetch;
      if (!origFetch || origFetch.__mpvHooked) return;
      const wrapped = function (input, init) {
        let url = '';
        try {
          if (typeof input === 'string') url = input;
          else if (input && input.url) url = input.url;
          // 仅对同源（本机 fNOS 服务）请求捕获鉴权信息，避免被劫持/跨域请求导致 token 泄露给攻击者服务器
          if (state.baseOrigin && String(url).indexOf(state.baseOrigin) === 0) {
            captureAuth((init && init.headers) || (input && input.headers));
            rememberPlayLink((init && init.headers) || (input && input.headers));
          }
          rememberFromUrl(url);
          rememberStreamUrl(url);
        } catch (_) {}
        const p = origFetch.apply(this, arguments);
        try {
          // 命中飞牛播放/媒体接口：标记视频活动，惰性安装 MutationObserver（文件管理/FPK 不触发）。
          if (isPlayableStreamUrl(url) || /\/v\/api\/v1\/(stream|play|live|tv|media|detail|item)|\/wp\/(m3u8|flv|live|download)|\/live\//i.test(url)) {
            try { if (typeof __onVideoActivity === 'function') __onVideoActivity(); } catch (_) {}
          }
          // 直播/流媒体直链：捕获响应里可能返回的真实播放地址（部分接口返回 JSON {url}/{data:{url}}）
          if (isPlayableStreamUrl(url) || /\/v\/api\/v1\/(stream|play|live|tv)|\/wp\/(m3u8|flv|live)|\/live\//i.test(url)) {
            // v1.51.0 性能保护：只缓冲小型 JSON 响应；跳过二进制流/超大响应（避免把列表/流响应体读入内存造成卡顿）
            p.then(r => {
              try {
                const ct = String(r.headers && r.headers.get && r.headers.get('content-type') || '');
                const len = parseInt(r.headers && r.headers.get && (r.headers.get('content-length') || '0'), 10) || 0;
                if (!/json/i.test(ct)) return Promise.resolve(null);
                if (len > 262144) return Promise.resolve(null); // >256KB 不读
                return r.clone().text().then(t => (t && t.length <= 262144) ? t : null);
              } catch (_) { return Promise.resolve(null); }
            }).then(txt => {
              if (!txt) return;
              try {
                const j = JSON.parse(txt);
                const d = j && (j.data || j.Data) ? (j.data || j.Data) : j;
                // 直播接口返回的真实流地址 / play-link：多字段兜底
                const cand = (d && (d.url || d.play_url || d.playUrl || d.stream_url || d.address || d.play_link || d.playLink || d.m3u8_url || d.m3u8Url || d.original_url || d.originalUrl))
                  || (j && (j.url || j.play_url || j.play_link));
                if (cand && isPlayableStreamUrl(cand)) { state.liveStreamUrl = cand; log('stream.liveurl', { u: String(cand).slice(0, 120) }); }
                if (d && (d.play_link || d.playLink) && typeof (d.play_link || d.playLink) === 'string') { state.playLink = d.play_link || d.playLink; }
                rememberMediaTitle(j);
              } catch (_) {}
            }).catch(() => {});
          }
          if (/\/v\/api\/v1\/(stream\/list|stream|play\/info|play\/quality|media|detail|item|live|tv|channel)\b/.test(url)) {
            // v1.51.0：同样只缓冲小型 JSON，避免列表/大响应被全量读入内存
            p.then(r => {
              try {
                const ct = String(r.headers && r.headers.get && r.headers.get('content-type') || '');
                const len = parseInt(r.headers && r.headers.get && (r.headers.get('content-length') || '0'), 10) || 0;
                if (!/json/i.test(ct)) return Promise.resolve(null);
                if (len > 262144) return Promise.resolve(null);
                return r.clone().text().then(t => (t && t.length <= 262144) ? t : null);
              } catch (_) { return Promise.resolve(null); }
            }).then(txt => {
              if (!txt) return;
              try {
                const j = JSON.parse(txt);
                try { capturePlayInfo(j); } catch (_) {}
                const mg = extractMediaGuid(j);
                if (mg) { state.mediaGuid = mg; log('stream.guid', { itemGuid: state.itemGuid, mediaGuid: mg }); }
                rememberMediaTitle(j);
              } catch (_) {}
            }).catch(() => {});
          }
        } catch (_) {}
        return p;
      };
      wrapped.__mpvHooked = true;
      window.fetch = wrapped;
    }

    function hookXHR() {
      const XO = window.XMLHttpRequest;
      if (!XO || XO.__mpvHooked) return;
      const open = XO.prototype.open;
      const send = XO.prototype.send;
      const setH = XO.prototype.setRequestHeader;
      XO.prototype.open = function (m, u) { this.__mpvUrl = u; return open.apply(this, arguments); };
      XO.prototype.setRequestHeader = function (k, v) {
        try {
          if (/^authorization$/i.test(k) && v) state.token = String(v).replace(/^Bearer\s+/i, '').trim();
          if (/^play-link$/i.test(k) && v) state.playLink = String(v);
        } catch (_) {}
        return setH.apply(this, arguments);
      };
      XO.prototype.send = function () {
        try {
          const url = this.__mpvUrl || '';
          rememberFromUrl(url);
          rememberStreamUrl(url);
          // 命中播放/媒体接口：惰性安装 MutationObserver（文件管理/FPK 页不会命中，零 DOM 开销）。
          if (/\/v\/api\/v1\/(stream|play|live|tv|media|detail|item|channel)|\/wp\/(m3u8|flv|live|download)/i.test(url)) {
            try { if (typeof __onVideoActivity === 'function') __onVideoActivity(); } catch (_) {}
          }
          if (/\/v\/api\/v1\/(stream\/list|stream|play\/info|play\/quality|media|detail|item|live|tv|channel)\b/.test(url)) {
            this.addEventListener('load', () => {
              try {
                const j = JSON.parse(this.responseText);
                try { capturePlayInfo(j); } catch (_) {}
                const mg = extractMediaGuid(j);
                if (mg) { state.mediaGuid = mg; log('stream.guid.xhr', { itemGuid: state.itemGuid, mediaGuid: mg }); }
                rememberMediaTitle(j);
              } catch (_) {}
            });
          }
        } catch (_) {}
        return send.apply(this, arguments);
      };
      XO.__mpvHooked = true;
    }

    // 主动 POST play/info（参考客户端主链路）：body {item_guid}，返回 data.media_guid
    // fNOS 网关要求 Authx 签名头（与 fntv signMd5 完全一致：签名 url 用 pathname+search）
    async function fetchPlayInfo(itemGuid) {
      // 与 fntv request() 对齐：POST body 注入独立 nonce 防重放，再对含 nonce 的 body 签名
      const body = { item_guid: itemGuid, nonce: randDigits() };
      const apiPath = '/v/api/v1/play/info';
      try {
        // v2.15.88：play/info 走 Authx 签名 + Cookie 鉴权；带过期 JWT 反而命中 "Auth Failed"
        const headers = { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Authx': genAuthx(apiPath, body) };
        const r = await fetch(state.baseOrigin + apiPath, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify(body)
        });
        if (!r.ok) { log('playinfo.http', { itemGuid, status: r.status }); return ''; }
        const j = await r.json();
        // v2.20.1：留一份原始响应，剧集导航从这里提取整季列表（飞牛详情接口需签名，这条路零成本）
        try { __epPlayInfo = j; } catch (_) {}
        try { capturePlayInfo(j); } catch (_) {}
        const mg = extractMediaGuid(j);
        log('playinfo.resp', { itemGuid, got: !!mg, code: j && j.code, msg: j && j.msg });
        return mg;
      } catch (e) { log('playinfo.err', { itemGuid, err: String(e && e.message || e) }); return ''; }
    }

    async function fetchStreamList(itemGuid) {
      const apiPath = '/v/api/v1/stream/list/' + itemGuid; // 与 fntv signMd5 一致，用未编码 path
      try {
        // v2.15.88：stream/list 走 Authx 签名 + Cookie 鉴权（实测不带 Authorization 返回 code=0）
        const headers = { 'Accept': 'application/json', 'Authx': genAuthx(apiPath, undefined) };
        const r = await fetch(state.baseOrigin + apiPath, {
          credentials: 'include',
          headers
        });
        if (!r.ok) { log('streamlist.http', { itemGuid, status: r.status }); return ''; }
        const j = await r.json();
        const mg = extractMediaGuid(j);
        log('streamlist.resp', { itemGuid, got: !!mg, code: j && j.code, msg: j && j.msg });
        return mg;
      } catch (e) { log('streamlist.err', { itemGuid, err: String(e && e.message || e) }); return ''; }
    }

    // 直播页诊断：列出 performance 里所有疑似流/清单的资源，便于定位取流形态
    function dumpLiveDiagnostics() {
      try {
        const entries = (window.performance && performance.getEntriesByType)
          ? performance.getEntriesByType('resource') : [];
        const hits = [];
        for (const e of entries) {
          const u = e.name || '';
          if (/\.m3u8|\.flv|\.hls\.ts|\/PLTV\/|chinamobile|\/wp\/(m3u8|flv)|\/play\/|[?&](originalUrl|playUrl|url)=/i.test(u)
              && !/\.png|\.jpg|\.jpeg|\.css|\.woff|\.svg|\.ico|\.js(\?|$)/i.test(u)) {
            hits.push(u.slice(0, 150));
          }
        }
        // 去重 + 最多 12 条
        const uniq = Array.from(new Set(hits)).slice(-12);
        const vs = Array.from(document.querySelectorAll('video')).map(v => ((v && (v.currentSrc || v.src)) || '').slice(0, 80));
        log('live.diag', {
          path: location.pathname,
          captured: state.liveStreamUrl ? state.liveStreamUrl.slice(0, 120) : '',
          resources: uniq,
          videoSrc: vs,
          hasPlayLink: !!state.playLink,
        });
      } catch (e) { log('live.diag.err', { err: String(e && e.message || e) }); }
    }

    async function resolveDirectUrl() {
      const isLivePage = /\/v\/live\//.test(location.pathname);
      // 直播页(/v/live/<id>)：IPTV 直播 hls.js 直连运营商源（如 chinamobile .hls.ts/.m3u8），
      // 或走 /wp/m3u8 转码。video.src 是 blob、无 media_guid/itemGuid 接口。
      // hls.js 可能在 Worker 发请求（hook 抓不到），这里先扫 performance 资源兜底，再看已捕获地址。
      if (isLivePage) {
        scanResourceEntries();
        if (state.liveStreamUrl && (isManifestUrl(state.liveStreamUrl) || isPlayableStreamUrl(state.liveStreamUrl))) {
          log('resolve.livepage.hook', { u: state.liveStreamUrl.slice(0, 140), hasPlayLink: !!state.playLink });
          return { url: state.liveStreamUrl, source: 'live-page-hook' };
        }
        dumpLiveDiagnostics();
      }
      // 0) 新版播放页 URL 直接带 media_guid（真实视频流 GUID）——最高优先
      const qmg = mediaGuidFromQuery();
      if (qmg) {
        state.mediaGuid = qmg;
        return { url: state.baseOrigin + '/v/api/v1/media/range/' + qmg, mediaGuid: qmg, source: 'query' };
      }
      // 1) 接口拦截到的 mediaGuid
      if (state.mediaGuid) {
        return { url: state.baseOrigin + '/v/api/v1/media/range/' + state.mediaGuid, mediaGuid: state.mediaGuid, source: 'hook' };
      }
      // 2) 路由推断 itemGuid（直播页的 /v/live/<id> 不是 itemGuid，guidFromPath 也不匹配，天然跳过）
      const item = state.itemGuid || guidFromPath();
      if (item) {
        state.itemGuid = item;
        // 2a) POST play/info（参考客户端主链路，浏览器会自动带 Authx/Cookie）
        try {
          const mg = await fetchPlayInfo(item);
          if (mg) { state.mediaGuid = mg; return { url: state.baseOrigin + '/v/api/v1/media/range/' + mg, mediaGuid: mg, source: 'playinfo' }; }
        } catch (e) { log('playinfo.err', { itemGuid: item, err: String(e && e.message || e) }); }
        // 2b) GET stream/list
        try {
          const mg = await fetchStreamList(item);
          if (mg) { state.mediaGuid = mg; return { url: state.baseOrigin + '/v/api/v1/media/range/' + mg, mediaGuid: mg, source: 'streamlist' }; }
        } catch (e) { log('streamlist.err', { itemGuid: item, err: String(e && e.message || e) }); }
      }
      // 3) 网页内直播/流媒体（无 itemGuid 路由，如飞牛影视内的电视直播 4K）：
      //    直接使用网页 <video> 当前播放地址，或 hook 捕获到的流地址（.m3u8/.flv//play/..）。
      try {
        const vs = Array.from(document.querySelectorAll('video'));
        for (const v of vs) {
          const s = (v && (v.currentSrc || v.src)) || '';
          if (s && isPlayableStreamUrl(s)) { log('resolve.livevideo', { u: s.slice(0, 120) }); return { url: s, source: 'video-src' }; }
        }
      } catch (_) {}
      // 4) 直播页：清单可能刚发起/在 Worker 线程，再扫一次资源并给一次短延迟重试
      if (isLivePage) {
        const found = scanResourceEntries();
        if (state.liveStreamUrl && (isManifestUrl(state.liveStreamUrl) || isPlayableStreamUrl(state.liveStreamUrl))) {
          log('resolve.livehook.scan', { u: state.liveStreamUrl.slice(0, 140) });
          return { url: state.liveStreamUrl, source: 'live-resource-scan' };
        }
        await new Promise(r => setTimeout(r, 900));
        scanResourceEntries();
        if (state.liveStreamUrl && (isManifestUrl(state.liveStreamUrl) || isPlayableStreamUrl(state.liveStreamUrl))) {
          log('resolve.livehook.retry', { u: state.liveStreamUrl.slice(0, 140) });
          return { url: state.liveStreamUrl, source: 'live-resource-scan-retry' };
        }
      }
      if (state.liveStreamUrl) { log('resolve.livehook', { u: state.liveStreamUrl.slice(0, 120) }); return { url: state.liveStreamUrl, source: 'live-hook' }; }
      log('resolve.fail', { itemGuid: state.itemGuid, path: location.pathname, hasToken: !!state.token, qmg: !!qmg });
      return null;
    }

    // 点播播放中途断流（飞牛 media/range 是时效签名链接，约 10 分钟后续传 4xx）时，
    // 由主进程通过 window.fnos.__refreshMpvMedia() 回调：强制重新走 play/info 取新的 mediaGuid，
    // 返回一条新鲜签名地址；直播则复用 resolveDirectUrl（m3u8/分片天然刷新）。
    // ============ v2.23.0：与飞牛网页端观看记录互通 ============
    // 网页端"继续观看"的数据源就是这里两件事：
    //   读：POST /v/api/v1/play/info 返回 data.ts（看到第几秒）+ data.item.duration
    //   写：POST /v/api/v1/play/record  body {item_guid, media_guid, ts}（ts 秒，0 = 清记录）
    // 网页播放器（xgplayer）上报时带的字段与此一致，另可选 resolution/bitrate/video_guid 等，
    // 我们只保证最小的 item_guid/media_guid/ts（外加可得的 duration/video_guid/audio_guid）。
    function capturePlayInfo(j) {
      try {
        const d = (j && (j.data || j.Data)) ? (j.data || j.Data) : null;
        if (!d || typeof d !== 'object') return;
        if (typeof d.ts === 'number' && isFinite(d.ts) && d.ts >= 0) {
          state.serverTs = d.ts;
          log('progress.srv', { ts: Math.round(d.ts) });
        }
        const it = d.item || d.Item || null;
        const dur = (it && (it.duration || it.Duration)) || d.duration || 0;
        if (dur > 0) state.serverDur = Number(dur) || 0;
        if (d.media_guid) state.serverMediaGuid = String(d.media_guid);
        if (d.video_guid) state.videoGuid = String(d.video_guid);
        if (d.audio_guid) state.audioGuid = String(d.audio_guid);
        if (d.item_guid) state.playItemGuid = String(d.item_guid);
      } catch (_) {}
    }

    async function reportPlayRecord(input) {
      try {
        const b = input || {};
        const item = String(b.item_guid || '');
        if (!item) return null;
        const ts = Math.max(0, Math.round(Number(b.ts) || 0));
        const body = { item_guid: item, media_guid: String(b.media_guid || ''), ts };
        const dur = Math.round(Number(b.duration) || 0);
        if (dur > 0) body.duration = dur;
        if (b.video_guid) body.video_guid = String(b.video_guid);
        if (b.audio_guid) body.audio_guid = String(b.audio_guid);
        if (b.play_link) body.play_link = String(b.play_link);
        const apiPath = '/v/api/v1/play/record';
        const headers = {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
          'Authx': genAuthx(apiPath, body)
        };
        const r = await fetch(state.baseOrigin + apiPath, {
          method: 'POST',
          credentials: 'include',
          headers,
          body: JSON.stringify(body)
        });
        let j = null;
        try { j = await r.json(); } catch (_) {}
        const ok = r.ok && (!j || j.code === 0 || j.code === '0');
        log('progress.report', { ts, status: r.status, ok, code: j && j.code, msg: j && j.msg });
        return { ok, ts };
      } catch (e) {
        log('progress.report.err', { err: String(e && e.message || e) });
        return null;
      }
    }

    async function refreshMpvMedia() {
      try {
        readTokenFromStorage();
        const isLivePage = /\/v\/live\//.test(location.pathname);
        if (!state.itemGuid) state.itemGuid = guidFromPath();
        const item = state.itemGuid || guidFromPath();
        if (item && !isLivePage) {
          state.itemGuid = item;
          let mg = '';
          try { mg = await fetchPlayInfo(item); } catch (e) { log('refresh.playinfo.err', { err: String(e && e.message || e) }); }
          if (!mg) { try { mg = await fetchStreamList(item); } catch (e) { log('refresh.streamlist.err', { err: String(e && e.message || e) }); } }
          if (mg) {
            state.mediaGuid = mg;
            const url = state.baseOrigin + '/v/api/v1/media/range/' + mg;
            log('refresh.media', { itemGuid: item, mediaGuid: mg });
            return { url, mediaGuid: mg, itemGuid: item, token: state.token, playLink: state.playLink || '', origin: state.baseOrigin, isLive: false };
          }
        }
        // 直播 / 兜底：重新解析当前直链
        const direct = await resolveDirectUrl();
        if (direct && direct.url) {
          const live = isLivePage || /\.(m3u8|flv)(\?|$)/i.test(direct.url) || /\/play\//i.test(direct.url);
          log('refresh.media.resolved', { source: direct.source, isLive: live });
          return { url: direct.url, mediaGuid: direct.mediaGuid || '', itemGuid: state.itemGuid || '', token: state.token, playLink: state.playLink || '', origin: state.baseOrigin, isLive: live };
        }
        log('refresh.media.fail', { itemGuid: state.itemGuid });
        return null;
      } catch (e) { log('refresh.media.ex', { err: String(e && e.message || e) }); return null; }
    }

    function getMainVideo() {
      return Array.from(document.querySelectorAll('video'))
        .filter(x => { const r = x.getBoundingClientRect(); return r.width > 200 && r.height > 120; })
        .sort((a, b) => { const ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
          return (rb.width * rb.height) - (ra.width * ra.height); })[0] || null;
    }
    function _normRect(r) {
      if (!r || r.width < 160 || r.height < 100) return null;
      return { x: Math.max(0, Math.round(r.left)), y: Math.max(0, Math.round(r.top)),
        width: Math.round(r.width), height: Math.round(r.height) };
    }
    // v1.58：找到网页播放器的【容器】（紧贴 video 的播放区外壳）。接管后 video 被
    // display:none，但该容器仍在页面上、位置即播放区，用它定位 MPV 才能"内嵌在播放器内"
    // 而不是铺满整窗；向上遍历时排除几乎覆盖整窗的页面布局列（剧集列表/侧栏应保留可见）。
    function findPlayerBox(v) {
      try {
        const el = v || getMainVideo();
        if (!el) return null;
        const vr = el.getBoundingClientRect();
        if (!vr || vr.width < 160 || vr.height < 100) return null;
        let node = el.parentElement;
        let depth = 0;
        let best = el;
        while (node && depth < 6 && node !== document.documentElement) {
          const r = node.getBoundingClientRect();
          const cs = window.getComputedStyle(node);
          const coversVideo = r && r.width >= vr.width * 0.9 && r.height >= vr.height * 0.9;
          const nearFull = r && (r.width >= window.innerWidth * 0.85 && r.height >= window.innerHeight * 0.85);
          if (coversVideo && cs.display !== 'none' && cs.visibility !== 'hidden') {
            if (node === document.body || nearFull) break; // 到整页层就停（主播放页有侧栏/列表）
            best = node;
            node = node.parentElement; depth++;
          } else break;
        }
        return best;
      } catch (_) { return null; }
    }
    // 悬浮透明标题栏高度：MPV 铺满播放弹窗时顶部预留，避免盖住标题栏按钮/拖动用热区
    var TITLE_RESERVE = 34;
    // 兜底矩形：留出顶部悬浮标题栏的客户区（用于纯播放器弹窗里播放器容器检测失败时，
    // 让 MPV 铺满播放区而不是不启动；带侧栏/列表的主播放页因能测到容器不会走到这里）
    function _fallbackRect() {
      try {
        var y = TITLE_RESERVE;
        var h = window.innerHeight - TITLE_RESERVE;
        if (h < 200) { y = 0; h = window.innerHeight; }
        return { x: 0, y: y, width: window.innerWidth, height: h };
      } catch (_) { return null; }
    }
    function getMainVideoRect(v) {
      try {
        // 接管后（video 被隐藏）：优先用播放器容器实测矩形（内嵌在播放器区）
        if (state.handled && state.playerBox) {
          const br = _normRect(state.playerBox.getBoundingClientRect());
          if (br && br.width >= 120 && br.height >= 120) return br;
          if (state.cachedRect) return state.cachedRect;
        }
        const el = v || getMainVideo();
        if (el) {
          // 网页 video 正常显示时：测 video 自身
          if (!(el.offsetParent === null || el.style.display === 'none')) {
            const rect = _normRect(el.getBoundingClientRect());
            if (rect && rect.width >= 120 && rect.height >= 120) { state.cachedRect = rect; return rect; }
          }
        }
        // video 已隐藏或测不到：优先缓存，最后回退客户区（纯播放器弹窗铺满）
        return state.cachedRect || _fallbackRect();
      } catch (_) { return state.cachedRect || _fallbackRect(); }
    }

    // v1.57：只把网页播放器容器背景置黑（解决 MPV 与播放器接缝处露灰），
    // 绝不碰整页/列表/导航；关闭时由 restorePlayerContainers() 还原。
    function darkenPlayerContainers(v) {
      try {
        const el = v || getMainVideo();
        if (!el) return;
        let node = el.parentElement;
        let depth = 0;
        const touched = [];
        while (node && depth < 4 && node !== document.body && node !== document.documentElement) {
          const cs = window.getComputedStyle(node);
          if (cs && cs.position !== 'static' && node.getBoundingClientRect) {
            const r = node.getBoundingClientRect();
            // 仅当容器基本覆盖视频区（播放器外壳）才置黑，避免误伤布局列/侧栏
            const vr = el.getBoundingClientRect();
            if (r.width >= vr.width * 0.9 && r.height >= vr.height * 0.9 && r.width < window.innerWidth * 0.99) {
              node.__mpvPrevBg = node.style.background || node.style.backgroundColor || '';
              node.style.background = '#000';
              node.style.backgroundColor = '#000';
              touched.push(node);
            }
          }
          node = node.parentElement;
          depth++;
        }
        window.__mpvDarkened = (window.__mpvDarkened || []).concat(touched);
      } catch (_) {}
    }
    function restorePlayerContainers() {
      try {
        const list = window.__mpvDarkened || [];
        list.forEach(n => { try { n.style.background = n.__mpvPrevBg || ''; n.style.backgroundColor = n.__mpvPrevBg || ''; } catch (_) {} });
        window.__mpvDarkened = [];
        const b = document.getElementById('fnos-embed-black');
        if (b) b.remove();
      } catch (_) {}
    }

    // v4.0.27：MPV 起播失败提示。用 shadow DOM 装，避免被页面样式（及我们自己的暗色规则）污染。
    // 目的很单纯：以前失败是"静默的一直加载中"，现在至少能看到失败原因（HTTP 状态码）。
    let __mpvFailAt27 = 0;
    function showMpvFailTip27(info) {
      try {
        if (Date.now() - __mpvFailAt27 < 4000) return;   // 连续失败只提示一次
        __mpvFailAt27 = Date.now();
        const st = Number(info && info.httpStatus) || 0;
        const reason = String((info && info.reason) || '');
        const text = st
          ? 'MPV 播放失败：服务端返回 HTTP ' + st + '（可能是播放签名失效或该片未转码），已切回网页播放器'
          : ('MPV 播放失败：' + (reason || '未知原因') + '，已切回网页播放器');
        const old = document.getElementById('fnos-mpv-fail27');
        if (old) old.remove();
        const host = document.createElement('div');
        host.id = 'fnos-mpv-fail27';
        host.style.cssText = 'position:fixed;z-index:2147483000;left:50%;top:14%;transform:translateX(-50%);' +
          'pointer-events:none;';
        const sr = host.attachShadow ? host.attachShadow({ mode: 'open' }) : null;
        const box = document.createElement('div');
        box.style.cssText = 'max-width:min(560px,86vw);padding:12px 18px;border-radius:12px;' +
          'background:rgba(24,26,32,.94);color:#fff;font:14px/1.5 "Microsoft YaHei",system-ui,sans-serif;' +
          'box-shadow:0 8px 28px rgba(0,0,0,.45);border:1px solid rgba(255,255,255,.14);';
        box.textContent = text;
        (sr || host).appendChild(box);
        (document.body || document.documentElement).appendChild(host);
        setTimeout(() => { try { host.remove(); } catch (_) {} }, 7000);
      } catch (_) {}
    }

    // v4.0.27：影视入口守卫——「记住播放进度」关闭时，打开影视必须是主页。
    // 主进程已经不再把影视入口指向 /v/video/<guid>（见 appwin.trim-media.entry），
    // 但影视前端自己还会按服务端「继续观看」直接跳播放页，这里兜住这一跳。
    // 只在"从 /v 裸入口进来"的这一轮生效、最多回弹 2 次、且 2s 内有用户交互一律放行
    //（用户自己点某部片子不能被弹回主页）。
    let __trimGuardOn27 = false;
    function startTrimGuard27() {
      try {
        if (__trimGuardOn27) return;
        if (state.mpvResume !== false) return;
        if (!/^\/v\/?$/.test(String(location.pathname || ''))) return;
        __trimGuardOn27 = true;
        let bounced = 0;
        let lastUserAt = Date.now();
        const mark = () => { lastUserAt = Date.now(); };
        try { ['pointerdown', 'keydown', 'wheel', 'touchstart'].forEach((ev) => window.addEventListener(ev, mark, true)); } catch (_) {}
        const check = () => {
          try {
            if (bounced >= 2) return;
            const p = String(location.pathname || '');
            if (!/^\/v\/video\//.test(p)) return;
            if (Date.now() - lastUserAt < 2000) return;   // 用户自己点的 → 放行
            bounced++;
            history.replaceState(history.state, '', '/v');
            try { window.dispatchEvent(new PopStateEvent('popstate')); } catch (_) {}
            log('trim.guard', { from: p.slice(0, 70), n: bounced });
          } catch (_) {}
        };
        const iv = setInterval(check, 350);
        setTimeout(() => { try { clearInterval(iv); } catch (_) {} }, 20000);
        try { window.addEventListener('popstate', check); } catch (_) {}
        log('trim.guard.arm', { path: String(location.pathname || '') });
      } catch (_) {}
    }

    let lastRectKey = '';
    function reportRect() {
      try {
        if (!state.handled) return; // 仅在已接管后跟随，避免干扰
        const rect = getMainVideoRect();
        if (!rect) return;
        const key = `${rect.x},${rect.y},${rect.width},${rect.height}`;
        if (key !== lastRectKey) { lastRectKey = key; ipcRenderer.send('mpv:embed-rect', rect); }
      } catch (_) {}
    }
    function startRectLoop() {
      if (startRectLoop._on) return; startRectLoop._on = true;
      setInterval(reportRect, 500);
      window.addEventListener('resize', reportRect);
      // v2.24.5：宿主过渡期（最大化/全屏/缩放）请求密集上报。
      // 背景：页面布局是 CSS 过渡出来的，MutationObserver 感知不到，只能靠上面的 500ms 定时器兜底，
      // 于是宿主过渡结束后 mpv 还要再等最多半秒才拿到真实视频区，表现为"画面慢半拍再跳一下"。
      // 收到 burst 指令后 30ms 报一次，持续 host 给的时长（最长 1.5s）。
      try {
        ipcRenderer.on('mpv:rect-burst', (_e, ms) => {
          const span = Math.max(200, Math.min(2000, Number(ms) || 700));
          const until = Date.now() + span;
          log('embed.burst', { ms: span });
          if (startRectLoop._burst) { clearInterval(startRectLoop._burst); startRectLoop._burst = null; }
          let tick = 0;
          let same = 0;
          startRectLoop._burst = setInterval(() => {
            if (Date.now() > until) {
              clearInterval(startRectLoop._burst);
              startRectLoop._burst = null;
              return;
            }
            tick++;
            reportRect();
            // v2.24.7（用户反馈'直播切全屏 MPV 窗口越来越小，切得越多越小'）——
            // v2.24.6 在矩形连续无变化时补发合成 resize 催页面重排，实测这是缩小循环的元凶：
            // 直播页每收到一次 resize 就重算播放器容器，累计漂移 → 上报的视频区一次比一次小
            // （日志实录 1619x943→1241x789→797x693→786x638，1.4s 内连降三档）。
            // 且催重排对 settle 毫无帮助（180ms vs 之前 158ms 反而更慢）。这里彻底移除。
          }, 25);
        });
      } catch (_) {}
      try {
        const mo2 = new MutationObserver(() => reportRect());
        mo2.observe(document.documentElement || document, { childList: true, subtree: true, attributes: true });
      } catch (_) {}
    }

    // 智能提取真实媒体名：播放页 document.title 常是固定的"飞牛影视"，需要从页面
    // 标题节点/og 标签/直播间信息里找真正的影片/频道名，供 mpv force-media-title 与字幕/弹幕匹配。
    function pickMediaTitle(isLive) {
      const clean = (s) => String(s || '')
        .replace(/\s+/g, ' ').trim()
        .replace(/\s*[-_|–—·]\s*(飞牛影视|飞牛|fnos|FNOS).*$/i, '')
        .trim();
      const isGood = (s) => {
        if (!s) return false;
        const t = clean(s);
        if (t.length < 2 || t.length > 80) return false;
        if (/^(飞牛影视|飞牛|fnos|FNOS|登录|首页|加载中|loading)$/i.test(t)) return false;
        return true;
      };
      // 0) 最高优先：从飞牛业务接口（play/info、stream/list、media 详情、直播频道）响应里抓到的真实片名
      if (isGood(state.mediaTitle)) return clean(state.mediaTitle);
      // 1) Open Graph / meta 标题
      try {
        const og = document.querySelector('meta[property="og:title"],meta[name="twitter:title"],meta[itemprop="name"]');
        const v = og && (og.getAttribute('content') || og.getAttribute('value'));
        if (isGood(v)) return clean(v);
      } catch (_) {}
      // 2) 直播页：常见频道名容器（兼容不同站点 class 命名）
      if (isLive) {
        try {
          const liveSel = ['.channel-name', '.live-title', '.room-name', '.player-title',
            '[class*="channel"] [class*="name"]', '[class*="live"] [class*="title"]',
            '[class*="channel-name"]', '[class*="channelName"]', 'h1'];
          for (const sel of liveSel) {
            const el = document.querySelector(sel);
            const t = el && (el.getAttribute('title') || el.getAttribute('aria-label') || el.innerText || el.textContent);
            if (isGood(t)) return clean(t);
          }
        } catch (_) {}
      }
      // 3) 点播：详情/播放页主标题节点
      try {
        const sels = ['h1.detail-title', 'h1.video-title', 'h1.play-title', '.detail-title',
          '.video-info .title', '.player-title', '[class*="detail"] h1', '[class*="player"] h1',
          '[class*="videoTitle"]', '[class*="video-title"]', '[class*="mediaTitle"]', '[class*="media-title"]',
          '[class*="title"][class*="main"]', '[class*="title"][class*="name"]', 'h1'];
        for (const sel of sels) {
          const el = document.querySelector(sel);
          const t = el && (el.getAttribute('title') || el.getAttribute('aria-label') || el.innerText || el.textContent);
          if (isGood(t)) return clean(t);
        }
      } catch (_) {}
      // 3.5) 兜底扫描：在 <video>/播放器容器附近找最短的可见标题文本节点（排除按钮/菜单文案）
      try {
        const BAD = /^(播放|暂停|全屏|音量|选集|详情|更多|登录|首页|返回|下一集|上一集|倍速|弹幕|设置|缓存|下载|收藏|分享|清晰度|秒)$/;
        const cand = [];
        document.querySelectorAll('h1,h2,h3,[class*="title"],[class*="name"],[class*="Title"],[class*="Name"]').forEach(el => {
          try {
            const t = (el.getAttribute('title') || el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
            if (!isGood(t)) return;
            if (BAD.test(t)) return;
            // 只取单行短文本（标题），排除长段落/列表容器
            const single = t.split('\n')[0].trim();
            if (single.length < 2 || single.length > 60) return;
            const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
            const visible = !rect || (rect.width > 0 && rect.height > 0);
            if (visible) cand.push(single);
          } catch (_) {}
        });
        if (cand.length) {
          // 取出现的、最短且非站点名的候选（标题通常比导航文案更像片名）
          cand.sort((a, b) => a.length - b.length);
          for (const c of cand) { if (isGood(c) && !/飞牛|fnos/i.test(c)) return clean(c); }
          return clean(cand[0]);
        }
      } catch (_) {}
      // 4) 回退：document.title（去掉站点后缀），再不行才用兜底名
      const dt = clean(document.title);
      if (isGood(dt)) return dt;
      return isLive ? '直播频道' : '飞牛影视';
    }

    // v2.24.6（用户反馈：MPV 一开，网页播放器内容不再加载、但飞牛服务器仍在转码）——
    // 之前只 pause + 隐藏，网页播放器仍持有那路 HLS/转码连接，NAS 侧 ffmpeg 继续转码出片。
    // 这里把 <video> 的 src 彻底摘掉再 load()，浏览器层面真正断开该路拉流，
    // 服务端转码会话因失去消费者而结束；MPV 自己走 media/range 直连原片，不需要转码。
    function hardStopVideo(v) {
      try {
        if (!v) return;
        try { if (!v.paused) v.pause(); } catch (_) {}
        if (!v.__mpvSrcBackup) {
          try { v.__mpvSrcBackup = v.currentSrc || v.getAttribute('src') || ''; } catch (_) {}
        }
        try { v.removeAttribute('src'); } catch (_) {}
        // v2.24.8（用户反馈 3：直播 MSE/blob 流摘 src 无效，网页播放器仍在拉流）——
        // removeAttribute 只清 DOM 属性；hls.js 用 video.src = URL.createObjectURL(ms) 设的
        // blob property 还在，load() 后仍继续拉清单/分片。这里再清 property 与 srcObject 彻底断开。
        try { v.src = ''; } catch (_) {}
        try { v.srcObject = null; } catch (_) {}
        try { v.querySelectorAll('source').forEach(s => { try { s.remove(); } catch (_) {} }); } catch (_) {}
        try { v.load(); } catch (_) {}
        // v2.24.7：记下断流证据（备份的原地址 + 断流后网络状态）。
        // 之后 5s 的 mpv.transcode.stat 若不再增长，就说明 NAS 那路转码已停。
        try {
          log('embed.pagestop.src', {
            backup: String(v.__mpvSrcBackup || v.currentSrc || '').slice(0, 150),
            networkState: v.networkState, readyState: v.readyState
          });
        } catch (_) {}
      } catch (_) {}
    }

    // MPV 播放期间守住"网页播放器不重新拉流"：部分播放器 error 后会自动重试/重建 src
    function startPageStopWatch() {
      try {
        if (state.pageStopTimer) return;
        let n = 0;
        state.pageStopTimer = setInterval(() => {
          try {
            n++;
            if (!state.handled || n > 40) { clearInterval(state.pageStopTimer); state.pageStopTimer = null; return; }
            document.querySelectorAll('video').forEach(v => {
              try {
                const src = v.getAttribute('src') || '';
                if (src || (v.currentSrc && !v.paused)) {
                  log('embed.pagestop.retry', { src: String(src).slice(0, 100) });
                  hardStopVideo(v);
                }
              } catch (_) {}
            });
          } catch (_) {}
        }, 500);
        if (state.pageStopTimer.unref) state.pageStopTimer.unref();
      } catch (_) {}
    }

    async function triggerEmbed(v, reason) {
      if (state.handled || state.resolving) return;
      // v2.24.7：设置里关掉 MPV / 用户刚主动关窗（同一条目）→ 不做自动接管。
      // 唯一例外是用户自己从菜单要求'用 MPV 播放'（reason='menu'）。
      try {
        if (String(reason || '') !== 'menu') {
          if (state.mpvEnabled === false) { log('embed.suppress.disabled', { reason: String(reason || '') }); return; }
          if (state.mpvClosedAt && (Date.now() - state.mpvClosedAt) < 180000 &&
              String(state.itemGuid || '') === String(state.mpvClosedGuid || '')) {
            log('embed.suppress.userclosed', { reason: String(reason || '') });
            return;
          }
        }
      } catch (_) {}
      // v1.58：在接管前先用【可见的 video】定位播放器容器并缓存，接管后 video 会被隐藏，
      // 之后用该容器实测矩形定位 MPV，保证"内嵌在播放器区"而不是铺满整窗（列表/侧栏保留）。
      try {
        const mainV = v || getMainVideo();
        if (mainV) {
          const box = findPlayerBox(mainV);
          if (box) { state.playerBox = box; state.cachedRect = _normRect(box.getBoundingClientRect()) || state.cachedRect; }
        }
      } catch (_) {}
      // 视频区坐标：优先播放器容器/video；拿不到时才用铺满内容区的兜底矩形
      let rect = getMainVideoRect(v);
      if (!rect) {
        rect = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
        log('embed.fallbackrect', { reason: reason || '' });
      } else {
        let of = '', vw = 0, vh = 0;
        try {
          const m = getMainVideo();
          if (m) {
            of = (window.getComputedStyle(m).objectFit) || '';
            vw = m.videoWidth || 0; vh = m.videoHeight || 0;
          }
        } catch (_) {}
        log('embed.rect', { rect: JSON.stringify(rect), reason: reason || '', hasBox: !!state.playerBox, objectFit: of, videoW: vw, videoH: vh });
      }
      // v2.24.7（用户需求4：判断飞牛服务器是否还在转码）——接管前记下网页播放器自己的流地址：
      // 网页端走转码网关 http://<nas>:34500/play/<hash>.m3u8（+ .ts 分片）说明在转码；
      // MPV 走 /v/api/v1/media/range/<media_guid> 原片直连、不触发转码。
      try {
        const m0 = getMainVideo();
        const ps = String((m0 && (m0.currentSrc || m0.getAttribute('src'))) || '');
        log('embed.page.stream', {
          src: ps.slice(0, 170),
          transcode: /\/play\//i.test(ps) || /\.m3u8(\?|$)/i.test(ps),
          readyState: m0 ? m0.readyState : -1,
          networkState: m0 ? m0.networkState : -1,
          paused: m0 ? !!m0.paused : null,
          videos: document.querySelectorAll('video').length
        });
      } catch (_) {}
      state.resolving = true;
      startRectLoop();
      readTokenFromStorage();
      if (!state.itemGuid) state.itemGuid = guidFromPath();
      log('embed.start', { reason: reason || 'video-error', itemGuid: state.itemGuid, path: location.pathname, hasToken: !!state.token });
      const direct = await resolveDirectUrl();
      state.resolving = false;
      if (!direct || !direct.url) {
        log('embed.nourl', { itemGuid: state.itemGuid });
        return; // 拿不到直链则不接管（网页可能本就能播）
      }
      state.handled = true;
      // 接管成功：暂停并隐藏网页 <video>，避免与 MPV 画面重叠造成"画面抖动/双画面"。
      // 恢复由 mpv:embed-closed 时统一处理。
      try {
        const all = document.querySelectorAll('video');
        all.forEach(v => {
          try {
            if (v && !v.paused) v.pause();
            v.__mpvPrevDisplay = v.style.display;
            v.style.display = 'none';
            // v2.24.6：不再只 pause（连接仍被持有 → NAS 继续转码），直接把拉流断掉
            hardStopVideo(v);
          } catch (_) {}
        });
        log('embed.pagestop', { n: all.length });
        startPageStopWatch();
      } catch (_) {}
      // v1.57：【不再注入全屏黑层】。此前的全屏 #fnos-embed-black 会盖住剧集列表、
      // 侧边栏，甚至返回主页后残留导致整页全黑。沉浸黑改由原生 MPV 窗口自身的黑底
      // 提供（MPV 覆盖到的区域即为纯黑，含视频上下的黑边）；网页其余部分保持原样可见。
      // 这里仅把网页播放器所在的【容器】背景置黑（在容器上打标记、关闭时还原），
      // 解决 MPV 与播放器容器接缝处的灰色背景，不影响列表/导航/主页。
      try { darkenPlayerContainers(v); } catch (_) {}
      const wpLive = /\/wp\/(m3u8|flv|live)/i.test(direct.url);
      const isLiveNow = /\/v\/live\//.test(location.pathname) || wpLive || /\.(m3u8|flv)(\?|$)/i.test(direct.url) || /\/play\//i.test(direct.url);
      // v2.23.0：网页没走 play/info（直链来自 mediaGuid hook / 路由 query）时，补一次以读到
      // 服务端记住的观看位置；失败不影响播放（只是本轮读不到网页端进度）
      if (!isLiveNow && state.itemGuid && state.serverTsFor !== state.itemGuid) {
        // 换集/换片先清零，避免上一集的服务端观看位置被误用
        state.serverTs = 0; state.serverDur = 0;
        try { await fetchPlayInfo(state.itemGuid); state.serverTsFor = state.itemGuid; } catch (_) {}
      }
      const payload = {
        url: direct.url,
        mediaGuid: direct.mediaGuid,
        itemGuid: state.itemGuid,
        token: state.token,
        playLink: state.playLink || '',
        origin: state.baseOrigin,
        title: pickMediaTitle(isLiveNow),
        isLive: isLiveNow,
        scope: 'movie',
        source: direct.source,
        // v2.23.0：服务端观看记录（网页端"继续观看"的位置），主进程与本机进度取较新者
        serverTs: Number(state.serverTs) || 0,
        serverDur: Number(state.serverDur) || 0,
        videoGuid: state.videoGuid || '',
        audioGuid: state.audioGuid || '',
        rect
      };
      // v5.1.14（用户工单：影视 MPV 失效）——
      // 之前 mac 走 HTML5 是为了绕开 mpv 不跟随主窗的问题，但用户仍要 MPV（影视画质/硬解）。
      // 改为：mac 上显式 MPV 请求（payload.allowMac）继续走 MPV；HTML5 仅作为 MPV 起不来时的兜底。
      // v5.1.29（用户反馈：影视里用菜单「🎬 用 MPV 嵌入播放」起不来）——
      // 日志实证 `embed.skip.mac-html5`：菜单链路走到这里时 payload.allowMac 为空，被这条 mac 保护
      // 直接跳过。但「菜单点击」本身就是用户的显式意图，必须放行。
      // 判定：reason === 'menu'（菜单/快捷键触发）视为 allowMac。
      if (process.platform === 'darwin' && !(payload && payload.allowMac)
          && String((typeof reason !== 'undefined' && reason) || '') !== 'menu') {
        log('embed.skip.mac-html5', { source: direct.source, isLive: isLiveNow });
        try { restoreVideoDisplay(); } catch (_) {}
        return false;
      }
      // mac 上想用 MPV 时（影视页显式设置或 payload.allowMac），继续走 MPV
      log('embed.invoke', { source: direct.source, url: direct.url.slice(0, 96) });
      try {
        const __r27 = await ipcRenderer.invoke('mpv:embed', Object.assign({}, payload, { allowMac: true }));
        // v4.0.27（用户工单：MPV 加载不上，页面永远停在"加载中"）——
        // 主进程探活或起播被判失败时会回 ok:false。旧版这里直接无视返回值：网页已经把
        // <video> 藏掉、MPV 又没起来，用户看到的就是一直加载。现在把页面还原，并弹一条
        // 明确原因的提示（HTTP 状态码），让失败可见。
        if (__r27 && __r27.ok === false) {
          state.handled = false;
          try { restoreVideoDisplay(); } catch (_) {}
          try { restorePlayerContainers(); } catch (_) {}
          log('embed.reject', { reason: __r27.reason || '', httpStatus: __r27.httpStatus || 0 });
          try { showMpvFailTip27(__r27); } catch (_) {}
          return;
        }
        // 首次接管时飞牛详情/playinfo 接口可能尚未返回，片名先取到兜底名。
        // 接管后轮询重查，一旦拿到真实片名即实时推送给 MPV 更新标题/字幕/弹幕匹配。
        state.lastTitle = payload.title;
        scheduleTitleRefresh(isLiveNow);
      }
      catch (e) { state.handled = false; log('embed.invoke.err', { err: String(e && e.message || e) }); }
    }

    // 片名异步就绪后实时更新（解决 MKV 首次打开标题栏/状态栏显示"飞牛影视"）
    function scheduleTitleRefresh(isLive) {
      let tries = 0;
      const tick = () => {
        if (!state.handled) return;          // 已退出接管则停止
        tries++;
        try {
          const t = pickMediaTitle(isLive);
          const valid = t && !/^(飞牛影视|飞牛nas|直播频道|fnos)$/i.test(String(t).trim()) && String(t).trim().length >= 2;
          if (valid && t !== state.lastTitle) {
            state.lastTitle = t;
            log('embed.title.update', { title: t });
            ipcRenderer.invoke('mpv:update-title', { title: t }).catch(() => {});
          }
        } catch (_) {}
        if (tries < 8) setTimeout(tick, 1000);
      };
      setTimeout(tick, 900);
    }

    function restoreVideoDisplay() {
      try {
        state.playerBox = null; state.cachedRect = null; lastRectKey = '';
        try { if (state.pageStopTimer) { clearInterval(state.pageStopTimer); state.pageStopTimer = null; } } catch (_) {}
        document.querySelectorAll('video').forEach(v => {
          try {
            if (typeof v.__mpvPrevDisplay !== 'undefined') { v.style.display = v.__mpvPrevDisplay; v.__mpvPrevDisplay = undefined; }
            else { v.style.display = ''; }
            // v2.24.6：接管时摘掉的 src 还回去，关掉 MPV 后网页端仍可自己播
            if (v.__mpvSrcBackup) {
              const b = v.__mpvSrcBackup; v.__mpvSrcBackup = '';
              try { if (!v.getAttribute('src')) { v.setAttribute('src', b); v.load(); } } catch (_) {}
            }
          } catch (_) {}
        });
      } catch (_) {}
    }

    function isUnsupported(v) {
      try {
        if (v.error && v.error.code === 4) return true;   // MEDIA_ERR_SRC_NOT_SUPPORTED（HEVC/10bit/MKV 常见）
        if (v.networkState === 3 && v.readyState === 0) return true; // NETWORK_NO_SOURCE
      } catch (_) {}
      return false;
    }

    // ============ v2.20.0：剧集导航（上一集 / 下一集 / 自动连播）============
    // 飞牛影视播放页是单文件播放（mpv playlist 只有 1 项），原生控制条的上一集/下一集
    // 因为 playlist-count==1 恒为灰色。这里把"切集"交回飞牛影视自己完成。
    // v2.20.1 关键修正：数据源改为飞牛影视官方接口
    //   ① GET /v/api/v1/item/<guid>            → 当前条目（含 season/parent guid、episode_number）
    //   ② GET /v/api/v1/episode/list/<season>  → 该季全部集（guid + episode_number）
    //   原来只扫 DOM 的 a[href*="/v/video/"]，而站点剧集页实际是 /v/tv/episode/<guid>，
    //   导致 hasPrev/hasNext 恒为 false、控制条按钮永远灰。DOM 扫描降级为兜底。
    const EP_NAV_RX = {
      next: /(下一集|下集|后一集|下一个|next\s*episode|next)/i,
      prev: /(上一集|上集|前一集|上一个|previous\s*episode|prev\s*episode|previous|prev)/i
    };
    const EP_ITEM_RX = /\/(?:v\/)?(?:tv\/episode|tv\/season|video|movie|other|folder)\/([0-9a-fA-F]{16,40})(?:[/?#]|$)/;
    let __lastAbilityKey = '';
    let __lastAbilityAt = 0;
    let __domAbilityAt = 0;
    let __domAbility = null;
    const __epSeries = { guid: '', at: 0, list: null, busy: false, curNo: 0, failGuid: '', failAt: 0 };
    let __epPlayInfo = null;   // 最近一次 /v/api/v1/play/info 的原始响应（含剧集上下文时可直接用）

    function elVisible(el) {
      try {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return false;
        const st = window.getComputedStyle(el);
        return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity || 1) > 0.05;
      } catch (_) { return false; }
    }

    // 找"下一集/上一集"按钮：看 aria-label / title / 文本，文本须短（排除整段介绍）
    function findEpisodeButton(dir) {
      const rx = EP_NAV_RX[dir];
      if (!rx) return null;
      const out = [];
      try {
        const nodes = document.querySelectorAll('button,[role="button"],a,div,span,i,svg');
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          try {
            const attr = ((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || '')) || '').replace(/\s+/g, ' ').trim();
            const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
            const label = attr || text;
            if (!label || label.length > 12) continue;
            if (!rx.test(label)) continue;
            if (el.disabled === true || (el.getAttribute && el.getAttribute('aria-disabled') === 'true')) continue;
            const clickable = el.closest('button,[role="button"],a') || el;
            if (!elVisible(clickable)) continue;
            out.push(clickable);
          } catch (_) {}
        }
      } catch (_) {}
      if (!out.length) return null;
      out.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
      return out[0];
    }

    function epIsHex(v) {
      return typeof v === 'string' && /^[0-9a-fA-F]{16,40}$/.test(v);
    }

    // 在接口返回里递归找"元素为对象且能取到 guid + 集号"的数组（字段命名不稳定，做宽松匹配）
    function epFindSeries(obj, depth) {
      if (!obj || depth > 6) return null;
      if (Array.isArray(obj)) {
        const mapped = [];
        for (let i = 0; i < obj.length; i++) {
          const it = obj[i];
          if (!it || typeof it !== 'object') continue;
          const g = it.guid || it.item_guid || it.itemGuid || it.media_guid || it.mediaGuid || it.episode_guid;
          if (!epIsHex(g)) continue;
          const rawNo = it.episode_number != null ? it.episode_number
            : (it.episodeNumber != null ? it.episodeNumber
              : (it.episode_no != null ? it.episode_no : it.no));
          const no = Number(rawNo);
          mapped.push({ guid: g, no: isFinite(no) ? no : 0 });
        }
        if (mapped.length >= 2) return mapped;
        for (let i = 0; i < obj.length && i < 60; i++) {
          const r = epFindSeries(obj[i], depth + 1);
          if (r) return r;
        }
        return null;
      }
      if (typeof obj !== 'object') return null;
      for (const k in obj) {
        if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
        const r = epFindSeries(obj[k], depth + 1);
        if (r) return r;
      }
      return null;
    }

    // 从 item 详情里找"所属季"的 guid
    function epSeasonGuidOf(obj, cur) {
      const cands = [];
      const walk = (o, d) => {
        if (!o || d > 6 || typeof o !== 'object') return;
        if (Array.isArray(o)) {
          for (let i = 0; i < o.length && i < 40; i++) walk(o[i], d + 1);
          return;
        }
        for (const k in o) {
          if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
          const v = o[k];
          if (epIsHex(v) && v !== cur) {
            const kl = String(k).toLowerCase();
            if (/season/.test(kl) && !/episode/.test(kl)) cands.push([4, v]);
            else if (/parent/.test(kl)) cands.push([3, v]);
            else if (/^tv/.test(kl)) cands.push([2, v]);
            else if (/collection/.test(kl)) cands.push([1, v]);
          } else if (v && typeof v === 'object') {
            walk(v, d + 1);
          }
        }
      };
      walk(obj, 0);
      if (!cands.length) return '';
      cands.sort((a, b) => b[0] - a[0]);
      return cands[0][1];
    }

    // 飞牛影视业务接口要 Authx 签名（否则 {"code":5000,"msg":"invalid sign"}）
    // 签名算法与客户端取流完全一致：genAuthx(path, body)，GET 传 undefined。
    function epApiGet(path) {
      try {
        const headers = { 'Accept': 'application/json' };
        try { const ax = genAuthx(path, undefined); if (ax) headers['Authx'] = ax; } catch (_) {}
        return fetch(state.baseOrigin + path, { credentials: 'include', headers: headers })
          .then(r => (r && r.ok) ? r.json() : null)
          .catch(() => null);
      } catch (_) { return Promise.resolve(null); }
    }

    // 拉取当前集的整季序列；结果缓存 60s，避免每次上报都打接口
    function epFetchSeries(guid, done) {
      const now = Date.now();
      if (__epSeries.guid === guid && __epSeries.list && now - __epSeries.at < 60000) {
        try { done(__epSeries.list); } catch (_) {}
        return;
      }
      if (__epSeries.busy) return;
      // 失败退避 30s：非剧集片源必然拿不到列表，别跟着 1.2s 上报节流反复打接口
      if (__epSeries.failGuid === guid && now - __epSeries.failAt < 30000) { try { done(null); } catch (_) {} return; }
      __epSeries.busy = true;
      let finished = false;
      const fin = (list) => {
        if (finished) return;
        finished = true;
        __epSeries.busy = false;
        if (!list) { __epSeries.failGuid = guid; __epSeries.failAt = Date.now(); }
        try { done(list); } catch (_) {}
      };
      let curNo = 0;
      // 收下候选剧集数组：必须含当前集且至少 2 集，才认为有效
      const accept = (list, src) => {
        if (!list || list.length < 2) {
          log('epnav.api.reject', { src: src, n: list ? list.length : 0 });
          return false;
        }
        list.sort((a, b) => a.no - b.no);
        const hasCur = list.some(it => it.guid === guid);
        log('epnav.api.list', { src: src, n: list.length, hasCur: hasCur });
        if (!hasCur) return false;
        __epSeries.guid = guid;
        __epSeries.at = Date.now();
        __epSeries.list = list;
        __epSeries.curNo = curNo;
        fin(list);
        return true;
      };
      // 0) 播放信息接口（取流时已调用过）若本身带整季剧集，直接用，省两次请求
      if (__epPlayInfo && accept(epFindSeries(__epPlayInfo, 0), 'playinfo')) return;
      epApiGet('/v/api/v1/item/' + guid).then(item => {
        const obj = (item && (item.data || item)) || null;
        const itemSeason = obj ? epSeasonGuidOf(obj, guid) : '';
        const domSeason = itemSeason ? '' : epDomSeasonGuid();
        const seasonGuid = itemSeason || domSeason;
        try {
          if (obj) {
            const n = obj.episode_number != null ? obj.episode_number : obj.episodeNumber;
            curNo = Number(n) || 0;
          }
        } catch (_) {}
        log('epnav.api.item', {
          ok: !!obj, code: item && item.code, itemSeason: itemSeason || '',
          domSeason: domSeason || '', curNo: curNo,
          keys: obj ? Object.keys(obj).slice(0, 12) : []
        });
        // 详情接口本身若内联了整季剧集，直接采用，省一次请求
        const inline = obj ? epFindSeries(obj, 0) : null;
        if (accept(inline, 'inline')) return;
        if (!seasonGuid) { fin(null); return; }
        epApiGet('/v/api/v1/episode/list/' + seasonGuid).then(res => {
          if (accept(epFindSeries(res, 0), 'episode-list')) return;
          // episode/list 打不开（season guid 可能传成了 tv guid）→ 退到 season/list 取第一个季再试一次
          epApiGet('/v/api/v1/season/list/' + seasonGuid).then(sres => {
            const seasons = epFindSeries(sres, 0);
            log('epnav.api.seasons', { n: seasons ? seasons.length : 0 });
            if (!seasons || !seasons.length) { fin(null); return; }
            const sg = seasons[0].guid;
            epApiGet('/v/api/v1/episode/list/' + sg).then(res2 => {
              if (accept(epFindSeries(res2, 0), 'episode-list-2')) return;
              fin(null);
            }).catch(() => fin(null));
          }).catch(() => fin(null));
        }).catch(() => fin(null));
      }).catch(() => fin(null));
    }

    // 页面上的「剧集/季」链接 → 拿到 season guid（详情接口拿不到季时用它兜底）
    function epDomSeasonGuid() {
      try {
        const as = document.querySelectorAll('a[href*="/v/tv/"]');
        let season = '', tv = '';
        for (let i = 0; i < as.length; i++) {
          const h = as[i].getAttribute('href') || '';
          let m = /\/v\/tv\/season\/([0-9a-fA-F]{16,40})/.exec(h);
          if (m) { season = m[1]; break; }
          m = /\/v\/tv\/([0-9a-fA-F]{16,40})/.exec(h);
          if (m && !tv) tv = m[1];
        }
        return season || tv;
      } catch (_) { return ''; }
    }

    // 兜底 1：页面内剧集链接（/v/video/、/v/tv/episode/、/v/movie/ 等）
    function collectEpisodeItems() {
      const list = [];
      const seen = new Set();
      try {
        const anchors = document.querySelectorAll('a[href]');
        for (let i = 0; i < anchors.length; i++) {
          const a = anchors[i];
          const href = a.getAttribute('href') || '';
          const m = EP_ITEM_RX.exec(href);
          if (!m) continue;
          const guid = m[1];
          if (seen.has(guid)) continue;
          seen.add(guid);
          list.push({ guid: guid, el: a, href: href, no: 0, active: false });
        }
      } catch (_) {}
      if (list.length > 1) return list;
      return collectEpisodeByText();
    }

    // 兜底 2：没有 href 的纯按钮选集列表（"第1集 / 第2集 …"），按同一父容器成组
    function collectEpisodeByText() {
      const out = [];
      try {
        const rx = /^(?:第\s*)?(\d{1,4})(?:\s*[集话話期])?$/;
        const nodes = document.querySelectorAll('button,[role="button"],a,li,div,span');
        const byParent = new Map();
        for (let i = 0; i < nodes.length; i++) {
          const el = nodes[i];
          const t = (el.innerText || el.textContent || '').replace(/\s+/g, '');
          if (!t || t.length > 6) continue;
          const m = rx.exec(t);
          if (!m) continue;
          if (!elVisible(el)) continue;
          const p = el.parentElement;
          if (!p) continue;
          if (!byParent.has(p)) byParent.set(p, []);
          byParent.get(p).push({ no: Number(m[1]), el: el });
        }
        let best = null;
        byParent.forEach(v => { if (!best || v.length > best.length) best = v; });
        if (!best || best.length < 2) return [];
        best.sort((a, b) => a.no - b.no);
        const seen = new Set();
        best.forEach(it => {
          const key = String(it.no);
          if (seen.has(key)) return;
          seen.add(key);
          let active = false;
          try {
            const cl = (it.el.className || '') + '';
            active = /(^|\s)(active|selected|current|on)(\s|$)/.test(cl)
              || it.el.getAttribute('aria-current') != null
              || it.el.getAttribute('aria-selected') === 'true';
          } catch (_) {}
          out.push({ guid: '', el: it.el, href: '', no: it.no, active: active });
        });
      } catch (_) {}
      return out;
    }

    function currentEpisodeGuid() {
      try {
        const g = state.itemGuid || guidFromPath() || '';
        if (g) return g;
        const m = EP_ITEM_RX.exec(location.pathname || '');
        return m ? m[1] : '';
      } catch (_) { return ''; }
    }

    function episodeAbility() {
      const cur = currentEpisodeGuid();
      // 1) 接口序列（最可靠，不依赖页面是否渲染出选集面板）
      const api = __epSeries.list;
      if (api && api.length > 1) {
        const i = api.findIndex(it => it.guid === cur);
        if (i >= 0) {
          return { hasPrev: i > 0, hasNext: i < api.length - 1, source: 'api', total: api.length, index: i };
        }
      }
      // 2) 页面自带的「上一集/下一集」按钮或选集面板（15s 缓存，避免每次上报都全页遍历）
      const now = Date.now();
      if (!__domAbility || now - __domAbilityAt > 15000) {
        __domAbilityAt = now;
        __domAbility = scanDomAbility(cur);
      }
      return __domAbility;
    }

    function scanDomAbility(cur) {
      const none = { hasPrev: false, hasNext: false, source: '', total: 0, index: -1 };
      try {
        const btnNext = findEpisodeButton('next');
        const btnPrev = findEpisodeButton('prev');
        if (btnNext || btnPrev) {
          return { hasPrev: !!btnPrev, hasNext: !!btnNext, source: 'button', total: 0, index: -1 };
        }
        const list = collectEpisodeItems();
        if (list.length > 1) {
          const idx = list.findIndex(it => (it.guid && it.guid === cur) || (it.active === true) || (it.no && it.no === __epSeries.curNo));
          if (idx >= 0) {
            return { hasPrev: idx > 0, hasNext: idx < list.length - 1, source: 'list', total: list.length, index: idx };
          }
        }
      } catch (_) {}
      return none;
    }

    // 整页导航：先让主进程收起当前 MPV 嵌入窗，再跳转（否则旧窗口残留 + 新页面再嵌一次=双窗）
    function epNavigate(url) {
        if (!url) return false;
        try {
            const p = ipcRenderer.invoke('mpv:embed-close');
            if (p && p.catch) p.catch(() => {});
        } catch (_) {}
        setTimeout(() => { try { location.href = url; } catch (_) {} }, 60);
        return true;
    }

    // 跨页续播标记：网页切集是整页跳转，preload 的运行时状态会丢，这里用 sessionStorage 续上
    function epMarkContinue() {
      try { sessionStorage.setItem('__fnosMpvContinue', '1'); } catch (_) {}
    }

    function goEpisode(dir) {
      const d = dir === 'prev' ? 'prev' : 'next';
      if (!isVideoRoute()) { log('epnav.skip.route', { dir: d, path: location.pathname }); return false; }
      const ab = episodeAbility();
      if ((d === 'next' && !ab.hasNext) || (d === 'prev' && !ab.hasPrev)) {
        log('epnav.none', { dir: d, hasPrev: ab.hasPrev, hasNext: ab.hasNext, source: ab.source, total: ab.total });
        return false;
      }
      state.mpvAlways = true;
      state.epSwitchAt = Date.now();
      epMarkContinue();
      // 1) 接口序列 → 直接用 guid 跳转播放页（最可靠）
      if (ab.source === 'api' && __epSeries.list) {
        const list = __epSeries.list;
        const i = list.findIndex(it => it.guid === currentEpisodeGuid());
        const target = i >= 0 ? list[d === 'next' ? i + 1 : i - 1] : null;
        if (target) {
          log('epnav.api.jump', { dir: d, guid: target.guid, no: target.no, index: i, total: list.length });
          if (epNavigate('/v/video/' + target.guid)) return true;
        }
      }
      // 2) 站点自己的按钮
      const btn = findEpisodeButton(d);
      if (btn) {
        try {
          btn.click();
          state.epSwitchAt = Date.now();
          log('epnav.click.button', { dir: d, text: String(btn.innerText || '').slice(0, 20) });
          setTimeout(() => {
            try { state.handled = false; state.mediaGuid = ''; state.resolving = false; } catch (_) {}
            try { if (isVideoRoute()) scan(); } catch (_) {}
          }, 600);
          return true;
        } catch (_) {}
      }
      // 3) 页面剧集链接 / 选集按钮
      const list = collectEpisodeItems();
      const cur = currentEpisodeGuid();
      const idx = list.length > 1
        ? list.findIndex(it => (it.guid && it.guid === cur) || (it.active === true) || (it.no && it.no === __epSeries.curNo))
        : -1;
      if (idx >= 0) {
        const target = list[d === 'next' ? idx + 1 : idx - 1];
        if (target) {
          try {
            if (target.el && typeof target.el.click === 'function') {
              target.el.click();
              state.epSwitchAt = Date.now();
              log('epnav.click.link', { dir: d, guid: target.guid, index: idx });
              setTimeout(() => {
                try { state.handled = false; state.mediaGuid = ''; state.resolving = false; } catch (_) {}
                try { if (isVideoRoute()) scan(); } catch (_) {}
              }, 600);
              return true;
            }
          } catch (_) {}
          if (target.href) {
            if (epNavigate(target.href)) {
              log('epnav.href', { dir: d, guid: target.guid, index: idx });
              return true;
            }
          }
        }
      }
      log('epnav.fail', { dir: d, hasPrev: ab.hasPrev, hasNext: ab.hasNext, source: ab.source, total: ab.total, index: idx });
      return false;
    }

    // 把"是否有上一集/下一集"上报主进程 → 写入 mpv user-data → 中文控制条点亮对应按钮
    function reportEpisodeAbility(force) {
      try {
        if (!state.handled) return;
        const now = Date.now();
        if (!force && now - __lastAbilityAt < 1200) return;
        __lastAbilityAt = now;
        const cur = currentEpisodeGuid();
        if (!cur) return;
        const ab = episodeAbility();
        // 接口序列还没拉到时，点火一次；拿到后强制重报（这一步是按钮能否点亮的根因修复）
        if (!ab.hasPrev && !ab.hasNext && !ab.source && !(__epSeries.guid === cur && __epSeries.list)) {
          epFetchSeries(cur, list => {
            if (list) { try { __lastAbilityAt = 0; reportEpisodeAbility(true); } catch (_) {} }
          });
        }
        const key = cur + '|' + (ab.hasPrev ? 1 : 0) + (ab.hasNext ? 1 : 0) + '|' + ab.source;
        if (!force && key === __lastAbilityKey) return;
        __lastAbilityKey = key;
        // v2.20.1：把整季列表一起带给主进程 → 写进 mpv user-data → ☰/右键菜单里可以「选集 ▸」
        let eps = [];
        try {
          if (__epSeries.list && __epSeries.list.length > 1) {
            eps = __epSeries.list.slice(0, 80).map(it => ({ no: it.no, guid: it.guid }));
          }
        } catch (_) {}
        ipcRenderer.send('mpv:episode-ability', {
          itemGuid: cur, hasPrev: ab.hasPrev, hasNext: ab.hasNext,
          total: ab.total, index: ab.index, source: ab.source, episodes: eps
        });
        log('epnav.ability', { hasPrev: ab.hasPrev, hasNext: ab.hasNext, source: ab.source, total: ab.total, index: ab.index });
      } catch (_) {}
    }

    function watch(v) {
      try {
        if (!v || v.__mpvWatched) return;
        v.__mpvWatched = true;
        // v2.20.0：默认用 MPV 播放 → 视频一出现就接管，不再等 error/stalled 判定
        if (state.mpvAlways) {
          const tryAlways = () => {
            try {
              const epWin = state.epSwitchAt && (Date.now() - state.epSwitchAt) < 8000;
              if ((state.handled && !epWin) || state.resolving) return;
              if (!isVideoRoute()) return;
              // v2.24.7：设置关掉 MPV / 用户刚主动关窗 → 不再自动接管
              if (state.mpvEnabled === false) return;
              if (state.mpvClosedAt && (Date.now() - state.mpvClosedAt) < 180000 &&
                  String(state.itemGuid || '') === String(state.mpvClosedGuid || '')) return;
              const m = getMainVideo();
              if (!m) return;
              if (!(m.currentSrc || m.src)) return;
              log('embed.always', { readyState: m.readyState, path: location.pathname });
              triggerEmbed(m, 'always');
            } catch (_) {}
          };
          v.addEventListener('loadedmetadata', tryAlways, true);
          v.addEventListener('playing', tryAlways, true);
          setTimeout(tryAlways, 900);
        }
        const fail = () => { if (isUnsupported(v)) triggerEmbed(v, 'error'); };
        v.addEventListener('error', fail, true);
        v.addEventListener('stalled', () => {
          if (v.readyState === 0 && v.networkState !== 0) setTimeout(fail, 800);
        }, true);
        // v1.48.0：惰性 observer 可能在 <video> 已经报错之后才安装（MKV/HEVC 等浏览器不支持的格式，
        // error 事件在 watch 注册前就已派发）。绑定后立即补判一次当前状态，避免错过自动接管。
        try { if (isUnsupported(v)) { triggerEmbed(v, 'error-late'); return; } } catch (_) {}
        // 起播后长时间无画面（有 src 但一直没有视频尺寸/进度）才判定为不支持。
        // 关键：播放页 URL 自带 media_guid 且网页正在缓冲（readyState 增长中）时不接管，
        // 避免把"正在加载/可正常播放"的普通视频误判为失败而双开 MPV 造成画面抖动。
        setTimeout(() => {
          try {
            if (state.handled) return;
            const qmg = mediaGuidFromQuery();
            // 有 media_guid 通常是转码/MP4 可播流，除非明确 error(4)，否则不自动接管
            if (qmg && !(v.error && v.error.code === 4)) { log('embed.skip.stuck.hasMediaGuid', {}); return; }
            if (v.src && (v.readyState === 0 || v.readyState === 1) && v.videoWidth === 0) {
              triggerEmbed(v, 'stuck');
            }
          } catch (_) {}
        }, 9000);
      } catch (_) {}
    }
    function scan() { try { document.querySelectorAll('video').forEach(watch); } catch (_) {} }

    // MutationObserver 高频回调节流：文件列表/重前端应用 DOM 变更极频繁，
    // 若每次变更都全量 scan() 会持续占满主线程。用 rAF + 时间窗合并，最多每 400ms 扫一次，
    // 且仅在视频页才扫描 <video>。
    let __scanQueued = false;
    let __lastScanAt = 0;
    function scheduleScan() {
      if (__scanQueued) return;
      __scanQueued = true;
      const delay = Math.max(0, 400 - (Date.now() - __lastScanAt));
      setTimeout(() => {
        __scanQueued = false;
        __lastScanAt = Date.now();
        try { if (isVideoRoute() && !state.handled) scan(); } catch (_) {}
      }, delay);
    }

    const boot = () => {
      // v1.47.0 性能策略：
      //  - fetch/XHR 钩子始终安装（极轻量：仅在请求发生时做字符串匹配，无 DOM 查询、无定时器），
      //    保证飞牛影视播放页无论什么路由都能被接管，零回归风险。
      //  - 真正的性能大头是 subtree MutationObserver + 全量 querySelectorAll('video')。
      //    它改为【惰性安装】：只有当 fetch/XHR 命中飞牛播放接口（/v/api/v1/... stream/media/play、
      //    wp 转码网关等），或页面确实出现 <video> 时才启动；文件管理、相册、设置、第三方大型 FPK
      //    应用不会触发这些接口，因而永不启动 MutationObserver，彻底消除列表/重前端应用卡顿。
      try {
        readTokenFromStorage();
        state.itemGuid = guidFromPath();
        try { __mpvRefreshFn = refreshMpvMedia; } catch (_) {}
        try { __mpvProgressFn = reportPlayRecord; } catch (_) {}
        try { hookFetch(); } catch (_) {}
        try { hookXHR(); } catch (_) {}
        // 标记“视频活动”：由网络钩子命中播放接口时调用，惰性安装 DOM 监听。
        __onVideoActivity = () => { installDomObserver(); };
        // 页面若已存在 video（极少见的非接口驱动场景），也惰性启动。
        try {
          const wrapHistory = (name) => {
            const orig = history[name];
            if (typeof orig !== 'function' || orig.__mpvWrapped) return;
            history[name] = function () {
              const r = orig.apply(this, arguments);
              try { state.itemGuid = guidFromPath(); state.handled = false; state.mediaGuid = ''; } catch (_) {}
              return r;
            };
            history[name].__mpvWrapped = true;
          };
          wrapHistory('pushState');
          wrapHistory('replaceState');
          window.addEventListener('popstate', () => { try { state.itemGuid = guidFromPath(); state.handled = false; state.mediaGuid = ''; } catch (_) {} });
        } catch (_) {}
        // 启动时若已在播放页（DOMContentLoaded 后），尝试一次性轻量探测 video
        if (isVideoRoute()) installDomObserver();
        // v1.50.0：兜底捕获"无播放接口驱动"的视频（如飞牛本地 MKV/HEVC 文件，浏览器原生
        // 不支持、走文件流直链，可能不经过 /v/api/... 接口，导致 MutationObserver 永不安装、
        // <video> 的 error 事件无人监听而无法自动接管）。
        // v1.50.0 性能修正：v1.49 的 probe 只要页面存在任意 <video> 就安装 subtree
        // MutationObserver，而 FNDESK 等重前端 FPK 应用首页常有装饰/背景 <video>，
        // 导致 observer 在非视频应用里持续跑（每次 DOM 变更全量 querySelectorAll('video')），
        // 是"FNDESK 卡顿"的元凶。现加三重门控：
        //   1) 必须是视频/播放/直播路由（isVideoRoute 或直播 /play/ 页），文件管理/相册/
        //      桌面等普通应用一律不装；
        //   2) 存在"主播放视频"（可见且宽>320 高>180，排除小装饰视频）；
        //   3) getElementsByTagName 实时集合 O(1) 判断有无，仅命中时才读 rect。
        // 非视频页 probe 每次只做一次 path 字符串匹配 + 一次 O(1) length 判断，开销可忽略。
        const __isPlayLikeRoute = () => {
          try {
            if (isVideoRoute()) return true;
            const p = location.pathname || '';
            // 直播独立窗口 / 播放页（:34500/play/xxx.m3u8 等）
            if (/\/play\//.test(p) || /\.(m3u8|flv)(\?|$)/i.test(p)) return true;
            return false;
          } catch (_) { return false; }
        };
        // v1.52.0：文档级 capture 阶段 error 监听——媒体 error 不冒泡但可在捕获阶段拦截。
        // MKV/HEVC 原生不支持时 <video> 触发 error(code=4)，即使 MutationObserver 因视频
        // 尚未布局/尺寸不足而没安装，这里也能直接捕获并自动接管。单监听器、零 DOM 扫描，
        // 非播放路由直接 return，对 FNDESK/文件管理等应用零开销。
        window.addEventListener('error', (ev) => {
          try {
            if (!__isPlayLikeRoute()) return;
            const t = ev && ev.target;
            if (t && t.tagName === 'VIDEO') {
              installDomObserver();
              const v = getMainVideo() || t;
              log('video.error.global', { path: location.pathname, code: (t.error && t.error.code) || 0 });
              triggerEmbed(v, 'error-global');
            }
          } catch (_) {}
        }, true);
        const __videoProbe = setInterval(() => {
          try {
            // v1.52.0：已接管 MPV 后，仅在【导航离开播放/直播路由】时关闭嵌入 MPV。
            // 注意：接管后网页 <video> 会被我们隐藏(coverVideo)，不能再用"视频消失"判断，
            // 否则会把刚启动的 mpv 立刻关掉（v1.50/v1.51 的回归）。
            if (state.handled && !__isPlayLikeRoute()) {
              state.handled = false;
              try { ipcRenderer.send('mpv:embed-close'); } catch (_) {}
              try { restoreVideoDisplay(); restorePlayerContainers(); } catch (_) {}
              log('embed.autoclose', { path: location.pathname });
            }
            // v1.52.0：播放/直播路由只要出现 <video>（无论是否已布局、尺寸大小）就安装
            // observer，绑定 error/stalled 监听。MKV 文件刚打开时 video 可能还没尺寸，
            // 之前要求"可见且>320x180"导致漏装、无法自动接管。视频路由本身数量有限，开销安全。
            if (__isPlayLikeRoute() && document.getElementsByTagName('video').length > 0) {
              installDomObserver();
            }
            // v2.20.0：接管期间持续同步剧集导航能力（是否有上一集/下一集）
            if (state.handled) { try { reportEpisodeAbility(false); } catch (_) {} }
          } catch (_) {}
        }, 1000);
        if (__videoProbe.unref) __videoProbe.unref();
        // 菜单/快捷键强制接管：不依赖 DOM 监听是否安装，始终响应（即使页面无 <video> 也按路由解析直链）
        // v5.1.28（真因）：菜单那条链路是主进程 executeJavaScript 派发 DOM 事件，
        // 而 contextIsolation:true 下「主世界派发的事件」到不了 preload 的隔离世界 ——
        // 日志实证：广播 fired 了 wc5，但 preload 里连 embed.menu 都没打印。
        // 这里补一条 IPC 通道（主进程直接 wc.send），100% 送达。
        try {
          ipcRenderer.on('mpv:menu-embed', () => {
            try {
              installDomObserver();
              state.handled = false; state.resolving = false;
              state.itemGuid = state.itemGuid || guidFromPath();
              readTokenFromStorage();
              const v = getMainVideo();
              log('embed.menu', { via: 'ipc', path: location.pathname, itemGuid: state.itemGuid, hasVideo: !!v });
              triggerEmbed(v, 'menu');
            } catch (_) {}
          });
        } catch (_) {}
        window.addEventListener('fnos:mpv-embed', () => {
          try {
            installDomObserver();
            state.handled = false; state.resolving = false;
            state.itemGuid = state.itemGuid || guidFromPath();
            readTokenFromStorage();
            const v = getMainVideo();
            log('embed.menu', { path: location.pathname, itemGuid: state.itemGuid, hasVideo: !!v });
            triggerEmbed(v, 'menu');
          } catch (_) {}
        });
        // v2.24.7（用户反馈'关掉 MPV 播放器会立马又开启'）——
        // 关窗后 main 发 mpv:embed-closed，此前这里立刻恢复 <video> src，页面重新起播 →
        // loadedmetadata/playing 又触发 tryAlways → 0.2~1s 内 MPV 自动重开
        // （日志实录：userclosed 后 0.2~1s 就出现 embed.start reason=always）。
        // 现在区分'用户主动关窗'：置 3 分钟同条目抑制 + 清掉'本集继续用 MPV'会话标记，
        // 恢复网页画面但不再自动接管。
        ipcRenderer.on('mpv:embed-closed', (_e, d) => {
          try {
            const byUser = !!(d && d.byUser);
            if (byUser) {
              state.mpvClosedAt = Date.now();
              state.mpvClosedGuid = String(state.itemGuid || '');
              try { sessionStorage.removeItem('__fnosMpvContinue'); } catch (_) {}
            }
            state.handled = false; state.mediaGuid = '';
            restoreVideoDisplay(); restorePlayerContainers();
            log('embed.closed', { byUser: byUser, guid: String(state.itemGuid || '').slice(0, 40) });
          } catch (_) {}
        });
        // v4.0.27：MPV 起播后被判终态（HTTP 4xx）时，主进程推这条 —— 还原网页播放器并提示原因，
        // 否则网页的 <video> 已被隐藏、MPV 又没画面，屏幕上就是一片"加载中"。
        ipcRenderer.on('mpv:play-failed', (_e, d) => {
          try {
            state.handled = false;
            restoreVideoDisplay(); restorePlayerContainers();
            log('mpv.play-failed', { httpStatus: Number(d && d.httpStatus) || 0 });
            showMpvFailTip27({ httpStatus: Number(d && d.httpStatus) || 0, reason: '流加载失败' });
          } catch (_) {}
        });
        // v2.20.0：读取 MPV 设置（默认用 MPV 播放）
        try {
          ipcRenderer.invoke('mpv:get-settings').then((cfg) => {
            try {
              state.mpvAlways = !!(cfg && cfg.alwaysUse);
              state.mpvEnabled = !(cfg && cfg.enabled === false);
              // v2.20.1：上一集/下一集是整页跳转，用 sessionStorage 把「继续用 MPV 播」带过去，
              //          这样即使没开「默认用 MPV 播放」，切集后新一集也不会掉回网页播放器。
              try {
                if (sessionStorage.getItem('__fnosMpvContinue') === '1') {
                  sessionStorage.removeItem('__fnosMpvContinue');
                  state.mpvAlways = true;
                  state.epSwitchAt = Date.now();
                }
              } catch (_) {}
              state.mpvResume = !(cfg && cfg.resume === false);
              log('mpv.settings', { alwaysUse: state.mpvAlways, enabled: !!(cfg && cfg.enabled), resume: state.mpvResume });
              // v4.0.27：影视入口守卫（「记住播放进度」关闭时不许被自动带进播放页）
              try { if (!state.mpvResume) startTrimGuard27(); } catch (_) {}
              if (state.mpvAlways && __isPlayLikeRoute()) {
                installDomObserver();
                const v = getMainVideo();
                if (v && (v.currentSrc || v.src)) triggerEmbed(v, 'always-boot');
              }
            } catch (_) {}
          }).catch(() => {});
        } catch (_) {}
        // v2.24.7（用户反馈：偏好设置里切换「默认用 MPV 播放」不起作用）——
        // 此前只有页面加载时读一次设置，改完必须重新登录/重开窗口才生效。主进程保存后广播，
        // 这里立即更新本页状态（下一次起播/换集就按新值走）。
        ipcRenderer.on('mpv:settings-changed', (_e, cfg) => {
          try {
            state.mpvAlways = !!(cfg && cfg.alwaysUse);
            state.mpvEnabled = !(cfg && cfg.enabled === false);
            if (state.mpvEnabled === false) { state.mpvClosedAt = 0; state.mpvClosedGuid = ''; }
            // v4.0.27：resume 热生效——刚关掉「记住播放进度」时立刻武装入口守卫
            if (cfg && typeof cfg.resume === 'boolean') {
              state.mpvResume = cfg.resume;
              if (!cfg.resume) { try { startTrimGuard27(); } catch (_) {} }
            }
            log('mpv.settings.live', { alwaysUse: state.mpvAlways, enabled: state.mpvEnabled, resume: state.mpvResume });
          } catch (_) {}
        });
        // v2.20.1：MPV 菜单里直接选「第 N 集」→ 跳到对应 item guid
        ipcRenderer.on('mpv:episode-goto', (_e, d) => {
          try {
            const g = d && d.guid;
            if (!g || !/^[0-9a-fA-F]{16,40}$/.test(String(g))) return;
            state.mpvAlways = true;
            state.epSwitchAt = Date.now();
            epMarkContinue();
            log('epnav.goto', { guid: String(g) });
            epNavigate('/v/video/' + g);
          } catch (err) { log('epnav.goto.err', { err: String(err && err.message || err) }); }
        });
        // v2.20.0：MPV 控制条「上一集 / 下一集 / 自动连播」→ 网页内切集
        ipcRenderer.on('mpv:episode-nav', (_e, d) => {
          try {
            const dir = (d && d.dir) === 'prev' ? 'prev' : 'next';
            log('epnav.recv', { dir, auto: !!(d && d.auto) });
            goEpisode(dir);
          } catch (err) { log('epnav.recv.err', { err: String(err && err.message || err) }); }
        });
        log('preload.boot', { path: location.pathname });
      } catch (_) {}
    };

    // 惰性安装 MutationObserver + 首次 scan（仅检测到视频活动时执行一次）
    function installDomObserver() {
      if (__installed) return;
      __installed = true;
      try {
        scan();
        const mo = new MutationObserver(() => { scheduleScan(); const g = guidFromPath(); if (g && g !== state.itemGuid) { state.itemGuid = g; state.handled = false; state.mediaGuid = ''; } });
        mo.observe(document.documentElement || document, { childList: true, subtree: true });
        // 路由变化（SPA）重置：pushState/replaceState 已在 boot 中统一包裹，这里不重复包裹。
      } catch (_) {}
      log('dom.observer.installed', { path: location.pathname });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();

    // v1.50.0：运行期卡顿诊断（所有窗口轻量开启，零 DOM 扫描、无定时器轮询）。
    // 用 PerformanceObserver 监听 longtask（主线程单次阻塞 >120ms），上报到诊断日志，
    // 便于判断 FNDESK 等应用卡顿是"页面自身主线程长任务"还是"客户端/mpv 侧"造成。
    // PerformanceObserver 回调只在真有长任务时触发，空闲时零开销。
    try {
      if (typeof PerformanceObserver !== 'undefined') {
        let __ltCount = 0;
        const __po = new PerformanceObserver((list) => {
          try {
            for (const en of list.getEntries()) {
              __ltCount++;
              // 只上报 >200ms 的明显卡顿，并限流（最多前 20 条），避免日志刷爆
              if (en.duration > 200 && __ltCount <= 20) {
                log('app.longtask', { ms: Math.round(en.duration), path: (location.pathname || '').slice(0, 60), n: __ltCount });
              }
            }
          } catch (_) {}
        });
        try { __po.observe({ entryTypes: ['longtask'] }); } catch (_) {}
      }
    } catch (_) {}
  } catch (e) {
    try { ipcRenderer.send('fnos:media-log', { stage: 'preload.ex', err: String(e && e.message || e) }); } catch (_) {}
  }
})();

// ============================================================================
// v1.48.0：无边框窗口自定义标题栏（与参考客户端 fntv-electron 一致）
// 主窗口 frame:false，这里在页面顶部注入一条可拖拽标题栏 + 最小化/最大化/关闭按钮。
// 仅在飞牛远程网页（http/https）注入；本地 login/settings 页面不注入（它们自带或无需）。
// 采用透明背景 + 半透明按钮，避免遮挡飞牛自身顶部导航的观感；拖拽区可移动窗口。
// ============================================================================
// v2.0.0：暴露 fnApi 给子应用 Vue 页面使用（子应用管理 IPC 桥接）
try {
  contextBridge.exposeInMainWorld('fnApi', {
    getInstalledApps: () => { console.log('[fnApi] getInstalledApps'); return ipcRenderer.invoke('get-installed-apps'); },
    installNasApp: (payload) => { console.log('[fnApi] installNasApp', payload); return ipcRenderer.invoke('install-nas-app', payload); },
    uninstallNasApp: (payload) => { console.log('[fnApi] uninstallNasApp', payload); return ipcRenderer.invoke('uninstall-nas-app', payload); },
    createDesktopShortcut: (payload) => { console.log('[fnApi] createDesktopShortcut', payload); return ipcRenderer.invoke('create-desktop-shortcut', payload); },
    // v5.1.32（用户反馈：快捷方式列表自动重排，看不出哪些已经创建过）
    // 新增：直接向主进程要「桌面上已存在的 FNOS 快捷方式」清单，设置页据此持久标记「✓ 已创建」
    listDesktopShortcuts: () => ipcRenderer.invoke('list-desktop-shortcuts'),
    // v2.0.0：多账号管理 API
    listAccounts: () => { console.log('[fnApi] listAccounts'); return ipcRenderer.invoke('account:list'); },
    switchAccount: (origin) => { console.log('[fnApi] switchAccount', origin); return ipcRenderer.invoke('account:switch', { origin }); },
    removeAccount: (accountId) => { console.log('[fnApi] removeAccount', accountId); return ipcRenderer.invoke('account:remove', { accountId }); },
    getActiveAccount: () => { console.log('[fnApi] getActiveAccount'); return ipcRenderer.invoke('account:get-active'); },
    // v2.0.0：下载管理 API
    startDownload: (params) => { console.log('[fnApi] startDownload', params); return ipcRenderer.invoke('download:start', params); },
    pauseDownload: (taskId) => { console.log('[fnApi] pauseDownload', taskId); return ipcRenderer.invoke('download:pause', { taskId }); },
    resumeDownload: (taskId) => { console.log('[fnApi] resumeDownload', taskId); return ipcRenderer.invoke('download:resume', { taskId }); },
    cancelDownload: (taskId) => { console.log('[fnApi] cancelDownload', taskId); return ipcRenderer.invoke('download:cancel', { taskId }); },
    getDownloadList: () => { console.log('[fnApi] getDownloadList'); return ipcRenderer.invoke('download:list'); },
    getDefaultDownloadPath: () => { console.log('[fnApi] getDefaultDownloadPath'); return ipcRenderer.invoke('download:get-default-path'); },
    onDownloadProgress: (callback) => { ipcRenderer.on('download:progress', (_e, data) => callback(data)); },
    // v2.0.0：网络状态 API
    getNetworkStatus: () => { console.log('[fnApi] getNetworkStatus'); return ipcRenderer.invoke('network:get-status'); },
    // v2.0.0：日志系统 API
    // v4.0.56：用系统默认浏览器打开当前窗口所在网页（与「工具」菜单同一实现）
    openWindowInBrowser: () => { try { console.log('[fnApi] openWindowInBrowser'); } catch (_) {} return ipcRenderer.invoke('app:open-window-in-browser'); },
    listLogFiles: () => { console.log('[fnApi] listLogFiles'); return ipcRenderer.invoke('log:list-files'); },
    readLogFile: (params) => { console.log('[fnApi] readLogFile', params); return ipcRenderer.invoke('log:read', params); },
    getLogStatus: () => { console.log('[fnApi] getLogStatus'); return ipcRenderer.invoke('log:get-status'); },
    // v2.18.1：「关于 FNOS」窗口专用——检查更新 / 关闭窗口
    checkUpdate: () => { console.log('[fnApi] checkUpdate'); return ipcRenderer.invoke('app:check-update'); },
    // v2.18.5：关于页内嵌下载——选保存位置 / 取消 / 进度回调 / 打开发布页 / 打开所在文件夹
    downloadUpdate: (payload) => { console.log('[fnApi] downloadUpdate', payload); return ipcRenderer.invoke('app:download-update', payload); },
    cancelUpdateDownload: () => { console.log('[fnApi] cancelUpdateDownload'); return ipcRenderer.invoke('app:update-download-cancel'); },
    onUpdateProgress: (cb) => {
      const h = (_e, data) => { try { cb && cb(data); } catch (_) {} };
      ipcRenderer.on('app:update-progress', h);
      return () => { try { ipcRenderer.removeListener('app:update-progress', h); } catch (_) {} };
    },
    openReleasePage: (u) => { console.log('[fnApi] openReleasePage', u); return ipcRenderer.invoke('app:open-release', u); },
    showInFolder: (p) => { console.log('[fnApi] showInFolder', p); return ipcRenderer.invoke('app:show-in-folder', p); },
    closeAbout: () => { console.log('[fnApi] closeAbout'); return ipcRenderer.invoke('app:about-close'); },
  });
} catch (_) {}

// v2.15.3：全平台注入。macOS 用 titleBarStyle:hiddenInset（原生红绿灯内嵌），标题栏只画 ☰菜单+拖动、
// 不画 —□✕（最小化/最大化/关闭交给原生红绿灯）；Windows 保持自绘 —□✕。
try {
  var __tbInject = true;
  try {
    var __argv = (process.argv || []);
    // v4.0.9（用户工单「内嵌窗你搞出 2 个标题栏干嘛」）：
    // 内嵌窗（--fnos-embed-style）的页面本身就画了一套 fnOS 内嵌窗标题栏
    // （logo + 标题 + ↻ ↗ — □ ✕），我们再注入一条就变成两条叠在一起。
    // 按用户口径「内嵌窗标题栏采用默认的」——当时内嵌窗不再注入我们的标题栏，只留页面自带那套。
    //
    // v4.0.44（BUG：内嵌窗拖动反向 + 点窗控按钮窗口逐次下移）——上一版的取舍代价是：
    // 内嵌窗的拖动/最小化/最大化/关闭全部落到飞牛页面自己的 JS 上（高 DPI + RDP 下坐标不对），
    // 主进程 win-drag-* / ctl.* 通道完全收不到事件（日志实证：这类窗口零 drag.* / 零 ctl.maximize）。
    // 现在改回「内嵌窗也注入自绘标题栏」，并且由主进程 createAppWindow 用 insertCSS 把页面
    // 自带的 app-layout--header 隐藏（见 main.js appwin.embed-bar），只剩我们这一条，不再叠两层。
    var __isEmbedWin = __argv.indexOf('--fnos-embed-style') >= 0;
    __tbInject = (__argv.indexOf('--fnos-shell') >= 0 || __argv.indexOf('--fnos-app-window') >= 0) || !/^https?:/i.test(String(location.href || ''));
    try { if (__isEmbedWin) ipcRenderer.send('fnos:media-log', { stage: 'titlebar.guard', inject: __tbInject, embed: 1, href: String(location.href || '').slice(0, 80) }); } catch (_) {}
  } catch(_){}
  try { ipcRenderer.send('fnos:media-log', { stage: 'titlebar.guard', inject: __tbInject, href: String(location.href||'').slice(0,80), hasShell: (typeof process!=='undefined'&&process.argv)?process.argv.indexOf('--fnos-shell')>=0:'?' }); } catch(_){}
  if (__tbInject) {
    require('./titlebar-inject')({ ipcRenderer });
    try { ipcRenderer.send('fnos:media-log', { stage: 'titlebar.loaded' }); } catch(_){}
  } else {
    try { ipcRenderer.send('fnos:media-log', { stage: 'titlebar.skipped' }); } catch(_){}
  }
} catch (e) {
  try { ipcRenderer.send('fnos:media-log', { stage: 'titlebar.loadfail', err: String(e&&e.stack||e) }); } catch(_){}
}

// ===================== v4.0.47：应用内视频/直播卡顿诊断埋点 =====================
// 用户工单（2026-11-05）：biliLive-tools 里看直播卡顿，同一路流用浏览器看不卡；日志里
// 没有任何播放侧记录，无法判断是硬解没生效、丢帧、缓冲不足还是网络。这里补一组轻量埋点：
//   video.found / video.support  —— 元素来源、分辨率、MSE 编解码支持
//   video.<event>                —— playing/waiting/stalled/error/seeking/ratechange 全记
//   video.sample                 —— 播放中每 5s 一条（30s 内），带丢帧数/总帧数/缓冲水位
// 走既有 fnos:media-log 通道（主进程落成 mpv.preload.video.*），不新增 IPC。
try {
  (function __fnMediaDiag() {
    const send = (stage, extra) => { try { ipcRenderer.send('fnos:media-log', Object.assign({ stage: stage }, extra || {})); } catch (_) {} };
    let supportLogged = false;
    const logSupport = () => {
      if (supportLogged) return;
      supportLogged = true;
      let mse = false, h264 = null, hevc = null;
      try {
        mse = typeof MediaSource !== 'undefined';
        if (mse) {
          h264 = MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E"');
          hevc = MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L93.B0"');
        }
      } catch (_) {}
      send('video.support', { mse: mse, h264: h264, hevc: hevc, ua: String(navigator.userAgent || '').slice(0, 120), cores: navigator.hardwareConcurrency || 0 });
    };
    const seen = new WeakSet();
    const attach = (v) => {
      try {
        if (!v || seen.has(v)) return;
        seen.add(v);
        logSupport();
        const where = String(location.host || '') + String(location.pathname || '').slice(0, 24);
        const q = () => { try { return v.getVideoPlaybackQuality ? v.getVideoPlaybackQuality() : {}; } catch (_) { return {}; } };
        const buf = () => { try { const b = v.buffered; return b && b.length ? Math.round((b.end(b.length - 1) - v.currentTime) * 10) / 10 : 0; } catch (_) { return 0; } };
        send('video.found', { where: where, src: String(v.currentSrc || v.src || '').slice(0, 140), w: v.videoWidth, h: v.videoHeight, ms: v.duration === Infinity });
        ['loadedmetadata', 'playing', 'waiting', 'stalled', 'seeking', 'seeked', 'error', 'ended', 'ratechange'].forEach((ev) => {
          v.addEventListener(ev, () => {
            const qq = q();
            send('video.' + ev, {
              where: where,
              t: Math.round((v.currentTime || 0) * 10) / 10,
              ready: v.readyState, net: v.networkState, paused: v.paused,
              dropped: qq.droppedVideoFrames, total: qq.totalVideoFrames,
              buf: buf(), w: v.videoWidth, h: v.videoHeight, rate: v.playbackRate,
              err: v.error ? ('code=' + v.error.code) : '',
            });
          }, true);
        });
        let n = 0, lastT = v.currentTime || 0, lastWall = Date.now();
        const iv = setInterval(() => {
          try {
            if (!v.isConnected) { clearInterval(iv); return; }
            n += 1;
            const qq = q();
            const now = Date.now(), t = v.currentTime || 0;
            // 实时播放速率：这段采样里"媒体时间前进 / 墙钟前进"，明显 <1 就是卡
            const speed = (now - lastWall) > 0 ? Math.round(((t - lastT) / ((now - lastWall) / 1000)) * 100) / 100 : 0;
            lastT = t; lastWall = now;
            send('video.sample', {
              where: where, n: n, t: Math.round(t * 10) / 10, speed: speed,
              ready: v.readyState, net: v.networkState, paused: v.paused,
              dropped: qq.droppedVideoFrames, total: qq.totalVideoFrames,
              buf: buf(), w: v.videoWidth, h: v.videoHeight,
            });
            if (n >= 6) clearInterval(iv);
          } catch (_) { try { clearInterval(iv); } catch (_) {} }
        }, 5000);
      } catch (_) {}
    };
    const scan = () => { try { document.querySelectorAll('video').forEach(attach); } catch (_) {} };
    const boot = () => {
      try {
        scan();
        const mo = new MutationObserver(() => scan());
        mo.observe(document.documentElement || document, { childList: true, subtree: true });
        setInterval(scan, 10000);
      } catch (_) {}
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  })();
} catch (_) {}

// —— 微信（飞牛版）窗口：拖文件进窗口 = 直接发到微信（对接文档第 ④ 条）——
try {
  if (typeof process !== 'undefined' && process.argv && process.argv.indexOf('--fnos-wechat') >= 0) {
    const { ipcRenderer, webUtils } = require('electron');
    const pickPaths = (e) => {
      const out = [];
      try {
        const dt = e && e.dataTransfer;
        const files = dt ? Array.from(dt.files || []) : [];
        for (const f of files) {
          try {
            const p = webUtils && webUtils.getPathForFile ? webUtils.getPathForFile(f) : (f && f.path) || '';
            if (p) out.push(p);
          } catch (_) {}
        }
      } catch (_) {}
      return out;
    };
    try { ipcRenderer.send('wechat:preload-ready', String(location.href || '').slice(0, 120), String(process.argv.join(' ')).slice(0, 200)); } catch (_) {}
    // —— v5.4 剪贴板双向：Ctrl/Cmd+V → 主进程统一读剪贴板三态后分发 ——
    // 文件 → 复用既有 wechat:drop 上传管线；图片 → POST /api/clip/image；文字 → POST /api/clip/text。
    // 为什么在这里拦：Selkies 页面会对 keydown 调 preventDefault 吃掉原生粘贴，
    // 且 Chromium 只在可编辑元素上派发带文件的 paste 事件（画布页面收不到）。
    let __wxPasteBypassTs = 0;   // 主进程「POST 失败 → 回退原生粘贴」时置位，放过这一次按键
    try { ipcRenderer.on('wechat:paste-bypass', () => { __wxPasteBypassTs = Date.now(); }); } catch (_) {}
    window.addEventListener('keydown', (e) => {
      try {
        if (!e || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
        if (e.repeat) return;
        if (String(e.key || '').toLowerCase() !== 'v') return;
        if ((Date.now() - __wxPasteBypassTs) < 1500) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        ipcRenderer.send('wechat:paste');
        try { ipcRenderer.send('wechat:dbg', { kind: 'clip-paste', via: 'v5.4' }); } catch (_) {}
      } catch (er) {
        try { ipcRenderer.send('wechat:dbg', { kind: 'clip-err', err: String(er && er.message).slice(0, 120) }); } catch (_) {}
      }
    }, true);
    // —— v5.4 右键菜单：微信窗内右键 → 主进程弹原生 Menu（粘贴 / 粘贴文件 / 粘贴图片 / 粘贴文字）——
    try {
      window.addEventListener('contextmenu', (e) => {
        try {
          if (!e) return;
          // v5.8（D11 / AC-04）+ v5.9（N6）：普通右键也上报主进程（第 5 参 mode='plain' / 'alt'）。
          //   主进程只在剪贴板里有「微信容器自己粘不了」的内容（本机文件/图片）时才弹自己的粘贴菜单，
          //   否则直接忽略、让微信原生右键菜单（引用/复制/撤回等）正常工作；
          //   v5.9（N6）：第 6 参 zone 区分「微信输入区」与消息/会话列表等区域 —— 微信在容器里最大化
          //   （约 1108x600，右侧聊天区底部约 30% 是输入框），只有输入区才允许 plain 右键接管粘贴菜单，
          //   避免剪贴板有文件/图片时把消息的右键菜单顶掉。阈值是启发式，真机需校准；Alt+右键始终可用。
          const mode = (e.altKey || (e.ctrlKey && e.shiftKey)) ? 'alt' : 'plain';
          let zone = 'body';
          try {
            const iw = Number(window.innerWidth) || 0;
            const ih = Number(window.innerHeight) || 0;
            const px = Number(e.clientX);
            const py = Number(e.clientY);
            if (iw > 0 && ih > 0 && Number.isFinite(px) && Number.isFinite(py) && py >= ih * 0.70 && px >= iw * 0.25) zone = 'input';
          } catch (_) { zone = 'body'; }
          ipcRenderer.send('wechat:menu',
            Math.round(e.screenX || 0), Math.round(e.screenY || 0),
            Math.round(e.clientX || 0), Math.round(e.clientY || 0), mode, zone);
        } catch (_) {}
      }, true);
    } catch (_) {}
    // —— v5.4 helper 面板 API（小欧的前端通过这些方法调用；页面侧 window.fnosWechat.*）——
    try {
      const __wxApi = {
        // v5.6：走主进程同一入口并返回 Promise<{ok,kind,reason}>，悬浮球/面板可据此提示失败
        paste: () => ipcRenderer.invoke('wechat:paste-now').catch(() => null),
        saveAs: (p) => ipcRenderer.invoke('wechat:save-as', String(p || '')),
        openFile: (p) => ipcRenderer.invoke('wechat:open-file', String(p || '')),
        revealFile: (p) => ipcRenderer.invoke('wechat:reveal-file', String(p || '')),
        getRelayConfig: () => ipcRenderer.invoke('wechat:relay-get'),
        setRelayDir: (d) => ipcRenderer.invoke('wechat:relay-set', String(d || '')),
        // v5.7（小欧 / AC-30）：中转目录占用 / 一键清理（clean 需 {op:'clean',confirm:true}）
        relayOp: (d) => ipcRenderer.invoke('wechat:relay-op', d && typeof d === 'object' ? d : { op: String(d || '') }),
        // v5.7（小欧 / AC-32~34）：唤起 QQ 截图（op:'shot'）/ QQ 录屏（op:'rec'）
        qqTool: (d) => ipcRenderer.invoke('wechat:qq-tool', d && typeof d === 'object' ? d : { op: String(d || 'shot') }),
        listTransfers: () => ipcRenderer.invoke('wechat:transfers'),
        // v5.7：桥状态 / 剪贴板模式 / 最近传输（助手面板用）
        bridgeStatus: () => ipcRenderer.invoke('wechat:bridge-status'),
        // v5.7（小劳）：剪贴板同步状态（模式/seq/降级原因）
        clipStatus: () => ipcRenderer.invoke('wechat:clip-status').catch(() => null),
        syncFromWechat: () => { try { ipcRenderer.send('wechat:sync-in'); } catch (_) {} },
        // v5.4.6：本机中转目录文件（可拖到桌面 / 双击打开 / 右键本机菜单）
        listLocalFiles: (n) => ipcRenderer.invoke('wechat:local-list', Number(n) || 40),
        localMenu: (p) => { try { ipcRenderer.send('wechat:local-menu', String(p || '')); } catch (_) {} },
        // v5.4 drag-out：页面 dragstart 里先 e.preventDefault() 再调本方法；主进程校验白名单后 startDrag
        startDrag: (p) => { try { ipcRenderer.send('wechat:dragstart', String(p || '')); } catch (_) {} },
        onXfers: (cb) => {
          if (typeof cb !== 'function') return;
          ipcRenderer.on('wechat:xfers', (_e, d) => { try { cb(d); } catch (_) {} });
        },
        // v5.4.9：从远端「文件」气泡直接拖到本机（主进程代做拖拽源）
        warmBubbles: () => { try { ipcRenderer.send('wechat:drag-warm'); } catch (_) {} },
        dragOut: (o) => { try { ipcRenderer.send('wechat:drag-out', { rx: Number(o && o.rx) || 0, ry: Number(o && o.ry) || 0, cx: Number(o && o.cx) || 0, cy: Number(o && o.cy) || 0 }); } catch (_) {} },
        // v5.11：导出运行日志（显示/DPI/指针映射记录 + 客户端日志 + 侧车日志 → 一个 txt）
        exportRunLog: () => ipcRenderer.invoke('wechat:runlog-export').catch(() => null),
      };
      try { contextBridge.exposeInMainWorld('fnosWechat', __wxApi); }
      catch (_) { try { window.fnosWechat = __wxApi; } catch (_) {} }
    } catch (_) {}
    // v5.4.9：拖拽阶段/结果回传页面（页面侧监听 document 上的 wxh-drag-* 事件）
    const __wxDragEmit = (name, d) => {
      try { document.dispatchEvent(new CustomEvent(name, { detail: JSON.stringify(d || {}) })); } catch (_) {}
    };
    ipcRenderer.on('wechat:drag-out-stage', (_e, d) => __wxDragEmit('wxh-drag-stage', d));
    ipcRenderer.on('wechat:drag-out-end', (_e, d) => {
      const o = d || {};
      try {
        const ov = document.getElementById('overlayInput');
        if (ov) {
          const cx = Number(o.cx) || 0, cy = Number(o.cy) || 0;
          const base = { bubbles: true, cancelable: false, clientX: cx, clientY: cy, screenX: cx, screenY: cy, button: 0, buttons: 0, view: window };
          try { ov.dispatchEvent(new PointerEvent('pointerup', Object.assign({ pointerId: 1, pointerType: 'mouse', isPrimary: true }, base))); }
          catch (_) { try { ov.dispatchEvent(new MouseEvent('mouseup', base)); } catch (_) {} }
          try { ov.dispatchEvent(new MouseEvent('mouseup', base)); } catch (_) {}
        }
      } catch (_) {}
      __wxDragEmit('wxh-drag-end', o);
    });
    // 诊断：把每一次 drag 事件都报给主进程（用户反馈拖拽无效时靠它定位）
    const dbg = (kind, e) => {
      try {
        const dt = e && e.dataTransfer;
        const files = dt ? Array.from(dt.files || []) : [];
        ipcRenderer.send('wechat:dbg', {
          kind,
          href: String(location.href || '').slice(0, 90),
          types: dt ? Array.from(dt.types || []).join(',') : '',
          n: files.length,
          names: files.slice(0, 3).map((f) => f.name).join('|'),
          paths: pickPaths(e).slice(0, 3).join('|'),
        });
      } catch (_) {}
    };
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach((k) => {
      try { document.addEventListener(k, (e) => dbg(k, e), true); } catch (_) {}
    });
    window.addEventListener('dragover', (e) => { try { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } catch (_) {} }, true);
    window.addEventListener('drop', (e) => {
      try {
        const paths = pickPaths(e);
        if (!paths.length) return;
        e.preventDefault();
        e.stopPropagation();
        ipcRenderer.send('wechat:drop', paths);
      } catch (_) {}
    }, true);
    try { document.addEventListener('drop', (e) => {
      try {
        const paths = pickPaths(e);
        if (!paths.length) return;
        e.preventDefault();
        ipcRenderer.send('wechat:drop', paths);
      } catch (_) {}
    }, true); } catch (_) {}
  }
} catch (_) {}
