/* v3.0.64 应用菜单（自绘）渲染逻辑
 * 由 main.js 通过 preload 暴露的 window.fnMenu 通信：
 *   收 fnmenu:data({items, theme}) → 构建面板 → 量尺寸 → 回报 ready({w,h}) → 显示
 *   点击叶子项 → invoke(id)（main 按 id 调回原 MenuItem.click）
 */
(function () {
  'use strict';

  /* v5.1.18-menu-transparent：菜单窗两平台都回到「透明窗 + 页面自绘半透明面板 + CSS 阴影」。
   * 历史：v5.1.17-menu-fit 期间 mac 的菜单窗被做成不透明窗（修红绿灯/拖动白块时被统一成
   * #14121b），只能在页面里紧贴面板（PAD=1）并把窗口尺寸压到面板大小，否则多出来的部分是
   * 一整块纯黑（阴影也画不出来）。现在窗口透明了，阴影余量和 Windows 完全一致取 18px：
   * 那 36px 全是 alpha=0 的透明像素，透出桌面，不再是黑底。
   * 贴合逻辑仍按 mac 的「可见面板并集」动态扩/缩窗（openChild → fnMenu.fit），只是余量用 18。 */
  var __isMac = false;
  try { __isMac = !!(window.fnMenu && window.fnMenu.isMac); } catch (_) {}
  var PAD = 18;   /* 阴影/描边余量：两平台一致 18px（窗口透明，这圈像素透出桌面） */
  var GAP = 6;    /* 子菜单与父面板的间隙 */

  /* ---------- 动效开关（Win 资源管理器风格：淡入 + 轻微下弹） ----------
   * 全部动画只用 opacity / transform：不改变 layout，panelRect() 的宽高来自
   * getBoundingClientRect，visibleSize()/needWidth() 用 offsetWidth/offsetLeft，
   * 都不受 translateY 影响，所以尺寸测量与扩窗逻辑完全不受影响。
   * 默认态就是「可见」，动画态由 .wui-prep / .wui-leave 临时叠加后再移除。 */
  var __reduceMotion = false;
  try {
    var __rmq = window.matchMedia('(prefers-reduced-motion: reduce)');
    __reduceMotion = !!(__rmq && __rmq.matches);
    if (__rmq && __rmq.addEventListener) {
      __rmq.addEventListener('change', function (e) { __reduceMotion = !!e.matches; });
    }
  } catch (_) {}

  var LEAVE_MS = 120;   /* 子菜单退场 CSS 时长 100ms + 余量 */

  function armEnter(el) {
    if (!el) return;
    if (__reduceMotion) { el.classList.remove('wui-prep', 'wui-leave'); return; }
    el.classList.remove('wui-leave');
    el.classList.add('wui-prep');
    try { void el.offsetWidth; } catch (_) {}   /* 起始态先结算，避免和移除类同帧合并 */
    clearTimeout(el.__enterTimer);
    /* 兜底：动画链路异常时绝不留一个隐形菜单 */
    el.__enterTimer = setTimeout(function () {
      el.__enterTimer = null;
      if (document.visibilityState === 'hidden') return;
      el.classList.remove('wui-prep');
    }, 600);
  }

  function playEnter(el) {
    if (!el) return;
    var go = function () {
      clearTimeout(el.__enterTimer);
      el.__enterTimer = null;
      el.classList.remove('wui-prep');
    };
    if (__reduceMotion) { go(); return; }
    /* 双 rAF：先让起始态真正上屏，再移除类触发过渡（同帧移除会被合并成无动画） */
    try {
      requestAnimationFrame(function () { requestAnimationFrame(go); });
    } catch (_) { go(); }
  }

  function showPanelNow(el) {
    if (!el) return;
    clearTimeout(el.__hideTimer);
    el.__hideTimer = null;
    el.classList.remove('wui-leave');
  }

  function hidePanel(el) {
    if (!el) return;
    clearTimeout(el.__enterTimer);
    el.__enterTimer = null;
    if (__reduceMotion || __isMac) {
      /* mac 的贴合窗会立刻缩小，延迟隐藏只会让淡出中的面板被窗口裁掉，保持立即隐藏 */
      clearTimeout(el.__hideTimer);
      el.__hideTimer = null;
      el.classList.remove('wui-prep', 'wui-leave');
      el.style.display = 'none';
      return;
    }
    el.classList.remove('wui-prep');
    el.classList.add('wui-leave');
    clearTimeout(el.__hideTimer);
    el.__hideTimer = setTimeout(function () {
      el.__hideTimer = null;
      el.style.display = 'none';
      el.classList.remove('wui-leave');
    }, LEAVE_MS);
  }

  var root = document.getElementById('root');
  var panels = [];      /* 所有面板（含各级子菜单） */
  var basePanel = null;
  var openChain = [];   /* 当前展开链：{ item, panel } */

  /* ---------- 构建 ---------- */

  function makePanel(items, level) {
    var panel = document.createElement('div');
    panel.className = 'panel';
    panel.dataset.level = String(level);
    panel.style.display = 'block';
    panel.style.visibility = 'hidden';
    panel.style.left = PAD + 'px';
    panel.style.top = PAD + 'px';
    allPanels.push(panel);
    root.appendChild(panel);

    for (var i = 0; i < items.length; i++) {
      var node = items[i];
      if (node.t === 'sep') {
        var sep = document.createElement('div');
        sep.className = 'sep';
        panel.appendChild(sep);
        continue;
      }
      var row = document.createElement('div');
      row.className = 'item' + (node.enabled === false ? ' disabled' : '');
      row.dataset.id = node.id || '';

      if (node.t === 'checkbox' || node.t === 'radio') {
        var mark = document.createElement('span');
        mark.className = 'mark';
        mark.textContent = node.checked ? '✓' : '';
        row.appendChild(mark);
      }

      var lbl = document.createElement('span');
      lbl.className = 'lbl';
      lbl.textContent = node.label || ' ';
      if (node.label) lbl.title = node.label;
      row.appendChild(lbl);

      if (node.t === 'sub') {
        var arrow = document.createElement('span');
        arrow.className = 'arrow';
        arrow.textContent = '›';
        row.appendChild(arrow);
        row.__child = makePanel(node.items || [], level + 1);
        addHoverHandlers(row, level);
        bindSubClick(row, level);
      } else {
        var acc = document.createElement('span');
        acc.className = 'acc';
        acc.textContent = node.accel || '';
        row.appendChild(acc);
        addHoverHandlers(row, level);
        bindClick(row, node);
      }

      panel.appendChild(row);
    }
    return panel;
  }

  var allPanels = [];

  function addHoverHandlers(row, level) {
    row.addEventListener('mouseenter', function () {
      if (row.__child) openChild(row, level);
      else closeFrom(level);
    });
  }

  function bindSubClick(row, level) {
    row.addEventListener('click', function () { openChild(row, level); });
  }

  function bindClick(row, node) {
    row.addEventListener('click', function () {
      if (node.enabled === false) return;
      try { window.fnMenu.invoke(node.id); } catch (_) {}
    });
  }

  /* ---------- 展开 / 收起 ---------- */

  function closeFrom(level, silent) {
    var changed = false;
    /* 关掉层级 > level 的所有面板 */
    for (var i = openChain.length - 1; i >= 0; i--) {
      if (openChain[i].panel.dataset.level - 0 > level) {
        hidePanel(openChain[i].panel);   /* 退场淡出后才 display:none（mac / 减少动效时仍立即隐藏） */
        openChain.splice(i, 1);
        changed = true;
      }
    }
    /* mac 的贴合窗（透明）要跟着可见面板缩回去；openChild 内部先 silent 收起旧子菜单，
     * 避免「先缩到主面板再扩到新子菜单」闪一下。 */
    if (changed && __isMac && !silent) fitVisible();
  }

  function openChild(row, level) {
    var child = row.__child;
    if (!child) return;
    closeFrom(level, true);
    /* closeFrom 可能刚给同一个面板排了延迟隐藏（重新悬停同一个父项），这里撤销 */
    showPanelNow(child);
    clearTimeout(child.__hideTimer);
    child.__hideTimer = null;
    child.style.display = 'block';
    child.style.visibility = 'hidden';   /* 先量尺寸，等窗口扩好再显形，避免被旧视口裁一帧 */
    armEnter(child);                     /* 起始态透明+上移 4px；只改 opacity/transform，不动 layout */
    if (openChain.length === 0 || openChain[openChain.length - 1].panel !== child) {
      openChain.push({ item: row, panel: child });
    }

    var winW = 0, winH = 0;
    if (__isMac) {
      /* mac：窗口紧贴主面板，子菜单只能靠「先把窗口扩到刚好包住父面板 + 子面板」腾位置。
       * 这里直接用布局尺寸算目标，不依赖 root.clientWidth（setBounds 后视口异步更新）。 */
      var host = row.parentElement;
      var cw = child.offsetWidth || 200;
      var chh = child.offsetHeight || 100;
      var left = (host.offsetLeft || PAD) + host.offsetWidth + GAP;
      var top = Math.max(PAD, host.offsetTop + row.offsetTop - 8);   /* 与 positionChild 的夹取一致，避免底部被窗口裁掉 */
      var baseRight = basePanel ? basePanel.offsetLeft + basePanel.offsetWidth : PAD;
      var baseBottom = basePanel ? basePanel.offsetTop + basePanel.offsetHeight : PAD;
      var fw = Math.ceil(Math.max(baseRight, left + cw) + PAD);
      var fh = Math.ceil(Math.max(baseBottom, top + chh) + PAD);
      try {
        var got = window.fnMenu.fit({ w: fw, h: fh });
        if (got && got.w > 0 && got.h > 0) { winW = got.w; winH = got.h; }
      } catch (_) {}
      if (!winW || !winH) { winW = fw; winH = fh; }
    }

    positionChild(row, child, winW, winH);
    if (__isMac) {
      /* 等窗口尺寸在合成器生效后再显示，避免子菜单被旧视口裁掉一帧 */
      try { requestAnimationFrame(function () { child.style.visibility = 'visible'; playEnter(child); }); }
      catch (_) { child.style.visibility = 'visible'; playEnter(child); }
    } else {
      child.style.visibility = 'visible';
      playEnter(child);
    }
  }

  function positionChild(row, child, winW, winH) {
    var host = row.parentElement;                 /* 父面板 */
    var hostLeft = host.offsetLeft || PAD;
    var cw = child.offsetWidth || 200;
    var chh = child.offsetHeight || 100;
    var rootW = winW || root.clientWidth || window.innerWidth;
    var rootH = winH || root.clientHeight || window.innerHeight;

    var left = hostLeft + host.offsetWidth + GAP;
    if (left + cw > rootW - PAD) {
      if (__isMac) {
        /* mac 窗口已按可见面板贴合，正常不会进这里；真到屏幕右缘放不下时贴右缘，
         * 而不是像 Windows 那样翻到父面板左侧压字。 */
        left = Math.max(PAD, rootW - PAD - cw);
      } else {
        left = hostLeft - cw - GAP;
        if (left < PAD) left = Math.max(PAD, rootW - PAD - cw);
      }
    }
    child.style.left = Math.round(left) + 'px';

    var rowTop = host.offsetTop + row.offsetTop;
    var top = rowTop - 8;
    var maxTop = rootH - PAD - chh;
    if (top > maxTop) top = maxTop;
    if (top < PAD) top = PAD;
    child.style.top = Math.round(top) + 'px';
  }

  /* ---------- 尺寸测量 ----------
   * v4.0.1（用户工单「点 ☰ 菜单压成 150×260、文字溢出、两套文字叠在一起」）——
   * 旧实现读 panel.offsetWidth：.panel 是 position:absolute 且没有显式宽度，shrink-to-fit
   * 会被包含块（#root = 窗口宽）夹住；窗口又是 320×420 的预建隐藏窗，于是量出来≈0，
   * 被 Math.max(150,…) 兜到下限，setBounds 成 150×260，窗口变小又反过来夹住下一次测量 —— 自锁。
   * 现在 CSS 给 .panel 显式 width:max-content（宽度只由内容决定，与窗口多大无关），
   * 这里直接读布局矩形；并在布局/字体稳定后再补量一次。
   */

  function panelRect(panel) {
    if (!panel) return { w: 0, h: 0 };
    var r = panel.getBoundingClientRect();
    return {
      w: Math.round(r.width) || Math.round(panel.scrollWidth) || 0,
      h: Math.round(r.height) || Math.round(panel.scrollHeight) || 0,
    };
  }

  function needWidth(panel) {
    var w = panelRect(panel).w;
    var childMax = 0;
    var rows = panel.children;
    for (var i = 0; i < rows.length; i++) {
      var c = rows[i].__child;
      if (c) childMax = Math.max(childMax, needWidth(c));
    }
    return childMax > 0 ? w + GAP + childMax : w;
  }

  function maxHeight() {
    var h = 0;
    for (var i = 0; i < allPanels.length; i++) h = Math.max(h, panelRect(allPanels[i]).h);
    return h;
  }

  /* v5.1.17-menu-fit：当前可见面板（主面板 + 已展开的子菜单）的并集尺寸（含 PAD 余量）。
   * mac 的贴合窗按它扩/缩；Windows 仍用 needWidth 一次性预留全部子菜单宽度（多出来的是透明像素）。 */
  function visibleSize() {
    var w = 0, h = 0;
    for (var i = 0; i < allPanels.length; i++) {
      var p = allPanels[i];
      if (!p || p.style.display === 'none') continue;
      w = Math.max(w, (p.offsetLeft || 0) + (p.offsetWidth || 0));
      h = Math.max(h, (p.offsetTop || 0) + (p.offsetHeight || 0));
    }
    return { w: Math.ceil(w + PAD), h: Math.ceil(h + PAD) };
  }
  function fitVisible() {
    if (!__isMac) return;
    var s = visibleSize();
    try { window.fnMenu.fit({ w: s.w, h: s.h }); } catch (_) {}
  }

  /* v4.0.1：子菜单面板在测量时是 display:none，量出来恒为 0 —— 于是窗口宽度只按主面板算，
   * 展开子菜单时右侧没位置，positionChild 只能翻到左边压在主面板上（「两套文字叠在一起」）。
   * 这里在测量期间临时把所有面板设为可布局（visibility:hidden 不会真的显示），量完恢复。 */
  function withAllPanelsMeasurable(fn) {
    var saved = [];
    for (var i = 0; i < allPanels.length; i++) {
      var p = allPanels[i];
      saved.push({ p: p, d: p.style.display, v: p.style.visibility });
      p.style.display = 'block';
      p.style.visibility = 'hidden';
    }
    try {
      return fn();
    } finally {
      for (var j = 0; j < saved.length; j++) {
        saved[j].p.style.display = saved[j].d;
        saved[j].p.style.visibility = saved[j].v;
      }
    }
  }

  /* ---------- 入口 ---------- */

  /* v3.0.82：窗口常驻复用后，连续开关同一个菜单会重复推同一份数据。
   * 结构没变就不重建 DOM（几百个节点全销毁重插是肉眼可见的一下顿），只重新量尺寸回报；
   * 有变化（勾选态/后台窗口列表/透明界面滑块）才整棵重建。 */
  var __lastKey = '';

  var __lastReported = { w: 0, h: 0 };
  var __measureSeq = 0;

  /* 量「窗口目标尺寸」。
   * v5.1.17-menu-fit：mac 按可见面板贴合，不预留看不见的子菜单宽度（v5.1.18 起窗口透明，
   * 预留也不会有黑块，但贴合后窗口更小、不会在桌面上占一大块看不见的点击区）：
   *   - 没有子菜单展开：只按主面板量（宽度 = panelW + 2*PAD）；
   *   - 有子菜单展开：窗口尺寸由 openChild()/closeFrom() 的 fit 负责，这里直接不上报。
   * Windows 保持 v4.0.1 的旧口径（主面板 + 最宽子菜单 + 阴影边距），视觉不变。 */
  function measureTarget() {
    if (__isMac) {
      var r = panelRect(basePanel);
      return { w: Math.round(r.w + PAD * 2), h: Math.round(r.h + PAD * 2), rawW: r.w, rawH: r.h };
    }
    var m = withAllPanelsMeasurable(function () {
      return { w: needWidth(basePanel), h: maxHeight() };
    });
    return { w: Math.round(m.w + PAD * 2), h: Math.round(m.h + PAD * 2), rawW: m.w, rawH: m.h };
  }

  function measureAndReport(opts) {
    if (!basePanel) return;
    /* mac：有子菜单展开时，窗口尺寸归 openChild()/closeFrom() 的 fit 管；此时若再按
     * 主面板尺寸上报，主进程会把刚扩大的窗口缩回去，把子菜单裁掉。 */
    if (__isMac && openChain.length > 0) return;
    var force = !!(opts && opts.force);
    var final = !!(opts && opts.final);
    var t = measureTarget();
    var w = t.w;
    var h = t.h;
    /* v4.0.1：内容尺寸明显小于「最小面板」时，说明这一帧还没完成布局（预热窗口刚 show、
     * 首帧还没排），此时上报只会让主进程把菜单压扁。直接不报，交给稳定帧后的补量。
     * Windows 阈值等价于旧的 m.w<150 / m.h<80（含两侧 PAD 36）；mac 贴合后阈值按实际尺寸调小。 */
    if (!final && (__isMac ? (w < 60 || h < 40) : (t.rawW < 150 || t.rawH < 80))) return;
    /* v4.0.1：Windows 下限从 150 抬到 200（150 是「量到接近 0 被 clamp」的特征值）。
     * mac 贴合窗可以合法地小于 200（例如只有 2~3 项的短菜单），下限放宽。 */
    var minW = __isMac ? 60 : 200;
    var minH = __isMac ? 40 : 120;
    var maxW = __isMac ? 820 : 780;
    var maxH = __isMac ? 920 : 880;
    w = Math.max(minW, Math.min(maxW, w));
    h = Math.max(minH, Math.min(maxH, h));
    if (!force && w === __lastReported.w && h === __lastReported.h) return;
    __lastReported = { w: w, h: h };
    try { window.fnMenu.ready({ w: w, h: h }); } catch (_) {}
  }

  /* v4.0.1：同步量一次先让窗口尽快有正确尺寸，再等「双 rAF + 字体就绪」补量一次。
   * 首帧字体回退（PingFang → 雅黑）会让文字宽度差几个像素，补量只在尺寸变化时上报。 */
  function measureAndReportStable() {
    measureAndReport({ force: true, final: false });
    var seq = ++__measureSeq;
    function again() {
      if (seq !== __measureSeq || !basePanel) return;
      measureAndReport({ force: false, final: true });
    }
    try {
      requestAnimationFrame(function () {
        requestAnimationFrame(function () {
          try {
            if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
              document.fonts.ready.then(again, again);
            } else again();
          } catch (_) { again(); }
        });
      });
    } catch (_) { again(); }
  }

  function resetOpenChain() {
    openChain = [];
    for (var i = 0; i < allPanels.length; i++) {
      if ((allPanels[i].dataset.level - 0) > 0) {
        var p = allPanels[i];
        /* 这里立即隐藏：紧跟着就要给主面板重新做入场动画，不能留退场残影 */
        clearTimeout(p.__hideTimer); p.__hideTimer = null;
        clearTimeout(p.__enterTimer); p.__enterTimer = null;
        p.classList.remove('wui-prep', 'wui-leave');
        p.style.display = 'none';
        p.style.visibility = 'hidden';
      }
    }
    if (basePanel) basePanel.style.visibility = 'visible';
    if (__isMac) fitVisible();
  }

  /* v4.0.1：自证日志——出问题时一眼能看出是「量小了」还是「窗口没起来」 */
  function diagMeasure(stage) {
    try {
      if (!window.fnMenu || typeof window.fnMenu.diag !== 'function' || !basePanel) return;
      window.fnMenu.diag('menu.custom.measure', {
        stage: stage,
        items: basePanel.querySelectorAll('.item').length,
        panelW: basePanel.offsetWidth,
        panelH: basePanel.offsetHeight,
        panelScrollW: basePanel.scrollWidth,
        panelRectW: panelRect(basePanel).w,
        rootW: root.clientWidth,
        winW: window.innerWidth,
        dpr: window.devicePixelRatio || 1,
        platform: __isMac ? 'darwin' : 'other',
        pad: PAD,
        macFit: __isMac,
        visW: __isMac ? visibleSize().w : 0,
        visH: __isMac ? visibleSize().h : 0,
        vis: document.visibilityState,
      });
    } catch (_) {}
  }

  function build(data) {
    var key = '';
    try {
      key = JSON.stringify({
        i: (data && data.items) || [],
        t: (data && data.theme) || '',
        a: (data && data.alpha != null) ? Number(data.alpha) : 0.92,
      });
    } catch (_) { key = ''; }

    if (key && key === __lastKey && basePanel) {
      resetOpenChain();
      measureAndReportStable();
      /* 复用路径：DOM 不重建，主面板还是上次的满不透明态，这里重放入场动画。
         放在 measureAndReportStable() 之后——入场态只改 opacity/transform，不影响已量好的尺寸。 */
      armEnter(basePanel);
      playEnter(basePanel);
      return;
    }
    __lastKey = key;

    allPanels = [];
    openChain = [];
    root.innerHTML = '';
    document.body.className = (data && data.theme === 'glass') ? 'glass' : 'dark';
    /* v3.0.81：菜单背景 alpha 跟随「透明界面」滑块（main 随 fnmenu:data 一起下发）。
     * v4.0.1：菜单是瞬时浮层，背景必须压住桌面图标——下限锁到 0.9，
     * 不再跟着滑块一路降到 0.38（用户工单症状 2：桌面图标透过菜单）。 */
    try {
      var __a = (data && data.alpha != null) ? Number(data.alpha) : 0.92;
      if (!isFinite(__a) || __a < 0) __a = 0.92;
      if (__a > 1) __a = 1;
      if (__a < 0.9) __a = 0.9;
      document.documentElement.style.setProperty('--fnos-ui-a', String(__a));
    } catch (_) {}

    basePanel = makePanel((data && data.items) || [], 0);
    /* 全部面板此刻均为 display:block + visibility:hidden，可量尺寸 */
    for (var i = 0; i < allPanels.length; i++) {
      if (allPanels[i].dataset.level - 0 > 0) allPanels[i].style.display = 'none';
    }
    basePanel.style.visibility = 'visible';
    diagMeasure('build');
    measureAndReportStable();
    /* 入场动画：测量完成后再注入起始态（opacity:0 + translateY(-6px)）。
       只影响绘制，不影响任何 offsetWidth / getBoundingClientRect 读数。 */
    armEnter(basePanel);
    playEnter(basePanel);
  }

  /* 点击空白关闭 */
  document.addEventListener('mousedown', function (e) {
    if (!e.target || !e.target.closest || !e.target.closest('.panel')) {
      try { window.fnMenu.close(); } catch (_) {}
    }
  }, true);

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { try { window.fnMenu.close(); } catch (_) {} }
  }, true);

  /* 右键/滚轮不下传 */
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  document.addEventListener('wheel', function (e) { e.preventDefault(); }, { passive: false });

  /* 菜单窗是 hide→show 复用的：隐藏期间先把主面板送回透明起始态，
     再次 show 时就不会先闪一帧上次的满不透明菜单，等数据到达再淡入。
     显示后 700ms 仍没收到数据就强制恢复可见，保证不会出现「隐形菜单」。 */
  document.addEventListener('visibilitychange', function () {
    if (!basePanel) return;
    if (document.visibilityState === 'hidden') {
      clearTimeout(basePanel.__showTimer);
      basePanel.__showTimer = null;
      armEnter(basePanel);
      return;
    }
    clearTimeout(basePanel.__showTimer);
    basePanel.__showTimer = setTimeout(function () {
      basePanel.__showTimer = null;
      if (document.visibilityState === 'hidden') return;
      basePanel.classList.remove('wui-prep');
    }, 700);
  });

  window.fnMenu.onData(build);
  /* v4.0.1：主进程判定上报尺寸可疑（窗口被压扁）时回推这里重测一次 */
  try {
    if (typeof window.fnMenu.onRemeasure === 'function') {
      window.fnMenu.onRemeasure(function () {
        diagMeasure('remeasure');
        measureAndReportStable();
      });
    }
  } catch (_) {}
})();
