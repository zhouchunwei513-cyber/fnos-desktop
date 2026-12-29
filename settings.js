/* global fnosSettings */
// 设置页：启动密码 + 快捷键自定义
(() => {
  const $ = (id) => document.getElementById(id);
  const clampInt = (v, min, max, dflt) => {
    const n = Math.round(Number(v));
    if (!isFinite(n)) return dflt;
    return Math.max(min, Math.min(max, n));
  };

  // 玻璃自定义下拉：统一处理 open/选中/取值，并暴露 value/disable 兼容旧调用
  function bindGlassSelect(el, onChange) {
    if (!el) return null;
    const valueEl = el.querySelector('.glass-select-value');
    const options = Array.from(el.querySelectorAll('.glass-select-option'));
    const api = {
      get value() { return el.getAttribute('data-value') || ''; },
      set value(v) {
        const val = String(v);
        el.setAttribute('data-value', val);
        const opt = options.find((o) => o.getAttribute('data-value') === val);
        if (valueEl) valueEl.textContent = opt ? opt.textContent : (options[0]?.textContent || '');
        options.forEach((o) => o.classList.toggle('selected', o.getAttribute('data-value') === val));
      },
      set disabled(v) {
        if (v) { el.setAttribute('aria-disabled', 'true'); el.style.opacity = '.5'; el.style.pointerEvents = 'none'; }
        else { el.removeAttribute('aria-disabled'); el.style.opacity = ''; el.style.pointerEvents = ''; }
      },
      addEventListener(_type, fn) { el._changeFn = fn; },
    };
    options.forEach((opt) => {
      opt.addEventListener('click', (e) => {
        e.stopPropagation();
        api.value = opt.getAttribute('data-value');
        el.classList.remove('open');
        if (typeof el._changeFn === 'function') el._changeFn({ target: api });
        if (typeof onChange === 'function') onChange(api.value);
      });
    });
    const toggle = (e) => {
      if (el.getAttribute('aria-disabled') === 'true') return;
      e.stopPropagation();
      document.querySelectorAll('.glass-select.open').forEach((s) => { if (s !== el) s.classList.remove('open'); });
      el.classList.toggle('open');
    };
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(e); }
      else if (e.key === 'Escape') el.classList.remove('open');
    });
    document.addEventListener('click', () => el.classList.remove('open'));
    api.value = el.getAttribute('data-value') || options[0]?.getAttribute('data-value') || '';
    return api;
  }

  // v2.0.0：开机自启动 DOM
  const autostartToggle = $('autostart-toggle');
  const autostartText = $('autostart-text');
  const autostartHint = $('autostart-hint');
  // v4.0.48：保持登录开关
  const keepLoginToggle = $('keep-login-toggle');
  const keepLoginHint = $('keep-login-hint');

  const pwdForm = $('pwd-form');
  const oldPwd = $('old-pwd');
  const newPwd = $('new-pwd');
  const confirmPwd = $('confirm-pwd');
  const pwdError = $('pwd-error');
  const pwdStatus = $('pwd-status');
  const pwdCancel = $('pwd-cancel');

  const hkLock = $('hk-lock');
  const hkHide = $('hk-hide');
  const hkError = $('hk-error');
  const hkSave = $('hk-save');
  const hkReset = $('hk-reset');
  const btnClose = $('btn-close');

  const versionLine = $('version-line');

  // v1.16.1：无操作自动锁定
  const autoLockSel = bindGlassSelect(document.querySelector('[data-select="auto-lock"]'));
  const autoLockHint = $('auto-lock-hint');

  // v2.1.11：快捷方式打开应用后主程序后台化方式
  const shortcutHideSel = bindGlassSelect(document.querySelector('[data-select="shortcut-hide-mode"]'));

  const DEFAULTS = { lockApp: 'Ctrl+Alt+L', hideAll: 'Ctrl+Alt+H' };

  function updateAutoLockHint(hasPwd, mins) {
    if (!autoLockHint) return;
    if (!hasPwd) {
      autoLockHint.textContent = '请先设置启动密码后再开启自动锁定。';
      autoLockSel && (autoLockSel.disabled = true);
      return;
    }
    autoLockSel && (autoLockSel.disabled = false);
    if (!mins || mins <= 0) {
      autoLockHint.textContent = '已关闭。';
    } else {
      autoLockHint.textContent = `已开启：键鼠无操作 ${mins} 分钟后自动锁定，恢复时需输入启动密码。`;
    }
  }

  function showError(el, msg) {
    if (!el) return;
    if (!msg) { el.hidden = true; el.textContent = ''; return; }
    el.textContent = msg; el.hidden = false;
  }

  function setPwdStatus(has) {
    if (has) {
      pwdStatus.classList.remove('off');
      pwdStatus.innerHTML = '<span class="dot-ok"></span><span>当前已设置启动密码</span>';
      oldPwd.placeholder = '当前密码';
      $('old-wrap').style.display = '';
    } else {
      pwdStatus.classList.add('off');
      pwdStatus.innerHTML = '<span class="dot-ok"></span><span>当前未设置启动密码</span>';
      oldPwd.placeholder = '当前未设置，留空即可';
      $('old-wrap').style.display = 'none';
    }
  }

  // --------- 快捷键捕获 ---------
  const SPECIAL = {
    Control: 'Ctrl', Meta: 'Meta', Command: 'Command', Alt: 'Alt', Shift: 'Shift',
  };
  const NICE_KEY = {
    ' ': 'Space', '+': 'Plus', '-': 'Minus', ',': 'Comma', '.': 'Period',
    '/': 'Slash', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote',
    '[': 'BracketLeft', ']': 'BracketRight', '`': 'Backquote',
    ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right',
  };

  function eventToAccelerator(e) {
    const parts = [];
    if (e.ctrlKey) parts.push('Ctrl');
    if (e.altKey) parts.push('Alt');
    if (e.shiftKey) parts.push('Shift');
    if (e.metaKey) parts.push('Meta');
    let key = e.key;
    if (!key) return '';
    if (SPECIAL[key]) return ''; // 单独按修饰键不完成
    if (/^F\d{1,2}$/.test(key)) {
      parts.push(key);
    } else if (/^[a-zA-Z]$/.test(key)) {
      parts.push(key.toUpperCase());
    } else if (/^[0-9]$/.test(key)) {
      parts.push(key);
    } else if (NICE_KEY[key]) {
      parts.push(NICE_KEY[key]);
    } else {
      return '';
    }
    return parts.join('+');
  }

  function bindHotkeyInput(input) {
    input.addEventListener('keydown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { input.blur(); input.classList.remove('recording'); return; }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        input.value = '';
        input.classList.remove('recording');
        return;
      }
      if (!e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        // 必须带修饰键（避免和网页输入冲突）
        return;
      }
      const acc = eventToAccelerator(e);
      if (acc) {
        input.value = acc;
        input.classList.remove('recording');
        showError(hkError, '');
      }
    });
    input.addEventListener('focus', () => {
      input.classList.add('recording');
      input.placeholder = '按下组合键（Esc 取消）';
    });
    input.addEventListener('blur', () => {
      input.classList.remove('recording');
      input.placeholder = '点击此处并按下组合键';
    });
    input.addEventListener('click', () => input.focus());
  }

  bindHotkeyInput(hkLock);
  bindHotkeyInput(hkHide);

  document.querySelectorAll('.hotkey-clear').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = $(btn.dataset.target);
      if (t) t.value = '';
      showError(hkError, '');
    });
  });

  // --------- 密码保存 ---------
  pwdForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const oldV = oldPwd.value || '';
    const newV = newPwd.value || '';
    const confirmV = confirmPwd.value || '';
    if (newV && newV.length < 4) { showError(pwdError, '新密码至少 4 位'); return; }
    if (newV !== confirmV) { showError(pwdError, '两次输入的新密码不一致'); return; }
    showError(pwdError, '');
    const btn = $('pwd-save');
    btn.disabled = true; btn.textContent = '保 存 中';
    try {
      const res = await fnosSettings.setPassword({ oldPassword: oldV, newPassword: newV });
      if (res && res.ok) {
        oldPwd.value = newPwd.value = confirmPwd.value = '';
        const info = await fnosSettings.getSettings();
        setPwdStatus(!!info?.hasPassword);
        if (autoLockSel) updateAutoLockHint(!!info?.hasPassword, Number(autoLockSel.value) || 0);
        btn.textContent = '已 保 存';
        setTimeout(() => { btn.textContent = '保存密码'; }, 1400);
      } else {
        showError(pwdError, (res && res.error) || '保存失败');
      }
    } catch (err) {
      showError(pwdError, err?.message || '保存失败');
    } finally {
      btn.disabled = false;
      if (btn.textContent === '保 存 中') btn.textContent = '保存密码';
    }
  });

  pwdCancel.addEventListener('click', () => {
    oldPwd.value = newPwd.value = confirmPwd.value = '';
    showError(pwdError, '');
  });

  // --------- 快捷键保存 ---------
  hkSave.addEventListener('click', async () => {
    const lockAcc = (hkLock.value || '').trim();
    const hideAcc = (hkHide.value || '').trim();
    if (lockAcc && hideAcc && lockAcc === hideAcc) {
      showError(hkError, '两个快捷键不能相同'); return;
    }
    showError(hkError, '');
    hkSave.disabled = true; hkSave.textContent = '保 存 中';
    try {
      const res = await fnosSettings.setShortcuts({ lockApp: lockAcc, hideAll: hideAcc });
      if (res && res.ok) {
        hkSave.textContent = '已 保 存';
        setTimeout(() => { hkSave.textContent = '保存快捷键'; }, 1400);
      } else {
        showError(hkError, (res && res.error) || '保存失败');
      }
    } catch (err) {
      showError(hkError, err?.message || '保存失败');
    } finally {
      hkSave.disabled = false;
      if (hkSave.textContent === '保 存 中') hkSave.textContent = '保存快捷键';
    }
  });

  hkReset.addEventListener('click', () => {
    hkLock.value = DEFAULTS.lockApp;
    hkHide.value = DEFAULTS.hideAll;
    showError(hkError, '');
  });

  // --------- URL 重写 ---------
  const rwList = document.getElementById('rewrite-list');
  const rwAdd = document.getElementById('rw-add');
  const rwSave = document.getElementById('rw-save');
  const rwError = document.getElementById('rw-error');
  // v1.69.0：完整 HTML 转义（原实现只转义双引号，地址含 & < > 等字符时会把
  // value 属性截断/渲染错乱，截图里"外网地址末尾乱码 ʂ"即由此类字符污染导致）
  const escAttr = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/'/g, '&#39;');
  // 只保留可打印 ASCII（URL 合法字符），过滤控制符与不可见/异常 Unicode（乱码来源）
  const cleanUrlInput = (s) => String(s == null ? '' : s).replace(/[^\x20-\x7E]/g, '');
  const rwTpl = (m = '', r = '') => {
    const row = document.createElement('div');
    row.className = 'rewrite-row';
    const __m = escAttr(cleanUrlInput(m)), __r = escAttr(cleanUrlInput(r));
    row.innerHTML = `
      <div class="rw-line1"><div class="input-wrap glass-input"><input class="rw-match" placeholder="内网端口或路径，例如 5667 或 /movie/ 或 http://192.168.1.10:5666" value="${__m}" title="${__m}" spellcheck="false"/></div></div>
      <div class="rw-line2">
        <div class="rewrite-arrow">→</div>
        <div class="input-wrap glass-input"><input class="rw-replace" placeholder="外网完整地址，例如 https://nas.example.com:5667/" value="${__r}" title="${__r}" spellcheck="false"/></div>
        <button type="button" class="rewrite-del" title="删除">×</button>
      </div>`;
    // 输入时同步 title，鼠标悬停即可看到完整地址（长 URL 不再只能看到尾巴）
    row.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => { inp.title = inp.value; }));
    row.querySelector('.rewrite-del').addEventListener('click', () => row.remove());
    rwList.appendChild(row);
  };
  rwAdd.addEventListener('click', () => rwTpl());
  rwSave.addEventListener('click', async () => {
    const rows = [...rwList.querySelectorAll('.rewrite-row')];
    const list = [];
    for (const row of rows) {
      const m = cleanUrlInput(row.querySelector('.rw-match').value).trim();
      const r = cleanUrlInput(row.querySelector('.rw-replace').value).trim();
      if (!m && !r) continue;
      if (!m || !r) { showError(rwError, '规则的左右两侧都要填'); return; }
      try { new URL(r); } catch { showError(rwError, `右侧不是有效的完整地址：${r}`); return; }
      // v5.3.20：拦住「同一个主机同一端口只把 http 换成 https」这种必然打不通的规则 ——
      // 一个 TCP 端口不可能既讲明文 HTTP 又讲 TLS（实测 NAS 5666 收 TLS 握手会回
      // `wrong version number`，页面直接 ERR_TOO_MANY_REDIRECTS）。飞牛的 HTTPS 端口是 5667。
      try {
        if (/^https?:\/\//i.test(m)) {
          const a = new URL(m), b = new URL(r);
          const ap = a.port || (a.protocol === 'https:' ? '443' : '80');
          const bp = b.port || (b.protocol === 'https:' ? '443' : '80');
          if (a.protocol !== b.protocol && a.hostname.toLowerCase() === b.hostname.toLowerCase() && ap === bp) {
            showError(rwError, `同一端口不可能同时提供 HTTP 与 HTTPS：${a.host} 的 ${ap} 端口只有一种协议。飞牛的 HTTPS 端口是 5667，请把右侧改成 https://${a.hostname}:5667/ 或换成外网域名。`);
            return;
          }
        }
      } catch (_) {}
      list.push({ match: m, replace: r });
    }
    rwSave.disabled = true; rwSave.textContent = '保 存 中';
    try {
      const res = await fnosSettings.setUrlRewrites(list);
      if (res && res.ok) {
        rwSave.textContent = '已 保 存';
        setTimeout(() => { rwSave.textContent = '保存规则'; }, 1400);
      } else {
        showError(rwError, (res && res.error) || '保存失败');
      }
    } catch (err) {
      showError(rwError, err?.message || '保存失败');
    } finally {
      rwSave.disabled = false;
      if (rwSave.textContent === '保 存 中') rwSave.textContent = '保存规则';
    }
  });

  // --------- 界面开关 ---------
  // v1.48.0：窗口已改为无边框 + 自定义标题栏，无系统菜单栏，"自动隐藏菜单栏"选项已移除。
  // v1.52.0：标题栏自动隐藏开关
  const optTbAutoHide = document.getElementById('opt-titlebar-autohide');
  const optTbLabel = document.getElementById('opt-titlebar-autohide-label');
  const syncTbLabel = () => { if (optTbLabel) optTbLabel.textContent = optTbAutoHide && optTbAutoHide.checked ? '已开启（悬停顶部/按ALT调出）' : '已关闭（标题栏常驻）'; };
  if (optTbAutoHide) {
    optTbAutoHide.addEventListener('change', syncTbLabel);
  }
  // v3.0.23：隐藏账号悬浮球（有用户反馈球挡操作）
  const optHideBall = document.getElementById('opt-hide-account-ball');
  const optHideBallLabel = document.getElementById('opt-hide-account-ball-label');
  const syncHideBallLabel = () => {
    if (optHideBallLabel) optHideBallLabel.textContent = (optHideBall && optHideBall.checked) ? '已隐藏' : '已显示';
  };
  if (optHideBall) optHideBall.addEventListener('change', syncHideBallLabel);

  // v5.3.45：关闭应用窗口时隐藏到托盘（全局开关）
  const optHideAppOnClose = document.getElementById('opt-hide-app-on-close');
  const optHideAppOnCloseLabel = document.getElementById('opt-hide-app-on-close-label');
  const syncHideAppOnCloseLabel = () => {
    if (optHideAppOnCloseLabel) optHideAppOnCloseLabel.textContent = (optHideAppOnClose && !optHideAppOnClose.checked) ? '已关闭（× 直接关闭窗口）' : '已开启（隐藏到托盘）';
  };
  if (optHideAppOnClose) optHideAppOnClose.addEventListener('change', syncHideAppOnCloseLabel);

  // v5.4.77：快捷方式启动的应用在托盘显示独立图标
  const optAppTrayIcon = document.getElementById('opt-app-tray-icon');
  const optAppTrayIconLabel = document.getElementById('opt-app-tray-icon-label');
  const syncAppTrayIconLabel = () => {
    if (optAppTrayIconLabel) optAppTrayIconLabel.textContent = (optAppTrayIcon && !optAppTrayIcon.checked) ? '已关闭（只在主托盘管理）' : '已开启（显示独立图标）';
  };
  if (optAppTrayIcon) optAppTrayIcon.addEventListener('change', syncAppTrayIconLabel);

  // v5.4.53（用户需求）：窗口比例（主窗 / 应用窗 / 应用窗锁比例）
  // v5.4.53：窗口比例改成玻璃自定义下拉（与全局 .glass-select 统一风格）
  const optWinRatio = bindGlassSelect(document.querySelector('[data-select="window-ratio"]'));
  const optAppWinRatio = bindGlassSelect(document.querySelector('[data-select="app-window-ratio"]'));
  const optAppWinLock = document.getElementById('opt-app-window-lock-ratio');
  const optAppWinLockLabel = document.getElementById('opt-app-window-lock-ratio-label');
  const syncAppWinLockLabel = () => {
    if (optAppWinLockLabel) optAppWinLockLabel.textContent = (optAppWinLock && !optAppWinLock.checked) ? '已关闭（可自由拖动）' : '已开启（拖动保持比例）';
  };
  if (optAppWinLock) optAppWinLock.addEventListener('change', syncAppWinLockLabel);

  // v3.0.76（用户要求：删除深色模式，改成调透明度）——
  // 「透明界面」由开关改为百分比滑块：0% = 深色实底（原深色模式）、100% = 完全透明。
  // 拖动时只做预览（本页立即变 + 广播给其它窗口），点「保存界面设置」才落盘生效。
  const optUiAlpha = document.getElementById('opt-ui-alpha');
  const optUiAlphaVal = document.getElementById('opt-ui-alpha-val');
  let uiAlphaPct = 62;
  const syncUiAlphaLabel = () => {
    if (optUiAlphaVal) optUiAlphaVal.textContent = String(uiAlphaPct) + '%';
  };
  const applyUiAlphaLocal = () => {
    try {
      const el = document.documentElement;
      el.style.setProperty('--fnos-ui-a', String((100 - uiAlphaPct) / 100));
      el.classList.toggle('fnos-ui-transparent', uiAlphaPct > 0);
    } catch (_) {}
  };

  // v3.0.70：标题栏四角 / 窗口四角（圆角 / 直角，可分别设置；保存时生效）
  const barCornerGroup = document.querySelector('[data-bar-corner]');
  const winCornerGroup = document.querySelector('[data-win-corner]');
  // v4.0.39：五档圆角（小/大圆角、小/大半圆角、直角）。旧值 round/half 迁移为「大」档，保持原观感。
  const __cornerNorm = (v) => {
    if (v === 'round-small' || v === 'round-large' || v === 'half-small' || v === 'half-large' || v === 'square') return v;
    if (v === 'round') return 'round-large';
    if (v === 'half') return 'half-large';
    return 'round-large';
  };
  const tbCorner = { bar: 'round-large', win: 'round-large' };
  const syncCornerBtns = () => {
    if (barCornerGroup) {
      barCornerGroup.querySelectorAll('.tb-mat-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-corner') === tbCorner.bar);
      });
    }
    if (winCornerGroup) {
      winCornerGroup.querySelectorAll('.tb-mat-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-corner') === tbCorner.win);
      });
    }
  };
  if (barCornerGroup) {
    barCornerGroup.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tb-mat-btn') : null;
      if (!btn) return;
      // v3.0.74：新增 half（半圆角）——上两角圆、下两角直角
      const __bcv = btn.getAttribute('data-corner');
      tbCorner.bar = __cornerNorm(__bcv);
      syncCornerBtns();
      tbPreview(); // v3.0.71：点选后立即广播预览，标题栏四角即时生效（不必等保存）
    });
  }
  if (winCornerGroup) {
    winCornerGroup.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tb-mat-btn') : null;
      if (!btn) return;
      const __wcv = btn.getAttribute('data-corner');
      tbCorner.win = __cornerNorm(__wcv);
      syncCornerBtns();
      tbPreview(); // v3.0.71：点选后立即广播预览，窗口四角即时生效（不必等保存）
    });
  }

  // v1.58：标题栏材质 / 不透明度 / 磨砂程度 / 颜色
  // v2.17.24：磨砂材质修复（真毛玻璃 + 滑块生效）、颜色改为标准取色器（拾色面板/十六进制/Alpha）
  // v2.19.0：material = 纯色/磨砂玻璃，blur = 磨砂强度
  // v3.0.24：默认值与主进程一致（新装默认 96% 不透明 + 深色，避免标题栏看不见）
// v3.0.78（用户方案）：磨砂 / 纯色两套视觉参数各自独立、互不共用，切换后各自记住自己的值
  const tbState = {
    opacity: 96, color: '#101426', material: 'solid', blur: 20, highlight: 55,
    frostColor: '#FFFFFF', frostAlpha: 10,   // 磨砂：染色 + 玻璃浓度 2~35
    solidColor: '#101426', solidAlpha: 100,  // 纯色：实色 + 浓度 90~100
    divider: true,
  };
  const tbOpacity = document.getElementById('tb-opacity');
  const tbOpacityVal = document.getElementById('tb-opacity-val');
  const tbColorInput = document.getElementById('tb-color-input');
  const tbColorHex = document.getElementById('tb-color-hex');
  const tbColorPreview = document.getElementById('tb-color-preview');
  const tbAlpha = document.getElementById('tb-alpha');
  const tbAlphaVal = document.getElementById('tb-alpha-val');
  const tbColorHint = document.getElementById('tb-color-hint');
  // v2.19.0：材质按钮组 / 磨砂强度
  const tbMatGroup = document.querySelector('[data-tb-material]');
  const tbMaterialHint = document.getElementById('tb-material-hint');
  const tbBlur = document.getElementById('tb-blur');
  const tbBlurVal = document.getElementById('tb-blur-val');
  const tbBlurRow = document.getElementById('tb-blur-row');
  // v2.19.2：磨砂高光强度
  const tbHl = document.getElementById('tb-hl');
  const tbHlVal = document.getElementById('tb-hl-val');
  const tbHlRow = document.getElementById('tb-hl-row');
  // v3.0.78：动态文案 / 分隔线开关
  const tbStrengthTitle = document.getElementById('tb-strength-title');
  const tbStrengthSub = document.getElementById('tb-strength-sub');
  const tbColorTitle = document.getElementById('tb-color-title');
  const tbDivider = document.getElementById('tb-divider');
  const tbDividerRow = document.getElementById('tb-divider-row');

  // #RGB / #RRGGBB / #RRGGBBAA 都收，统一归一成 #RRGGBB（Alpha 交给不透明度滑块，避免两个口径打架）
  const hexOk = (h) => /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(String(h || '').trim());
  const hexNorm6 = (h) => {
    let t = String(h || '').trim();
    if (t.charAt(0) !== '#') t = '#' + t;
    if (!hexOk(t)) return '';
    let body = t.slice(1);
    if (body.length === 3) body = body.split('').map((c) => c + c).join('');
    if (body.length === 8) body = body.slice(0, 6);
    return '#' + body.toUpperCase();
  };

  // 任何一项改动都立刻广播到所有窗口做实时预览（不落盘；点「保存界面设置」才持久化）
  let tbPreviewTimer = null;
  const tbPreview = () => {
    if (tbPreviewTimer) return;
    tbPreviewTimer = setTimeout(() => {
      tbPreviewTimer = null;
      try {
        fnosSettings.previewTitleBar({
          titleBarOpacity: tbState.opacity,
          titleBarColor: tbState.color,
          titleBarMaterial: tbState.material,
          titleBarBlur: tbState.blur,
          titleBarHighlight: tbState.highlight,
          // v3.0.78：磨砂 / 纯色两套参数（各自独立记忆）
          titleBarFrostColor: tbState.frostColor,
          titleBarFrostAlpha: tbState.frostAlpha,
          titleBarSolidColor: tbState.solidColor,
          titleBarSolidAlpha: tbState.solidAlpha,
          titleBarDivider: !!tbState.divider,
          // v3.0.71：四角随预览一起广播 —— v3.0.70 只改本地选中态、从不发预览，页面永远收不到
          barCorner: tbCorner.bar,
          winCorner: tbCorner.win,
          // v3.0.76：透明度滑块拖动即时预览（不落盘）
          uiTransparentAlpha: uiAlphaPct,
          // v4.0.31（用户需求 2）：悬浮球外观也走预览通道（跟随/单独设置 + 材质/颜色/浓度）
          ballAppearanceMode: ballState.mode,
          ballMaterial: ballState.material,
          ballSolidColor: ballState.solidColor,
          ballSolidAlpha: ballState.solidAlpha,
          ballFrostColor: ballState.frostColor,
          ballFrostAlpha: ballState.frostAlpha,
        });
      } catch (_) {}
    }, 40);
  };

  const syncTbMaterialBtns = () => {
    if (tbColorHint) tbColorHint.textContent = '标题栏底色';
    // v2.19.0：材质按钮选中态 + 磨砂强度行的启用状态
    if (tbMatGroup) {
      tbMatGroup.querySelectorAll('.tb-mat-btn').forEach((b) => {
        b.classList.toggle('active', b.getAttribute('data-material') === tbState.material);
      });
    }
    if (tbMaterialHint) {
      tbMaterialHint.textContent = tbState.material === 'frosted'
        ? '磨砂玻璃：透出桌面/背后窗口并模糊，只叠很淡的染色 + 1px 内高光（Windows 原生材质与 20px 圆角不可兼得，这里用实时采样实现）'
        : '纯色：不透明实色，背后什么都不透，只有底色 +（可选）1px 分隔线';
    }
    const frosted = tbState.material === 'frosted';
    // v3.0.78：强度行按材质切换标签 / 取值范围 / 当前值（两套值各自记忆）
    if (tbStrengthTitle) tbStrengthTitle.textContent = frosted ? '玻璃浓度' : '纯色浓度';
    if (tbStrengthSub) {
      tbStrengthSub.textContent = frosted
        ? '染色叠加强度 2%~35%，越低越通透（模糊半径由系统固定，不可调）'
        : '实心色浓度 90%~100%，纯色不透明、不露背后内容';
    }
    if (tbColorTitle) tbColorTitle.textContent = frosted ? '玻璃染色' : '纯色颜色';
    if (tbColorHint) tbColorHint.textContent = frosted ? '磨砂玻璃的染色（很淡地叠在模糊背景上）' : '纯色标题栏的实心颜色';
    if (tbDividerRow) tbDividerRow.style.display = frosted ? 'none' : 'flex';
  };
  const syncTbSliders = () => {
    // v3.0.78：同一个滑杆位，磨砂走 2~35（玻璃浓度），纯色走 90~100（纯色浓度）
    const frosted = tbState.material === 'frosted';
    const v = frosted ? tbState.frostAlpha : tbState.solidAlpha;
    if (tbOpacity) {
      tbOpacity.min = frosted ? '2' : '90';
      tbOpacity.max = frosted ? '35' : '100';
      tbOpacity.value = String(v);
    }
    if (tbOpacityVal) tbOpacityVal.textContent = v + '%';
    // 颜色 alpha 滑块已隐藏（磨砂/纯色浓度各自独立，不再共用颜色 alpha 口径）
    if (tbAlpha) tbAlpha.value = String(tbState.opacity);
    if (tbAlphaVal) tbAlphaVal.textContent = tbState.opacity + '%';
  };
  const tbCurColor = () => (tbState.material === 'frosted' ? tbState.frostColor : tbState.solidColor);
  const syncTbColor = () => {
    const c = tbCurColor();
    if (tbColorInput) tbColorInput.value = c;
    if (tbColorHex && document.activeElement !== tbColorHex) tbColorHex.value = c;
    if (tbColorPreview) tbColorPreview.style.background = c;
  };
  const setTbColor = (c) => {
    const n = hexNorm6(c);
    if (!n) return false;
    if (tbState.material === 'frosted') tbState.frostColor = n; else tbState.solidColor = n;
    tbState.color = n;
    syncTbColor();
    return true;
  };
  // v3.0.78：强度滑杆写入按材质分流（磨砂 → frostAlpha，纯色 → solidAlpha）
  const setTbOpacity = (v) => {
    if (tbState.material === 'frosted') {
      tbState.frostAlpha = clampInt(v, 2, 35, 10);
    } else {
      tbState.solidAlpha = clampInt(v, 90, 100, 100);
      tbState.opacity = tbState.solidAlpha;   // 旧字段兼容
    }
    syncTbSliders();
  };
  // v2.19.0：材质 / 磨砂强度
  const setTbMaterial = (m) => {
    tbState.material = (m === 'frosted') ? 'frosted' : 'solid';
    syncTbMaterialBtns();
    syncTbSliders();
    syncTbColor();
  };
  const setTbBlur = (v) => {
    tbState.blur = clampInt(v, 0, 40, 20);
    if (tbBlur) tbBlur.value = String(tbState.blur);
    if (tbBlurVal) tbBlurVal.textContent = tbState.blur + 'px';
  };
  const setTbHighlight = (v) => {
    tbState.highlight = clampInt(v, 0, 100, 55);
    if (tbHl) tbHl.value = String(tbState.highlight);
    if (tbHlVal) tbHlVal.textContent = String(tbState.highlight);
  };

  if (tbOpacity) tbOpacity.addEventListener('input', () => { setTbOpacity(tbOpacity.value); tbPreview(); });
  if (tbAlpha) tbAlpha.addEventListener('input', () => { setTbOpacity(tbAlpha.value); tbPreview(); });
  if (tbColorInput) tbColorInput.addEventListener('input', () => { if (setTbColor(tbColorInput.value)) tbPreview(); });
  if (tbColorHex) {
    tbColorHex.addEventListener('input', () => { if (setTbColor(tbColorHex.value)) tbPreview(); });
    tbColorHex.addEventListener('blur', () => { if (!hexOk(tbColorHex.value)) tbColorHex.value = tbState.color; });
  }
  // v2.19.0：材质切换 / 磨砂强度拖动 → 立即预览
  if (tbMatGroup) {
    tbMatGroup.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('.tb-mat-btn') : null;
      if (!btn) return;
      setTbMaterial(btn.getAttribute('data-material'));
      tbPreview();
    });
  }
  // v3.0.78：分隔线开关（纯色效果）
  if (tbDivider) tbDivider.addEventListener('change', () => { tbState.divider = !!tbDivider.checked; tbPreview(); });
  if (tbBlur) tbBlur.addEventListener('input', () => { setTbBlur(tbBlur.value); tbPreview(); });
  if (tbHl) tbHl.addEventListener('input', () => { setTbHighlight(tbHl.value); tbPreview(); });
  // v3.0.76：拖动透明界面滑块 —— 本页立刻变 + 广播给其它窗口预览，松手不落盘，点保存才生效
  if (optUiAlpha) {
    optUiAlpha.addEventListener('input', () => {
      uiAlphaPct = Math.max(0, Math.min(100, Math.round(Number(optUiAlpha.value) || 0)));
      syncUiAlphaLabel();
      applyUiAlphaLocal();
      tbPreview();
    });
  }

  // ===== v4.0.31（用户需求 2）：悬浮球外观 —— 跟随标题栏 / 单独设置 =====
  const ballState = { mode: 'follow', material: 'solid', solidColor: '#101426', solidAlpha: 100, frostColor: '#FFFFFF', frostAlpha: 14 };
  const ballModeGroup = document.querySelector('[data-ball-mode]');
  const ballMatGroup = document.querySelector('[data-ball-mat]');
  const ballCustomPanel = document.getElementById('ball-custom-panel');
  const ballSolidRow = document.getElementById('ball-solid-row');
  const ballSolidAlphaRow = document.getElementById('ball-solid-alpha-row');
  const ballFrostRow = document.getElementById('ball-frost-row');
  const ballFrostAlphaRow = document.getElementById('ball-frost-alpha-row');
  const ballSolidColorEl = document.getElementById('ball-solid-color');
  const ballSolidHexEl = document.getElementById('ball-solid-hex');
  const ballSolidAlphaEl = document.getElementById('ball-solid-alpha');
  const ballSolidAlphaValEl = document.getElementById('ball-solid-alpha-val');
  const ballFrostColorEl = document.getElementById('ball-frost-color');
  const ballFrostHexEl = document.getElementById('ball-frost-hex');
  const ballFrostAlphaEl = document.getElementById('ball-frost-alpha');
  const ballFrostAlphaValEl = document.getElementById('ball-frost-alpha-val');

  const syncBallUI = () => {
    const custom = ballState.mode === 'custom';
    if (ballCustomPanel) ballCustomPanel.style.display = custom ? '' : 'none';
    if (ballModeGroup) ballModeGroup.querySelectorAll('.tb-mat-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-ballmode') === ballState.mode));
    if (ballMatGroup) ballMatGroup.querySelectorAll('.tb-mat-btn').forEach((b) => b.classList.toggle('active', b.getAttribute('data-ballmat') === ballState.material));
    const frosted = ballState.material === 'frosted';
    if (ballSolidRow) ballSolidRow.style.display = frosted ? 'none' : '';
    if (ballSolidAlphaRow) ballSolidAlphaRow.style.display = frosted ? 'none' : '';
    if (ballFrostRow) ballFrostRow.style.display = frosted ? '' : 'none';
    if (ballFrostAlphaRow) ballFrostAlphaRow.style.display = frosted ? '' : 'none';
    if (ballSolidColorEl) ballSolidColorEl.value = ballState.solidColor;
    if (ballSolidHexEl && document.activeElement !== ballSolidHexEl) ballSolidHexEl.value = ballState.solidColor;
    if (ballSolidAlphaEl) ballSolidAlphaEl.value = String(ballState.solidAlpha);
    if (ballSolidAlphaValEl) ballSolidAlphaValEl.textContent = ballState.solidAlpha + '%';
    if (ballFrostColorEl) ballFrostColorEl.value = ballState.frostColor;
    if (ballFrostHexEl && document.activeElement !== ballFrostHexEl) ballFrostHexEl.value = ballState.frostColor;
    if (ballFrostAlphaEl) ballFrostAlphaEl.value = String(ballState.frostAlpha);
    if (ballFrostAlphaValEl) ballFrostAlphaValEl.textContent = ballState.frostAlpha + '%';
  };

  if (ballModeGroup) {
    ballModeGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.tb-mat-btn');
      if (!btn) return;
      ballState.mode = (btn.getAttribute('data-ballmode') === 'custom') ? 'custom' : 'follow';
      syncBallUI();
      tbPreview();
    });
  }
  if (ballMatGroup) {
    ballMatGroup.addEventListener('click', (e) => {
      const btn = e.target.closest('.tb-mat-btn');
      if (!btn) return;
      ballState.material = (btn.getAttribute('data-ballmat') === 'frosted') ? 'frosted' : 'solid';
      syncBallUI();
      tbPreview();
    });
  }
  if (ballSolidColorEl) ballSolidColorEl.addEventListener('input', () => {
    const h = hexNorm6(ballSolidColorEl.value);
    if (h) { ballState.solidColor = h; syncBallUI(); tbPreview(); }
  });
  if (ballSolidHexEl) ballSolidHexEl.addEventListener('change', () => {
    const h = hexNorm6(ballSolidHexEl.value);
    if (h) { ballState.solidColor = h; syncBallUI(); tbPreview(); } else { syncBallUI(); }
  });
  if (ballSolidAlphaEl) ballSolidAlphaEl.addEventListener('input', () => {
    ballState.solidAlpha = clampInt(ballSolidAlphaEl.value, 40, 100, 100);
    syncBallUI(); tbPreview();
  });
  if (ballFrostColorEl) ballFrostColorEl.addEventListener('input', () => {
    const h = hexNorm6(ballFrostColorEl.value);
    if (h) { ballState.frostColor = h; syncBallUI(); tbPreview(); }
  });
  if (ballFrostHexEl) ballFrostHexEl.addEventListener('change', () => {
    const h = hexNorm6(ballFrostHexEl.value);
    if (h) { ballState.frostColor = h; syncBallUI(); tbPreview(); } else { syncBallUI(); }
  });
  if (ballFrostAlphaEl) ballFrostAlphaEl.addEventListener('input', () => {
    ballState.frostAlpha = clampInt(ballFrostAlphaEl.value, 2, 60, 14);
    syncBallUI(); tbPreview();
  });
  syncBallUI();

  // 载入当前设置填充界面
  fnosSettings.getSettings().then((info) => {
    try {
      if (!info) return;
      if (optTbAutoHide) { optTbAutoHide.checked = info.titleBarAutoHide === true; syncTbLabel(); }
      if (optHideBall) { optHideBall.checked = info.hideAccountBall === true; syncHideBallLabel(); }
      if (optHideAppOnClose) { optHideAppOnClose.checked = info.hideAppOnClose !== false; syncHideAppOnCloseLabel(); }
      if (optAppTrayIcon) { optAppTrayIcon.checked = info.appTrayIcon !== false; syncAppTrayIconLabel(); }
      // v5.4.53：窗口比例回填（老配置没有字段 → 默认值）
      if (optWinRatio) {
        const __wr0 = String(info.windowRatio || 'follow');
        const __wr = (__wr0 === 'default') ? 'follow' : __wr0; // v5.4.55：老值 default(900:553) → follow(记住上次)；free 保留
        optWinRatio.value = ['follow', 'free', '16:9', '16:10', '4:3', '21:9'].includes(__wr) ? __wr : 'follow';
      }
      if (optAppWinRatio) {
        const __ar = String(info.appWindowRatio || 'follow');
        optAppWinRatio.value = ['follow', 'main', 'free', '16:9', '16:10', '4:3', '21:9'].includes(__ar) ? __ar : 'follow';
      }
      if (optAppWinLock) { optAppWinLock.checked = info.appWindowLockRatio !== false; syncAppWinLockLabel(); }
      if (keepLoginToggle) keepLoginToggle.checked = info.keepLogin !== false;
      uiAlphaPct = (info.uiTransparentAlpha != null && Number.isFinite(Number(info.uiTransparentAlpha)))
        ? Math.max(0, Math.min(100, Math.round(Number(info.uiTransparentAlpha))))
        : 62;
      if (optUiAlpha) { optUiAlpha.value = String(uiAlphaPct); syncUiAlphaLabel(); applyUiAlphaLocal(); }
      tbCorner.bar = __cornerNorm(info.barCorner);
      tbCorner.win = __cornerNorm(info.winCorner);
      syncCornerBtns();
      tbState.opacity = clampInt(info.titleBarOpacity, 0, 100, 96);
      tbState.color = hexNorm6(info.titleBarColor) || '#101426';
      tbState.material = info.titleBarMaterial === 'frosted' ? 'frosted' : 'solid';
      // v3.0.78：两套参数各自读自己的值（老配置从共享字段折算，观感不断层）
      tbState.frostColor = hexNorm6(info.titleBarFrostColor) || '#FFFFFF';
      tbState.frostAlpha = (info.titleBarFrostAlpha != null)
        ? clampInt(info.titleBarFrostAlpha, 2, 35, 10)
        : clampInt(Math.round(tbState.opacity * 0.35 / 100 * 100) / 10 + 4, 2, 35, 10);
      tbState.solidColor = hexNorm6(info.titleBarSolidColor) || hexNorm6(info.titleBarColor) || '#101426';
      tbState.solidAlpha = (info.titleBarSolidAlpha != null)
        ? clampInt(info.titleBarSolidAlpha, 90, 100, 100)
        : clampInt(tbState.opacity, 90, 100, 100);
      tbState.divider = info.titleBarDivider === undefined ? true : !!info.titleBarDivider;
      if (tbDivider) tbDivider.checked = !!tbState.divider;
      tbState.blur = clampInt(info.titleBarBlur, 0, 40, 20);
      if (tbBlur) tbBlur.value = String(tbState.blur);
      tbState.highlight = clampInt(info.titleBarHighlight, 0, 100, 55);
      if (tbHl) tbHl.value = String(tbState.highlight);
      syncTbMaterialBtns(); syncTbSliders(); syncTbColor();
      // v4.0.31（用户需求 2）：悬浮球外观回填
      ballState.mode = info.ballAppearanceMode === 'custom' ? 'custom' : 'follow';
      ballState.material = info.ballMaterial === 'frosted' ? 'frosted' : 'solid';
      ballState.solidColor = hexNorm6(info.ballSolidColor) || '#101426';
      ballState.solidAlpha = clampInt(info.ballSolidAlpha, 40, 100, 100);
      ballState.frostColor = hexNorm6(info.ballFrostColor) || '#FFFFFF';
      ballState.frostAlpha = clampInt(info.ballFrostAlpha, 2, 60, 14);
      syncBallUI();
    } catch (_) {}
  }).catch(() => {});
  const optSave = document.getElementById('opt-save');
  if (optSave) {
    optSave.addEventListener('click', async () => {
      optSave.disabled = true; optSave.textContent = '保 存 中';
      try {
        const res = await fnosSettings.setUIOptions({
          titleBarAutoHide: !!(optTbAutoHide && optTbAutoHide.checked),
          titleBarOpacity: tbState.opacity,
          titleBarColor: tbState.color,
          titleBarMaterial: tbState.material,
          titleBarBlur: tbState.blur,
          titleBarHighlight: tbState.highlight,
          // v3.0.78：磨砂 / 纯色两套参数分别落盘
          titleBarFrostColor: tbState.frostColor,
          titleBarFrostAlpha: tbState.frostAlpha,
          titleBarSolidColor: tbState.solidColor,
          titleBarSolidAlpha: tbState.solidAlpha,
          titleBarDivider: !!tbState.divider,
          hideAccountBall: !!(optHideBall && optHideBall.checked),
          hideAppOnClose: !!(optHideAppOnClose && optHideAppOnClose.checked),
          // v5.4.77：快捷方式启动的应用窗 → 独立托盘图标
          appTrayIcon: !!(optAppTrayIcon && optAppTrayIcon.checked),
          // v5.4.53：窗口比例落盘（主窗保存立即生效；应用窗下次打开生效）
          windowRatio: optWinRatio ? String(optWinRatio.value || 'follow') : 'follow', // v5.4.55：主窗默认 follow(记住上次)
          appWindowRatio: optAppWinRatio ? String(optAppWinRatio.value || 'follow') : 'follow',
          appWindowLockRatio: !!(optAppWinLock && optAppWinLock.checked),
          // v4.0.31（用户需求 2）：悬浮球外观落盘
          ballAppearanceMode: ballState.mode,
          ballMaterial: ballState.material,
          ballSolidColor: ballState.solidColor,
          ballSolidAlpha: ballState.solidAlpha,
          ballFrostColor: ballState.frostColor,
          ballFrostAlpha: ballState.frostAlpha,
          // v3.0.76：透明界面以百分比落盘（0 = 深色实底）
          uiTransparentAlpha: uiAlphaPct,
          barCorner: tbCorner.bar,
          winCorner: tbCorner.win,
        });
        if (res && res.ok) {
          optSave.textContent = '已 保 存（即时生效）';
          setTimeout(() => { optSave.textContent = '保存界面设置'; }, 1800);
        } else {
          // v3.0.71：保存失败必须看得见。v3.0.70 四角字段被 preload 白名单吞掉时按钮静默还原，
          // 用户看到的就是「点了保存没反应、设置也没存」。
          optSave.textContent = '保存失败，请重试';
          setTimeout(() => { optSave.textContent = '保存界面设置'; }, 2200);
        }
      } catch (_) {
        optSave.textContent = '保存失败，请重试';
        setTimeout(() => { optSave.textContent = '保存界面设置'; }, 2200);
      } finally {
        optSave.disabled = false;
        if (optSave.textContent === '保 存 中') optSave.textContent = '保存界面设置';
      }
    });
  }

  // v3.0.19：标题栏皮肤 —— 列出已安装皮肤、选择 activeSkin（即时应用）、安装 .fskin.zip
  const skinList = document.getElementById('skin-list');
  const skinLoading = document.getElementById('skin-loading');
  const skinInstall = document.getElementById('skin-install');
  const skinStatus = document.getElementById('skin-status');
  const __skinMsg = (m) => { if (skinStatus) skinStatus.textContent = m || ''; };
  const __escHtml = (v) => String(v || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function renderSkinList(skins, activeSkin) {
    if (!skinList) return;
    const active = String(activeSkin || '').trim();
    skinList.innerHTML = '';
    const defCard = document.createElement('div');
    defCard.className = 'skin-card skin-default' + (active ? '' : ' active');
    defCard.innerHTML = '<div class="skin-thumb"><span class="skin-thumb-ph">默认</span></div>' +
      '<div class="skin-meta"><div class="skin-name">原生标题栏</div><div class="skin-ver">无皮肤</div></div>';
    defCard.addEventListener('click', () => __applySkin(''));
    skinList.appendChild(defCard);
    (skins || []).forEach((sk) => {
      const card = document.createElement('div');
      card.className = 'skin-card' + (sk && sk.name === active ? ' active' : '');
      const label = __escHtml((sk && sk.manifest && sk.manifest.name) || (sk && sk.name));
      const ver = __escHtml(sk && sk.manifest && sk.manifest.version);
      const thumb = (sk && sk.preview)
        ? '<img src="' + sk.preview + '" alt="" />'
        : '<span class="skin-thumb-ph">' + label + '</span>';
      card.innerHTML = '<div class="skin-thumb">' + thumb + '</div>' +
        '<div class="skin-meta"><div class="skin-name">' + label + '</div><div class="skin-ver">' + ver + '</div></div>' +
        '<button type="button" class="skin-del" title="删除该皮肤" aria-label="删除">×</button>';
      card.addEventListener('click', () => __applySkin(sk.name));
      const delBtn = card.querySelector('.skin-del');
      if (delBtn) {
        delBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          __deleteSkin(sk.name);
        });
      }
      skinList.appendChild(card);
    });
  }

  async function __applySkin(name) {
    __skinMsg('应用中…');
    try {
      const res = await fnosSettings.setUIOptions({ activeSkin: name });
      if (res && res.ok) {
        __skinMsg('已应用' + (name ? '：' + name : '默认皮肤'));
        setTimeout(() => __skinMsg(''), 1800);
        await loadSkins();
      } else {
        __skinMsg((res && res.error) || '应用失败');
      }
    } catch (err) {
      __skinMsg(err?.message || '应用失败');
    }
  }

  // v3.0.38：删除已安装皮肤（确认后调用主进程删除目录，删除激活皮肤会回落默认）
  async function __deleteSkin(name) {
    if (!name) return;
    if (!window.confirm('确定删除皮肤「' + name + '」吗？此操作不可恢复。')) return;
    __skinMsg('删除中…');
    try {
      const res = await fnosSettings.deleteSkin(name);
      if (res && res.ok) {
        __skinMsg('已删除：' + name);
        setTimeout(() => __skinMsg(''), 1800);
        await loadSkins();
      } else {
        __skinMsg((res && res.error) || '删除失败');
      }
    } catch (err) {
      __skinMsg(err?.message || '删除失败');
    }
  }

  async function loadSkins() {
    try {
      const res = await fnosSettings.listSkins();
      if (res && res.ok) {
        renderSkinList(res.skins, res.activeSkin);
      } else if (skinLoading) {
        skinLoading.textContent = (res && res.error) || '加载失败';
      }
    } catch (err) {
      if (skinLoading) skinLoading.textContent = err?.message || '加载失败';
    }
  }

  // v5.2.2：导出皮肤包（把当前激活皮肤打成 .fskin.zip）
  const skinExport = document.getElementById('skin-export');
  if (skinExport) {
    skinExport.addEventListener('click', async () => {
      skinExport.disabled = true;
      __skinMsg('导出中…');
      try {
        const res = await fnosSettings.exportSkin('');
        if (res && res.ok) {
          __skinMsg('已导出：' + (res.path || res.name || ''));
          setTimeout(() => __skinMsg(''), 5000);
        } else if (res && res.canceled) {
          __skinMsg('');
        } else {
          __skinMsg((res && res.error) || '导出失败');
        }
      } catch (err) {
        __skinMsg(err?.message || '导出失败');
      } finally {
        skinExport.disabled = false;
      }
    });
  }

  if (skinInstall) {
    skinInstall.addEventListener('click', async () => {
      skinInstall.disabled = true;
      __skinMsg('安装中…');
      try {
        const res = await fnosSettings.installSkin();
        if (res && res.ok) {
          __skinMsg('已安装：' + res.name);
          setTimeout(() => __skinMsg(''), 2200);
          await loadSkins();
        } else if (res && res.canceled) {
          __skinMsg('');
        } else {
          __skinMsg((res && res.error) || '安装失败');
        }
      } catch (err) {
        __skinMsg(err?.message || '安装失败');
      } finally {
        skinInstall.disabled = false;
      }
    });
  }

  loadSkins();

  // v1.59：界面主题色选项已移除（标题栏颜色独立可配），不再设置 accentColor
  btnClose.addEventListener('click', () => fnosSettings.close());

  // --------- 直播与播放（v1.18.0：本地代理与外部播放器路径已移除） ---------
  const iptvBaseUrl = document.getElementById('iptv-baseurl');
  const iptvPlayToken = document.getElementById('iptv-playtoken');
  const iptvLine = bindGlassSelect(document.querySelector('[data-select="iptv-line"]'));
  const iptvEpgUrl = document.getElementById('iptv-epgurl');
  const iptvCacheSeconds = document.getElementById('iptv-cacheseconds');
  const iptvSave = document.getElementById('iptv-save');
  const iptvError = document.getElementById('iptv-error');

  async function loadLiveConfig() {
    try {
      const info = await fnosSettings.getSettings();
      if (iptvBaseUrl) iptvBaseUrl.value = info?.iptv?.iptvBaseUrl || '';
      if (iptvPlayToken) iptvPlayToken.value = info?.iptv?.iptvPlayToken || '';
      if (iptvLine) iptvLine.value = info?.iptv?.iptvLine || 'inner';
      if (iptvEpgUrl) iptvEpgUrl.value = info?.iptv?.iptvEpgUrl || '';
      if (iptvCacheSeconds) iptvCacheSeconds.value = info?.iptv?.iptvCacheSeconds != null ? info.iptv.iptvCacheSeconds : 30;
    } catch (err) {
      showError(iptvError, err?.message || '加载直播设置失败');
    }
  }

  if (iptvSave) {
    iptvSave.addEventListener('click', async () => {
      iptvSave.disabled = true;
      iptvSave.textContent = '保 存 中';
      showError(iptvError, '');
      try {
        // v1.23.0：保存基地址、线路、EPG 地址、缓冲秒数
        await fnosSettings.iptvSetConfig({
          iptvBaseUrl: iptvBaseUrl ? iptvBaseUrl.value.trim() : '',
          iptvPlayToken: iptvPlayToken ? iptvPlayToken.value.trim() : '',
          iptvLine: iptvLine ? iptvLine.value : 'inner',
          iptvEpgUrl: iptvEpgUrl ? iptvEpgUrl.value.trim() : '',
          iptvCacheSeconds: iptvCacheSeconds ? Number(iptvCacheSeconds.value) || 0 : 30,
        });
        iptvSave.textContent = '已 保 存';
        setTimeout(() => { iptvSave.textContent = '保存直播设置'; }, 1400);
      } catch (err) {
        showError(iptvError, err?.message || '保存失败');
      } finally {
        iptvSave.disabled = false;
        if (iptvSave.textContent === '保 存 中') iptvSave.textContent = '保存直播设置';
      }
    });
  }

  // v2.11.0 r31：电视直播播放器桌面快捷方式（保留 ID __fnos.live__，主进程三链直达直播窗，
  // 复用 create-desktop-shortcut IPC 的独立创建分支；结果反馈与应用列表快捷方式同约定：
  // 成功按钮态反馈、失败弹窗）
  const iptvShortcut = document.getElementById('iptv-shortcut');
  if (iptvShortcut) {
    iptvShortcut.addEventListener('click', async () => {
      if (!window.fnosSettings || !window.fnosSettings.createDesktopShortcut) {
        showError(iptvError, '创建快捷方式功能不可用');
        return;
      }
      iptvShortcut.disabled = true;
      iptvShortcut.textContent = '创 建 中';
      showError(iptvError, '');
      try {
        const result = await window.fnosSettings.createDesktopShortcut({
          appId: '__fnos.live__',
          appName: '电视直播',
          iconPath: '',
          nasAddress: '',
        });
        if (result && result.success) {
          iptvShortcut.textContent = '✓ 桌面快捷方式已生成';
        } else {
          iptvShortcut.textContent = '创建桌面快捷方式';
          const msg = (result && result.msg) || '未知错误';
          showError(iptvError, '创建失败：' + msg);
          alert('创建失败：' + msg);
        }
      } catch (err) {
        iptvShortcut.textContent = '创建桌面快捷方式';
        showError(iptvError, '创建失败：' + (err?.message || '未知错误'));
        alert('创建失败：' + (err?.message || '未知错误'));
      }
      setTimeout(() => { iptvShortcut.disabled = false; iptvShortcut.textContent = '创建桌面快捷方式'; }, 3000);
    });
  }

  // --------- 兼容性播放器（MPV）v1.25.0 ---------
  const vlcEnabled = document.getElementById('vlc-enabled');
  const vlcEnabledLabel = document.getElementById('vlc-enabled-label');
  // v2.20.0：默认用 MPV 播放（所有视频直接交给 MPV）
  const vlcAlways = document.getElementById('vlc-always');
  const vlcAlwaysLabel = document.getElementById('vlc-always-label');
  const vlcFallbackRow = document.getElementById('vlc-fallback-row');
  const vlcFallbackSub = document.getElementById('vlc-fallback-sub');
  const vlcHw = bindGlassSelect(document.querySelector('[data-select="vlc-hw"]'));
  const vlcCache = bindGlassSelect(document.querySelector('[data-select="vlc-cache"]'));
  // v2.21.0：自定义内核 / 附加参数 / 配置来源 / 低功耗预设 / 字幕样式
  const vlcExe = document.getElementById('vlc-exe');
  const vlcExeBrowse = document.getElementById('vlc-exe-browse');
  const vlcArgs = document.getElementById('vlc-args');
  const vlcConfig = bindGlassSelect(document.querySelector('[data-select="vlc-config"]'));
  // v5.0.5：播放内核（内置 / 自定义）
  const mpvCore = bindGlassSelect(document.querySelector('[data-select="mpv-core"]'));
  const vlcPerf = bindGlassSelect(document.querySelector('[data-select="vlc-perf"]'));
  const vlcSubPos = document.getElementById('vlc-sub-pos');
  const vlcSubSize = document.getElementById('vlc-sub-size');
  const vlcSubScale = document.getElementById('vlc-sub-scale');
  // v2.22.0：本地续播
  const vlcResume = document.getElementById('vlc-resume');
  const vlcResumeLabel = document.getElementById('vlc-resume-label');
  const vlcClearProgress = document.getElementById('vlc-clear-progress');
  const vlcProgressCount = document.getElementById('vlc-progress-count');
  const vlcNum = (el) => {
    if (!el) return null;
    const raw = String(el.value == null ? '' : el.value).trim();
    if (!raw) return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  };
  const vlcSave = document.getElementById('vlc-save');
  const vlcError = document.getElementById('vlc-error');
  const vlcRuntime = document.getElementById('vlc-runtime');

  function refreshVlcRuntime() {
    if (!vlcRuntime) return;
    try {
      fnosSettings.vlcRuntime().then((rt) => {
        try {
          const hwLabel = { auto: '自动', d3d11va: 'D3D11VA', dxva2: 'DXVA2', no: '软解' }[rt.hwDecode] || rt.hwDecode;
          const cacheLabel = { standard: '均衡 32MB/60s', smooth: '流畅 128MB/120s', unlimited: '超大 512MB/300s' }[rt.cacheLevel] || rt.cacheLevel;
          let html = '';
          const always = rt.alwaysUse === true;
          if (rt.available) {
            html = '<div style="color:#4ade80">● MPV 播放器已就绪，应用内嵌入播放' + (always ? '（默认播放器）' : '（兜底播放器）') + '</div>' +
              '<div style="opacity:.8;margin-top:4px">' + (always
                ? '当前为默认播放模式：飞牛影视的所有视频都直接交给 MPV 播放，剧集支持上一集 / 下一集与自动连播。'
                : '当前为兜底模式：仅当网页内核无法解码（HEVC/10bit/4K/MKV 等）时自动切换到 MPV。') + '</div>';
          } else {
            html = '<div style="color:#f87171">● MPV 播放器不可用：' + (rt.reason || '未知原因') + '</div>' +
              '<div style="opacity:.8;margin-top:4px">特殊编码视频仍只能依赖网页内核，可能无法播放。</div>';
          }
          if (rt.custom) {
            html += '<div style="margin-top:6px;color:#60a5fa">● 当前使用自定义 MPV 内核：' + (rt.source || '') + '</div>';
          } else if (rt.customMissing) {
            html += '<div style="margin-top:6px;color:#fbbf24">● 自定义内核路径无效，已回退' + (rt.platform === 'darwin' ? '系统 mpv' : '内置内核') + '</div>';
          }
          html += '<div style="margin-top:6px;opacity:.85">硬件解码：' + hwLabel + ' ｜ 网络缓存：' + cacheLabel +
            ((rt.subStyle && (rt.subStyle.pos != null || rt.subStyle.size != null || rt.subStyle.scale != null))
              ? (' ｜ 字幕：位置 ' + (rt.subStyle.pos != null ? rt.subStyle.pos : '默认') +
                 ' / 字号 ' + (rt.subStyle.size != null ? rt.subStyle.size : '默认') +
                 ' / 缩放 ' + (rt.subStyle.scale != null ? rt.subStyle.scale : '默认'))
              : '') + '</div>';
          // v2.22.0：续播状态 + 已记多少条
          html += '<div style="margin-top:6px;opacity:.85">续播：' + (rt.resume === false ? '已关闭' : '已开启，本机记录与飞牛网页端观看记录双向同步') +
            (typeof rt.progressCount === 'number' ? ('（本机已记录 ' + rt.progressCount + ' 条播放进度）') : '') + '</div>';
          vlcRuntime.innerHTML = html;
          if (vlcProgressCount) {
            vlcProgressCount.textContent = (typeof rt.progressCount === 'number' && rt.progressCount > 0)
              ? ('当前已记录 ' + rt.progressCount + ' 条。') : '当前没有记录。';
          }
        } catch (_) {}
      }).catch(() => { if (vlcRuntime) vlcRuntime.textContent = 'MPV 状态检测失败'; });
    } catch (_) {}
  }

  async function loadVlcConfig() {
    try {
      const info = await fnosSettings.getSettings();
      const v = info?.mpv || info?.vlc || {};
      if (vlcEnabled) {
        vlcEnabled.checked = v.enabled !== false;
        if (vlcEnabledLabel) vlcEnabledLabel.textContent = vlcEnabled.checked ? '已启用' : '已关闭';
      }
      if (vlcAlways) {
        vlcAlways.checked = v.alwaysUse === true;
        if (vlcAlwaysLabel) vlcAlwaysLabel.textContent = vlcAlways.checked ? '已开启' : '已关闭';
      }
      syncVlcAlways();
      if (vlcHw) vlcHw.value = v.hwDecode || 'auto';
      if (vlcCache) vlcCache.value = v.cacheLevel || 'smooth';
      // v2.21.0
      if (vlcExe) vlcExe.value = v.exePath || '';
      if (vlcArgs) vlcArgs.value = v.extraArgs || '';
      if (vlcConfig) vlcConfig.value = (v.configMode === 'own') ? 'own' : 'builtin';
      if (mpvCore) mpvCore.value = (v.coreMode === 'custom') ? 'custom' : 'builtin';
      if (vlcPerf) vlcPerf.value = (v.perfPreset === true) ? 'on' : (v.perfPreset === false ? 'off' : 'auto');
      const ss = (v.subStyle && typeof v.subStyle === 'object') ? v.subStyle : {};
      if (vlcSubPos) vlcSubPos.value = (typeof ss.pos === 'number') ? String(ss.pos) : '';
      if (vlcSubSize) vlcSubSize.value = (typeof ss.size === 'number') ? String(ss.size) : '';
      if (vlcSubScale) vlcSubScale.value = (typeof ss.scale === 'number') ? String(ss.scale) : '';
      // v2.22.0：续播开关（默认开）
      if (vlcResume) {
        vlcResume.checked = v.resume !== false;
        if (vlcResumeLabel) vlcResumeLabel.textContent = vlcResume.checked ? '已开启' : '已关闭';
      }
      refreshVlcRuntime();
    } catch (err) {
      showError(vlcError, err?.message || '加载播放器设置失败');
    }
  }

  // 默认用 MPV 时，兜底开关不再生效 → 置灰 + 说明
  function syncVlcAlways() {
    const always = !!(vlcAlways && vlcAlways.checked);
    if (vlcFallbackRow) {
      vlcFallbackRow.style.opacity = always ? '0.45' : '';
    }
    if (vlcEnabled) vlcEnabled.disabled = always;
    // 被接管时勾选框是禁用空框，文案同步为「已停用」避免与状态自相矛盾
    if (vlcEnabledLabel) vlcEnabledLabel.textContent = always
      ? '已停用'
      : (vlcEnabled && vlcEnabled.checked ? '已启用' : '已关闭');
    if (vlcFallbackSub) {
      vlcFallbackSub.textContent = always
        ? '已由「默认用 MPV 播放」接管，本项不再生效'
        : '网页内核无法解码（HEVC/10bit/4K/MKV 等）时自动切到 MPV；开启「默认用 MPV 播放」后本项不再生效';
    }
  }

  if (vlcAlways) {
    vlcAlways.addEventListener('change', () => {
      if (vlcAlwaysLabel) vlcAlwaysLabel.textContent = vlcAlways.checked ? '已开启' : '已关闭';
      syncVlcAlways();
    });
  }

  if (vlcEnabled) {
    vlcEnabled.addEventListener('change', () => {
      if (vlcEnabledLabel) vlcEnabledLabel.textContent = vlcEnabled.checked ? '已启用' : '已关闭';
    });
  }

  // v2.22.0：续播开关文案
  if (vlcResume) {
    vlcResume.addEventListener('change', () => {
      if (vlcResumeLabel) vlcResumeLabel.textContent = vlcResume.checked ? '已开启' : '已关闭';
    });
  }

  // v2.22.0：清除本机播放记录
  if (vlcClearProgress) {
    vlcClearProgress.addEventListener('click', async () => {
      const ask = window.confirm('清除本机记录的所有播放进度？清除后各剧集下次将从头发起播放。');
      if (!ask) return;
      vlcClearProgress.disabled = true;
      try {
        const r = await fnosSettings.clearProgress();
        if (r && r.ok) {
          showError(vlcError, '');
          if (vlcProgressCount) vlcProgressCount.textContent = '已清除 ' + (r.cleared || 0) + ' 条记录。';
          refreshVlcRuntime();
        } else {
          showError(vlcError, (r && r.error) || '清除失败');
        }
      } catch (err) {
        showError(vlcError, err?.message || '清除失败');
      } finally {
        vlcClearProgress.disabled = false;
      }
    });
  }

  // v2.21.0：选择自定义 MPV 内核（mpv.exe）
  if (vlcExeBrowse) {
    vlcExeBrowse.addEventListener('click', async () => {
      try {
        const r = await fnosSettings.pickMpvExe();
        if (r && r.ok && r.path) {
          if (vlcExe) vlcExe.value = r.path;
        } else if (r && r.error) {
          showError(vlcError, r.error);
        }
      } catch (err) {
        showError(vlcError, err?.message || '选择文件失败');
      }
    });
  }

  if (vlcSave) {
    vlcSave.addEventListener('click', async () => {
      vlcSave.disabled = true;
      vlcSave.textContent = '保 存 中';
      showError(vlcError, '');
      try {
        const alwaysOn = vlcAlways ? !!vlcAlways.checked : false;
        const res = await fnosSettings.setVlc({
          // v2.20.0：默认用 MPV 播放时，兜底开关不再生效，enabled 一律视为开启
          enabled: alwaysOn ? true : (vlcEnabled ? !!vlcEnabled.checked : true),
          alwaysUse: alwaysOn,
          hwDecode: vlcHw ? vlcHw.value : 'auto',
          cacheLevel: vlcCache ? vlcCache.value : 'smooth',
          // v2.21.0：自定义内核 / 附加参数 / 配置来源 / 低功耗预设 / 字幕样式
          exePath: vlcExe ? String(vlcExe.value || '').trim() : '',
          extraArgs: vlcArgs ? String(vlcArgs.value || '').trim() : '',
          coreMode: (mpvCore && mpvCore.value === 'custom') ? 'custom' : 'builtin',
          configMode: (vlcConfig && vlcConfig.value === 'own') ? 'own' : 'builtin',
          perfPreset: (vlcPerf ? vlcPerf.value : 'auto') === 'on' ? true
            : ((vlcPerf ? vlcPerf.value : 'auto') === 'off' ? false : null),
          subStyle: { pos: vlcNum(vlcSubPos), size: vlcNum(vlcSubSize), scale: vlcNum(vlcSubScale) },
          // v2.22.0：本地续播
          resume: vlcResume ? !!vlcResume.checked : true,
        });
        if (res && res.ok) {
          if (res.warning) showError(vlcError, res.warning);
          vlcSave.textContent = '已保存';
          refreshVlcRuntime();
          setTimeout(() => { vlcSave.textContent = '保存播放器设置'; }, 1800);
        } else {
          showError(vlcError, (res && res.error) || '保存失败');
        }
      } catch (err) {
        showError(vlcError, err?.message || '保存失败');
      } finally {
        vlcSave.disabled = false;
      }
    });
  }


  // --------- 自动锁定时长（v1.16.1） ---------
  if (autoLockSel) {
    autoLockSel.addEventListener('change', async () => {
      try {
        const mins = Number(autoLockSel.value) || 0;
        const res = await fnosSettings.setAutoLock(mins);
        if (res && res.ok) {
          updateAutoLockHint(true, mins);
        } else {
          if (autoLockHint) autoLockHint.textContent = (res && res.error) || '保存失败';
        }
      } catch (err) {
        if (autoLockHint) autoLockHint.textContent = err?.message || '保存失败';
      }
    });
  }

  // v2.1.11：快捷方式打开应用后主程序后台化方式（tray 隐藏到托盘 / minimize 最小化到任务栏）
  if (shortcutHideSel) {
    shortcutHideSel.addEventListener('change', async () => {
      try {
        const mode = shortcutHideSel.value === 'minimize' ? 'minimize' : 'tray';
        const res = await fnosSettings.setShortcutHideMode(mode);
        const statusEl = document.getElementById('app-action-status');
        if (res && res.ok) {
          if (statusEl) statusEl.textContent = '已保存：打开应用后主程序' + (mode === 'minimize' ? '最小化到任务栏' : '隐藏到托盘');
        } else {
          shortcutHideSel.value = mode === 'minimize' ? 'tray' : 'minimize'; // 回滚
          if (statusEl) statusEl.textContent = '保存失败: ' + ((res && res.error) || '未知错误');
        }
      } catch (err) {
        const statusEl = document.getElementById('app-action-status');
        if (statusEl) statusEl.textContent = '保存失败: ' + (err?.message || '未知错误');
      }
    });
  }

  // v2.0.0：开机自启动开关（v2.4.0 需求 2.2/2.5-3）：经 set-auto-launch({ enable }) 写注册表
  // （HKCU Run，开机命令不带应用 ID，禁用打包工具自启能力）；autostart-text 文字按需求固定不动，
  // 状态反馈写 autostart-hint。开关状态持久化于主进程 settings JSON（autoLaunch 字段）。
  if (autostartToggle) {
    autostartToggle.addEventListener('change', async () => {
      const enabled = autostartToggle.checked;
      if (autostartHint) { autostartHint.textContent = enabled ? '开启中...' : '关闭中...'; autostartHint.style.color = '#f0b429'; }
      try {
        const res = await fnosSettings.setAutoLaunch(enabled);
        if (res && res.success) {
          if (autostartHint) {
            autostartHint.textContent = res.msg || (enabled ? '已开启开机自启' : '已关闭开机自启');
            autostartHint.style.color = '#4ade80';
          }
        } else {
          autostartToggle.checked = !enabled; // 回滚
          if (autostartHint) {
            autostartHint.textContent = res?.msg || '操作失败';
            autostartHint.style.color = '#f87171';
          }
        }
      } catch (err) {
        autostartToggle.checked = !enabled;
        if (autostartHint) {
          autostartHint.textContent = err?.message || '操作失败';
          autostartHint.style.color = '#f87171';
        }
      }
    });
  }

  // v4.0.48：保持登录开关——立即生效（主进程广播给所有窗口 + 改写会话级 Cookie）
  if (keepLoginToggle) {
    keepLoginToggle.addEventListener('change', async () => {
      const on = keepLoginToggle.checked;
      if (keepLoginHint) { keepLoginHint.textContent = on ? '已开启：正在保持登录…' : '已关闭：退出后将不再保持登录'; keepLoginHint.style.color = '#f0b429'; }
      try {
        const res = await fnosSettings.setKeepLogin(on);
        if (keepLoginHint) {
          keepLoginHint.textContent = on
            ? '已开启：主程序、桌面内应用、快捷方式应用都会保持登录'
            : '已关闭：下次退出客户端后需要重新登录';
          keepLoginHint.style.color = '#4ade80';
        }
        if (!res || res.ok !== true) throw new Error('保存失败');
      } catch (err) {
        keepLoginToggle.checked = !on;
        if (keepLoginHint) { keepLoginHint.textContent = (err && err.message) || '操作失败'; keepLoginHint.style.color = '#f87171'; }
      }
    });
  }

  // F5/Esc/右键阻断
  document.addEventListener('keydown', (e) => {
    if (e.key === 'F5' || (e.ctrlKey && e.key === 'r')) e.preventDefault();
  });
  window.addEventListener('contextmenu', (e) => e.preventDefault());

  // 初始化
  (async () => {
    try {
      const info = await fnosSettings.getSettings();
      versionLine.textContent = `v${info?.version || ''}`;
      setPwdStatus(!!info?.hasPassword);
      hkLock.value = info?.shortcuts?.lockApp || '';
      hkHide.value = info?.shortcuts?.hideAll || '';
      const rewrites = info?.urlRewrites || [];
      if (rewrites.length === 0) rwTpl();
      else rewrites.forEach((r) => rwTpl(r.match || '', r.replace || ''));
      if (autoLockSel) {
        const mins = Number(info?.autoLockMinutes) || 0;
        autoLockSel.value = String(mins);
        updateAutoLockHint(!!info?.hasPassword, mins);
      }
      // v2.1.11：加载快捷方式后台化方式
      if (shortcutHideSel) {
        shortcutHideSel.value = info?.shortcutHideMode === 'minimize' ? 'minimize' : 'tray';
      }
      loadLiveConfig();
      loadVlcConfig();
      // v2.0.0：加载开机自启动状态（v2.4.0 需求 2.2：autostart-text 文字按需求固定不动，
      // 状态反馈写 autostart-hint）
      if (autostartToggle && fnosSettings.getAutoStart) {
        try {
          const res = await fnosSettings.getAutoStart();
          if (res && res.success) {
            autostartToggle.checked = !!res.data;
            if (autostartHint) {
              autostartHint.textContent = res.data ? '已开启开机自启' : '未开启开机自启';
              autostartHint.style.color = res.data ? '#4ade80' : '#f0b429';
            }
          } else {
            if (autostartHint) {
              autostartHint.textContent = res?.msg || '无法获取自启状态';
              autostartHint.style.color = '#f0b429';
            }
          }
        } catch (err) {
          if (autostartHint) {
            autostartHint.textContent = err?.message || '加载失败';
            autostartHint.style.color = '#f0b429';
          }
        }
      }
      // v2.0.0：加载账号管理
      loadAccountManager();
    } catch (err) {
      showError(hkError, err?.message || '加载设置失败');
    }
  })();

  // ============ v2.0.0 多账号管理 ============
  async function loadAccountManager() {
    const listEl = document.getElementById('account-list');
    const loadingEl = document.getElementById('account-loading');
    const addBtn = document.getElementById('account-add-btn');
    if (!listEl) return;

    async function refreshAccounts() {
      try {
        let accounts = [];
        try {
          const res = await fnosSettings.listAccounts();
          if (res && res.success) accounts = res.data || [];
        } catch (_) {
          try {
            const res = await fnosSettings._ipcInvoke && fnosSettings._ipcInvoke('account:list');
            if (res && res.success) accounts = res.data || [];
          } catch (_) {}
        }

        listEl.innerHTML = '';
        if (!accounts.length) {
          listEl.innerHTML = '<div class="account-empty">暂无已登录账号，请先连接 NAS 服务器</div>';
          return;
        }

        accounts.forEach(acct => {
          const item = document.createElement('div');
          item.className = 'account-item' + (acct.isActive ? ' active' : '');
          item.innerHTML = `
            <span class="acct-status" style="width:8px;height:8px;border-radius:50%;flex-shrink:0;background:${acct.isActive ? '#4ade80' : 'rgba(255,255,255,0.2)'}"></span>
            <div class="acct-info">
              <div class="acct-name">${acct.label || acct.origin || '未知账号'}${acct.isActive ? ' <span style="font-size:11px;color:#4ade80">(当前)</span>' : ''}</div>
              <div class="acct-addr">${acct.origin || ''}</div>
            </div>
            <div class="acct-actions">
              ${!acct.isActive ? '<button class="acct-btn primary" data-action="switch">切换</button>' : ''}
              <button class="acct-btn danger" data-action="remove">移除</button>
            </div>
          `;

          const switchBtn = item.querySelector('[data-action="switch"]');
          if (switchBtn) {
            switchBtn.addEventListener('click', async () => {
              try {
                const res = await fnosSettings.switchAccount(acct.origin);
                if (res && res.success) {
                  refreshAccounts();
                } else {
                  alert('切换失败: ' + (res?.msg || '未知错误'));
                }
              } catch (e) { alert('切换失败: ' + e.message); }
            });
          }

          item.querySelector('[data-action="remove"]').addEventListener('click', async () => {
            if (!confirm('确定移除账号 "' + (acct.label || acct.origin) + '"？\n这将清除该账号的登录状态。')) return;
            try {
              const res = await fnosSettings.removeAccount(acct.id);
              if (res && res.success) {
                refreshAccounts();
              } else {
                alert('移除失败: ' + (res?.msg || '未知错误'));
              }
            } catch (e) { alert('移除失败: ' + e.message); }
          });

          listEl.appendChild(item);
        });
      } catch (_) {
        listEl.innerHTML = '<div class="account-empty">加载失败</div>';
      }
    }

    if (addBtn) {
      addBtn.addEventListener('click', () => {
        try { fnosSettings.backToConnect(); } catch (_) {}
      });
    }

    refreshAccounts();
  }

  // v2.1.10：应用快捷方式创建
  const appListEl = document.getElementById('app-list');
  const appListLoading = document.getElementById('app-list-loading');
  const appListEmpty = document.getElementById('app-list-empty');
  const appActionStatus = document.getElementById('app-action-status');
  // v3.0.25（需求 2）：列表签名——用于静默比对，避免每次轮询都重绘导致闪烁/按钮状态丢失
  let __appListSig = null;
  async function markCreatedShortcuts() {
    try {
      if (!window.fnosSettings || !window.fnosSettings.listDesktopShortcuts) return;
      const r = await window.fnosSettings.listDesktopShortcuts();
      const created = (r && r.success && Array.isArray(r.data)) ? r.data : [];
      if (!created.length) return;
      const set = {};
      created.forEach(n => { set[String(n)] = true; });
      appListEl.querySelectorAll('.app-card').forEach(card => {
        const nameEl = card.querySelector('.app-card-name');
        const btn = card.querySelector('.shortcut-btn');
        if (!nameEl || !btn) return;
        if (set[String(nameEl.textContent || '').trim()]) {
          btn.textContent = '✓ 已创建';
          btn.classList.add('success');
          btn.disabled = true;
          btn.dataset.created = '1';
        }
      });
    } catch (_) {}
  }

  async function loadAppList(silent, forceRefresh) {
    try {
      if (!window.fnosSettings || !window.fnosSettings.getInstalledApps) {
        if (appListLoading) appListLoading.textContent = '应用快捷方式创建功能不可用';
        return;
      }
      const res = await window.fnosSettings.getInstalledApps({ forceIcons: !!forceRefresh });
      if (appListLoading) appListLoading.style.display = 'none';
      if (!res.success || !res.data || !res.data.length) {
        if (appListEmpty) appListEmpty.style.display = 'block';
        // v3.0.25（需求 2）：应用被卸载后自动清空旧卡片（此前只能靠关掉再打开设置页）
        if (__appListSig !== null && __appListSig !== '') {
          appListEl.innerHTML = '';
          appListEl.style.display = 'none';
          __appListSig = '';
        }
        return;
      }
      if (appListEmpty) appListEmpty.style.display = 'none';
      // v3.0.25（需求 2）：自动感知——应用增删/改名/换图标都会改变签名；签名未变则静默跳过重绘
      const __sig = res.data.map(function (a) {
        return [a.appId, a.appName || a.name || a.title || '', a.iconPath || ''].join('~');
      }).join('|');
      if (silent && __appListSig === __sig) {
        try { if (appActionStatus && !appActionStatus.textContent) appActionStatus.textContent = ''; } catch (_) {}
        return;
      }
      __appListSig = __sig;
      // v5.1.33（用户要求）：**保持飞牛服务端返回的原始顺序**，不排序。
      // 但服务端在图标补齐前后可能给出不同顺序，导致"列表自己跳"。
      // 这里只在会话内锁住第一次见到的顺序（appId → 序号），后续刷新一律按它排列；
      // 新出现的应用追加到末尾。用户看到的就是稳定、且与飞牛原始顺序一致。
      try {
        if (!window.__appOrderIndex) window.__appOrderIndex = {};
        const idx = window.__appOrderIndex;
        res.data.forEach(a => { if (idx[a.appId] === undefined) idx[a.appId] = Object.keys(idx).length; });
        res.data.sort((a, b) => (idx[a.appId] || 0) - (idx[b.appId] || 0));
      } catch (_) {}
      appListEl.innerHTML = '';
      appListEl.style.display = 'grid';
      res.data.forEach((app) => {
        const card = document.createElement('div');
        card.className = 'app-card';
        const iconSrc = app.iconPath ? ('file://' + app.iconPath) : '';
        card.innerHTML = 
          '<label class="app-pick" style="display:flex;align-items:center;padding-right:2px">' +
            '<input type="checkbox" class="app-sel" data-app-id="' + (app.appId || '') + '" checked style="width:17px;height:17px;cursor:pointer" />' +
          '</label>' +
          (iconSrc ? '<img class="app-card-icon" src="' + iconSrc + '" onerror="this.style.display=\'none\'" />' : '<div class="app-card-icon"></div>') +
          '<div class="app-card-info">' +
            '<div class="app-card-name">' + (app.appName || app.appId || '未命名') + '</div>' +
            '<div class="app-card-addr">' + (app.nasAddress || '') + '</div>' +
          '</div>' +
          '<div class="app-card-actions">' +
            '<button class="app-card-btn shortcut-btn" data-app-id="' + app.appId + '" title="创建桌面快捷方式">创建快捷方式</button>' +
          '</div>';
        appListEl.appendChild(card);
      });
      // v5.1.32（用户反馈：列表自动重排、看不出哪些已建过快捷方式）——
      // 渲染后立刻向主进程要「桌面上已存在的 FNOS 快捷方式」清单，命中的卡片直接标成 ✓ 已创建 并禁用按钮。
      // 这样不依赖「刚点过」的临时状态，重开设置页也还在。
      markCreatedShortcuts();
      // v5.2.5：勾选 + 一键创建（全部 / 部分）
      try {
        const bar = document.getElementById('shortcut-batch-bar');
        if (bar) bar.style.display = 'flex';
        const selAll = document.getElementById('app-sel-all');
        const selCount = document.getElementById('app-sel-count');
        const batchBtn = document.getElementById('shortcut-create-selected');
        const batchStatus = document.getElementById('shortcut-batch-status');
        const boxes = () => Array.from(appListEl.querySelectorAll('.app-sel'));
        const syncCount = () => {
          const all = boxes();
          const n = all.filter((b) => b.checked).length;
          if (selCount) selCount.textContent = '已选 ' + n + ' 个 / 共 ' + all.length + ' 个';
          if (selAll) {
            selAll.checked = all.length > 0 && n === all.length;
            selAll.indeterminate = n > 0 && n < all.length;
          }
        };
        boxes().forEach((b) => b.addEventListener('change', syncCount));
        if (selAll && !selAll.__fnBound) {
          selAll.__fnBound = true;
          selAll.addEventListener('change', () => {
            boxes().forEach((b) => { b.checked = selAll.checked; });
            syncCount();
          });
        }
        syncCount();
        // v5.3.0（用户要求）：刷新应用列表和图标 —— 重新拉 FPK 清单与图标并重绘
        const refreshBtn = document.getElementById('app-list-refresh');
        if (refreshBtn && !refreshBtn.__fnBound) {
          refreshBtn.__fnBound = true;
          refreshBtn.addEventListener('click', async () => {
            refreshBtn.disabled = true;
            const old = refreshBtn.textContent;
            refreshBtn.textContent = '刷新中…';
            if (batchStatus) batchStatus.textContent = '正在刷新应用列表与图标…';
            try {
              await loadAppList(false, true);
              if (batchStatus) batchStatus.textContent = '✓ 已刷新（应用列表与图标均重新获取）';
              setTimeout(() => { if (batchStatus) batchStatus.textContent = ''; }, 4000);
            } catch (e) {
              if (batchStatus) batchStatus.textContent = '刷新失败：' + (e && e.message || e);
            } finally {
              refreshBtn.disabled = false;
              refreshBtn.textContent = old;
            }
          });
        }
        if (batchBtn && !batchBtn.__fnBound) {
          batchBtn.__fnBound = true;
          batchBtn.addEventListener('click', async () => {
          const picked = boxes().filter((b) => b.checked).map((b) => b.dataset.appId);
          if (!picked.length) { if (batchStatus) batchStatus.textContent = '请先勾选要创建的应用'; return; }
          batchBtn.disabled = true;
          let ok = 0, fail = 0;
          for (let i = 0; i < picked.length; i++) {
            const appId = picked[i];
            const appData = res.data.find((a) => a.appId === appId);
            if (!appData) continue;
            if (batchStatus) batchStatus.textContent = '正在创建 ' + (i + 1) + '/' + picked.length + '：' + (appData.appName || appId);
            const cardBtn = appListEl.querySelector('.shortcut-btn[data-app-id="' + appId + '"]');
            if (cardBtn) { cardBtn.disabled = true; cardBtn.textContent = '创建中...'; }
            try {
              const r = await window.fnosSettings.createDesktopShortcut({
                appId: appData.appId,
                appName: appData.appName || appData.appId,
                iconPath: appData.iconPath || '',
                nasAddress: appData.nasAddress || '',
              });
              if (r && r.success) {
                ok++;
                if (cardBtn) { cardBtn.textContent = '✓ 已创建'; cardBtn.classList.add('success'); }
              } else {
                fail++;
                if (cardBtn) { cardBtn.textContent = '创建失败'; cardBtn.disabled = false; }
              }
            } catch (_) {
              fail++;
              if (cardBtn) { cardBtn.textContent = '创建失败'; cardBtn.disabled = false; }
            }
            await new Promise((r2) => setTimeout(r2, 120));
          }
          if (batchStatus) batchStatus.textContent = '✓ 完成：成功 ' + ok + ' 个，失败 ' + fail + ' 个';
          setTimeout(() => { if (batchStatus) batchStatus.textContent = ''; }, 6000);
          batchBtn.disabled = false;
          markCreatedShortcuts();
          });
        }
      } catch (_) {}
      // 绑定事件
      appListEl.querySelectorAll('.shortcut-btn').forEach(btn => {
        btn.addEventListener('click', async () => {
          const appId = btn.dataset.appId;
          const appData = res.data.find(a => a.appId === appId);
          if (!appData) return;
          btn.disabled = true;
          btn.textContent = '创建中...';
          try {
            const result = await window.fnosSettings.createDesktopShortcut({
              appId: appData.appId,
              appName: appData.appName || appData.appId,
              iconPath: appData.iconPath || '',
              nasAddress: appData.nasAddress || '',
            });
            // 需求 2.1：结果反馈弹窗——成功固定文案"桌面快捷方式已生成"；
            // 失败弹出主进程分类错误信息（权限不足 / 桌面路径不存在 / 其他）
            if (result.success) {
              btn.textContent = '✓ 已创建';
              btn.classList.add('success');
              if (appActionStatus) appActionStatus.textContent = '已创建快捷方式: ' + (appData.appName || appData.appId);
              // v2.5.4 r20：去掉创建成功提示框（用户要求；按钮状态与状态栏反馈保留）
            } else {
              btn.textContent = '创建失败';
              if (appActionStatus) appActionStatus.textContent = '创建失败: ' + (result.msg || '未知错误');
              alert('创建失败：' + (result.msg || '未知错误'));
            }
          } catch (e) {
            btn.textContent = '创建失败';
            if (appActionStatus) appActionStatus.textContent = '创建失败: ' + e.message;
            alert('创建失败：' + e.message);
          }
          setTimeout(() => { btn.disabled = false; btn.textContent = '创建快捷方式'; btn.classList.remove('success'); }, 3000);
        });
      });
    } catch (e) {
      if (appListLoading) appListLoading.textContent = '加载失败: ' + e.message;
    }
  }
  loadAppList();
  // v3.0.25（需求 2）：自动感知与联动改造——
  //   以前只在设置页初始化时拉一次列表，新增应用后必须反复开关偏好设置才能看到；
  //   现在：① 打开后 1.2s / 3.5s 补偿刷新（首次数据常未就绪）；
  //        ② 每 10s 静默轮询（面板可见时）；③ 窗口重新聚焦 / 从隐藏恢复时立即刷新。
  //   签名未变时不会重绘，因此轮询对用户完全无感。
  try {
    setTimeout(function () { loadAppList(true); }, 1200);
    setTimeout(function () { loadAppList(true); }, 3500);
    setInterval(function () { try { if (!document.hidden) loadAppList(true); } catch (_) {} }, 10000);
    window.addEventListener('focus', function () { try { loadAppList(true); } catch (_) {} });
    document.addEventListener('visibilitychange', function () { try { if (!document.hidden) loadAppList(true); } catch (_) {} });
  } catch (_) {}

  // ---- v2.1.17: FPK 图标管理器 API 配置 ----
  const fpkEnabled = document.getElementById('fpk-enabled');
  const fpkHost = document.getElementById('fpk-host');
  const fpkPort = document.getElementById('fpk-port');
  const fpkStatus = document.getElementById('fpk-status');
  const fpkSave = document.getElementById('fpk-save');
  const fpkTest = document.getElementById('fpk-test');
  // 加载 FPK 配置
  (async () => {
    try {
      const s = await fnosSettings.getSettings();
      if (s.fpkApi && fpkEnabled) {
        fpkEnabled.checked = !!s.fpkApi.enabled;
        fpkHost.value = s.fpkApi.host || '';
        fpkPort.value = s.fpkApi.port || 18080;
      }
    } catch (_) {}
  })();
  fpkTest?.addEventListener('click', async () => {
    // 先临时保存当前输入值用于测试
    await fnosSettings.setFpkApi({ enabled: fpkEnabled.checked, host: fpkHost.value.trim(), port: Number(fpkPort.value) || 18080 });
    fpkStatus.textContent = '正在测试连接...';
    fpkStatus.style.color = '#94a3b8';
    const result = await fnosSettings.testFpkApi();
    if (result.ok) {
      fpkStatus.textContent = `连接成功！FPK 版本: ${result.version}`;
      fpkStatus.style.color = '#4ade80';
    } else {
      fpkStatus.textContent = `连接失败: ${result.error}`;
      fpkStatus.style.color = '#f87171';
    }
  });
  fpkSave?.addEventListener('click', async () => {
    const host = fpkHost.value.trim();
    if (!host) {
      fpkStatus.textContent = '请填写 FPK 服务地址';
      fpkStatus.style.color = '#f87171';
      return;
    }
    await fnosSettings.setFpkApi({
      enabled: fpkEnabled.checked,
      host: host,
      port: Number(fpkPort.value) || 18080,
    });
    fpkStatus.textContent = '配置已保存';
    fpkStatus.style.color = '#4ade80';
  });

  // v4.0.36：清理应用缓存（设置 → 维护）。只清缓存，不动 Cookie/localStorage，登录态保留。
  (function initClearCache() {
    const btn = document.getElementById('btn-clear-cache');
    const hint = document.getElementById('cache-hint');
    if (!btn || !window.fnosSettings || !window.fnosSettings.clearCache) return;
    btn.addEventListener('click', async () => {
      const old = btn.textContent;
      btn.disabled = true;
      btn.textContent = '清理中…';
      try {
        const r = await window.fnosSettings.clearCache();
        const mb = (r && r.bytes) ? (r.bytes / 1048576).toFixed(1) : '0';
        if (hint) hint.textContent = (r && r.ok) ? ('已清理（约 ' + mb + ' MB），重新打开应用即可') : '清理失败，请重试';
      } catch (_) {
        if (hint) hint.textContent = '清理失败，请重试';
      } finally {
        btn.disabled = false;
        btn.textContent = old;
      }
    });
  })();
})();
