'use strict';

/**
 * 谷歌 Mac 远程（FPK）启动描述符解析器
 *
 * 对应飞牛 FPK「谷歌 Mac 远程」的 GET /api/launch：
 *   客户端从已安装应用入口 URL 解析出 nasHost / servicePort，请求
 *   http://<nasHost>:<servicePort>/api/launch（超时 1500ms），校验并清洗返回的字段。
 *
 * 约束：
 *   - 只用 Node 标准库（http / url），不引入任何第三方依赖；
 *   - 永不读取、记录或透传账号 / 密码 / PIN / Cookie / token；
 *   - 任何网络失败/超时/非 200/坏 JSON 都返回 fallback（launch_mode=web），由调用方回退原逻辑。
 */

const http = require('http');

const DEFAULT_TIMEOUT = 1500;
const MAX_BODY_BYTES = 64 * 1024;
const SESSION_KEY_RE = /^[a-z0-9-]{1,64}$/;
const CRD_HOST = 'remotedesktop.google.com';

const DEFAULT_DESC = Object.freeze({
  version: 1,
  app_id: '',
  launch_mode: 'web',
  crd_url: 'https://remotedesktop.google.com/access',
  session_key: 'crd-mac-mini',
  window_title: '谷歌远程桌面｜Mac',
  window_size: { width: 1280, height: 800 },
  targets: [],
  status_check: false,
  warning: '',
});

function fallbackDesc(overrides) {
  return {
    ...DEFAULT_DESC,
    window_size: { ...DEFAULT_DESC.window_size },
    targets: [],
    ...(overrides || {}),
  };
}

function clampNum(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

function safeCrdUrl(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol === 'https:' && u.hostname === CRD_HOST) return u.toString();
  } catch (_) { /* ignore */ }
  return DEFAULT_DESC.crd_url;
}

function safeSessionKey(raw) {
  const key = String(raw == null ? '' : raw);
  return SESSION_KEY_RE.test(key) ? key : DEFAULT_DESC.session_key;
}

/**
 * 清洗 /api/launch 返回的对象：字段非法时按需求约束回落默认值或钳制。
 */
function sanitizeDescriptor(desc) {
  const src = (desc && typeof desc === 'object' && !Array.isArray(desc)) ? desc : {};
  const mode = src.launch_mode === 'electron_crd' ? 'electron_crd' : 'web';
  const title = typeof src.window_title === 'string' && src.window_title.trim()
    ? src.window_title.trim().slice(0, 120)
    : DEFAULT_DESC.window_title;
  const size = (src.window_size && typeof src.window_size === 'object') ? src.window_size : {};
  const targets = [];
  if (Array.isArray(src.targets)) {
    for (const t of src.targets.slice(0, 16)) {
      if (!t || typeof t !== 'object') continue;
      targets.push({
        name: typeof t.name === 'string' ? t.name.slice(0, 120) : '',
        remark: typeof t.remark === 'string' ? t.remark.slice(0, 200) : '',
        ip_for_check: typeof t.ip_for_check === 'string' ? t.ip_for_check.slice(0, 120) : '',
      });
    }
  }
  return {
    version: 1,
    app_id: typeof src.app_id === 'string' ? src.app_id.slice(0, 80) : '',
    launch_mode: mode,
    crd_url: safeCrdUrl(src.crd_url),
    session_key: safeSessionKey(src.session_key),
    window_title: title,
    window_size: {
      width: Math.round(clampNum(size.width, 800, 2560, 1280)),
      height: Math.round(clampNum(size.height, 600, 1600, 800)),
    },
    targets,
    status_check: src.status_check === true,
    warning: typeof src.warning === 'string' ? src.warning.slice(0, 200) : '',
  };
}

/**
 * 从入口 URL（如 http://192.168.1.10:8123/）解析 nasHost 与 servicePort。
 * 端口缺省（80/443）时返回 servicePort=0，调用方视为非 FPK 独立服务入口。
 */
function parseEndpointFromUrl(rawUrl) {
  try {
    const u = new URL(String(rawUrl || ''));
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const port = u.port ? Number(u.port) : (u.protocol === 'https:' ? 443 : 80);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    return { nasHost: u.hostname, servicePort: port, explicitPort: !!u.port };
  } catch (_) {
    return null;
  }
}

function formatHostForUrl(host) {
  const h = String(host || '');
  if (!h) return '';
  // IPv6 字面量在 URL 中必须加方括号
  if (h.includes(':') && !h.startsWith('[')) return `[${h}]`;
  return h;
}

function buildLaunchUrl(nasHost, servicePort) {
  const host = formatHostForUrl(nasHost);
  const port = Number(servicePort);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return '';
  return `http://${host}:${port}/api/launch`;
}

function httpGetJson(url, timeout) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(data);
    };
    let req;
    try {
      req = http.get(url, { timeout, agent: false }, (res) => {
        const code = res.statusCode || 0;
        if (code !== 200) {
          res.resume();
          return finish(new Error('HTTP_' + code));
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) {
            try { req.destroy(); } catch (_) {}
            return finish(new Error('BODY_TOO_LARGE'));
          }
          chunks.push(c);
        });
        res.on('end', () => {
          try {
            const obj = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            finish(null, obj);
          } catch (_) {
            finish(new Error('BAD_JSON'));
          }
        });
        res.on('error', (e) => finish(e || new Error('RESPONSE_ERROR')));
      });
    } catch (e) {
      return finish(e || new Error('REQUEST_ERROR'));
    }
    const timer = setTimeout(() => {
      try { req.destroy(); } catch (_) {}
      finish(new Error('TIMEOUT'));
    }, timeout);
    if (timer.unref) timer.unref();
    req.on('timeout', () => {
      try { req.destroy(); } catch (_) {}
      finish(new Error('TIMEOUT'));
    });
    req.on('error', (e) => {
      clearTimeout(timer);
      finish(e || new Error('REQUEST_ERROR'));
    });
    req.on('close', () => clearTimeout(timer));
  });
}

/**
 * 请求 /api/launch 并返回 { desc, source, error }。
 * source: 'remote'（拿到 200 + 合法 JSON）/ 'fallback'（任何失败，launch_mode=web）。
 *
 * @param {{nasHost?:string, servicePort?:number, url?:string}} appInfo
 * @param {{timeout?:number, log?:(level:string, tag:string, evt:string, obj:object)=>void}} [opts]
 */
async function resolveLaunchDescriptor(appInfo, opts) {
  const options = opts || {};
  const timeout = clampNum(options.timeout, 100, 10000, DEFAULT_TIMEOUT);
  const log = typeof options.log === 'function' ? options.log : null;
  const info = appInfo || {};
  let nasHost = info.nasHost;
  let servicePort = Number(info.servicePort);
  if ((!nasHost || !servicePort) && info.url) {
    const ep = parseEndpointFromUrl(info.url);
    if (ep) {
      nasHost = nasHost || ep.nasHost;
      if (!servicePort) servicePort = ep.servicePort;
    }
  }
  const launchUrl = buildLaunchUrl(nasHost, servicePort);
  if (!launchUrl) {
    return { desc: fallbackDesc(), source: 'fallback', error: 'BAD_APP_INFO' };
  }
  try {
    const raw = await httpGetJson(launchUrl, timeout);
    const desc = sanitizeDescriptor(raw);
    try {
      if (log) log('info', 'crd', 'crd.launch.resolved', {
        host: String(nasHost).slice(0, 80),
        port: Number(servicePort),
        mode: desc.launch_mode,
        hasWarning: !!desc.warning,
        warning: desc.warning.slice(0, 80),
      });
    } catch (_) {}
    return { desc, source: 'remote', error: '' };
  } catch (err) {
    const msg = String((err && err.message) || err || 'ERROR').slice(0, 80);
    try {
      if (log) log('warn', 'crd', 'crd.launch.unavailable', {
        host: String(nasHost).slice(0, 80),
        port: Number(servicePort),
        err: msg,
      });
    } catch (_) {}
    return { desc: fallbackDesc(), source: 'fallback', error: msg };
  }
}

module.exports = {
  resolveLaunchDescriptor,
  sanitizeDescriptor,
  parseEndpointFromUrl,
  buildLaunchUrl,
  DEFAULT_DESC,
  DEFAULT_TIMEOUT,
  SESSION_KEY_RE,
  CRD_HOST,
};
