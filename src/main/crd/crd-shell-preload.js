'use strict';

/**
 * CRD 专用窗口外壳 preload：
 *  - 复用项目现有统一自定义标题栏（titlebar-inject.js），不新增第二套；
 *  - 把标题栏实际高度上报主进程，由主进程设置 WebContentsView 位置，标题栏与内容区不重叠；
 *  - 不读取/暴露任何 CRD 页面内容，不注入脚本或 CSS 到内容区。
 */

const { ipcRenderer } = require('electron');

try {
  const title = new URLSearchParams(location.search).get('title');
  if (title) document.title = title;
} catch (_) {}

try {
  require('../../../titlebar-inject.js')({ ipcRenderer });
} catch (e) {
  console.error('titlebar inject failed', e);
}

let lastSent = 0;

function measureBar() {
  try {
    const bar = document.getElementById('fnos-titlebar');
    let h = 0;
    if (bar && bar.getBoundingClientRect) {
      h = Number(bar.getBoundingClientRect().height) || 0;
    }
    if (!h) {
      // 标题栏尚未注入时先按统一体系 34px 计算
      h = 34;
    }
    h = Math.round(Math.max(20, Math.min(80, h)));
    if (h !== lastSent) {
      lastSent = h;
      ipcRenderer.send('crd-shell:bar-height', h);
    }
  } catch (_) {}
}

function startWatch() {
  measureBar();
  setTimeout(measureBar, 120);
  setTimeout(measureBar, 500);
  setTimeout(measureBar, 1500);
  setTimeout(measureBar, 3000);
  try {
    const bar = document.getElementById('fnos-titlebar');
    if (bar && typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => measureBar());
      ro.observe(bar);
    }
  } catch (_) {}
  try {
    window.addEventListener('resize', measureBar);
    window.addEventListener('titlebar:height-changed', measureBar);
  } catch (_) {}
}

try {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startWatch, { once: true });
  } else {
    startWatch();
  }
} catch (_) {}
