## 5.4.85（2026-12-30）

用户 17:20「微信程序内能打开，通过快捷方式加载不了」（单位机；日志 `appwin.load.fail -118/-370 url http://100.106.124.125:6081/`）。

- **根因（三段叠加）**：
  1. `__entryCacheHostFix()` 归位只该换主机名，旧代码却无条件 `cu.protocol = bu.protocol`：单位机 live origin 是
     `http://100.106.124.125:5666`，缓存里的 `https://100.106.124.125:6081/` 被改成 **http://…:6081**（6081 是 Selkies TLS 端口）。
  2. 09:12 网络抖动时 `https://…:6081` 超时 → `did-fail-load` 重试 / 错误页重试都拿 `win.webContents.getURL()`
     （= 失败 URL `http://…:6081`）继续试；`appwin.load.done`（did-finish-load）把这条失败 URL 当成「成功地址」写进
     `ok-url.v2.json` 与 `entry-cache.json`（key `app:wechat` / `app:ext:100.106.124.125:6080`）。
  3. 之后快捷方式走 `open.reuse-popout` 复用旧窗（winId 4，停在 error.html 错误页）：`__healReuseWin24` 的
     「回正地址」只认桌面根 / login，错误页不算 → 只 focus 不导航 → 永远是那张错误页。
     程序内点微信走 `wechat.direct` 直接改写成 `http://host:6080`（302 → https 6081），所以「程序内能打开」。
- **修**（`main.js`）：
  - `__fixTlsPort85()`：`http://<host>:6081/…` 一律纠回 `https://`（6081 不存在明文）。
  - `__entryCacheHostFix()`：归位只换 `hostname`；只有缓存 URL **没有显式端口** 时才连端口+协议一起跟 live origin 走。
  - 新增 `__fnFailStamp` / `__fnMarkFailUrl` / `__fnUrlRecentlyFailed`：`did-fail-load` 打时间戳，
    `__okurl2Set`（ok-url.v2）与 `__entryCacheSave`（entry-cache）30 秒内拒绝写入刚失败过的 URL，也拒绝写 `http://…:6081`。
  - `__resolveAppEntry()` 出口统一过 `__fixTlsPort85`。
  - `__healReuseWin24()`：当前页是 `error.html` / `chrome-error` 时，按目标地址重走一次（4 秒内不重复）。
- 文件：`main.js`、`package.json`、`package-lock.json`、`README.md`。

## 5.4.84（2026-12-29）

用户 13:53「微信的托盘图标在微信来了新消息后能不能闪烁和本地电脑版微信一样，且显示红色角标，任务栏图标能不能也闪烁」

- **微信应用托盘图标闪烁 + 红色角标**：有新消息（`__wxUnread > 0`，即 `__wxUnreadBump` 触发）时，微信应用自己的托盘图标在「原图标 ↔ 带右上角红点的图标」之间每 600ms 交替闪烁（`__wxTrayBadgeImg84` 用 `toBitmap()` 在右上角画红点，`__wxWechatTrayRefresh84` 起 `setInterval`）。未读清零（切到微信窗口 `__wxUnreadClear`）或微信窗/托盘不存在时停止并恢复原图标。
- **任务栏图标闪烁**：新消息时对微信窗调用 `win.flashFrame(true)`（Windows 任务栏按钮闪烁），未读清零时 `flashFrame(false)`；任务栏红色角标（`setOverlayIcon` 红点）沿用 v5.13 FR-N04。
- 只在有 `appTrayIcon` 独立托盘（快捷方式启动）时才有托盘图标可闪；程序内打开（in-app，无独立托盘）的微信仍只有任务栏闪烁。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.83（2026-12-29）

用户 13:50「托盘右键菜单里的『打开微信助手面板』点了不起作用，你把它删除吧，微信面板的微信助手常驻」

- **删掉主托盘右键里的「打开微信助手面板」菜单项**（`__wxTrayMenuItems77`）——它靠 executeJavaScript 点 `.wxh-fab`，悬浮球被藏着时点了没反应。
- 微信助手入口回归**微信画面里的悬浮球常驻**（wechat-lx 5.12.25 已恢复显示）。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.82（2026-12-29）

用户 13:30「既然应用能隐藏到托盘图标了，就移除主程序托盘图标的这些功能」（截图红框：主托盘右键里的「已隐藏的应用（4）」「关闭全部隐藏的应用（4）」）

- **主程序托盘右键菜单去掉两项**：不再列「已隐藏的应用（N）」（含子菜单 显示窗口 / 关闭应用（真正退出））与「关闭全部隐藏的应用（N）」；菜单固定 显示主界面 / 退出程序。
- **主托盘单击**：去掉 v5.3.45 的「有隐藏应用时先把最近隐藏的调出来」，直接回主界面（`__restoreMainHome('tray', false)`）。
- 应用窗隐藏后由各自的托盘图标呼出（v5.4.77 快捷方式应用 / v5.4.79 CRD / v5.4.81 电视直播）；程序内打开（in-app）的窗被关闭隐藏后，在飞牛桌面再次点该应用图标会经 `appwin.dedupe-focus` 把旧窗 show 回来。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.81（2026-12-29）

用户 11:52「电视直播应用托盘图标也不显示，你搞的和谷歌远程MAC远程一个逻辑」

- **原因**：电视直播窗（`live.html`、`LIVE_LAUNCH_ID = __fnos.live__`）是在 `createLiveWindow()` 里自己 `new BrowserWindow` 的独立创建路径，不经过 `createAppWindow` → v5.4.77 的独立托盘图标与 v5.3.45 的「关闭应用后隐藏到托盘」都没覆盖它。
- **修**（与 v5.4.79/v5.4.80 的 CRD 窗同一套逻辑）：`createLiveWindow()` 里给 `liveWindow` 挂
  - `liveWindow.on('close')` 拦截：`app.isQuitting` / `liveWindow.__fnAllowClose` 放行；`hideAppOnClose`（默认开）为真时 `e.preventDefault(); liveWindow.hide()`（`__fnHiddenByClose = true`，日志 `appwin.live.close-hide-tray`）；
  - `__appTrayCreate77(liveWindow, { iconPath: LIVE_ICON_PNG })` 建独立托盘图标（电视直播专属图标 `live-icon.png`，右键 显示窗口 / 隐藏到托盘 / 关闭应用（真正退出））；
  - `__syncAppTrays77` 在重新开启 `appTrayIcon` 开关时也会给存活的直播窗补建（直播窗不在 `appWindows` 里）。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.80（2026-12-29）

用户 11:44「应用谷歌 Mac 远程现在有托盘图标了，但是在偏好设置里设置的关闭应用后隐藏到托盘，但是此应用关闭后会彻底关闭，托盘图标消失，能不能像别的应用一样，托盘图标点右键有真正关闭的选项」

- **原因**：CRD 专用窗是自己 `new BrowserWindow` 的，没有走 `createAppWindow` 里 v5.3.45 的「点 X → `e.preventDefault()` + `hide()`（遵守 `hideAppOnClose`）」关闭拦截；`close` 直接走 `crd-window.js` 的 saveGeo → window destroyed → `closed` → 独立托盘 destroyed。
- **修**：`main.js` 的 `onCrdWindow(win)` 里给 CRD 窗挂同款 `win.on('close')` 拦截：`app.isQuitting` / `win.__fnAllowClose` 放行；`hideAppOnClose`（默认开）为真时 `e.preventDefault(); win.hide()`（`win.__fnHiddenByClose = true`，日志 `appwin.crd.close-hide-tray`）。
- 托盘右键菜单本来就复用 `__appTrayCreate77`，已有「显示窗口 / 隐藏到托盘 / **关闭应用（真正退出）**」（置 `__fnAllowClose = true` 后 `win.close()`，随后 `apptray.destroy`）；隐藏后左键托盘图标（或右键 显示窗口）`__appTrayShow77` → `win.show()/focus()`。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.79（2026-12-29）

用户 11:39「应用谷歌 Mac 远程为什么没有托盘图标」

- **原因**：谷歌 Mac 远程走 CRD 专用窗（`src/main/crd/crd-window.js` 自己 `new BrowserWindow`，在 `createAppWindow` 入口就被 `crd-dispatch` 的 `interceptCreateAppWindow` 接管），不经过 `createAppWindow` / `registerWindow`，所以 v5.4.77 的「快捷方式启动应用的独立托盘图标」（`__appTrayCreate77`）没有机会给它建托盘。
- **修**：`createAppWindow` 的 crd 上下文（`__crdDispatchContext`）新增 `onCrdWindow(win)` → 对 `source === 'shortcut'` 的 CRD 窗调用 `__appTrayCreate77(win, { iconPath: 清单里该应用(nasAddress origin 匹配)的 iconPath })`；`crd-dispatch.openCrd` 在 `openCrdWindow` 返回后回调 `ctx.onCrdWindow(win)`（已存在窗聚焦也会调到，按 win.id 去重）；`__syncAppTrays77` 在重新开启 `appTrayIcon` 开关时也会给存活的 CRD 窗补建（CRD 不在 `appWindows` 里，需 `crd-dispatch.getCrdWindow()` 单独查）。
- 托盘交互与其它快捷方式启动的应用一致：左键显示/聚焦窗口；右键 显示窗口 / 隐藏到托盘 / 关闭应用（真正退出）。
- 文件：`main.js`、`src/main/crd/crd-dispatch.js`、`package.json`、`package-lock.json`。

## 5.4.78（2026-12-29）

用户需求「将主程序托盘图标右键显示的关于微信的设置移除到微信应用托盘图标右键设置上」

- **主程序托盘右键瘦身**：去掉「打开微信助手面板 / 新消息提示 / 新消息提示音 / 提示显示消息内容 / 提示音音量 / 勿扰时段」6 项；主程序托盘只保留 显示主界面 / 已隐藏的应用 / 退出程序。
- **微信应用自己的托盘图标右键**（v5.4.77 快捷方式启动应用独立托盘）：当窗口是微信应用（`win.__fnAppId === 'wechat'` 或 URL 含 `:6081`/`:6080` 或标题含 wechat）时，右键菜单在「显示窗口 / 隐藏到托盘」之后插入上述 6 项微信设置，再是「关闭应用（真正退出）」。
- 提取 `__wxTrayMenuItems77(onChanged)`（原主托盘菜单代码原样搬过去，开关改变后回调重建该托盘菜单）+ `__appTrayIsWeChat77(win)`；`page-title-updated` 时也会按 `win.__fnApplyAppTrayMenu77()` 重建菜单（应对页面切换后才识别出微信 URL 的情况）。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.77（2026-12-29）

用户需求「主程序托盘有图标显示，主程序内的应用通过快捷方式启动后能不能在托盘显示图标」→ 能，已做

- **按应用建独立托盘图标**：`source === 'shortcut'` 建窗的应用（桌面 / 开始菜单快捷方式启动）创建独立 `Tray`，图标用该应用自己的图标（manifest iconPath → FPK 图标 / favicon 由 `win.setIcon` 同步到托盘，拿不到退回主图标；macOS 缩 18px、Windows 交给系统缩放）。程序内点击打开（`in-app`）的窗口仍归主托盘「已隐藏的应用」管，不另建图标。
- **交互**：左键单击（或双击）→ 显示 / 还原并聚焦该应用窗（复用 `__showAppEntry`，日志 `show.from-tray why=app-tray-*`）；右键菜单：**显示窗口 / 隐藏到托盘 / 关闭应用（真正退出）**（`__fnAllowClose = true; win.close()`）。tooltip 显示应用名，随 `page-title-updated` 更新。
- **生命周期**：窗口 `closed` → `tray.destroy()`；关闭开关时现有独立图标全部销毁，重新开启给仍存活的快捷方式应用窗补建（`__syncAppTrays77`）。
- **设置开关**：偏好设置「界面」新增「快捷方式启动的应用在托盘显示独立图标」（`appTrayIcon`，默认开＝`!== false`）。白名单 `settings-preload.js` 放行 + `settings:set-ui-options` 落盘 + `settings:get` 回填 + `settings.js` / `settings.html` 绑好（照 v5.4.47 漏白名单的坑逐个放行）。
- 文件：`main.js`、`settings.html`、`settings.js`、`settings-preload.js`、`package.json`、`package-lock.json`。
- 日志：`tray` / `apptray.create`、`apptray.destroy`。

## 5.4.76（2026-12-28）

用户 14:28「从本地电脑复制文件会触发好几次的挂到输入框」——重复挂的根因修复

- **根因**：一次粘贴 → `/api/send` 在「没能打开选择文件对话框」时回 502 → `sendFiles` 里 SIM-05 的自动重试再 POST 一次（最多 2 次），每次重试都重新走一遍「发送文件对话框 → 挂到输入框」；加上同一时刻连按 Ctrl+V 没有互斥，于是「已放入输入框」出现多次、输入框里叠多个同名文件，一次回车一起发。
- **wechat-bridge.js**：`send.trigger` 的 5xx 自动重试加闸门 —— 侧车回 `retry:false`（对话框已打开过、可能已经挂上）时不再重试；只有「对话框都没打开」这类肯定没碰过微信的失败才重试。
- **main.js**：`__wechatPasteAuto` 加进行中互斥 `__wxPasteBusy`（上一次粘贴还没返回时新的 Ctrl+V 直接跳过，记 `paste.busy-skip`）；原函数体拆到 `__wechatPasteAuto0`。
- 文件：`main.js`、`wechat-bridge.js`、`package.json`、`package-lock.json`。配套 wechat-lx 5.12.20（`/api/send` 响应加 `retry` 字段）。

## 5.4.75（2026-12-28）

《减法需求书 v2.0》剩余功能缺口（用户 14:18「验收和测试我来做，你其他未作的做了」）

- **FR-N01 内容开关**：新设置 `wxNotifyPreview`（默认 true），关掉时气泡正文只显示「有新消息」；托盘菜单加 checkbox「提示显示消息内容（关=只显示「有新消息」）」。
- **FR-N02 音量**：新设置 `wxNotifyVolume`（0-100，默认 100）；`__wxPlayNotifySound(vol)` 按音量生成 880Hz 0.18s wav，用 powershell `Media.SoundPlayer` 播放（Notification 本身 `silent:true`，不再依赖系统通知音）；托盘「提示音音量（0/30/60/100%）」子菜单，选完试听；勿扰子菜单加「自定义…」（打开 settings.json 改 wxDndStart/wxDndEnd）。
- **FR-N03 容器声音互斥**：`__wxNotifyCfg()` 检查各应用窗口 `webContents.isCurrentlyAudible()`，容器内微信自己在出声 → 返回 sound=false（只留气泡）；`msgwatch.event` 日志带 `aud`。
- **FR-N06 多端去重**：`__wxNativeWechatCheck()` 每 60s `tasklist` 一次，发现本机原生微信（WeChat.exe/Weixin.exe…）在跑 → sound=false（只留气泡，不双重响）；日志 `notify.native-wechat`。
- **FR-N05 会话级**：`pollMsgWatch()` 存 `/api/msgwatch` 的 `cur`（当前会话名，侧车 atspi SELECTED 列表项）→ 微信窗口在前台时：当前会话 == 来消息的会话（或读不到会话名）才不提示，在别的会话仍提示。
- **AC-D04**：微信窗口的悬浮球 `wxh-fab` 默认隐藏（`display:none`），托盘菜单加「打开微信助手面板」（找到 6081 窗口 → 点 fab 打开面板并聚焦）。
- 文件：`main.js`、`wechat-bridge.js`、`package.json`、`package-lock.json`。

## 5.4.74（2026-12-28）

《减法需求书 v2.0》第三批：FR-N02 提示音/勿扰、FR-N04 未读角标、FR-N08 托盘开关、FR-N09 事件源状态

- **FR-N08 托盘右键「新消息提示」开关**：`rebuildTrayMenu()` 在「退出程序」前加两项 checkbox：`新消息提示`（`wxNotifyOn`）、`新消息提示音`（`wxNotifySound`）；另有 `勿扰时段（关 / 22:00–08:00 / 23:00–07:00）` 单选子菜单（`wxDndStart`/`wxDndEnd`）。改动即存 `saveSettings`。
- **FR-N02**：`wechat-bridge.onMsgEvent()` 先读 `global.__wxNotifyCfg()`（main.js）：总开关关 / 勿扰时段内 → 不弹（日志 `msgwatch.suppressed` why=notify-off|dnd）；提示音开/关 → `notify(..., { silent: !sound })`（Electron Notification `silent`；Windows 通知音由系统演奏，无音量分级）。
- **FR-N04 未读角标**：`__wxUnreadBump`（弹出一条新消息提示 → 未读 +1）→ 托盘 tooltip `（N 条新消息）` + 各应用窗口 `setOverlayIcon(红点)`；微信窗获得焦点（`this.win.on('focus')`）或点通知 → `__wxUnreadClear` 清零。
- **FR-N09**：`pollMsgWatch()` 见到 `watch===false` → `global.__wxMsgWatchState(false, err)` → 托盘 tooltip 追加 `· 消息提示不可用`（恢复后去掉），记 `msgwatch.watch.state` 日志。
- 新增设置项：`wxNotifyOn`（默认 true）、`wxNotifySound`（默认 true）、`wxDndStart`/`wxDndEnd`（默认空=关闭）。
- 文件：`main.js`、`wechat-bridge.js`、`package.json`、`package-lock.json`。

## 5.4.73（2026-12-28）

《减法需求书 v2.0》第二批：MERGE-01 + FR-N01~N05 客户端

- **MERGE-01**：文件右键菜单只留 **打开 / 另存为… / 在文件夹中显示** 三项（顺序一致，去「（本机关联程序）」「（存到本机）」后缀）；删「复制本机路径」项（DEL-02 一并做掉）。`main.js` `wechat:local-menu`。
- **FR-N01~N05**：`wechat-bridge.js` 新增 `pollMsgWatch()`（3s 间隔 + `/api/msgwatch?seq=&wait=15` 长轮询，首次只对齐基线）+ `onMsgEvent()`：
  新消息 → `notify('微信新消息 · <会话>', <预览>)`（点击恢复/聚焦微信窗）；微信窗口（6081/6080）在前台时不提示；同一会话 10s 内合并一次。
- DEF-01 核对：侧车 `WX_AUTO_SEND` 默认 0（只挂输入框不自动回车）→ 已符合，无需改动；DEF-03 已由 5.4.72 SIM-01 达成。
- 文件：`main.js`、`wechat-bridge.js`、`package.json`、`package-lock.json`。

## 5.4.72（2026-12-28）

《飞牛版微信-减法需求书 v2.0》第一批（用户 11:49「现在就开工，按你的建议来」）

- **SIM-01 成功静默**：删掉成功类 `__wxNotify`（已粘贴 N 个文件/1 张图片/文字、正在同步中、`__wxSyncInFeedback` 状态链「一致/旧内容/已跳过/无需重复」、正在从微信同步剪贴板到本机…）；wechat-bridge 不再对成功弹通知（文字/图片/文件 `notifyOrCard`、剪贴板降级/恢复 `notify`、handoff 落盘成功通知）；`notify`/`__wxNotify` 加 10 秒同文案去重。失败提示全部保留。
- **DEF-02**：handoff 文件落盘后不再 `electron.shell.openPath` 自动用关联程序打开（只记 `handoff.open` 日志 + 交给页面）。
- **SIM-04**：拖出兜底（无障碍树未命中 → 微信「另存为」）去掉中间 stage 文案（「正在通过微信「另存为」取文件…」「正在从微信取原文件…」），只有最终失败才提示。
- **SIM-05**：`sendFiles` 瞬时失败自动重试 ≤2 次 —— 上传（网络错误/5xx/429/408）与 `/api/send`（仅 5xx）各重试 ≤2 次（日志 `send.upload-retry` / `send.trigger-retry`），用户无感。
- **SIM-02 配套**：`pollClipIn` 在对齐基线后带 `?seq=<lastSeq>&wait=15`（timeout 20000）长轮询（需 wechat-lx 5.12.13 侧车）。
- 文件：`main.js`、`wechat-bridge.js`、`package.json`、`package-lock.json`。

## 5.4.71（2026-12-26）

- 修（「全修」③ 页面每次加载必报 `Uncaught SyntaxError: missing ) after argument list` 根因，用户 23:04 要求日志定位）：`main.js` 的「页面加载后 12s 仍有骨架屏 spinner」探测（v2.6.0 r26，`appwin.inner-stall`）用 `executeJavaScript('...document.querySelectorAll(".semi-spin,.ant-spin,[class*=\"loading\" i],...")...')`——外层是单引号字符串，内层 `\"` 被 JS 解释成普通 `"`，交给页面执行时 double quote 嵌套 → 语法错误，每次页面加载都抛一次（`@https://<host>:6081/:1:49`），并把 `window error` 监听器的 err 列表污染。改为 `[class*=\'loading\' i]` 单引号（属性值里用单引号，外层字符串内转义）。
  定位方式：CDP `Debugger.scriptFailedToParse` 抓到长度 294 的脚本源码，与 main.js:9072 字面量一致；修后用 CDP 在真机微信页 evaluate 通过（返回 0）。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.70（2026-12-26）

- 增强（用户 23:04「没修的问题你通过增强日志来实现，便于我在微信助手里导出日志让你分析后找出问题源头」）：「导出运行日志」`[5] 侧车服务日志` 400 → 800 行（配合 wechat-lx 5.12.12 的 js-err 详细采证行 `js-err {...}` 写进 sidecar.log）。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.69（2026-12-26）

- 修（用户 22:33「全修」②）：**同 appId 应用窗去重放到唯一建窗入口 `createAppWindow()`**。
  - 根因：只有 wintype 路径（`__openAppByWindowType`）有「同应用窗复用」，`external.window` / `window.open` / appview 跳转这些入口没有 → 网络抖动后同一应用在 0.4s 内连开 2~4 个窗（徐涛机 13:58:49 双窗、14:03:04 三窗、14:04:25 四窗，winId 3~15）。
  - 修：`opts.appId` 已有非主窗（`w.__fnAppId === appId`）→ restore/show/focus/moveTop + `__healReuseWin24(w,'appwin.dedupe',url)` + 日志 `appwin.dedupe-focus`，不再新建。
- 增强（「全修」③ 采证）：wechat-lx webroot 5.12.11 的 fnos-drop.js 里 js-err 记录补 `colno` + `error.stack`（配合排查页面偶发 `Uncaught SyntaxError: missing ) after argument list @https://<nas>:6081/ ln 1`）。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.68（2026-12-26）

- 修（用户 16:30 转来徐涛机 fnos 日志：打开微信出现「未指定应用，请传入 ?anchor=encodedAnchor 或 ?url=encodedUrl 参数」）：
  - 根因（徐涛机 fnos-2026-12-26.log 实证，14:59:54–15:00:09 应用短暂离线 ~15s）：6081 短时拒连 `-102` → `appwin.conn-fallback30` 把窗口回退到 `http://<nas>:5666/appview?anchor=ext%3A192.168.1.192%3A6080` → fnOS 的 appview 页不认 `ext:` 这种 anchor → 显示「未指定应用」；**这个回退页加载成功后被 `did-finish-load` 的 `__okurl2Set` 记成「成功地址」**（`ok-url.v2.json`）→ 之后每次打开 `resolve.v2` 都选这条 memo（07:02/07:13/07:21/07:29 共 8 次 `kind=nas-path src=memo`，候选里明明有 `raw=https://192.168.1.192:6081/`）——哪怕应用 15:00:09 就恢复了，也一直停在「未指定应用」。
  - 修 4 处（main.js）：① `did-finish-load` 的 okurl2 记忆写入不再记录 `appview?anchor=ext:` URL；② `__resolveAppEntry` 候选直接丢弃 `appview?anchor=ext:`（`drops: appview-ext-anchor`，老机器上已被污染的 memo 自愈）；③ appview 坏页判定正则加「未指定应用」；④ `conn-fallback30` 对 `ext:` 应用不再回退 appview，改为错误页（带「重新加载」，URL 仍是原地址）。
- 增强（用户 17:51「watch.log / sidecar.log 是 NAS 微信的日志吗，能做到微信助手的操作日志里导出吗」）：「导出运行日志」新增 `[9] NAS 端微信应用自身日志`——`GET <侧车>/api/nas/log?name=watch.log|info.log|sidecar.out&lines=200`（侧车 v5.12.10 新端点，白名单只读，读 `$PKGVAR/{watch.log,info.log,sidecar.out}`）；`sidecar.log` 本来就在 `[5] 侧车服务日志`。
- 文件：`main.js`、`package.json`、`package-lock.json`。

## 5.4.67（2026-12-26）

- 修（用户 16:05「大文件拖拽到本机失败」/ 16:09「确认信号是拖出客户端窗口，现在拖一下就中转」）：
  - `wechat-bridge.js`：`parseSizeBytes()` 解析气泡 size 人类可读串（"142.4M"）——原来 parseInt("142.4M")=142，缓存永不命中 → 149MB 每次重下 25s；缓存判定改近似大小（±max(64KB,2%)）；`fetchMsgFile` 加 `__msgFileInflight` 去重。
  - `main.js` wechat:drag-out：`finish()` 记耗时；首次下载 >1.2s（未缓存）不再假装成功 → `done({ok:false, reason:'ready', err:'文件已下到本机（NMB），再拖一次就秒出 ✓'})`，且不发失败通知。
  - `fnos-drop.js`（wechat-lx webroot 同版）：拖出触发条件改为指针出客户端窗口（视口外）+ window pointermove / documentElement mouseleave 兜底。
- 文件：`main.js`、`wechat-bridge.js`、`package.json`。

## 5.4.66（2026-12-26）

- 修（用户 09:48「拖拽、复制、点发送文件按钮还是有问题」）：**同一微信窗口挂了两个 WeChatBridge 实例**——`startFor()` 的 `bridges.has(win.id)` 幂等检查在 `await discover()` 之前，did-finish-load 与粘贴/拖入/面板等 IPC 并发进来时两边都通过检查 → 同窗建两个桥（Map 后者覆盖前者，前一个定时器仍在跑）。
  - 现象（单位机 09:40-09:42 日志实证）：`pick.pending` ×2（点「发送文件」弹两个本机文件选择框）、同一 fpk 上传两次（32.2s/35.1s）、剪贴板图片 `clip.image-to-wechat` 两次（09:36:50/53）、`card.show`×2、`handoff.open`×2 落盘双份；第一个 fpk 的 /api/send 被侧车对话框自动化拖 55s 后 502 失败，排队连带后续 xls 复制 50s 才送出、用户重按 Ctrl+V 又发第二份（09:41:49/09:42:00 各 200）。
  - 修：`wechat-bridge.js` 新增 `starting`（winId → 在途 Promise）表，`startFor()` 并发调用共享同一个 discover+建桥 Promise；discover 返回后若窗口已毁/已有桥直接复用；closed 回调删 Map 时比对实例。
- 文件：`wechat-bridge.js`、`package.json`。

## 5.4.65（2026-12-25）

- 增强（用户「运行日志要记录所有的操作」，配合侧车 v5.12.5）：「导出运行日志」新增两段
  - `[7] 微信窗口盾（winlock）日志`：读侧车 `/api/winlock/log?lines=300`（NAS 端 `/config/winlock.log` 最近 300 行）。
  - `[8] 主进程 IPC 调用时间线`：`ipcMain.handle` / `ipcMain.on` 包一层，把 `wechat:*` 调用（成功/失败/耗时/参数摘要）环形保留 400 条，导出最近 300 条。
- 文件：`main.js`、`package.json`。

## 5.4.64（2026-12-25）

- 修（用户 16:57：复制、拖拽、点「发送文件」三种发送方式都不顺畅、反应很慢；配合侧车 v5.11.1 的发送排队）：
  - `wechat-bridge.js` `sendFiles()`：`/api/send` 超时 60s → 180s。侧车现在把发送串行排队（一次只送一个文件），后一个要等前一个 7~10 秒，60s 会把正常排队误判成超时，还可能被 `classifyFailure` 报成「连不上微信容器（NAS 6082 无响应）」。

## 5.4.63（2026-12-25）

- 新增（用户需求）：「导出运行日志」——微信助手面板「操作日志」页新增「⬇ 导出运行日志」按钮（`window.fnosWechat.exportRunLog()` → IPC `wechat:runlog-export`），一个 txt 里含：[1] 主进程显示环境（所有显示器 bounds/workArea/scaleFactor/rotation + 鼠标屏幕坐标 + 微信窗口 bounds/zoom）；[2] 页面运行日志（`fnos-drop.js` 的 `__wxRunLogDump()`：显示/DPI/指针映射/分辨率/操作）；[3] 桥/侧车状态；[4] 侧车操作日志（`/api/oplog?limit=500`）；[5] 侧车服务日志尾部（`/api/sidecar/log?lines=400`）；[6] 客户端日志文件尾部 400 行。默认保存到「下载」目录 `FN-WECHAT-运行日志-<时间戳>.txt`。
  - 背景：用户反馈双屏时「主屏点击正常，扩展屏幕点击错位」，日志用于定位。

## 5.4.62（2026-12-19）

- 修（用户反馈，承 5.4.61）：谷歌 Mac 远程（CRD）专用窗「窗口四角」现在同时裁切内容画面四角
  - 现象：窗口外轮廓（标题栏顶角 / 画面底角）已跟「窗口四角」变圆，但远程画面顶部（macOS 菜单栏左右上角）仍是直角；用户要求「大圆角 → 画面上两角也要 20px 圆角」。
  - 根因：CRD 画面是独立 `WebContentsView` 原生图层，窗口 `win.setShape()` 只裁 BrowserWindow 外轮廓；壳页/页面 CSS `clip-path` 又裁不到该图层。
  - 修：`crd-window.js` 新增 `applyViewClip()` —— 按「窗口四角」语义（大圆角 20 / 小圆角 10 / 半圆角上直下圆 / 直角 0）向 CRD 页面注入一条纯视觉 `clip-path: inset(0 round <top> <top> <bottom> <bottom>)`（user origin）；`applyWinShape()` 与全屏切换时同步更新，文档 `dom-ready` 后重注入；画面底色改透明（`#00000000`），裁出的角露出壳页/桌面，观感与其它应用一致。不注入脚本、不读取页面数据。

## 5.4.61（2026-12-19）

- 修（用户反馈）：谷歌 Mac 远程（CRD）专用窗「窗口四角」设置不生效
  - 根因 1：`crd-window.js` 的 `applyWinShape()` 上沿取「标题栏四角」（barCorner）、下沿取「窗口四角」（winCorner），与其它窗口的同一套语义不一致（其它窗口窗口轮廓**只**跟「窗口四角」：round-* 四角圆 / half-* 上直下圆 / square 四角直角；「标题栏四角」只管标题栏自身圆角）。
  - 根因 2：`win.setShape()` 只在建窗 / move / resize / show 时套用；在偏好设置里改「窗口四角」（实时预览或保存）只广播给渲染层改页面 CSS，CRD 内容区是独立 `WebContentsView` 原生图层，页面 clip 裁不到它 → 不改窗口形状就必须重开窗才变。
  - 修：main.js 新增 `__crdWinCorners(st)`（与 titlebar-inject 同语义），`__crdDispatchContext.getCorners()` 改用它；`settings:preview-titlebar` 与 `settings:set-ui-options` 处理里调用 `__crdDispatch.refreshShape(...)` 立即重套 `win.setShape`；`crd-window.js` 记录 `lastShapeOpts`、导出 `refreshShape()`，并在 `applyWinShape` 加 `crd.win.shape` 日志（top/bottom/W/H/n）。
  - 文件：`src/main/crd/crd-window.js`、`src/main/crd/crd-dispatch.js`、`main.js`。
- 修（同 5.4.61 补漏）：预览「窗口四角」点选后，CRD 专用窗只变一瞬——任何 resize/move/restore/show 触发的 relayout 都会经 `getCorners()` 读 `loadSettings()` 已保存值重新套 `setShape`，把预览值冲回；关设置页（未保存）也不回滚 CRD 形状。
  - 修：`main.js` 新增模块级 `__crdPreviewCorners`，`__crdDispatchContext.getCorners()` 优先返回预览值；`settings:preview-titlebar` 记录预览值并 `refreshShape`；`settings:set-ui-options` 保存后清空预览值；`settingsWindow.on('closed')` 若仍有预览值则清空并恢复已保存的窗口四角。

## 5.4.60（2026-12-18）

- 新增（用户需求）：**谷歌 Mac 远程（CRD）FPK 集成** —— 点击 FPK 应用（入口 URL 指向独立服务端口）时先 `GET /api/launch`（1500ms 超时）探测；`launch_mode === 'electron_crd'` → 打开 CRD 专用窗口（透明壳 BrowserWindow 复用 `titlebar-inject.js` 自绘标题栏 + `WebContentsView` 装载 Google CRD 页面，独立持久分区 `persist:<session_key>`、单例 restore/focus、权限白名单、不注入脚本）；其余（失败/超时/404/非该模式）原样回退原 `createAppWindow`。
  - 新增 `src/main/crd/`：`fpk-launch-resolver.js`、`crd-dispatch.js`、`crd-window.js`、`crd-shell.html`、`crd-shell-preload.js`；`main.js` 在 `createAppWindow()` 前包一层 `__crdDispatch` wrapper（原实现改名 `__createAppWindowLegacy`），`package.json` `build.files` 增 `src/main/crd/**/*`。
- 修：`classifyFailure` 里 `phase === 'send' && st === 502 && raw` 分支挪到 too-big 之前。
  否则侧车 v5.10.1 的「微信无法发送超过 1G 的文件（当前 1.12 GB）」会先命中 `/超过|超限/` 的
  too-big 分支，被报成「文件超过大小限制（20MB）」。
- 该分支补 1G 专属 hint：「微信单文件上限 1 GB，请压缩或分卷后再发。」；其余侧车原因不变。

## 5.4.59（2026-12-18）

- 修（配合微信助手侧车 v5.9，用户 m00797 截图）：微信「发送文件」失败的真正原因是侧车点空了发送文件按钮（硬编码坐标），但 `/api/send` 失败回 502，`classifyFailure` 一律翻成「微信容器未运行或未就绪（HTTP 502）」，把真原因盖住。
  - `sendFiles`：`/api/send` 失败时优先取侧车回执的 `job.msg` 作 err；
  - `classifyFailure`：新增 `phase === 'send' && st === 502 && raw` 分支 → err = 「微信没有完成发送：<侧车原因>」+ hint = 「请确认微信已登录、窗口在前台并打开了一个聊天，然后再点一次重试。」，不再误报容器未运行；无 raw 时仍走原 502 分支。

## 5.4.58（2026-12-17）
- 按交叉审核第 2 轮缺陷整改：pick 兜底恢复（桥未建时 2.5s 后出卡片）、reveal-file 归因、apiGet 超时、pickTick in-flight 保护。

## 5.4.57（2026-12-17）
- 第 1 轮审核缺陷整改：pollPickFile 改走真 /api/pick、open-file 失败可见、pick 卡片四态、拖出失败显示 err/hint、ensureBridge await、progress ttl 对齐、面板自动刷新。

## 5.4.56（2026-12-17）

微信（飞牛版）v5.7 文件收发与进度（小美）：

- 上行发送：`wechat-bridge.js` `sendFiles` 改流式 multipart 上传（`uploadFileStream`，字节级进度、不把整个文件读进内存）；`wechat:xfers` 覆盖 uploading / uploaded / sent / failed 全阶段；`pollPickFile` 补本机文件框 `pick/dialog` 与取消 `pick/canceled`。
- 下行文件：`pollHandoff` 记录侧车存活/失败、失败分级并补打开失败通知；`openPath` 修复吞掉 `shell.openPath` 错误文案的问题，新增 `explainOpenError`（无关联程序 / 权限 / 不存在 → 可读原因 + 下一步建议）；`saveAs` / `fetchExport` / `fetchMsgFile` / `saveBubble` / `listBubbles` / `listTransfers` / `listLocal` 统一补 `err + hint + level`；新增 `pickBubbleHit` 便于自测。
- 反馈（FR-F 进度）：`classifyFailure` 统一把网络/容器/桥/超限/权限/找不到/IO/无关联程序/未知分级翻译成中文原因 + 下一步建议；`main.js` `wechat:drop` 无桥或失败不再静默（发失败事件 + 系统通知）；`drag-out` 失败带原因建议 + 通知；新增 `wechat:bridge-status` IPC / `bridgeStatus()`（含桥状态、clipboardMode、最近传输事件环 `recentXfers`），`preload.js` 暴露 `fnosWechat.bridgeStatus()`。
- 自测：`work/wx54/mei-v57-selftest.js`（进程内 mock 侧车）PASS=69 FAIL=0；`node --check` 三文件通过。
- 未改：`fnos-drop.js` 卡片映射/面板 UI（小欧 FR-F）、原生 `startDrag` 落点。

## 5.4.55（2026-12-16）

新增（用户要求）：**主程序窗口比例下拉加入「默认 · 记住上次」选项**（与「应用窗口比例」的默认项同名同义）。

- 主窗比例选项：默认 · 记住上次 / 宽屏 · 16:9 / 黄金 · 16:10 / 经典 · 4:3 / 超宽 · 21:9 / 自由 · 不锁定。
  - 「记住上次」（值 `follow`，默认）：不强制比例，沿用上次记住的窗口大小；`__mainRatioWH()` 返回 null → `__mainAspectFix`、启动存档校正、拖动后校正全部跳过；
  - 「自由 · 不锁定」（值 `free`）保留，行为同「记住上次」（不锁比例）；
  - 旧配置 `windowRatio: "default"`（已删除的 900:553 预设）→ 读设置时映成 `follow`；`free` 保留原值不变。
- 同步：`settings.html`（下拉加第一项）、`settings.js`（回填/保存/默认值 `follow`）、`settings-preload.js` 白名单、`main.js`（`__mainRatioWH`、`settings:get`、`settings:set-ui-options` 兜底改 `follow`）。

## 5.4.54（2026-12-16）

调整（用户要求：**将主窗的默认比例 900:553 删除**）：

- 主程序窗口比例下拉去掉「默认 · 900:553」预设，保留：宽屏 16:9 / 黄金 16:10 / 经典 4:3 / 超宽 21:9 / 自由 · 不锁定。
  - `main.js`：`__WIN_RATIO_PRESETS` 删除 `default: [900, 553]`；`__mainRatioWH()` 对 `free` 和旧值 `default` 一律返回 `null`（不锁比例，窗口按存档尺寸/占满逻辑自由）；启动默认高度、存档校正、`settings:get`、`settings:set-ui-options` 的兜底会都改 `free`；
  - `settings.js` / `settings-preload.js`：`windowRatio` 白名单去掉 `default`，读到旧配置 `default` 自动迁移为 `free`；
  - `settings.html`：删掉该选项，初始标记改选「宽屏 · 16:9」（实际以已存值为准）。
- 影响：`windowRatio` 为 `16:9/16:10/4:3/21:9/free` 的配置行为不变；旧值 `default`（900:553）或从未设置过的配置 → 「自由 · 不锁定」（不再强制 900:553）。
- 应用窗口比例（默认 / 主窗 / 16:9 / 16:10 / 4:3 / 21:9 / 自由）及拖动锁比例不变；应用窗选「主窗 · 同步比例」且主窗为「自由」时，应用窗也不锁比例。
- 验证：单位机热部署后 CDP 检查主窗下拉只剩 5 项、无 900:553；设置保存/回读与主窗 16:9↔自由 切换尺寸正常。

## 5.4.53（2026-12-16）

新增（用户需求）：**偏好设置 → 界面 → 窗口比例**——像游戏分辨率预设那样，给主程序窗口和应用窗口选一个固定画面比例。

- **主程序窗口比例**：默认（飞牛 900:553）/ 16:9 / 16:10 / 4:3 / 21:9 / 自由（不锁定）。
  - 实现：把原先硬编码在 `__mainAspectFix`、启动存档校正、默认窗口高度、设置保存后的标题栏高度重排里的 `553/900` 常量全部改为读 `settings.windowRatio`（`__mainRatioWH()`）。
  - 保存后立即生效（`__applyMainRatioNow`：按当前宽度换算高度重排，并同步放宽 `minHeight`，避免 21:9 被 600 的下限顶破比例）；拖动边框后的比例锁（`will-resize`/`resized` 闸门）逻辑不变，仍防「越拖越大」。
  - `free`：不锁比例，存档 bounds 原样（仅夹工作区）；启动/拖动都不再改尺寸。
- **应用窗口比例**：跟随默认（记住上次大小）/ 跟随主窗口比例 / 16:9 / 16:10 / 4:3 / 21:9 / 自由（不限制）＋「拖动边框时锁定应用窗口比例」开关（默认开）。
  - 作用范围：所有独立应用窗（程序内打开、内嵌形态、快捷方式打开），`createAppWindowInner` 里的 `__geo36` 计算：
    - 无存档 → `__fitRatioGeo53`：按主窗画布 86% 宽 / 92% 高上限适配所选比例并居中；
    - 有存档 → 沿用记忆的宽度（或内嵌窗沿用记忆尺寸）换算成比例高，位置沿用（非内嵌窗，夹回屏幕工作区）；
    - 最小尺寸随比例放宽（`minWidth/minHeight` 不再把 21:9 等矮窗撑破比例）。
  - 锁比例：`resized`（仅 `will-resize` 后 4s 内的用户手动改尺寸）校正一次（宽/高哪个偏差小就按另一个推），`__lockAspect` 式 260ms 防循环；最大化/全屏/拖动/全屏切换窗口期都跳过。
- 下拉框 UI：两个比例控件由原生 `<select>`（白底系统弹层，与深色玻璃皮肤不协调）改为设置页已有的 `.glass-select` 玻璃自定义下拉；选项统一「昵称 · 比例/说明」格式——主窗：默认 · 900:553 / 宽屏 · 16:9 / 黄金 · 16:10 / 经典 · 4:3 / 超宽 · 21:9 / 自由 · 不锁定；应用窗：默认 · 记住上次 / 主窗 · 同步比例 / 宽屏 · 16:9 / 黄金 · 16:10 / 经典 · 4:3 / 超宽 · 21:9 / 自由 · 不锁定。两个下拉固定等宽 214px。
  - 说明：飞牛桌面的**页内应用窗**（系统设置/文件管理器等，`.trim-ui__app-layout--window`）由飞牛自己存几何（localStorage），本期不套用。
- 设置链路：`settings.html`（界面分区新增 3 个控件 + 说明）、`settings.js`（回填/保存）、`settings-preload.js`（白名单放行 3 个字段）、`main.js`（`settings:set-ui-options` 解析保存 + 即时应用主窗；`settings:get` 回传）。

## 5.4.52（2026-12-16）

修复 v5.4.50 的夹取钉住被「单击标题栏」摘掉后，再开/切换页内应用时窗口跳回越界旧坐标（out-of-bounds 16px）的问题（用户反馈：**程序内打开应用会出现**）。

- 根因：v5.4.50 的 `pointerdown` 在按下时就调用 `__clampRelease(win)`，**永久摘掉** `data-fnos-iw-clamp` 与 CSS 变量钉住——单击标题栏（没拖动，只为了置前/聚焦）也会摘。之后飞牛任意重渲染（打开/切换另一个页内应用、窗口列表更新）按内部状态把 inline style 写回 localStorage 里的旧几何（如 `trim.setting` top 132，可用高 756），窗口又被写回越界位置并再跳 16px；放下来后下一轮再夹/再写，观感就是「程序内打开应用时窗口上下跳」。
- 修复（`titlebar-inject.js`）：
  1. 钉住保持到**真的开始拖**才临时放开：`pointerdown` 不再抬钉住，`onMove` 越过 2px 阈值时才 `__clampBeginDrag(win)`（先把当前视觉位置取整写回内联 style，再打 `data-fnos-iw-drag="1"`）；
  2. 拖动期间（`data-fnos-iw-drag="1"`）不应用钉住：`#fnos-iw-css` 的 clamp 规则追加 `:not([data-fnos-iw-drag="1"])`；
  3. 松手 `__clampEndDrag(win)`：清 `drag` 标记，按最终 inline 位置 `__clampPos` + `__clampSticky` 重新钉住（位置不变，不跳）；
  4. `left0/top0` 改从 `getComputedStyle` 读（钉住中的视觉位置），拖动起点不再依赖 inline 旧值；
  5. 单击标题栏（未移动）完全不抬钉住、不摘钉住；置前仍走 v5.4.51 的 mousedown 补发。
- 验证（单位机热部署 5.4.52 + CDP）：打开「系统设置」「文件管理」两窗 → 点后面「系统设置」标题栏空白：z 翻到 10000+ 置前，`data-fnos-iw-clamp` 仍为 1、rect top 156 不变（不跳回 172）；再 JS 打开/切换另一窗触发重渲染，仍为钉住值 116；拖动标题栏 -48,-36（left 133→85 / top 116→80）正常移动，松手后重新钉住且不再回弹；关闭、最大化类不受影响。

## 5.4.51（2026-12-16）

用户工单（页内应用窗截图标注）：**单击窗体标题栏，窗体不会切换到最前面**（程序内打开的应用窗「我的文件」「系统设置」叠在一起时，点后面那个窗的标题栏，它不会置前）。

- 根因（单位机 CDP 实测）：飞牛的窗口置前逻辑挂在窗口根 div（`.trim-ui__app-layout--window`）的**原生 `mousedown`** 上（bundle 中 `vqe`：`root.addEventListener('mousedown', e => w(e))`，`w = useCallback(e => u?.(e))` → `onClick` prop = `activateTask(id)`）。v4.0.45 起的自绘标题栏 `pointerdown` 里 `e.preventDefault(); e.stopPropagation()` —— **preventDefault 会抑制兼容 `mousedown`**，于是点自绘栏空白处（含图标/标题区域，左块 `pointer-events:none` 使 target 为 bar 自身）时窗口根 div 的 mousedown 监听永远收不到 → 不置前（`click` 仍会触发但不带激活逻辑）。
  - 复现（CDP 真实输入）：两窗叠放（`系统设置` z=15、`文件管理` z=10014），点后面 `系统设置` 的标题栏空白 (151,178)：`pointerdown` 后 `defaultPrevented=true`，document 上不再有 `mousedown`，两窗 z 不变；在窗口根 div 上人工 `dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))` → 立置前（z 15→10016，另一窗 10014→16）。
  - 按钮路径本来就正常：自绘栏右侧 icons 带 `role="button"`，`pointerdown` 提前 return 不 preventDefault → 原生 mousedown 照常冒泡到窗口根 → 置前。
- 修复（`titlebar-inject.js` 自绘栏 `pointerdown`，`role="button"` 早退之后、`__clampRelease` 之前）：`win.dispatchEvent(new MouseEvent('mousedown', { bubbles:true, cancelable:true, view:window, clientX:e.clientX, clientY:e.clientY, button:0, buttons:1 }))` —— 给窗口根元素补发 mousedown，触发飞牛的激活/置前回调（等价点到原 header 空白）；随后原有拖动/夹取释放逻辑不变。
- 影响面：只影响主窗页内窗自绘标题栏的单击；拖动、按钮、双击最大化、夹取（v5.4.50）都不变。
- 验证（单位机热部署 5.4.51 + CDP）：打开「系统设置」「文件管理」两窗叠放，点后面窗的标题栏 → 该窗 z 立即翻到 `10000+` 置前；再点另一窗标题栏也置前；拖动/按钮正常。

## 5.4.50（2026-12-16）

用户工单：**打开「系统设置」应用后，窗口上下抖动**（录屏 22s：窗口出现 → 上下弹 3 次 → 消失 → 反复）。

- 根因（单位机 CDP 页内仪器化实测，`fnos-diag.log` 的 `inpage.bar` / `ball.resize` / `inpage.clamp` 也吻合）：
  - 主窗被注入自绘标题栏后，页面可用画布高 795 → 756（body `transform:translateY(bar)` + `height:calc(100vh - bar)`）；
  - fnOS 桌面「系统设置」窗按 localStorage `UserSettings1000` 里存的旧几何 `trim.setting {pageX:120.5, pageY:132}` 摆放 → 132+640=772 > 756，超底 16px；
  - v4.0.46 的 `__clampInView` 在挂载后按 [120,500,1200]ms 夹回 top=116；而 v4.0.71 的 `__forceReflow` 在 [0,60,220,700]ms 派发 window resize → fnOS 的 resize 监听 setState 重渲染，按内部状态把 inline style 又写回 top=132 → 120ms 夹 116 → 220ms 打回 132 → 500ms 夹 116 → 700ms 打回 132 → 1200ms 夹 116，**1.2 秒内 132↔116 来回 3 次** = 用户看到的「上下抖动」。
  - 实测时间线（attach 为 t0）：+0ms top 132（fnOS 首渲染）→ +127ms 116（clamp）→ +234ms 132（resize 重渲染）→ +506ms 116 → +712ms 132 → +1206ms 116 → 稳定；localStorage 被 fnOS 以 132 回写（堆栈 Storage.setItem ← m ← BA.n.current ← Object.current）。
- 修复（`titlebar-inject.js` 页内窗管理 `__watchInPageWindows`）：
  1. 夹取结果**钉住**：夹完把坐标写成元素 CSS 变量 `--fnos-iw-clamp-left/top` + 属性 `data-fnos-iw-clamp="1"`，`#fnos-iw-css` 增加 `[data-fnos-iw-clamp="1"]:not([class*="!inset-0"]):not([class*="!inset-y-0"]){top:var(--fnos-iw-clamp-top)!important;left:var(--fnos-iw-clamp-left)!important}` → fnOS 重渲染写回 inline style 也盖不过；排除其最大化/全屏类，不干扰最大化；
  2. `__clampInView` 改为以 `getComputedStyle` 的**实际位置**为准（避免钉住后读到被写回的内联旧值）；
  3. `__attach` 挂上栏就**同步夹一次**（首帧前，窗口不再先按 132 画出来再跳）；
  4. 自绘标题栏 `pointerdown` 拖动前 `__clampRelease(win)`（把钉住的视觉位置回写内联 style 再放开），拖动行为不变。
- 影响面：只影响主窗页内窗（飞牛桌面里的应用窗）的越界夹取；拖动 / 最大化 / 其它窗口逻辑不变。
- 验证（单位机热部署 + CDP 实测）：打开系统设置，MutationObserver 记录到 inline style 仍被 fnOS 写回 132px 但 computed top 恒 116px（rect y=156），首帧后无任何可见跳动；CDP 真实鼠标拖动标题栏，clamp 被释放、窗口正常移动（left 121→133 顶到右界），无回弹。

## 5.4.49（2026-12-15）

用户工单：飞牛音乐点右上角「设置」齿轮后，**设置页右上角的关闭（X）按钮不见了**（48 版本开始注意到；浏览器里同一页面 X 正常）。

- 根因：**不是 5.4.48 的改动**——是 v2.5.7 r23 起就有的「**假窗控清理器**」（`titlebar-inject.js` 里 `appview.chrome-fix` 的 `__apply()`）把音乐 App 自己的浮动关闭按钮误杀了：
  - 音乐前端在右上角渲染一个 `position:absolute; right:0; top:0; z-index:10001` 的 44×44 `<button aria-label="关闭设置" title="关闭设置">`（设置页打开时从 `opacity:0 / translateX(20px)` 淡入，平时也在 DOM 里）。它内部是 1 个可见的 X 图标 `<svg>`（20px）+ 1 个 `h-0 w-0` 的液态玻璃 `filter` defs `<svg>`。
  - 清理器判断「假窗控组」用的是 `cnt = el.querySelectorAll('button,…,svg,…').length >= 2`（**把 0×0 的装饰 svg 也数进去**）→ 这个单按钮 cnt=2、无文本、贴右上（`vw - right = 20px`、top=50）、`__svgSig>=1`（叉号两条交叉线）→ 命中 `__winGroup` / `fakeWinBtns` → 被写 `display:none !important`。
  - 实锤（单位机 `%APPDATA%\fnos-client\logs\fnos-diag.log`）：`kind:fake-winbtns tag:BUTTON cls:"semi-button semi-button-primary semi-button-borderless flex …" rect:[1225,50,44,44]`；CDP 复核：该按钮 inline style 末尾多出 `display: none !important`，手动去掉后它就在 `1205,50 44×44`、`opacity:1`、`pointer-events:auto`，正是浏览器截图里 X 的位置。
- 修复（`titlebar-inject.js` 清理器）：
  1. `cnt` 改为**只数看得见（rect>0）的后代**——0×0 的装饰 svg（液态玻璃 filter defs 等）不再计数 → 该单按钮 cnt=1，组判定不再命中；
  2. 「带 `aria-label`/`title` 的单个 `<button>`」豁免组判定（与形态 D `fakeBtnOne` 同一防线：真功能按钮都有 label，假窗控组是容器 div，组内按钮带 label 不影响容器命中）。
- 影响面：只影响「假窗控清理器」的误杀判定；真·假窗控组（容器 div / 多控件 / 无文本）判定条件不变。
- 验证：单位机热部署 5.4.49 后，音乐窗打开设置页，CDP 实测关闭按钮 `display:flex`、`opacity:1`、`pointer-events:auto`、位于 1205,50 44×44，截图可见 X，点击可回到主页面。

## 5.4.48（2026-12-15）

用户工单：飞牛音乐底部控制栏**播放进度条拖不动**（鼠标移上去也不展开进度条）；用户明确要求「把底部控制栏改回默认比例和大小」。

- 根因：v4.0.83 给 `/music` 加了 `.music-player-glass{transform:scale(.8);transform-origin:bottom center}`。飞牛音乐前端底部播放条根容器（`div.music-player-layout-transition.relative.flex…`，React 内联 `height:72`）的 `getBoundingClientRect()` 高度随之变成 **57.6**；而它的 `onMouseMove` 用 `localY = clientY - rect.top ∈ [59,72]`（展开后 `[40,72]`）判断「鼠标在条底部」→ 57.6 永远够不到 59 → `isProgressHovered` 恒 `false` → 展开块恒 `opacity:0`、进度 `input[type=range].music-player-progress-input` 恒 `pointer-events:none` → 不能悬停展开、更拖不动。
  （单位机 5.4.47 上 CDP 实测：根容器 rect 高 `57.5969`、`transform: matrix(0.8,0,0,0.8,0,0)`；直接以 `localY=63` 调它的 `onMouseMove` 才会翻成 `pointer-events:auto`。）
- 修复：`titlebar-inject.js` /music 分支里**撤回 v4.0.83 那条 `.music-player-glass{transform…}`**，播放条恢复默认 100%（576×72，宽窗为 100% 宽 ×72）；悬停热区（底部 13px）和展开态进度条几何随之自然恢复。
- 影响面：仅 `/music` 应用窗底部播放条外观（回到 4.0.82 的尺寸）；/music 其它规则（body `padding-top` 让位、`#root` 高度、`data-now-playing-shell` 下推、四角圆角）不动。

## 5.4.47（2026-12-15）

用户工单：设置 →「界面」→「关闭应用窗口时隐藏到托盘」**取消勾选后点「保存界面设置」不生效**（还是「已开启（隐藏到托盘）」，重启也不变）。

- 根因：`settings.js` 保存时把 `hideAppOnClose` 放进 `setUIOptions({...})`，主进程 `settings:set-ui-options` 也早已按 `opts.hideAppOnClose` 落盘（v5.3.45 加的）——**但 `settings-preload.js` 的 `setUIOptions` 字段白名单漏放行 `hideAppOnClose`**，IPC 传过去永远是 `undefined`；主进程于是回落 `loadSettings()` 文件里的旧值（`true`），保存后回弹。和 v3.0.27 hideAccountBall、v3.0.70 四角、v3.0.76 透明度是同款「白名单漏一个字段 → 保存静默无效」。
- 修复（`settings-preload.js`）：`setUIOptions` 白名单补
  `hideAppOnClose: typeof opts?.hideAppOnClose === 'boolean' ? opts.hideAppOnClose : undefined,`
  主进程/设置页/落盘链路原本都对，仅此一处缺漏。
- 影响面：改完后取消勾选保存即落盘 `hideAppOnClose:false`，应用窗点 ✕ 走系统关闭（不再 hide 到托盘）；重新勾上保存恢复隐藏到托盘。

## 5.4.46（2026-12-15）

用户工单：快捷方式打开「飞牛音乐」，点底部控制栏把歌曲展开成全屏播放页后，页面顶部内容（顶部菜单/头像/窗口按钮）被自绘标题栏压住。

- 根因：全屏播放浮层是 React 内联 style 的 `position:fixed; inset:0; zIndex:55`（`data-now-playing-shell`，见 trim.music 前端 `data-now-playing-shell` 组件）。`/music` 走的是**专用让位分支**（`html>body{padding-top:var(--fnos-bar-h)}`，v4.0.79 起**不做 body transform**，避免播放条错位）——fixed 元素仍相对 **viewport** 定位，`top:0` 直接顶到自绘标题栏底下（zIndex 55 < 标题栏层），顶部内容被压住。
- 修复（`titlebar-inject.js` `/music` 分支）：新增
  `html>body [data-now-playing-shell]{top:var(--fnos-bar-h, 34px) !important;}`
  ——用与 body padding-top 同一个变量把浮层下推一个标题栏高度，内联 `inset:0` 的 top 被 `!important` 覆盖后高度自然变为 `100vh − 标题栏`，底部仍贴 0。
- 其它 fixed 元素不受影响：音乐 App 里其它 `position:fixed` 只有 a11y 隐藏节点（`aria-live` / focus sentinel），无视觉影响。

## 5.4.45（2026-12-14）

用户工单（续 5.4.44 ①）：内嵌窗应用不居中时靠近主程序窗口底部会**上下抖动**。录屏逐帧量测：窗口外框不动、底边锚定（y+height=778 恒定），顶边在 198↔207 两值反复跳（幅度 9px，2~10Hz，持续 1~2 秒），且与标题栏 ⚙ 图标出现同帧。

- **抖动根因（实测定案）**：`--fnos-bar-h`（自绘标题栏让位高度）在两个值之间翻转 → `body` 的 `translateY(bar-h)` + `height:calc(100vh - bar-h)` 随之翻转，整页（含 fixed 标题栏）平移/收缩 ~9px = 录屏形态。受控实验（repro14）：把 `--fnos-bar-h` 从 34px 改 43px，内容底边精确上移 9px、回 34 恢复——幅度与录屏完全一致。
- **翻转源**：`resolveSkinConfig()` 任何一环失败（fs 抖动 / manifest 半截 JSON / readdir 异常 / catch-all）都返回 `skin:null` → `--fnos-bar-h` 从皮肤高度掉回默认 34px，下一拍重取又恢复。皮肤高度 ≠ 默认（如 43px）时，两个值差 9px，正是抖动幅度。
- 修复三件套（`main.js`）：
  1. `resolveSkinConfig()` **粘性**：解析瞬断沿用上一次成功值（`__lastGoodSkin45`），只有用户显式关皮肤（`activeSkin` 为空）或换皮成功才更新；`resolve.miss` / `resolve.bad-manifest` 日志加 `sticky` 字段。
  2. `saveSettings()` **原子写**：`writeFileSync(tmp) + renameSync`，杜绝进程被杀/磁盘抖动留下半截 JSON（半截 → 下次启动 `JSON.parse` 失败整份回默认 → `activeSkin` 瞬断 → 皮肤掉）。
  3. `loadSettings()` 解析失败**先重试一次**再回默认（瞬时坏读下一拍就正常，直接回默认会造成设置瞬断）。
- 附带验证：受控实验还证实 `--fnos-bar-h` 单独翻转只会动内容区；标题栏连动是因为 titlebar 元素在 `body` transform 的 containing block 内（titlebar-inject.js:3680 注释）。
- 复现脚本与证据链：repro13/14（CDP 开内嵌窗 + hook 采样 + 受控翻转截图）、probe14/15（CDP target 定位）、win.move.trace 埋点（138 条全是拖拽链路，OS 窗口未动）。

## 5.4.44（2026-12-14）

用户工单：① 内嵌窗应用（程序内打开的那个）不居中时靠近主程序窗口底部会上下抖动；② 内嵌窗打开时默认在主程序里居中；③ 要记住窗口状态——最大化关闭后再打开还是最大化；④ 最大化还原后默认居中。

- ②④：`main.js` `createAppWindowInner` 新增 `__winStateMode44`（`source==='in-app'` / `windowType:embed` / 带 `--fnos-embed-style` 的内嵌形态）——这类窗口**不再沿用上次的 x/y**，一律按当下主窗画布（`__mainContentRect41`，已减自定义标题栏）居中；尺寸仍沿用上次（用户调过的大小不丢）。
- ③：`__winGeoSet` 增以 `max` 字段；`__saveGeo87` 不再「最大化就 `return`」（v4.0.87 的旧逻辑，导致最大化关闭后永远回到普通态），改为存 `getNormalBounds()` + `max:true`；建窗时 `__geoMax44` → `ready-to-show` 即 `win.maximize()`。
- ④：`__recenter41` 增加两道守卫——最大化/全屏时不重排（否则会把最大化窗口挪成普通窗），以及快捷方式窗已有存档位置时不覆盖（历史现象：`appwin.geo87 restored 360,180` 紧接着被 `appwin.recenter43 fixed` 改回默认位）。新增 `unmaximize` 钩子 → 90ms 后按当下主窗画布重新居中。
- ①抖动根因（录屏逐帧判读）：窗口外框不动，整页内容在 ±8~9px 之间反复上移/下移（顶边与底边同向位移），即**文档级滚动在震荡**——`body` 被注入 `translateY(bar)` + `height:calc(100vh - bar)` 后内容比视口多几像素，页面里的 focus/scrollIntoView 与回弹互拉。修法：`titlebar-inject.js` 新增 `__scrollGuard44()`——只有检测到「同位置来回震荡」（900ms 内 ≥6 次滚动事件、distinct ≤3、幅度 2~60px、方向反转 ≥2）才锁死文档滚动（`html,body{overflow:hidden}` + 回滚到 0），真实滚动越界（|y|>200）自动解锁，命中记 `appwin.scrolllock44`。
- 复用分支补状态（同日追加）：内嵌窗关闭只是 `hide()` 到托盘，重开走 `__openAppByWindowType` 的 `open.reuse-popout` 分支，**不经过** `createAppWindowInner` 的 ready-to-show/maximize —— 于是「最大化关闭→重开」必然退回普通尺寸。新增 `__applyGeoOnReuse44(w)`：复用显示后按 `win-geo.v1.json` 的 `{normal尺寸, max}` 补状态（存了 max → maximize；否则 unmaximize + 90ms 后按主窗画布重新居中），日志 `appwin.reuse.max44` / `appwin.reuse.center44`；仅在窗口打上 `__fnWinStateMode44` 时生效。
- 抖动：已用真实鼠标在单位机 A/B 拖测（`SetCursorPos`+`mouse_event`，40 步逐 px 采样）证伪「窗口 bounds 抖动」——快捷方式窗拖动 1:1 跟随、停手完全静止；历史上 `win-geo.v1.json` 存档也无抖动痕迹。按用户澄清收缩到「程序内打开（in-app / embed）」，本次先把默认落位改成居中（不再靠近底边），抖动若仍复现再按 in-app 专链继续定位。

## 5.4.43（2026-12-10）
- 拖拽取文件加兜底：无障碍树没列出气泡（或拖在非气泡处）时，改走微信右键「另存为」取原文件再交给系统拖拽

## 5.4.42（2026-12-09）

- 微信图片/视频气泡也能拖到桌面：命中媒体气泡时改走「让远端微信自己另存为」，侧车用 AT-SPI 读右键菜单 + pelorus 接管保存框，把原图/原视频落到中转 outbox，再下载到本机交给 startDrag。
- 拖拽期间页面抑制指针事件并补发合成 pointerup，避免用户按住鼠标的动作打乱远端菜单。
- bridge 新增 saveBubble(x,y)（POST /api/bubble/drag，超时 120s）。

## 5.4.40（2026-12-09）

- **微信「另存为…」→ 本机资源管理器**：远端微信右键文件点「另存为」时，侧车把导出文件接管到 NAS 中转 outbox（新接口 `GET /api/dlq` / `GET /api/dlq/file` / `POST /api/dlq/done`），客户端 2.5s 轮询下载到本机临时目录后弹**本机保存框**（带进度），选完位置即落盘。
- **微信收到文件 → 桌面右下「拖我到桌面」小卡片**（远端 Linux 微信不发起系统级拖拽，改由本机发起真正的 `startDrag`）：卡片可按住拖到桌面/资源管理器、可「另存为…」「打开」，60s 自动消失。
- 新增 IPC：`wxcard:drag|save|open|close`；bridge 收到 handoff 文件后回调主进程 `global.__wxOnIncoming`。

## 5.4.38（2026-12-09）

## 5.4.39 — 2026-12-09

- 新增 IPC `wechat:local-list` / `wechat:local-menu`（配 `wechat-bridge.js#listLocal`）：列出本机中转目录文件，右键弹**本机**菜单（打开 / 另存为… / 资源管理器中显示 / 复制路径）；路径一律经 `__wxResolveDragPath` 白名单校验。
- preload 暴露 `window.fnosWechat.listLocalFiles(n)` 与 `localMenu(path)`，供微信页面「本机文件」列表使用（拖拽 / 双击 / 右键）。

- 收紧 5.4.37 的 Ctrl+V 钩子：只在微信窗（Selkies :608x）的 webContents 上挂 `before-input-event`，主窗 / 其它窗口的普通粘贴不受影响。

## 5.4.37（2026-12-09）

- 修复「复制粘贴发不了文件」：微信窗 Ctrl+V 之前一直没生效（页面侧 keydown 在部分布局下收不到，历史日志 `clip-paste` 恒为 0）。主进程改为 `webContents.before-input-event` 兜底：微信窗里按 Ctrl+V 直接走本机剪贴板三态（文件 > 图片 > 文字）上行，仍按回车才发送。
- 回退 Selkies 原生粘贴时置 1.5s 抑制位，避免被自己的按键钩子二次拦截。
- 起始行号/行为不变，未改动拖拽、发送按钮、handoff。

## 5.4.36 — 2026-12-09

- 微信窗内右键不再弹自建菜单（与微信自身菜单重叠）：改为 **Alt + 右键**（或 Ctrl+Shift + 右键）才弹；默认右键交给微信。
- 相应功能在 NAS 侧微信助手面板「中转设置」里以按钮形式提供：粘贴（自动识别）/ 从微信同步到本机 / 打开本机中转目录。

## v5.4.35（2026-12-07）— 修 FNID 登录后微信 404

- 根因：微信容器直连改写用 settings.origin 拼 host，FNID 登录时是 `https://atp2025.fnos.net`，拼出 `http://atp2025.fnos.net:6080/`；FN Connect 隧道只暴露网关端口，容器端口必然 404（单位机 appwin.create.entry 实测）。
- 新增 `__nasDirectHost()`：从 settings.history（按 lastConnectedAt 倒序）→ accounts → origin → 活跃 origin 取第一个非 `*.fnos.net` 的 host（局域网/Tailscale IP）；`__appLoadTarget`、`__openAppByWindowType` 两处微信改写统一使用。
- 实测单位机候选 `100.106.124.125 | fnos.net | atp2025.fnos.net` → 选中 `100.106.124.125` → `http://100.106.124.125:6080/`。

## v5.4.34 (2026-12-06)

### 修复：/appview 应用窗「不露桌面」的不透明底不确定 + 标题栏磨砂被刷掉（5.4.32/5.4.33 收尾）

- **现象**：同一台机上，`trim.setting` 窗的 `html` 计算底色是 `rgb(20,18,27)`，而
  `trim.file-manager` / `trim.docker` / `trim.resource-manager` 三个窗是 `rgba(0,0,0,0)`
  —— 不透明兜底在 5.4.32 里写的是 `html{background-color:#14121b !important}`（与 `__padStyle`
  的 `__gifBg` 同特异性，靠注入顺序决定谁赢），所以只在部分窗口生效。
- **A/B 实测（同一 docker 窗，CDP 注入前后各截一帧）**：把 `html` 整屏刷成 `#14121b` 会让
  **24% 的标题栏像素变暗（max Δ130）** —— 等于把自绘标题栏的磨砂/皮肤「透出桌面壁纸」效果刷掉；
  内容区几乎无变化（avg Δ0.31），说明内容区本来就被 `body` 的渐变兜住了。
- **修法（只动 `/appview` 分支的 ④ 号规则，主窗/第三方页零影响）**：
  - 特异性抬到 `html:root:root`（压过 `__gifBg` 的 `html{...}`，不再依赖注入顺序）；
  - 底色改成 **只铺「标题栏以下」那块视口**：`background-image:linear-gradient(#14121b,#14121b)`
    + `background-position:0 calc(--fnos-bar-h/--fnos-f)` + `background-size:100% calc(100% - 同值)`，
    `background-color` 保持 transparent。这样标题栏条原样透明（磨砂不变），内容区下方永远有不透明兜底；
  - 这张背景图同时顶替透明 GIF 的作用：`html` 的 `background-image` 非 `none` 时，`body` 背景
    不会按 CSS 规范传播到 canvas（若改成 `background-image:none`，body 的蓝灰渐变会把标题栏条
    一起铺满，磨砂退化成实色）；
  - 补全屏兜底 `html[data-fnos-fs="1"]:root:root` → 全屏时铺满整屏。
- **验证**：真机（单位机 100.80.161.44，5.4.34 热部署后）四个 appview 窗 `html` 计算值一致
  （`background-image` = 渐变、`background-position` = `0px 34px`、`background-size` = `100% 672px`）；
  trim.setting / trim.file-manager / trim.docker 三窗 `[class*=app-layout--window]` 与
  `body-active` 均为 `[0,34,1149,672]`（= 标题栏以下的整个视口），`#LoginFooter` 不存在、
  壳层泄漏 0 处；窗口最大化到 1920×1032 后仍是 `[0,34,1920,998]`；
  真鼠标点 `#fnos-tb-max` → 窗口 1149×706 ↔ 1920×1032 来回切换正常。

## v5.4.33 (2026-12-06)

### 修复：9 个桌面内置模块窗的「假标题栏」（`fnos - 飞牛 fnOS` + `− □ ✕`）
用户工单：模块窗顶部那条 bar 与影视/相册等普通应用窗不一致，要求换成客户端自绘标准标题栏。

- **诊断证据（CDP 抓 DOM，9222）**：`/appview?anchor=trim.setting` 窗里 `#fnos-titlebar` 的子节点是
  `#fnos-embed-logo`(display:none) / `#fnos-embed-title`="fnos - 飞牛 fnOS" / `#fnos-tb-dragstrip` /
  `fnos-tb-min|max|close` —— 没有 `☰`、没有 `#fnos-tb-frost`、没有账号球，即命中 `buildEmbed()`
  内嵌窗形态，**不是** SPA 画的；同时 `html{padding-top:34px}` + `body{transform:translateY(34px)}`
  叠加，`#root` 落到 y=68，顶部多一条 34px 空白带。
- **根因**：`createAppWindowInner` 的 `__embedAuto` 只对 `source==='shortcut'` 放行自绘栏，9 个模块走
  路线 A（`/appview?anchor=<模块 id>`）在**程序内跳出**（`window.open`/新标签）链路被判进 embed 形态 →
  传 `--fnos-embed-style` → `buildEmbed()` + `html` 内边距。
- **修法（只动 `main.js`，一条收敛点）**：
  - 新增 `__MODANCHORS533`（9 个模块 anchor）+ `__modAnchor533`（从 URL 的 `anchor=` 判定）；
  - `__embedAuto`：命中模块 anchor 直接 `return false`（不传 `--fnos-embed-style`，走 `build()` 标准自绘栏）；
  - 页面自带表头 `[class*="app-layout--header"]{display:none}` 的隐藏条件从 `__embedAuto` 放开到
    `__embedAuto || __modAnchor533`，避免「双标题栏」。
- **验证**：`trim.setting` / `trim.file-manager` / `trim.docker` / `trim.resource-manager` 四窗实测
  `#fnos-titlebar` 子节点 = `fnos-tb-menu|dragstrip|min|max|close|bg|shape`、无 `#fnos-embed-*`；
  `html` padding-top=0、`#root` top=34；SPA 表头 `display:none`、`#root` 内假窗控形扫描 0 命中；
  真鼠标点 □ 最大化 → 再点还原、拖标题栏窗口跟随、点 — 最小化均生效。
- **不回退**：普通应用窗（`/app/<id>`、第三方端口）判定逻辑未改；`/appview` 非模块 anchor 仍走原 embed 形态。

## v5.4.32 (2026-12-06)

### 修复：快捷方式打开的应用窗 ≠ 程序内打开（页脚「本站总访问量」+ 内容不铺满 + 桌面壳残留）
用户原话：「除了标题栏外我要求快捷方式打开的页面和程序内打开的页面一致，要和程序内打开一样」。

- **根因 1（页脚）**：`http://<nas>:5666/` 首页 HTML 引了访客统计 `https://busuanzi.ibruce.info/busuanzi/2.3/busuanzi.pure.mini.js`，它在 `#LoginFooter` 里**异步**渲染「本站总访问量: N」。`/appview?anchor=<id>` 复用同一份 SPA 外壳 → 页脚和桌面层一起被渲染；程序内打开走桌面内 app-window 组件，不渲染这层壳。
- **根因 2（不铺满）**：容器页应用窗自带 `trim-ui__app-layout--header`（本文件 v4.0.35 已 `display:none`），但 fnOS 的 `trim-ui__app-layout--body-active` 仍按 `h-[calc(100%-44px)]` 排 → 内容底部空出 44px 露出壳底色；窗口本身 `transparent:true`，未绘制区还会透出桌面壁纸/图标/dock。
- **修法**（`titlebar-inject.js` 新增「v5.4.32 /appview 容器页一致性」段，**只**作用于 `--fnos-app-window` 顶层窗 + `/appview` 路径，主窗飞牛桌面零改动）：
  - CSS：`#LoginFooter`/`busuanzi` 系节点/账号浮钮 `display:none`（对异步插入节点同样生效）；`app-layout--window` 撑满 `inset:0`、`body-active` 补成 `height:100%`（body 已被本文件下移 34px，等价 `top:标题栏高度` + `height:calc(100vh - 该值)`）；`html/body` 给不透明深色底 `#14121b`，消除透明区。
  - JS：MutationObserver + 8 次定时补扫 + 2s 长轮询 30 次，覆盖 busuanzi 异步渲染与 SPA 重渲染；按 id/class/文本三路兜底移除页脚；把「铺满视口、位于应用窗之后、z 不高于应用窗」的壳层（壁纸/图标网格/dock/头像浮钮）隐藏，portal/modal/dialog/toast 等浮层一律豁免。
  - 埋点：`fnos:media-log stage=appview.parity`，逐项留痕（hide/why/rect、state/hidden/bodyActive）。
- **保留**：自绘标题栏（皮肤/圆角/窗控/拖拽区）不动，这是唯一允许的差异；主窗桌面行为外观完全不变。

## v5.4.31 (2026-12-06)

### 修复：单位机微信快捷方式打不开（resolve.v2 把活跃账号 host 当"其他账号"丢弃）
- **根因**：`__resolveAppEntry` 的 `other-account-host` 检查把 `100.106.124.125`（Tailscale，活跃账号 host）当作"其他账号"丢弃，导致 memo URL `https://100.106.124.125:6081/` 被丢、选了 `http://atp2025.fnos.net:6080/`（远程域名不转发容器端口 → CONNECTION_REFUSED）。
- **修法 1**：`other-account-host` 检查加例外——目标 host 是活跃账号 host 时不丢弃。
- **修法 2**：`wechat.direct` 的 `__hintW` 检查从 `/:6080\b/` 扩展到 `/:608\d(\/|$)/`，覆盖端口 6081（音频口），确保改写触发后统一跳 `http://<host>:6080/`。

## v5.4.30 (2026-12-06)

### 修复微信应用两处问题
- **单位机快捷方式打不开**：`wechat.direct` 改写用 origin 域名（`atp2025.fnos.net`）拼端口地址，远程域名不转发容器端口 6080 → `ERR_CONNECTION_REFUSED`。修法：优先用活跃账号的 host（Tailscale/LAN IP）拼端口地址。
- **家里机四角黑色直角**：微信窗 `transparent:false + #0b0d12` 导致 CSS `clip-path` 裁不掉窗口底色。修法：改回 `transparent:true + #00000000`，clip-path 正常裁圆角。

## v5.4.29 (2026-12-06)

### 修复 v5.4.28 的白色直角方块
- **现象**：不透明窗 + `win.setShape()` 在四角露出 Windows 窗口类白色背景（小方块）。
- **根因**：`SetWindowRgn` 裁剪后被裁区域不透明，由窗口类默认白色背景刷填充。
- **修法**：YouTube 窗改回 `transparent:true + '#00000000'`，恢复 `#fnos-yt-backdrop` CSS 圆角（顶=barCorner 半径、底=winCorner 半径，`calc(px / --fnos-f)` 跟随 DPI 缩放）。setShape 代码保留但不再依赖。
- **验证**：四角外缘壁纸色透出（蓝/深蓝/红/蓝紫），无白色方块。

## v5.4.28 (2026-12-06)

### 用户反馈
YouTube 应用窗：标题栏左上圆角外侧、窗口左下圆角外侧各有一块黑色直角区域，右上/右下却正常透出桌面壁纸。

### 根因
- 页面侧取证（CDP）：四角命中的元素全链 `background` 皆透明，唯一的实心层是 `#fnos-yt-backdrop`（fixed、z=-1、`border-radius:20px`、`#0f0f0f`）。
- 也就是说：圆角外侧本来就没有任何页面像素，那 20×20 的方块是**窗口自己的底色**。窗口是逐像素透明窗（`#00000000`），四角本应透出桌面；该机（单位机，RDP + G 盘重定向 + 仅 HTTP 代理）上透明区没有逐像素合成，退化成黑色。
- 为什么只有左侧黑：同一行像素右侧用的是页面/桌面的浅色，视觉上"正常"，本质仍是窗口透明区没合成——左右不对称只是底层窗口叠放不同，不是两套逻辑。

### 修复
1. `main.js`：YouTube 窗改为**不透明窗**（`transparent:false`）+ `backgroundColor:'#0f0f0f'`。
2. `main.js`：新增 `appwin.yt.shape` —— 建窗后（ready-to-show/show/resize/restore/maximize/did-finish-load + 200/600/1500/3000ms）调用既有的 `__applyWinShape(win, topR, botR)`，半径取自偏好设置：上沿跟 `barCorner`、下沿跟 `winCorner`，与其它应用窗同源。
3. `titlebar-inject.js`：`#fnos-yt-backdrop` 改为铺满整块矩形（`border-radius:0`），页面不再自己裁圆角——圆角由 Win32 区域在窗口层切，四角直接露出桌面。

### 为什么这次能成
前两次失败的原因分别是：①透明窗上 `SetWindowRgn` 被 DWM 忽略（5.4.8 结论，那是**透明**窗）；②页面 `clip-path` 裁根元素导致整页不绘制（A/B：734KB→3.7KB）。这次窗口是**不透明**窗，区域裁剪生效（`win.shape.apply rects=21` 已验证），而页面不再依赖任何裁剪。

### 验证（单位机，5.4.28）
- 日志：`appwin[main] win.shape.apply {"top":20,"bottom":20,"rects":41}`（窗口区域已按 20px 圆角裁出）。
- 桌面合成取样（CopyFromScreen，窗口外扩 40px 无黑边）：左上 y=0 行内容从 x=14 收进到 x=8（圆角弧），左下最后 8 行是背景 → 四角都已镂空，露出的是桌面/背后窗口，不再是窗口底色。
- 页面侧：`#fnos-yt-backdrop` 改为 `border-radius:0` 铺满整块矩形，页面不再自己裁角。
- 关键坑：`__applyWinShape` 声明在 `try{}` 块内，块作用域下外层 `typeof` 取不到（静默跳过、无日志）→ 用 `globalThis.__fnApplyWinShape` 暴露后生效。

## v5.4.26 (2026-12-06)

- NAS 快照回落改用 **NAS 会话**（`currentPartition`）去取 `/app/youtube/api/{selfcheck,cookies/export}`：
  这两个接口未带 NAS 登录态时回 `invalid token`，用 YouTube 窗自己的 `persist:youtube` 会话永远取不到。
- 非 JSON 响应（如 `invalid token`）走 `yt.boot.nas.nonjson` 告警，并判定为「不可用」→ 不注入。

## v5.4.28 (2026-12-06)

### YouTube 窗口四角原生圆角（Win32 setShape）
- **现象**：YouTube 窗口左上/左下（以及所有角落）有黑色直角方块，与偏好设置的 `barCorner=half-large` / `winCorner=half-large`（上两角 20px、下两角 20px）不一致。
- **根因**：YouTube 窗口用 `transparent:true + '#00000000'`（逐像素透明），DWM 合成时四角漏出 YouTube 页面底色 `#0f0f0f`。页面级 clip-path 裁 `html` 根元素会让 Chromium 整页不绘制（黑屏，实测截图 3.7KB vs 734KB）；裁 `body`/`ytd-app` 则盒子高度不等于视口，表现不出窗口四角。
- **方案**：YouTube 窗改 `transparent:false + backgroundColor:'#0f0f0f'`，用 `win.setShape(rects)` 按 `barCorner`（上）+ `winCorner`（下）裁出原生圆角。页面 `#fnos-yt-backdrop` 改铺满矩形（`border-radius:0`），不再自己裁角。
- **底部圆角 bug 修复**：`__band(r, atBottom)` 的 `dy2` 方向反了——顶部 band `i2=0` 是窗口顶行（应裁最多），底部 band `i2=0` 是弧心行（应裁 0），原代码两者用同一公式导致底部该裁的没裁。修正：`const dy2 = atBottom ? i2 : (r - i2 - 1);`。
- **验证**：`yt.shape.rects {"top":20,"bottom":20,"dx":0,"dy":0,"W":1149,"H":679,"n":41}` 日志正常；四角放大图底部两角壁纸色透出，顶部两角有圆角弧线。
- **注意**：不透明窗会让页面四周露出窗口底色（`#0f0f0f`），但配合 `setShape` 原生裁剪后四角正确镂空。此方案仅适用于 Windows（macOS 仍走 `roundedCorners`）。

## v5.4.27 (2026-12-06)

- `yt:import-cookies` 导入后立即执行 §11.4 自检，并把 `{total, sid, sapisid, secureLost, names}` 回执
  作为 IPC 返回值；`secureLost !== 0` 时 `ok=false`（让调用方/UI 能直接看到问题）。

## v5.4.25 (2026-12-06)

### 修复（CLIENT-HANDOFF §11：注入残缺 cookie → Google 报「Cookie 设置存在问题」）

- `__ytApplyCookies()`：保留 `domain` 前导点；`__Host-` 前缀**不设 domain**（Chromium 否则整条丢弃）；
  `__Secure-/__Host-` 一律 `secure:true`；补 `sameSite:'no_restriction'`（跨站登录必需）；`url` 定位作用域。
- `__ytCookieRestore()`：同样对 `__Host-` 去 domain。
- 新增 `__ytCookieSelfCheck()`：注入后打印 `total / sid / sapisid / secureLost / names`，
  `secureLost` 必须为 0（§11.4 自检）。
- NAS 快照不再当默认来源：回落前先 `GET /app/youtube/api/selfcheck`，`loggedIn !== true` 直接弃用（§11.5.3）。
- YouTube 窗分区改名 `persist:youtube`（§11.5.1，持久分区；不带 `persist:` 的关窗即清空）。

## v5.4.24 (2026-12-06)

### 修复（活跃账号 host 免「归位」）
`__launchAccountFix()` 会把「另一账号 host」的应用地址归位到当前登录 origin；单位机上 `settings.origin`
与主窗停在 `atp2025.fnos.net`，而活跃账号是 `http://100.106.124.125:5666`（Tailscale），于是应用被
从 Tailscale 搬回远程域名。现在目标 host 等于活跃账号 host 时直接返回，不再归位。

## v5.4.20 (2026-12-06)

### 修复（YouTube 快捷方式落到「应用不存在」壳）
v5.4.18 修好「网关端口被误当服务端口」后，manifest 里 youtube 会解析成 `https://<网关>/app/youtube/`
（该路径在网关是 404，只有 NAS 的 90 端口转发才有效），窗口停在 appview 壳里。
而 v5.4.0 的直连改写只认 `:34530` 或 appId，`/launch` 链路拿不到 appId 时不会改写。
现在在建窗入口统一兜底：只要是 YouTube 应用窗，入口地址一律归一为 `https://www.youtube.com/?hl=zh-CN&gl=CN`。

## v5.4.21 (2026-12-06)

### 修复（清单同名多条时选错 host）
`__manifestSameHostUrl()` 新增「活跃账号 host」加权（1e17）：`settings.origin` 可能停在旧远程域名
（`atp2025.fnos.net`）而真正在用的是 `accounts` 里 `isActive=true` 那条（`http://100.106.124.125:5666`，
Tailscale 地址）。此前同档只按 live host 打分，会挑中未登录的远程域名。

## v5.4.22 (2026-12-06)

### 修复
`accounts` 的活跃标记字段是 `isActive`（不是 `active`），v5.4.21 的加权因此没生效；两种写法都认。

## v5.4.23 (2026-12-06)

### 修复（Tailscale 地址被改写成远程域名 → 应用超时回落飞牛主页面）
`__launchUrlNormalize()` 规则 1「内网 host → 当前登录域名」把 `100.106.124.125:5666`（Tailscale CGNAT
`100.64/10`）当成「内网」改写成了 `atp2025.fnos.net`，单位机连不到该域名 → probe 超时 → 回落 appview 壳。
现在：目标 host 等于**活跃账号** host 时，绝不做 host 替换。

## v5.4.19 (2026-12-06)

### 修复（用户工单：单位机 YouTube 窗 `ERR_CONNECTION_TIMED_OUT`，单位机本身有代理）

**现象**：单位机（WinINET 代理 `127.0.0.1:7890` 已启用、`curl youtube.com` 经代理 200）打开 YouTube 应用窗后
`appwin.error-page kind=network code=-118 ERR_CONNECTION_TIMED_OUT`，随后回落到 `appview?anchor=youtube` 壳（看起来像飞牛页面）。

**根因**：v3.0.49 的 `installNasDirectProxy()` 对所有 `persist:nas-*` 会话强制 `setProxy({mode:'direct'})`，
目的是绕开系统代理去连局域网 NAS。而 YouTube 窗（v5.4.0 起顶层直连 `www.youtube.com`）
复用的正是当前账号的 `persist:nas-*` 会话 → 也被强制直连。
- 家里机能出去：它的代理是全局 TUN（直连也走代理），所以一直没暴露；
- 单位机只有 HTTP 代理（无 TUN）：直连 youtube.com 必超时。

**修复**：YouTube 窗改用独立会话 `persist:yt-direct`（不再被 NAS 直连策略接管），建窗后显式
`setProxy({mode:'system'})`；`appwin.partition.force` 的「强制跟随主窗账号」守卫对 YouTube 窗跳过。
NAS 页面仍在原分区、仍走 direct，互不影响。

**验证**：单位机 5.4.19 打开 YouTube 快捷方式 → 页面正常加载（回执见 TASKS.md T174）。

## v5.4.18 (2026-12-06)

### 修复（用户工单：单位机上 DSH / YouTube 的应用快捷方式打开后跳飞牛主页面）

**现象**：家里机正常；单位机（Administrator@100.80.161.44）双击 `DSH`、`YouTube` 快捷方式，
窗口打开的却是飞牛主页面（YouTube 窗最后停在 `https://<nas>:5667/login?redirect_uri=%2F%3Fhl%3Dzh-CN%26gl%3DCN`）。

**根因（日志链路实证）**
```
launch.url.from-shortcut.stale  url=http://100.106.124.125:5666/app/fn-deepseek-harness
resolve.source  src=manifest.same-host  to=https://atp2025.fnos.net:/app/fn-deepseek-harness   ← 空端口坏地址
launch.probe    ok=true status=200                                   ← 200 其实是登录/主页 HTML
launch.svc-port from=…/app/fn-deepseek-harness  to=http://100.106.124.125:5666/   ← /app/<名字>/ 被整段丢掉
launch.entry-final url=http://100.106.124.125:5666/  kind=direct
url.stale-host-fix from=http://100.106.124.125:5666/  to=https://atp2025.fnos.net/
```
三处叠加：
1. `__appUrlFromService()` 拼接时**端口为空仍加冒号**，生成 `https://atp2025.fnos.net:/app/...`，并被写进 `apps-manifest.json`；后续 probe 该地址拿到登录页 200，误判"可达"。
2. `__appServiceBase()` 用"端口是否等于网关端口"判断服务端口。单位机 `live origin` 是 **https:5667**、清单里应用地址是 **http:5666**（同一网关的 http/https 两面），5666≠5667 被当成"应用服务端口"，于是 v5.3.50 的改写把入口 `/app/<名字>/` 换成 `:5666/` 根 = 飞牛主页面。YouTube 同链路被换成 `:34530/` 代理根 → 未登录 → 跳 5667 登录。
3. `__manifestSameHostUrl()` 只认同 `live origin` 的 host，且同名多条时按时间取最新，结果选中 `atp2025.fnos.net`（settings.origin 里的旧远程域名）那条坏记录；真正活跃账号 `http://100.106.124.125:5666` 的记录被排除。

**修复**
- 端口为空时不拼冒号（不再产生 `host:/path` 坏地址）。
- 80/443/5666/5667 一律视为**网关端口**（同一台 NAS 上不可能是应用服务端口）→ `/app/<名字>/` 不再被改写成根；34530 等真服务端口行为不变（家里机不受影响）。
- 清单同名多条：候选 host 扩展到"已登记账号 host"，排序 = live host 且端口一致 > 已登记账号 host > 其它；并跳过空端口坏 URL。

**验证**（app.asar 5,705,034 B / sha256 `3448A7037CA7C57F9068531FA0436FBAE266A60897444C79F3D942F94451E840`）
- 单位机：DSH 快捷方式 → `https://atp2025.fnos.net/app/fn-deepseek-harness`，页面正常渲染（截图 `deliverables/fnos-pc-5.4.18/unit-dsh.png`）；YouTube 快捷方式 → `https://www.youtube.com/?hl=zh-CN&gl=CN`，不再打开飞牛主页面。
- 家里机：DSH → `http://192.168.31.101:5666/app/fn-deepseek-harness`、YouTube → `https://www.youtube.com/`，均正常，无回归。
- 已知限制：单位机没有代理，`youtube.com` 直连会 `ERR_CONNECTION_TIMED_OUT(-118)`，客户端随后回落到 `appview?anchor=youtube` 壳（看起来仍是飞牛页面）；这是网络环境限制，与启动解析无关。

## v5.4.17 (2026-12-06)

### 修复（用户工单：YouTube 窗四角的两处黑色直角要消失，外形与偏好设置一致）

**现象**：标题栏红色圆角外侧的左右两块、以及窗口下两角，各有一个深色（#0f0f0f）直角方块，
和相册等普通应用窗（四角透出桌面）不一致。

**定位（家里机实测，不是推断）**：
- `document.elementFromPoint` 沿父链打印：左上角 `#fnos-titlebar`（圆角 20px）下面就是
  `html` 的 `rgb(15,15,15)`；左下角链是 `#contentContainer`/`#guide`/`#content`/`ytd-app`/`body`/`html`。
  → 黑块不是我们画的层，是 **YouTube 页面自己的底色**；
- 截图逐像素：黑块内取样 `(60,700)/(90,720)/(50,760)` 全为 `(15,15,15)`，
  正常内容区 `(300,700)=(253,242,235)`，桌面壁纸 `(81,29,24)` → 黑块在窗口内部、不透明；
- 窗口是逐像素透明窗，四角本应由页面 `clip-path` 镂空，但 v5.4.16.1 已证明
  **给该页根元素加 clip/mask 会让合成层整页不绘制（3.7KB vs 734KB）= 黑屏**。

**修复**：换一条不依赖 clip 的路 —— 让页面四角「真的没有像素」：
1. 把 `html/body/ytd-app/ytd-watch-flexy/#content/#contentContainer/#page-manager/
   #masthead-container/#guide/ytd-masthead/#background/#page/#columns/#primary/#secondary`
   的 `background-color` 设成 `transparent`、`background-image` 设成 `none`（inline `!important`，
   样式表里的 `!important` 会被 YouTube 的 `html[dark]` 规则压过去）；
2. 在 `documentElement` 下铺一块固定定位的 `#fnos-yt-backdrop`：
   `position:fixed;inset:0;pointer-events:none;z-index:-1;background:<页面原本底色>`，
   **圆角取偏好设置**——上沿跟【标题栏四角】（`barCorner`），下沿跟【窗口四角】（`winCorner`），
   都由 `__tbCornerRadius()` 换算，全屏（`html[data-fnos-fs="1"]`）时归零；
3. SPA 换页/换视频后重新铺（`yt-navigate-finish` / `yt-page-data-updated` / `yt-player-updated` / resize）。

**验证（家里机 CDP `Page.captureScreenshot` + 像素 alpha 取样，`ytbg8.ps1`）**：
- 背景透明后：左上 `(2,2)`、左下 `(2,703)`、右上 `(1135,2)`、右下 `(1135,703)` 全部 `alpha=0`（透出桌面），
  中心 `(569,353)` 仍不透明，页���不黑、截图不挂；
- 铺底板后：四角仍 `alpha=0`，`(10,696)=(15,15,15,255)` 为底板本体，`(10,10)=(152,25,25,255)` 为标题栏叠在底板上。

**滚动会复发（用户复测发现）**：首屏第一次滚轮滚动时 YouTube 会重建 masthead / `#contentContainer`
等节点并重新写回底色，inline 透明样式随旧节点一起消失 → 黑直角回来。补齐三层兜底：
`scroll`（capture + passive + 120ms 节流）重铺、`MutationObserver`（childList + style/class）重铺、
样式表兜底（`html:root:root …{background:transparent !important}`，用双 `:root` 提高特异性压过 `html[dark]`）。
真凶实测：滚动后 YouTube 才插入 `div#frosted-glass.with-chipbar`（`position:fixed;top:0;height:112;z-index:2018;background:rgba(15,15,15,.8)`），它盖在标题栏下面把两个上角涂成深色 —— 已一并纳入透明名单与样式表兜底。

**放弃的两条路（记下来，别再试）**：
- 不透明窗 + `win.setShape()` 原生圆角：区域生效（`win.shape.apply rects=21`），但页面四周露白，比黑角更糟；
- 页面根元素 `clip-path` / `mask-image`：整页不绘制（黑屏）。

## v5.4.16 (2026-12-06)

### 修复（用户工单：YouTube 窗的标题栏四角/高度、窗口四角要和偏好设置一致）

**现象**：偏好设置里「标题栏四角 = 大半圆角」「窗口四角 = 大半圆角」，但 YouTube 独立窗
顶部是一条 56px 的方角红带、窗口四角全是直角；其它应用窗（相册等）却是 34px 高、
上两角 20px 圆 + 下两角 20px 圆的正常形态。

**根因**：`titlebar-inject.js` 里有三处 YouTube 专用特判，把几何从通用链路里摘了出去：
1. `__applyWinCornerStyle()` 命中 youtube.com 时提前 return，并写
   `clip-path:none !important;border-radius:0 !important` —— 窗口四角被强制成直角；
2. `__fixBarRadius()` 命中 youtube.com 时改走 `__ytBarMerge()`，后者用
   `height:56px !important` 把标题栏钉死在 56px（皮肤默认 34），并另建 `#fnos-yt-band`
   画底色，标题栏本体 `border-radius:0` —— 标题栏四角/高度都不再跟偏好设置；
3. `main.js __YT_LAYOUT_CSS` 里 `#masthead-container{top:0}` + `#page-manager{margin-top:56px}`
   是按「合成一行」写死的，与标题栏实际高度无关。

**修复**：
- 删除 `__ytBarMerge()` 及其全部调用点（`__fixBarRadius`、`__applyWinCornerStyle`、bar 挂载处），
  YouTube 窗回到与其它应用窗完全相同的链路：高度取皮肤 `titlebar.height`，
  圆角取【标题栏四角】(barCorner)，窗口外形取【窗口四角】(winCorner)。
- `__applyWinCornerStyle()` 去掉 YouTube 提前 return，窗口外形统一写
  `clip-path:inset(0 round <上两角> <上两角> <下两角> <下两角>)`。
- `main.js __YT_LAYOUT_CSS` 改成按标题栏实际高度下移：
  `#masthead-container{top:calc(var(--fnos-bar-h,34px)/var(--fnos-f,1))}`、
  `#page-manager{margin-top:calc(56px + 同一值)}`；同时撤掉为「合成一行」加的
  `#start padding-left:96px` / `#end padding-right:150px` / masthead 透明底色。

**为什么现在才敢开页面裁剪**：v5.4.3/v5.4.8 记录「html 上有 clip-path 就会让 YouTube 首页
续拉恒 31 条」的结论经家里机 A/B 实测被推翻——只加 clip-path 时滚动续拉正常
（items 31 → 127，scrollY 10038，scrollHeight 13635）；真正掐死续拉的是当时连带把滚动
交给 body 的那套让位壳（`html{overflow:hidden}` + `body{overflow-y:auto}`）。
所以本轮**保留**「YouTube 不挂让位壳、滚动交还页面」的分支，只恢复页面裁剪与标题栏圆角。

### 续拉与圆角的冲突（本轮实测，务必记住）

YouTube 首页的续拉靠 IntersectionObserver，html 上的 `clip-path` 会把它看到的可视矩形裁小，
于是**滚到底也不触发下一批**（家里机同一窗口实测：有裁剪 items 恒 31 / scrollHeight 4034；
去掉裁剪 31 → 55、scrollHeight 6245）。这和 v5.4.3 的观察一致，只是当时归因偏到了「让位壳」。

折中实现（`titlebar-inject.js` 的 `__applyWinCornerStyle`）：YouTube 窗的窗口裁剪只写
`html:root`（不写 `body`，body 上的裁剪同样会掐死续拉），并且**滚动期间临时撤掉裁剪**
（`html.fnos-scrolling{clip-path:none !important}`，滚动停止 900ms 后恢复）。
静止时四角按偏好设置圆角，滚动时恢复矩形，肉眼几乎无感。

**验证（家里机 100.102.61.4，app.asar 热部署 v5.4.16）**：
- 探针回执：`barH=34`（皮肤默认，不再是 56）`barR="20px | 0px"`（上两角 20、下两角直角）、
  `--fnos-bar-h=34px`、`html clip=inset(0 round 0 0 20px 20px)`、`body clip=none`、
  `masthead top=34`、`page-manager top=90`（= 34 + YouTube 自己 56）、`start padding=0`。
- 续拉：新开窗后 4 次真实滚轮 → `items 0 → 31 → 55`、`scrollY=3600`，续拉正常。
- 相关日志：`corner.apply`/`titlebar.injected` 已在 5.4.15 记过；本轮只补 `ytScrollClip:true`。
- 说明：家里机当前 RDP 会话已锁屏，`CopyFromScreen` 抓到全黑，桌面级截图待用户端确认。

## v5.4.15 (2026-12-05)

### 修改
- 合并行的层级重排：皮肤底色从标题栏移到独立底带 `#fnos-yt-band`（z-index 1000），
  标题栏本身透明、只留按钮（z-index 2147483647）。命中顺序变成
  页面 < 底带 < YouTube masthead(2020) < 我们的按钮 —— 于是控件不再被红底盖住，
  同时整条 56px 仍是皮肤色、圆角按【标题栏四角】画。

### 打包 / 验收（2026-12-06）
- Windows 安装包：`dist/FNOS-5.4.15-setup.exe`，152,370,322 字节，
  sha256 `cc244d92b42cb942872b765e641bc442d3074e02754825fd9f6ef7c470c8713a`。
- **构建位置改为单位机**（Windows 原生 makensis / signtool）：NAS 上 `npm run dist:setup`
  在 NSIS 阶段调用 wine 给 exe 打签名，NAS 无 wine 会失败（`spawn wine ENOENT`，
  只产出 236KB 残包；`signAndEditExecutable=false` / `signExecutable=false` 均无法绕过）。
- 家里机（100.102.61.4）静默安装升级成功：`FNOS.exe` 文件版本 5.4.15 / 产品版本 5.4.15.0，
  `resources/app.asar` 4,989,084 字节；`/diag action=state` 回执 `version=5.4.15`。
- YouTube 窗 CDP 探针回执：`ready=complete, barH=56, barR=0px, barBg=rgba(0,0,0,0),
  cTop=0, pm=56, it=31, imgs=61, mhBg=rgba(0,0,0,0)` —— 即 v5.4.15 的「底带透明 + 标题栏
  56px + 内容自 56px 起」全部落地，v5.4.15 遗留的 `barBg=rgba(186,28,28,0.35)` 疑点已消除。
- 验收截图（主窗 / 相册独立应用窗 / YouTube 窗）：`DS1/deliverables/fnos-pc-5.4.15/`。

## v5.4.14 (2026-12-05)

### 修复
- 合并行里标题条是透明的（`.bg` 被擦掉后只剩半个身位）：v5.4.9 写的那条
  `#fnos-titlebar{background:transparent !important}` 一直留着，压过了皮肤底色。
  现在只隐藏磨砂层/底图层，高度 56px、底色、圆角统一由 `__ytBarMerge()` 落 inline。

## v5.4.13 (2026-12-05)

### 修复
- YouTube 窗标题栏仍是 34px：`build()` 里那句 `__ytBarMerge(bar)` 在这个窗口根本走不到
  （`build()` 还没执行），而 `__fixBarRadius()` 是 `applyStyle()` 里调用的、拿得到 bar。
  现在 `__fixBarRadius()` 的 YouTube 分支直接转调 `__ytBarMerge(bar)`，并把原来强制的
  `border-radius:0` 去掉 —— 标题栏圆角恢复按【标题栏四角】设置画（大半圆角 = 上两角 20px）。
  masthead 底色已置透明，所以圆角外侧露出的是桌面，不再是黑块。

## v5.4.12 (2026-12-05)

### 修改（按用户标注纠正合并方式）
- 标题栏恢复成「在内容区上方」：它自己是 56px 高、保留皮肤底色的实体条，YouTube 的
  masthead 背景置透明、控件搬进这条带子，页面内容从 56px 开始 —— 两者不再互相覆盖。
- 标题栏圆角回到按【标题栏四角】设置绘制（大半圆角 = 上两角 20px、下两角直角），
  不再一律 0px。

## v5.4.11 (2026-12-05)

### 修复
- 合并行只生效了一半：标题栏仍是 34px 红底（YouTube 一行浮在它下面 22px 处）。原因是
  `__applyWinCornerStyle()` 执行时 `#fnos-titlebar` 尚未挂到 `documentElement`，
  取到 null 后静默跳过。改为在 0/300/800/1600/3000ms 上重试 `__ytBarMerge()`，
  bar 挂上后再把高度、底色、直角、隐藏磨砂层一次性落下去。

## v5.4.10 (2026-12-05)

### 修复
- v5.4.9 里把标题栏改 56px/透明的代码写在 `__applyWinCornerStyle()` 里，而它执行时
  `#fnos-titlebar` 还没挂到 DOM（`build()` 后面才 `root().appendChild(bar)`），实测 `barH` 仍是 34。
  新增 `__ytBarMerge(bar)` 并在 `root().appendChild(bar)` 之后立刻调用，58px 合并行才真正生效。

## v5.4.9 (2026-12-05)

### 修改（YouTube 窗：顶栏与标题栏合成一行）
- 用户标注工单：把 YouTube 顶栏（☰ / Logo / 搜索 / 创建 / 通知 / 头像）挪到标题栏那一行。
  现在 `#masthead-container` 贴 `top:0`，内容区 `#page-manager` 从 56px 开始；
  我们的 `#fnos-titlebar` 在 YouTube 窗改成**透明 + 56px 高 + 直角**（磨砂层隐藏），
  只剩 ☰/下载 与 —□✕ 两组按钮浮在两端，中间留给 YouTube 自己的控件。
  `ytd-masthead #start` 左内边距 96px、`#end` 右内边距 150px，避开我们的按钮。

### 修复
- 标题栏与内容之间那条 34px 黑带彻底消除：真正的原因是 `titlebar-inject.js` 里
  **应用窗的固定顶栏补偿**（`__compFixedTop`）给 `position:fixed` 的 `#masthead` 写了
  `translate: 0 34px`，与 `#masthead-container{top}` 叠加。YouTube 窗现在整段跳过该补偿。
- `__fixBarRadius()` 在 YouTube 窗直接返回 0px：方角窗下标题栏若保留 10px 圆角，
  两角外侧会露出黑块。

## v5.4.8 (2026-12-05)

### 修复（YouTube 窗三个观感问题）
- 标题栏两个圆角旁边出现**黑色直角** + 下半部分是白块：`win.setShape()` 在 Windows 透明窗上不可用
  （切掉的外形区不是透明而是黑块，且 rect 表按建窗尺寸算、resize 后下半不绘制）。改为**方角**：
  页面不写 `clip-path`、`#fnos-titlebar` 也置直角。
- 标题栏与页面之间多出 34px 黑带：`__watchFixedTop()` 会给 `#masthead` 写 `translate: 0 34px`，
  与我们给 `#masthead-container` 的 `top: 34px` 叠加成 68px。YouTube 窗跳过该逻辑，
  让位统一由 `__YT_LAYOUT_CSS` 负责。

## v5.4.7 (2026-12-05)

### 修复
- YouTube 窗**复用**时不再注入登录态：关闭后再点快捷方式走的是 `open.reuse-popout` 分支，
  不经过 `createAppWindow`，v5.4.6 的 `__ytBootCookies` 只在建窗时调用。现在复用分支也补一次。

## v5.4.6 (2026-12-05)

### 修复
- YouTube 直连在**快捷方式链路**下完全没生效（窗口拉的是 NAS 网关外壳、登录态也没注入）：
  快捷方式走 `launch → __openAppByWindowType → createAppWindow`，不经过 `__appLoadTarget`
  （实测那两次开窗日志里连 `appwin.popout.load` 都没有）。现在在统一开窗入口
  `__openAppByWindowType` 里改写目标为 `https://www.youtube.com/?hl=zh-CN&gl=CN`，
  开窗后立刻 `__ytBootCookies(win)`（本地快照优先，空则回落 NAS `/api/cookies/export`）并设 Chrome UA。

## v5.4.5 (2026-12-05)

### 修复
- YouTube 登录态本地快照 `yt-cookies.json` 一直写不出来（CLIENT-HANDOFF §9）：`__ytCookieSave` 原来按
  `ses.cookies.get({domain: '.youtube.com'})` 逐个域取，Electron 对带前导点的域匹配不到任何 cookie →
  `uniq.length === 0` 直接 return，文件永远不存在。改成一次 `get({})` 全量取，再按后缀自己匹配。

## v5.4.4 (2026-12-05)

### 修复
- YouTube 直连窗标题栏与页面之间多出 34px 空白（实测 `#masthead-container` 的 `top` 被算了两次=68px）：
  `__YT_LAYOUT_CSS` 原来同时给 `ytd-masthead#masthead` 和 `#masthead-container` 写 `top`，
  后者是 `position:fixed` 外壳、前者是它内部的相对布局 → 叠加。现在只下移 `#masthead-container`。

## v5.4.3 (2026-12-05)

### 修复
- **YouTube 首页无限滚动仍然不加载（5.4.2 之后唯一遗留）**。A/B 定位到「页面级圆角裁剪」：
  运行时把 `#fnos-win-corner`（`html:root,html:root>body{clip-path:inset(0 round …)}`）disable 掉后，
  同样的滚轮事件 items 31 → 55 → 103、`scrollHeight` 4058 → 11137；开着时恒为 31，且
  `body.getBoundingClientRect().height` 被裁成 0。结论：`clip-path` 挂在根/body 上会让
  YouTube 的续拉骨架屏永不触发（`ytInitialData` 里 continuationCommand 是有值的）。
- 修法：YouTube 直连窗不再写页面 `clip-path`，圆角改由主进程 `win.setShape()`（win32/linux 实验 API，
  窗口外区域不绘制、不接收鼠标）在**窗口级**裁剪；`titlebar-inject.js` 只把半径
  （`top`/`bottom`）通过 `fnos:win-shape` 发给主进程，`main.js` 用 1px 行矩形拟合圆角并在 resize 时重算
  （日志 `win.shape.apply` / `win.shape.fail`）。页面几何与浏览器完全一致，滚动交还页面自己。

## v5.4.2 (2026-12-05)

### 修复
- **YouTube 首页无限滚动不加载**（5.4.1 遗留唯一未过项）。A/B 实测（CDP 注入同一窗口）：
  停掉客户端给第三方应用窗的「让位壳」（`html{overflow:hidden}` +
  `body{transform;height:calc(100vh-34px);overflow-y:auto}`）并复位 inline 后，
  同样的滚轮事件下 `items 31 → 127`、`scrollHeight 3958 → 13431` —— 无限滚动本身是好的，
  坏在滚动被 body 截走、YouTube 监听的是 window 滚动。
  - `titlebar-inject.js`：`youtube.com` 的应用窗不再挂让位 CSS，并把 html/body 的
    inline 复位（日志 `titlebar.youtube-shell-off`）。
  - `main.js __ytLayoutFix`：去掉对 html/body 的滚动/高度改写，只把
    `--ytd-masthead-height` / `#masthead-container{top}` / `#page-manager{margin-top}` 让开 34px 标题栏。

## v5.4.1 (2026-12-05)

按《CLIENT-HANDOFF》第 9、10 节修 YouTube 直连窗（顺序 10.6）：

### 修复
- **10.2 / 10.3 布局**：YouTube 页原来吃的是给第三方页的「body 当滚动容器」那套 CSS
  （`html{overflow:hidden}` + `body{height:calc(100vh-34px); overflow-y:auto}`），
  而 YouTube 的无限滚动监听 `window` 滚动、顶栏 `#masthead-container` 是 `position:fixed`。
  结果首页只出 3 条推荐、顶栏被 34px 自绘标题栏压住。现在直连窗单独复位：
  `html` 交还 `overflow-y:auto`、`body` 去掉固定高度/transform，并把
  `--ytd-masthead-height` 与 `#masthead-container` 一起下移一个标题栏高度（`__ytLayoutFix`，
  `dom-ready` 注入 + 1.2s/3s 各补一次，幂等）。
- **10.1 登录态入口**：直连后不再经过 NAS 外壳，外壳里的「插头」按钮消失 →
  自绘标题栏在 youtube.com 页面多一个「导入登录态」按钮（`#fnos-tb-yt-login`），
  选本机 `cookies.txt` → `ipcMain.handle('yt:import-cookies')` 解析写入 session → 自动刷新，并弹一条轻提示。
- **§9 登录态持久化**：`session.cookies` 的 youtube/google 域 cookie 落盘到
  `userData/yt-cookies.json`（`cookies.on('changed')` 打脏标记、20s 冲一次、退出再存一次）；
  开窗顺序改为「本地快照 → 写回 webview → loadURL」，本地为空才回落 NAS `/api/cookies/export`。
  这样 `__Secure-*PSIDTS` 的滚动轮换就能在本机自动续期，NAS 那份只当冷备份（不回写）。

## v5.4.0 (2026-12-05)

### 新增
- **飞牛版 YouTube 改为窗口顶层直连 `https://www.youtube.com/`**（按《CLIENT-HANDOFF》第 3/4 节）：
  - NAS 出口实测在 53 KB/s ~ 8.2 MB/s 之间抖（720p 要 1.5~3 MB/s），拿来看视频必然卡；客户端本机直连不抖。
  - 打开窗口前先从 `…/app/youtube/api/cookies/export` 拉 `cookies.txt`，逐条 `session.cookies.set()` 注入（支持 `#HttpOnly_` 前缀、`expirationDate`），注入完成再重载一次让页面带上登录态；只读不写回 NAS。
  - 该窗口的 UA 强制 `Chrome/131`（含 `Electron`/`wv` 标识会被 Google 判成不安全浏览器），`disable-blink-features=AutomationControlled` 启动参数此前已有。
  - 拉不到 cookie 时仍回落原来那条路径（不阻断打开）。

## v5.3.52 (2026-12-05)

### 修复
- **飞牛版 YouTube 快捷方式停在「正在连接 YouTube…」**：应用 1.1.6 的 `style.css` 只有 `.veil{display:flex}`，缺 `.veil[hidden]{display:none}`，`hideVeil()` 设了 `hidden` 也盖不住遮罩（`hidden` 属性被 ID/类选择器的 `display:flex` 覆盖）。客户端对该应用窗口注入 `.veil[hidden]{display:none!important}`，内容正常显示。

## v5.3.51 (2026-12-05)

### 修复
- **YouTube（等 FPK 应用）快捷方式仍然黑屏**：5.3.50 只在 `launch.entry-final` 处换了服务端口，但窗口实际加载的地址来自 `resolve.v2` 的记忆（memo）分支，又退回网关前缀 `/app/<name>/`，iframe 资源还是被二次前缀、全部 404。
- 现在在 `popout.load` 这个真正的收口点再做一次替换：地址形如 `<nas>/app/<name>/` 且应用清单里该应用有独立服务端口时，直接加载 `http://<host>:<servicePort>/`（日志 `popout.svc-port`）。微信/微信平板仍排除。

## v5.3.50 (2026-12-05)

### 修复
- **YouTube 等 FPK 应用快捷方式黑屏**：这类应用的 `shortcut-urls.json` 里地址是模板串 `http://<host>:${wizard_port}/`（应用清单把 port 返回成空串）。5.3.49 把它展开成飞牛网关地址 `/app/<name>/`，但 FPK 反代在网关前缀下改写**不幂等**，iframe 内资源被二次前缀（`/app/youtube/p/www.youtube.com/app/youtube/p/www.youtube.com/...`）全部 404，页面黑屏。
- 现在优先使用应用清单里记录的真实服务端口（`apps-manifest.json` 的 `url`，如 youtube → `:34530`），与「程序内打开」路径一致；微信/微信平板例外（服务端口是 noVNC 6080/6083，客户端另有 6082 映射）。

## v5.3.49（2026-12-05）

- 修复：部分第三方 FPK（如飞牛版 YouTube 1.1.5）的应用地址在应用清单里带未展开的占位符 `http://<host>:${wizard_port}/`，快捷方式把它原样落盘，双击后窗口加载非法地址（表现为「打开的不是飞牛版页面 / 白屏」）。
  - 新增 `__expandAppUrlPlaceholders()`：带 `${…}` 的地址统一展开——路径为根时改走飞牛网关前缀 `/app/<appName>/`（对外永远有效），路径非根时拼到当前 NAS 地址上。
  - 创建快捷方式时对最终 `launchUrl` 展开；读取 `shortcut-urls.json` 时对历史脏数据自动修正并回写（`launch.url.placeholder-fixed`）；含占位符的条目不参与命中。

## v5.3.48（2026-12-05）

- 新增：应用窗「真正退出」的入口（v5.3.45 之后 × 只会隐藏到托盘，用户反馈不知道怎么彻底关掉）。
  - **Shift + 点 ×** = 直接关闭该应用窗口（普通点 × 仍是隐藏到托盘）。
  - 托盘右键 →「已隐藏的应用（N）」→ 每个应用改为子菜单：「显示窗口」/「关闭应用（真正退出）」。
  - 托盘右键新增「关闭全部隐藏的应用（N）」。
  - 偏好设置里该开关的说明补上上述两种退出方式。

## v5.3.47（2026-12-05）

- 修复：YouTube / Google 登录页这类开启 **Trusted Types**（`require-trusted-types-for 'script'`）的站点，注入标题栏时 `innerHTML` 赋值抛 `This document requires 'TrustedHTML' assignment`，`build()` 在「☰ 图标」处中断 → 窗口没有标题栏、四角变直角、无法拖动。
  - `titlebar-inject.js` 新增 `__setHTML()`（Trusted Types 策略 → DOMParser 造节点 → 裸 innerHTML 三级回落）与 `__emptyEl()`（改用 removeChild，避免空串赋值同样被拒），并替换标题栏图标、按钮 svg、账号面板、账号列表项等全部 `innerHTML` 写入点。

## v5.3.46（2026-12-05）

- 修复：第三方站点（YouTube、Google 登录页等纯 SPA）把注入的标题栏连窗口圆角 CSS 一起冲掉，表现为「快捷方式打开的应用没有标题栏、四角变直角、窗口无法拖动」。
  - `titlebar-inject.js` 新增标题栏看门狗（1.5s 一次）：检测到 `#fnos-titlebar` 缺失就清残留热区并整件重建（内嵌窗走 `buildEmbed()`，其余走 `build()`），重建后圆角/皮肤/拖动热区一并恢复。
  - 全屏态（`html[data-fnos-fs="1"]`）下不重建，避免全屏播放时被强插标题栏。

## v5.3.44

### 5.3.43 收紧过度：`app:ext:` 外部应用入口不再被清洗

- 5.3.43 上线后日志显示 `app:ext:www.douyin.com`、`app:douyin`、`app:ext:192.168.100.1`（路由器）等**合法的外部应用入口**被 `cache.purge543` 删掉（why=external-host）。
- 修正：`route:`/`anchor:`/`app:` 的守卫与清洗都跳过 `app:ext:` 键；内网判据放宽为 `10./192.168./172.16-31./100.64-127.` 全部视为自家网络。

## v5.3.43

### 修「快捷方式打开 DSH / YouTube 黑屏」（入口缓存被 Google 登录页污染）

- **根因**：上一轮在客户端窗口里点开 `accounts.google.com` 做验证后，入口学习缓存把它当成应用入口记下：
  `route:fn-deepseek-harness` / `route:youtube` 的值变成 `…/v3/signin/identifier?continue=https://www.youtube.com/…`，
  下次双击快捷方式就按这个路径启动 → NAS 上 404 → 黑屏。
- **修法**：新增 `__entryAppEntryOk(url, reqUrl)`——应用键（`route:`/`anchor:`/`app:`）的值必须是「同一个 NAS 上的应用入口」：
  ① 路径命中 `/(vN/signin|signin|ServiceLogin|oauth2|accounts)` 一律拒（外部站点登录页）；
  ② host 必须等于当前 origin、或等于发起请求的 host、或属内网地址、或 localhost，否则拒（external-host）。
- 保存侧 `__entryCacheSave()` 拦截（日志 `entry.cache.save.skip why=external-login|external-host`）；
  读取侧 `__entryCacheLoad()` 增加 v5.3.43 清洗（日志 `entry.cache.purge543`），历史污染条目自动删除。

## v5.3.42

### Google / YouTube 站点请求头与页面指纹对齐真 Chrome（用户要求「改请求头试试」）

- **请求头**（`initSharedSession` 的 `onBeforeSendHeaders`）：命中的域名（`*.google.com`、`googleapis`、`gstatic`、`youtube.com`、`youtu.be`、`ytimg`、`googlevideo`、`ggpht`、`googleusercontent` 等）把 `User-Agent` 换成 `Chrome/131`，并把 Chromium 自动生成的 `Sec-CH-UA*` 全部重写成真 Chrome 的值（含 `Full-Version-List` / `Platform` / `Arch` / `Bitness` / `Platform-Version`），抹掉 `Electron` 品牌。
- **页面世界**（新 `__gfixPage()`，挂 `web-contents-created` 的 `did-finish-load` / `did-navigate`，只对 Google 系域名生效）：覆盖 `navigator.userAgentData`（brands 为 Chromium/Not_A Brand/Google Chrome）、`navigator.userAgent`、`navigator.webdriver=false`。
- 首次命中各打 3 条 `gfix.hdr` / `gfix.page.shim` 日志便于验证。
- 说明：UA 字符串本来就是干净 Chrome，本次是补「客户端提示 + 页面指纹」这两块；能否让 Google 放行登录取决于它的服务端策略，无法保证。

## v5.3.41

### 电视直播：基地址探测失败不再把 5666 缓存 10 分钟

- 现象：重启客户端后开直播，报 `HTTP 404 …（当前基地址 http://NAS:5666）`——基地址从一开始就是错的，重开窗口也没用。
- 根因：`resolveIptvBaseAsync()` 探测失败时把 nasOrigin（5666，飞牛 Web 端口）写进 `g_cachedXteBase`，之后所有请求都拿它拼 `/m3u/*.m3u8` → 恒定 404，只能重启进程。
- 改法：①兜底值不进缓存；②`probeXteBase()` 超时 2s→4s（启动高峰会误判）；③遇到 404 清掉发现缓存，下次自动重探（不必重启）。

## v5.3.40

### 主窗口「页面打不开」误报：白板判定不再抢在页面加载完之前

- 现场日志：主窗 `preload.boot`（15:26:09.688）之后 **130 毫秒**就写了 `appwin.error-page kind:"blank"` —— 页面刚开始加载、SPA 还没挂载，白板检测（`__armMainHealth` 的 2500/7000ms 采样 + `len<30 && !hasApp`）就把正常页面替换成了错误页；14:52、15:13、15:26 各中一次。
- 现在判定前先看加载状态：`webContents.isLoading()` 为真，或页面 `document.readyState !== 'complete'`，就 3 秒后重采样，不再直接判白板。

## v5.3.39

### 电视直播：频道列表复用探测结果（启动快一半以上）

- 探测线路时本来就已经把该线路的频道列表拉回来了，`loadPlaylist()` 却又拉第二遍；FRP 冷启动下第二遍要几十秒，实测开机到列表出现 **55 秒**。
- 现在探测结果进 120 秒缓存（按 `线路|base` 键），列表直接复用 → 实测启动探测 10 秒 + 列表立即可用，点频道 1 秒内出画面。

## v5.3.38

### 电视直播：FRP 超时放宽到 20 秒；探测不通过不再阻断播放

- **FRP 冷启动实测 16 秒级**（3.36 给 12 秒仍不够）：现在 FRP 探测超时 20 秒，这次请求同时起到「预热线」作用，用户点频道时隧道已经热了。
- **探测不再阻断**：三条线路全探测失败时，不再弹「无可用线路」把列表清空，而是按预排顺序挑第一条（异地 = FRP）先试播——列表能取到就说明 XTE 与令牌都正常，后续失败仍由 fatal 后的自动切线路兜底。

## v5.3.37

### 电视直播：线路探测改回串行 + 按 NAS 地址预排顺序

- **并发探测有坑**：三条线路并发时，两条死线路的 `fetch` 挂着不返回，可用的 FRP 也会一起卡到超时（单测 FRP `ok:true, ms:432`；三条并发 `frp hard-timeout, ms:12401`）。
- **改法**：改回**串行**探测，并按 NAS 地址预排顺序——NAS 本身是内网 IP（10./192.168./172.16-31.）才优先试内网，否则（Tailscale / FN ID / 公网）先试 **FRP**（异地实测 0.4 秒就返回），再 IPv6、最后内网。超时仍按线路区分（3s / 4s / 12s），结果缓存 5 分钟。

## v5.3.36

### 电视直播：线路探测按线路给超时（FRP 冷启动要 10 秒级）

- 5.3.35 统一 3 秒超时太紧：FRP 是公网中转，首字节冷启动实测 10 秒上下，于是三条线全被判「不可用」，切线路直接失败（日志 `line probe (renderer) … frp ok:false`）。
- 现在按线路给超时：内网 3s / IPv6 4s / **FRP 12s**，仍并行；探测结果照旧缓存 5 分钟。

## v5.3.35

### 电视直播：线路探测提速（并行 + 硬超时 + 缓存复用）

- 5.3.34 的顺序探测里「内网」要等 10 秒上下才判超时，用户点频道时列表还是内网版本、必然先失败一次。
- 现在三条线路**并行**探测、单条 3 秒超时并加 `Promise.race` 硬上限（底层 fetch 卡住也不会拖），启动时 3~4 秒内就定好线路；自动切线路时复用 5 分钟内的探测缓存（`force:false`），不再每次失败都重探三条。

## v5.3.34

### 电视直播：线路探测改用「页面自身实测」，异地机器不再选到内网线路

- **根因**：`api.probeLines()` 在主进程跑，测的是 `<base>/m3u/<line>.m3u8` 能不能 200 —— XTE 是 NAS 本机服务，**内网线路的列表在 NAS 上永远能取到**，但列表里每条频道地址都指向 `192.168.x`（异地不可达）。于是「内网」被判为最优，点开就 21 秒超时；而自动切线路时 `isProbing` 又是 true，`runAutoProbe` 直接返回 null → 一直「保持当前线路」。
- **改法**：①新增 `probeLineInRenderer()`——按 inner→ipv6→frp 顺序取该线路列表、再用页面自身 `fetch` 拉**首个频道清单**并校验 `#EXTM3U`，5 秒超时；由它决定最终线路；②`runAutoProbe()` 在 `isProbing` 时改为等待（最多 6 秒）而不是直接返回 null。
- 实测（单位机，异地）：点 CCTV2 → `fatal network x1 (conn-level)` → 渲染进程探测判定 inner 不可达、frp 可用 → 自动切换并出画面。

## v5.3.33

### 电视直播：自动切线路时 `logPlay is not defined`

- **现象**：5.3.32 里 `httpCode===0` 的致命网络错误会立刻去自动切线路，但 `autoSwitchLineOnNetworkFail()` 是模块级函数，调用的是 `playWithHls()` 内部的局部 `logPlay`，一进函数就抛 `Uncaught ReferenceError: logPlay is not defined`，切线路根本没跑。
- **修法**：新增模块级 `logPlayTop()`（同语义：控制台 + `window.fnosLive.diagLog`，自动带当前频道/地址，用 `typeof` 兜住未初始化），把 `autoSwitchLineOnNetworkFail()` 里 5 处 `logPlay(` 全换掉。

## v5.3.32

### 电视直播：异地/换网时选到不可达线路会一直转圈，以及一处 JS 异常

- **自动换线路提前**：致命网络错误的 `httpCode === 0`（连接层根本没通，例如「内网」线路里的 `192.168.x` 在异地根本不可达）时，**第一次失败就触发自动勘探并切换线路**；带 HTTP 状态码的仍沿用「连续 2 次再切」。原来要等两次 ×21 秒超时（40 秒+）才动，用户看到的就是「一直正在加载直播流」。
- **修 `_onMetaReady` 的 ReferenceError**：`loadedmetadata` 兜底回调把 `v` 声明在 `try` 块里、块外又用 `v.removeEventListener`，每次元数据就绪都抛 `Uncaught ReferenceError: v is not defined`（实测控制台抓到）。改为块外持有元素引用。
- 实测（单位机 5.3.32，默认线路=内网、异地不可达）：点 CCTV1 → `manifestLoadError` → 自动勘探命中 FRP → `已自动切换至 FRP 线路` → `first-frame 16605ms` 出画面。

## v5.3.31

### 适配 XTE 5.2.6+ 播放鉴权（电视直播又打不开了）

- **现象**：XTE 升级后「电视直播」列表空白 / 提示拉取失败。原因不在客户端：XTE 因应用商店审核要求从 5.2.6 起默认开启访问鉴权，`/m3u/*`、`/play/*`、`/proxy/*` 不带令牌一律 **401**（实测 `curl` 裸地址 401、带 `?k=<token>` 200 且 522 条频道）。
- **改动**：
  1. 设置 → 直播与播放 新增「**XTE 访问令牌**」输入框（`#iptv-playtoken`），持久化到 `iptv.iptvPlayToken`；
  2. 新增 `withPlayKey()`：拉列表（`/m3u/inner|ipv6|frp|all.m3u8`）与线路探测（`probeLineLatency`）统一追加 `?k=<token>`；列表里每条频道地址本就自带 `&k=`，播放链路原样透传给 mpv；
  3. 把后台复制的**完整地址**（`…/m3u/inner.m3u8?k=xxx`）直接粘进「直播基地址」也能用——保存时自动抠出令牌、基地址只留 origin；
  4. 错误码分流：401 → 明确提示去 XTE 后台「设置 → 播放地址鉴权」复制令牌；409 → 先在浏览器完成 XTE 管理员初始化；429 → 60 秒后再试；
  5. 新增回环自检动作 `/diag action=iptvlist`（返回 base / 字节数 / 频道数 / 首条地址是否带 k），供排障用。
- **兼容**：令牌为空时行为与旧版一致（不发 `?k=`），未开启鉴权的老 XTE 不受影响。

## v5.3.30

### 修复：下载卡在 0%（进度窗 0% · 0 KB/s，文件永远下不来）

- **现象**：任何下载（网页文件、飞牛「备份和还原 → 备份系统配置」导出的 .bin）保存框选好路径后，进度窗停在 `0% · 0 KB/s · 0.00 MB`，文件不落地。两个不同来源（Python SimpleHTTP 的 8899、飞牛设置页的导出接口）复现一致。
- **根因**：`installDownloadTracker()` 在 `will-download` 里先 `item.setSavePath(tmp)` 再 **`item.pause()`**，等用户在我们自己的保存框里选完路径后再 `item.resume()`。Electron 44 下「下载还没开始收数据就 pause、隔一段时间再 resume」会让传输永久停在 0 字节（同一代码路径下两个服务器都卡死，与服务器无关）。
- **改动**：
  1. `will-download` 里**不再 pause**：让它自己往 `%TEMP%` 的 `.part` 写，用户选完路径后把 `.part` 改名/拷贝到目标位置；用户在保存框取消才 `item.cancel()` 并删 `.part`。
  2. `handleUserSaveDialog()` 增加状态判断：用户选路径期间下载可能已经完成（`state==='completed'`）→ 直接把 `.part` 落盘并 `showItemInFolder`，不再等一个永远不会再来的 `done` 事件；已取消/中断则清理临时文件（日志 `download.done-before-dialog` / `download.dead-before-dialog`）。
  3. 进度窗加停滞看门狗：8s / 16s 仍是 0 字节且 `progressing` 就再 `resume()` 一次并记 `download.stall-resume`，便于下次定位。
  4. 新增 `download.start` 日志（文件名/总字节/URL），以后排查下载问题不用猜。

## v5.3.29

### 修复：复用已开的应用窗时没有把地址回正（「打开 DSH 显示飞牛主页面」的最后一层）

- **根因**：`__healReuseWin24()`（同应用窗复用时的「救活」逻辑）只做 `invalidate()` + 截屏判黑 + 黑屏才 reload。若该窗在**会话失效期间**被带到过桌面根 `http://<nas>:5666/`，之后每次点图标都只是 `show()+focus()` 这个停在主页的旧窗，永远不会再导航回应用地址 —— 用户看到的就是「打开 DSH 跳到飞牛主页面」。
- **改动**：`__healReuseWin24(w, tag, wantUrl)` 增加入参 wantUrl；复用前若当前地址是**根路径或 /login**、而目标地址是同 host 上更深的路径，则回正一次（`reuse.heal-nav`，`w.__fnReuseNavTried` 保证只试一次）。调用点 `open.reuse-popout` 传入已解析好的 `target`。
- 与前两版的关系：5.3.26 修的是「归位目标为空 → 搬到桌面」，5.3.27 修的是「入口缓存把桌面根记成应用入口」，5.3.28 是加载后兜底回正；本条修的是**存量窗口**停在主页后复用不再导航。

## v5.3.28

### 修复：应用窗被「飞牛主页面」顶掉时的兜底回正

- **现象**：打开 DSH 时 `appwin.load.done` 的 `url` 变成 `http://<nas>:5666/`（桌面根），窗口显示主页面；而同一会话里用 CDP 直接导航 `/app/fn-deepseek-harness` 是正常的（curl 带 cookie 也是 200 + 65,587 字节）——说明不是会话问题，是客户端启动链路把窗口落到了根路径。
- **改动**（`main.js`）：应用窗（创建时已记 `win.__fnAppUrl`）在 `did-finish-load` 时检查——若当前是**根路径**而同 host 的原应用地址是更深的路径，则回正一次（`appwin.rootfix`，`win.__fnRootFixTried` 保证只试一次，避免和页面自身跳转打架）。
- 影响：无论哪条兜底把窗口带到主页面，都会被拉回原本要打开的应用。

## v5.3.27

### 修复：「打开 DSH 跳到飞牛主页面」的真根因 —— 入口缓存把桌面根学成了应用入口

- **真根因**（真机数据）：`%APPDATA%\fnos-client\entry-cache.json` 里有
  `"route:fn-deepseek-harness": {"url":"http://<nas>:5666/", "hits":62, "port":"5666", "path":"/"}`。
  会话失效那段时间，DSH 请求被 302 到 `/login` → 最终停在桌面根，入口缓存把它当成「DSH 的正确入口」记了下来；此后每次双击快捷方式，创窗前就先把 `/app/fn-deepseek-harness` 换成桌面根，于是永远落主页面（日志 `appwin.url.mismatch`）。
  同一份缓存里还有 5.3.21 之前的旧污染：`anchor:fn-deepseek-harness` → `https://<nas>:5667/app/trim-openclaw/chat/main/app/fn-deepseek-harness`。
- **改动**（`main.js`，入口缓存两侧都加闸）：
  - **写入侧**：`route:` / `anchor:` / `app:` 这类「应用键」不再接受 **桌面根 / 登录页 / 含两次 `/app/` 的拼接路径** 作为值（`entry.cache.save.skip`，`why=generic-page|double-app`）；
  - **读取侧**：`__entryCacheLoad()` 新增 v5.3.27 清洗（`entry.cache.purge527`），把已存在的这类污染条目直接删掉；
  - 判定「桌面根」时限定在 NAS 的 web 端口上（5666），避免误伤 FNTB 这类「独立端口 + 根路径」的正常应用（18080）。
- 影响：快捷方式 / 程序内打开应用不再被历史污染带到主页面。

## v5.3.26

### 修复：登录归位把应用窗搬去了飞牛主页面（「打开 DSH 跳到主页面」）

- **现象**：5.3.25 上线后打开 DSH，窗口会落到 `http://<nas>:5666/`（飞牛主页面），并伴随日志 `appwin.url.mismatch`。
- **根因**：`__sessLoginRecover()` 的归位目标取自 `win.__fnAppUrl`，而该字段只在 `__appLoadTarget()` 里写；应用窗若先被重定向到 `/login`，这条记录就是空的 → 归位时回落到 `${origin}/`，把应用窗搬去了桌面。日志实证：
  `08:52:21 appwin.load.done url=…/login` → `08:52:21 appwin.login-recover {"winId":4,"to":"http://…:5666/"}` → `08:52:22 appwin.load.done url=http://…:5666/` + `appwin.url.mismatch`。
- **改动**（`main.js`）：
  - 应用窗**创建时**（`new BrowserWindow(...)` 之后）就记 `win.__fnAppUrl = url`，不再依赖后续加载路径；
  - `__sessLoginRecover()` 里，没有 `__fnAppUrl` 的非主窗**直接跳过**，绝不把应用窗搬去桌面。
- 影响：登录后应用窗回到「它本来要打开的那个应用」，主窗才回桌面。

## v5.3.25

### 修复：登录归位只在「真的登录成功」时触发一次

- 5.3.24 的 `__sessLoginRecover()` 只要发现 `osrt` 存在就把登录页窗口搬回应用地址；若 `osrt` 是过期/伪造的，服务端会再 302 回登录页，窗口就会在「登录页 ↔ 应用」之间来回跳。
- 改为**边沿触发**：模块级 `__sessOsrtPrev` 记录上一轮的 `osrt` 有无，只有 `false → true` 这一次才做归位，之后不再重复。

## v5.3.24

### 新增：登录完成后自动把窗口带回原处

- **痛点**：会话失效后（或被人工清 cookie 后）主窗与各应用窗都停在 `/login`。用户在其中一个窗口登录成功后，**其它窗口仍卡在登录页**，应用窗也不会自己回到应用，只能一个个关掉重开。
- **改动**（`main.js`）：新增 `__sessLoginRecover()` —— 只要存在停在 `/login` 或 `/v/login` 的窗口，就每 3s 检查一次 `osrt` cookie；一旦登录成功，把每个仍在登录页的窗口 `loadURL` 回自己的位置：应用窗回 `win.__fnAppUrl`（该窗原来要打开的应用地址），主窗回 `${origin}/`；日志 `appwin.login-recover`。`browser-window-created` 与 `__appLoadTarget()` 两处启动该轮询，全局只起一个定时器。
- 影响：登录一次，所有窗口自动归位；配合 5.3.22/5.3.23 的 `invalid token` 自愈形成完整闭环。

## v5.3.23

### 改进：会话失效提示卡带「重新登录 / 重试」按钮，登录后自动回到应用

- **背景**：5.3.22 的自愈只能做到 best-effort —— 实测把 cookie 清掉后，访问 `<origin>/v`、`/v/login`、`/` 都不会自动重建 `osrt`（fnOS 前端没有「用 `fnos-Secret` 免密重登」这条路，客户端的「记住登录」只是把 session cookie 改写成长期持久）。所以真正的会话失效必须人工重新登录。
- **改动**（`main.js`）：
  - 提示卡改为带按钮的卡片：**「重新登录 NAS」**（同窗跳 `<origin>/v/login`）与**「重试」**（`location.reload()`）；
  - 自动续期等待由 20s 缩短到 **8s**（`16 × 500ms`），冷却 20s→8s，最多 2 次，然后直接给按钮卡片；
  - 新增 `__sessHealWatch()`：卡片出现后每 3s 探一次 `osrt`（最长 10 分钟），一旦用户登录成功就自动 `loadURL(appUrl)` 回到原来的应用，日志 `appwin.sess-watch.recover`；
  - 窗口关闭时清理定时器，避免泄漏。
- 影响：会话失效不再是「只有一行 invalid token」，用户能直接点按钮登录，登录完窗口自己回到应用。

## v5.3.22

### 修复：NAS 登录态失效后应用窗只剩「invalid token」（自愈 + 明确提示）

- **现象**：客户端跑久了以后，从快捷方式/程序内打开应用（DSH、OpenClaw、文件管理…全部），窗口里只有一行 `invalid token`，只能重启客户端。2026-11-28 单位机 DSH 实锤。
- **根因**：fnOS 的 5666 对 `/app/*` 在会话无效时返回 **HTTP 200 + 纯文本 `invalid token`（13 字节）**（实测：带 `osrt/ost` cookie → 65,587 字节正常 SPA；不带 → 13 字节）。应用窗是独立 BrowserWindow 直接加载应用地址，fnOS 前端那套「用 localStorage 里的 `fnos-Secret` 自动重登」的引导不会在这里跑，于是窗口就一直停在这行字上。
- **改动**（`main.js`）：
  - `__appLoadTarget()` 里给每个应用窗挂一次 `did-finish-load` 探测：`document.body.innerText` 归一化后等于 `invalid token`（≤40 字）即判为会话失效；
  - `__sessHealRun()`：在同 partition 起一个隐藏窗加载 `<origin>/v`，让 fnOS 前端用 keep-login 票据重新登录，轮询 `osrt` cookie 变化（最多 12s），拿到新 cookie 后 reload 本窗；
  - 单飞 + 20s 冷却 + 最多 3 次；失败时在窗内画一张提示卡「NAS 登录已失效 / 请重新登录」，不再干放着几个字；
  - 日志：`appwin.sess-heal.detect|start|ok|fail`。
- 已知边界：如果 NAS 侧把票据也一起作废（例如别处改了密码），自动重登会失败并落到提示卡，需要人工重新登录。

## 5.3.21

### 修复：一条路径级 URL 重写规则会劫持同一 NAS 上的其它应用

- **现象**（用户反馈）：把 `http://<nas>:5666/app/trim-openclaw/chat/main` 配成 `https://<nas>:5667/app/trim-openclaw/chat/main` 后 —— OpenClaw 正常、能上传附件；但 **DSH 上传附件失败**、**桌面快捷方式打开 DSH 会变成 OpenClaw**、**程序内点 DSH 打不开**。
- **根因**：`rewriteUrl()` 里 5)/6) 两条「端口映射」兜底是为 Docker「外网IP+内网端口」写的，会把 `match` 拆成 host+port 再比较。`match` 一旦自带路径，这两条就会命中**同一 host:port 上的所有请求**，并把路径拼到 `replace`（含自身路径）后面：
  `http://nas:5666/app/fn-deepseek-harness` → `https://nas:5667/app/trim-openclaw/chat/main/app/fn-deepseek-harness`（于是页面真的变成了 OpenClaw），同理所有 5666 上的应用都被带到 5667（页面自身又把登录跳转写成 `https://host:5666/login` → 上传/加载失败）。
- **修复**：
  - `match` 是**带路径的完整 URL** 时，只保留「前缀替换」语义，跳过 5)/6) 兜底；
  - 5)/6) 兜底改为只替换 `origin`（用 `replace` 的 origin），不再把 `replace` 里的路径拼到别的应用上；
  - 单元自测：DSH / 文件管理 原样通过、OpenClaw 自身仍重写到 `https://…:5667/…`、「`192.168.31.101:3000` → `http://121.40.186.165:10301`」这类无路径端口映射仍生效。

## 5.3.20（2026-11-28）
回应「咱的客户端不支持 HTTPS 吗」（用户附两张截图：一条把 `http://…:5666/app/tri…` 改写成 `https://…:5666/app/t…` 的重写规则，以及由此变成 `ERR_TOO_MANY_REDIRECTS` 的 OpenClaw 窗）。

- **结论先说**：客户端**支持** HTTPS（`certificate-error` 对 10./172.16-31./192.168./100.64-127. 等内网段的自签证书一律放行）；这次是**规则写错了端口**——飞牛的 5666 是明文 HTTP 端口，TLS 在 **5667**（实测 `openssl s_client :5666` 回 `wrong version number`，`:5667` 正常 200）。把地址改成 `https://<同一台>:5666` 必然打不通，浏览器/服务端来回跳 → `-310 ERR_TOO_MANY_REDIRECTS`。
- **重写规则输入框加宽（两行卡片）**：原来一行塞「匹配 + → + 替换 + 删除」四列，两个 URL 输入框各占不到一半宽度，长地址一律被裁掉、看不到也核对不了。现在一张规则卡两行：第一行「匹配」、第二行「→ 替换 + 删除」，输入框占满整行，等宽字体，`title` 随输入同步（鼠标悬停看完整地址）。
- **保存时拦住「同端口换协议」**：`match` 与 `replace` 主机相同、端口相同但协议不同（http↔https）时直接报错并给出改法——一个 TCP 端口不可能同时讲明文和 TLS；提示改成 `https://<host>:5667/` 或外网域名。
- **重写加两道回环闸**（`__rwGuard`）：① 同一个 URL 15s 内被重写重定向超过 4 次 → 放弃重写（让服务端自然报错，不再无限跳）；② 单个窗口 5s 内重写超过 40 次（URL 一路增长那种循环也算）→ 熔断 10s。命中都写 `rewrite.loop-stop` / `rewrite.burst` 日志。任何规则写错都不会再把窗口拖进死循环。

## 5.3.19（2026-11-28）
- **修「飞牛应用 OpenClaw 内容区被标题栏压住、下部被裁切」**（用户工单，附截图）：
  - 根因两层，都在「应用窗按标题栏让位」这条链路上：OpenClaw 用自定义元素（`openclaw-app` / `openclaw-app-shell`）+ 样式表里的 `height:100vh` 撑根容器，既不是 Tailwind 的 `.h-screen/.h-dvh`，也没有 inline style、class 名里也没有 `100vh` 字样 → 现有那几条 `[class*="100vh"]` / `[style*="100vh"]` 的 `max-height` 兜底一条都没命中，根容器仍是整窗高（813）而 body 已按标题栏让位改成 779：
    1. 底部 34px 溢出被裁 → **下部被裁切**；
    2. body 又是 `overflow-y:auto`，浏览器为了把获得焦点的输入框露出来会把 body 整个滚 34px → 整片内容上移，第一行（工作区/面包屑）钻进标题栏底下 → **顶部被压住**（实测 `body.scrollTop=34`、`OPENCLAW-APP` 的 rect `top=0`）。
  - 修法：应用窗新增 `__clampViewportRoots()` —— 扫 body 后代里「高度正好等于整窗高（±4px）」的容器（正是各家的 `100vh` 根容器，普通长列表/文档流的元素高度不等于整窗高，不会被误伤），统一 `max-height:calc(100vh - barH)` + `min-height:0`，收口后把被浏览器滚走的 `body.scrollTop` 复位为 0。挂载点：加载后立即 + 300/1200/2600ms 三次补扫（SPA 首帧后重排）+ `resize` + `visibilitychange`，与既有的 `__scanFixedTop` 合并成一次扫描。
  - 实测（CDP，单位机真机，窗口 1149×706 / 标题栏 34）：改前 `OPENCLAW-APP` 的 rect `top=0`、`openclaw-app` 高 779 而 `openclaw-app-shell` 高 813（整窗高）、`body.scrollTop=34`、`bodyScroll=813/779`；改后 `bodyTop=34`、`body.scrollTop=0`、`bodyScroll=672/672`、`appH=shellH=672`、视口外元素 0 个、输入框 `607..643` 与底部工具条 `653..706` 完整可见。
  - 同批顺带修一处（同一根因的副作用）：a11y 跳转链接（`A.shell-skip-link`，`position:fixed; top:-18px`，本该永远藏在视口外）被 body 下移 34px 顶进视口，露出半截文字压在标题栏下沿。`__compFixedTop` 增补「computed top < 0 且现在真的露出来了」分支，反向抬一个标题栏高度把它推回去。

## 5.3.18（2026-11-27）
- **启动台图标与桌面图标统一大小**（用户工单：「pc客户端启动台图标要和主页面图标大小一样大小，调整视图大小时，同步调整，参考平板端的实现办法」）：
  - 现状实测：桌面上图标是 `size-[52px]`，被 `--ui-scale:0.8` 缩成 **42px**；启动台走的是另一套 class（卡片 `h-[156px] w-[172px]`、图标行 `h-20`、图标盒 `size-[80px] p-[15%]`，内容 **56px**），一条缩放规则都没命中 → 同一屏里启动台图标比桌面大 1.33 倍。
  - 修法（与平板端 `IconScale` 同一思路：主页面与启动台共用同一个系数变量）：把启动台整条链挂到 `--ui-scale` 上 —— 卡片 `172×156`、图标行 `80`、文字 `16/24`、网格列宽 `repeat(auto-fill,172px)` 全部 `×var(--ui-scale)`；图标盒按 `80×0.7=56` 折算成 `74.2857px`，使「内容」正好等于桌面的 `52×系数`，两边像素级同大。
  - 实测（CDP，真机）：`--ui-scale=1.0` → 桌面 52 / 启动台 52；`0.8` → 42 / 42；`0.65` → 34 / 34。视图缩放（菜单/Ctrl+滚轮）与任何系数变化都会让两边等比同步变化。

## 5.3.17（2026-11-27）
按《HANDOFF-fnos-client-skin.md》（皮肤链路交接文档，P0→P3）修复标题栏皮肤，全部改动只影响皮肤/磨砂这条链路：

- **P0 磨砂层压住皮肤**（用户症状「选了磨砂以后皮肤切不出来，要来回切几次」）：磨砂层 `#fnos-tb-frost-clip`（`z-index:0`）和皮肤图层 `#fnos-tb-bg`（`z-index:-2`）是兄弟节点，磨砂层留着就永远盖住皮肤。现在 ① 皮肤接管标题栏背景时 `applyStyle()` 显式 `__dropFrostLayer(bar)`；② 新增 `__skinTakesBarBg()` 守卫，`__ensureFrostLayer()` 在皮肤有底图时直接拒绝创建。
- **P1-1 条带素材被当方图降级**：`__tbBgFit()` 的 `extreme` 判定原来只看 `zoom>1.6`，浏览器猜不到内在尺寸的 SVG 条带（按 300×150 算，zoom=18.8）会被误判成「方图塞长条」→ 缩成标题栏中线一小截。现在补一条 `(iw/ih) < 4`：素材本身宽高比 ≥4:1 的条带永不降级；2048×2048 方图仍照旧降级（v5.1.4 工单 10 不回归）。同时 image/gif 分支改为 `bg.fit || bg.size` 都认（皮肤包规范里字段叫 `background.size`），`backgroundSize` 也跟随。
- **P1-2 兜底图文件名不再写死**：新增 `__skinPosterName()` 读 `manifest.background.poster`（只允许同目录文件名，禁子目录/路径穿越），15 处 `bg_alpha.webp` 字面量改为调用它；老皮肤包（manifest 无 `poster`）行为完全不变。`__loadSkinAsset` 的「静态图不走缓存」正则也改为按兜底图通用命名（`bg_alpha*` / `bg-poster*` / `poster*`）。
- **P2-2 隐藏窗口不再解动画 WebP**：`image/gif` 分支补可见性门控 —— 最小化/后台窗口只铺兜底底色（`rgba(12,16,30,.94)`），窗口可见后由 `__skinResumeVideo('visibility'|'focus')` 清签名触发整轮重建。一次换肤不再让几十个窗口同时读 700~900KB 的动画 WebP。
- **P3 设置页三处健壮性**：① `settings:list-skins` 读 `manifest.json` 先剥 UTF-8 BOM（带 BOM 的包原来会从列表里彻底消失）；② `settings:install-skin` 文件选择框同时认 `.zip` 与 `.fskin`；③ 皮肤缩略图兼容 `preview.webp` / `preview.jpg`（不再只认 `preview.png`）。
- 未改动：`manifest`/`titlebar` 契约、兜底色、牛角 `shape` 逻辑、`theme.css`（客户端始终未引用，是否保留待产品定）。

## 5.3.16（2026-11-27）
- **修「把文件从资源管理器拖进微信窗口没反应」**：Windows 上**逐像素透明（分层）窗口收不到 OLE 拖放**——实测从资源管理器往微信窗拖文件时，页面 DOM 完全收不到 `dragenter/dragover/drop`（日志零事件），而用 CDP 合成同样事件时整条链路（preload 捕获 → IPC → 上传 → 触发发送）完全正常。
- 修法：**仅对微信窗**关闭 `transparent`（判定 = 端口 6080~6090，或 appId/窗口名含 `wechat`/`微信`），底色给实色 `#0b0d12`；其它应用窗、设置窗、捐赠窗的透明行为一律不变。
- 影响面：只有微信（飞牛版）窗受影响（不再透出桌面壁纸，换来了原生拖放）；标题栏注入逻辑无需改动（`/appview` 之外仍走自绘栏）。

## 5.3.15（2026-11-22）
- **微信（飞牛版）本机对接**（按《微信对接文档》v1.8.0 落地，新增 `wechat-bridge.js`）：打开「微信」应用窗后自动在后台盯 P+2 接口（默认 6082，端口自动嗅探 6082~6102），实现：
  - ① 远端双击/另存为的文件 → 自动下载到 `下载/微信助手/<原名>`（重名自动加 `(1)`）→ 用系统默认程序打开；
  - ② 剪贴板图片双向：本机截图（或复制图片）自动推进微信，微信里复制的图片自动写回本机剪贴板；
  - ③ 微信工具栏点「发送文件」→ 弹**本机**文件选择框 → 上传 → 触发发送（同时充当在线心跳，普通浏览器不受影响）；
  - ④ **把文件拖进微信窗口 = 直接发出去**（微信窗专用 preload 捕获 drop → 取本机路径 → 上传 → 触发发送）；
  - ⑤ 工具菜单新增「💬 发送文件到微信…」「🪟 恢复微信窗口」「📂 打开『微信助手』文件目录」。
- 剪贴板适配 Electron 44 的新异步剪贴板 API（`clipboard.read()/write()` + `ClipboardItem`，旧版 `readImage/writeImage` 已被移除），并用「像素指纹」抑制两侧来回弹的回环。
- 同时修「微信 FPK 端口是 `${wizard_port}` 占位符、地址非法打不开」：程序内/快捷方式打开微信统一落到 `http://<host>:6080/`（日志 `appwin.wechat.direct`）。
- 兜底：容器没起/接口不通时所有请求都会超时返回，不影响客户端其它功能；`settings.json` 可用 `wechatAssist:false` 关掉对接、`wechatPort`/`wechatApiPort` 覆盖端口。

## 5.3.14（2026-11-21）
- 抖音：**程序内（飞牛桌面点图标）也直接开真抖音窗口**。之前只修了快捷方式路径；程序内打开时窗口 appId 变成 `ext:www.douyin.com`、URL 被塌成 NAS 根 + `?recommend=1`，现在把「appId/窗口名含 douyin」也认成抖音并保留原查询串改写为 `https://www.douyin.com/?…`。

## 5.3.13（2026-11-21）
- **抖音：点图标直接打开真抖音窗口**（用户定稿）。抖音 FPK 自带「客户端不让脚本自动开窗口」的引导页，现在 popout 漏斗把它确定性映射到 `https://www.douyin.com/`，跳过引导页，一次点击即进入（登录/播放正常）。

## 5.3.12（2026-11-21）
- **抖音跳飞牛主页面（根治）**：`__rebindToCurrentOrigin()` 以前把任意 URL 的 path+query 挂到当前 NAS origin，于是 `https://www.douyin.com/?recommend=1` 被改写成 `http://<nas>:5666/?recommend=1`（正好是飞牛主页面）。现在只有源 host 等于本机 NAS host（或已登记账号 host）才重绑，第三方站点一律原样保留。

## 5.3.11（2026-11-21）
- 抖音「跳飞牛主页面」修复加强：SPA 打开第三方 FPK 时会把 `host:port` 塌成 NAS origin 并保留查询串（实测得到 `http://<nas>:5666/?recommend=1`）。现在把「NAS 根 + 查询串」也识别为该 FPK 的入口，按 FPK 的 `port` 还原成 `http://<nas>:<port>/<原 path+query>`，不再落回主页面。

## 5.3.10（2026-11-21）
- 诊断版：给应用窗加 `appnav.start / appnav.will-navigate / appnav.will-redirect` 三条日志（只记录不改行为），用于定位「抖音打开后被改写成飞牛主页面」的具体改写点。

## 5.3.9（2026-11-21）
- 修复「第三方 FPK 应用（如抖音）在客户端里点开跳到飞牛主页面」：新增通用改写规则——FPK 清单里 `path === "/"` 且带独立 `port` 的应用，`/appview?anchor=<name>` 与「桌面根」统一改写为 `http://<host>:<port>/`（与 FNTB 图标管理器同源问题，这次做成通用规则），日志 `appwin.standalone39`。
- 背景：抖音 FPK 的真实入口是 `http://<nas>:34520/`，走 SPA 的 `/appview?anchor=douyin` 会渲染失败并回落桌面根。

## 5.3.8

- 新增「桌面应用清单同步」：客户端在飞牛桌面加载完成后，自动把桌面上**真实渲染出来的**应用
  （应用名 + 显示名 + 桌面顺序）POST 给 FNTB 图标管理器（`/api/desktop-sync`），
  让图标管理器显示的列表与用户桌面严格一致（此前只能靠本地规则推断，多出 4 项）。
  - 只在主页（http(s) 桌面）同步；连接页 / fnos.net 检测页 / 登录页自动跳过，失败静默不打扰。
  - 目标地址用**当前页面所在 NAS 的主机** + 配置端口（默认 18080），不再受设置里旧 IP 影响。
  - 同一份清单 6 小时内不重复推送；每 15 分钟复查一次；桌面变化后自动重推。
  - 需配合 FNTB 图标管理器 2.21.3 及以上版本（未安装时该接口不存在，客户端静默忽略）。


## 5.3.7

- 更新「帮助 → 操作步骤帮助」页面内容：
  - 版本更新块由「3.0 版本更新」改写为「最近更新（v5.x）」，覆盖四角五档、标题栏皮肤与导出皮肤包、
    快捷方式勾选批量创建 / 刷新应用列表和图标、捐赠菜单、卸载一级菜单，以及本轮两项修复。
  - 菜单栏功能表补齐 <b>关于 / 捐赠 / 卸载</b> 三个一级菜单（原文只写到「帮助」且把关于挂在帮助里）。
  - 「主窗口与标题栏」的圆角说明改为五档 + 两套设置独立。
  - 「界面个性化」拆成 标题栏皮肤 / 圆角（五档，两套独立）/ 其它 三小节，补皮肤包与 MPV 圆角规则。
  - 「应用桌面快捷方式」补充勾选批量创建、刷新应用列表和图标、全部钉到桌面、独立端口应用说明。
  - 「关于与检查更新」改为「关于 · 捐赠 · 检查更新」，补捐赠与卸载入口说明。
  - 常见问题新增 4 条：图标管理器类应用报「不存在或未安装」、标题栏两角白边、快捷方式勾选批量、
    旧版快捷方式闪「不存在」的说明改为不带版本号。

## 5.3.6

本次发布把 11-13 当天针对「快捷方式开窗」的全部实验性改动**回滚**，回到 5.3.1 稳定基线，
只保留下列已经用户验证的改动：

### 新增
- 一级菜单「捐赠」（关于 → 捐赠 → 卸载）+ `donate.html`：微信收款码随包分发（`assets/donate-qr.png`），
  页面写明完全自愿、不影响任何功能、无捐赠者特权、学生与未成年人不要捐、不接受定制开发交换、防冒充提醒；
  跟随偏好设置里的「透明界面」开关。

### 修复
- **标题栏四角 / 窗口四角五档**：小圆角 10px、大圆角 20px、小半圆角（上 10 / 下 0）、
  大半圆角（上 20 / 下 0）、直角 0；两套配置**严格独立**，窗口外形只由「窗口四角」决定，
  标题栏自绘圆角只由「标题栏四角」决定，修复「窗口选圆角后标题栏上两角被强制变成 20px」。
- **标题栏上两角白色毛边**：`corner-shape: superellipse(2.2)` 与背景层/形状层/磨砂层使用的
  `clip-path: inset(round …)` 正圆弧在角上差出几像素，中间缝里露出浅色皮肤；
  Windows 改为四层统一正圆弧（macOS 仍用 superellipse 对齐系统 squircle）。
- **磨砂层溢出**：磨砂图 `filter: blur(18px)` 四边外扩 72px，裁剪层此前只有 `border-radius:inherit`
  （在 superellipse 下常算成 0），现按「标题栏四角」显式写圆角裁剪。
- **FNTB 图标管理器打不开**（程序内 + 快捷方式）：它不在飞牛桌面 SPA 的应用清单里，
  `appview?anchor=com.fntb.iconmgr` 必然报「应用不存在或未安装」；真实地址是独立服务 `http://<nas>:18080/`，
  现在在 popout 加载前统一改写为真实地址。

## 5.3.2

- 新增一级菜单「捐赠」（位置：关于 → 捐赠 → 卸载），点击打开「支持 FNOS 桌面客户端」窗口。
- 新增 `donate.html`：微信收款码 + 捐赠说明（完全自愿、不影响任何功能、无捐赠者特权、学生与未成年人不要捐、
  不接受定制开发交换、退款与停更说明、防冒充提醒）。
- 收款码随包分发：`assets/donate-qr.png`（不联网、不上传，仅本地展示）。
- 版本基线：从 5.3.1 起（已回滚掉 11-13 当天所有快捷方式相关实验改动）。

## 5.4.1

- 快捷方式打开的 appview 窗：隐藏桌面外壳残留（`#LoginFooter` 访客统计「本站总访问量」、`#fnos-account-switcher` 账号浮钮），
  并去掉 `html.fnos-ui-transparent`（底色改为不透明 #14121b），使窗口内容与「程序内打开」一致，仅标题栏不同。
- 多次延时补刀（300/900/1800/3200ms）覆盖 busuanzi 异步渲染。
## v5.3.7（9 个模块窗顶部那条「fnos - 飞牛 fnOS + − □ ✕」= 我们自己的内嵌窗标题栏，改回标准自绘栏）

### 现象
用户截图（`work/shots/user-report-native-titlebar.png`）：快捷方式打开「系统设置」，窗口顶部是一条
深色 bar，左边粗体 `fnos - 飞牛 fnOS`、右边 `− □ ✕`，下面还能看到一条 34px 空白带，
和影视/相册等普通应用窗的标题栏（皮肤 + ☰ + — □ ✕）明显不是一套。

### 诊断（CDP，单位机 9222，trim.setting 窗）
- `#fnos-titlebar` **存在且可见**：`rect=[0,0,1110,34] z=2147483647`，子节点
  `#fnos-embed-logo`(display:none) / `#fnos-embed-title`(文本 "fnos - 飞牛 fnOS") /
  `#fnos-tb-dragstrip` / `#fnos-tb-min|max|close` —— 命中的是 `buildEmbed()` 内嵌窗形态，
  没有 ☰ 菜单、没有 `#fnos-tb-frost` 皮肤层、没有账号球。
- 同一窗口 `html` 计算样式 `padding-top:34px`（buildEmbed 写的 `#fnos-embed-offset`）+ `body`
  `transform:translateY(34px)`（`__ensureContentOffset` 的 `--fnos-app-window` 分支）→
  `#root` 落在 y=68，多出一条 34px 空白带。
- SPA 自己的 `trim-ui__app-layout--header`（44px，标题「系统设置」）在 DOM 里但 `display:none`
  （主进程 insertCSS 隐藏），`#root` 内**没有任何**「− □ ✕」形假窗控（文本形态扫描 0 命中）。
  ⇒ 结论：那条 bar 不是 SPA 画的，是我们自己的 embed 形态标题栏。

### 修复
- `main.js __embedAuto`：`source==='deskmodule'` 直接 `return false`——不再传 `--fnos-embed-style`，
  titlebar-inject 走 `build()`（皮肤底图 + ☰ + — □ ✕ + 顶部热区/中段拖拽条），与普通应用窗同一套；
  `html{padding-top}` 不再写入，68px 空白带消失。
- `main.js` 页面自带表头隐藏（`[class*="app-layout--header"]{display:none}`）放开到 deskmodule 窗，
  保证自绘栏下面不会再冒出 SPA 那条表头。
- `main.js` 创窗时打标 `win.__fnSource = opts.source`；`titlebar:should-inject` 改用该标记判定
  `chromeFix`（旧实现依赖 `e.sender.getURL()`，document-start 时还是 `about:blank` → 恒 false），
  并对每次查询落 `titlebar should-inject {winId, chromeFix, deskModule, url}` 日志。

## v5.3.6（桌面快捷方式「开出来是飞牛宫格」真正根因：ok-url 账号记忆把 9 个模块学成了桌面根）

### 现象
9 个桌面内置模块双击快捷方式后，窗口停在飞牛桌面宫格；日志里 `module-open.*` 有 209 条，
`module-open.direct-render` **0 条**，清一色 `probe:null` + `appview-fallback` + `clicked` + `timeout`。

### 根因（实测推翻 v5.3.4 的 entry-cache 判断）
`ok-url.v2.json` 的当前账号桶里，9 个模块有 8 个被学成了 `origin/`：
`trim.setting / trim.download-center / trim.backup-and-sync / trim.file-manager.trash /
trim.log-center / trim.file-manager / trim.app-center / trim.resource-manager → origin/`
（只有 `trim.docker` 留成了 `appview?anchor=trim.docker`——所以历史上"看起来只有 Docker 正常"）。
`createAppWindowInner` 里那些"改写成桌面根"的分支 v5.3.4 已对 deskmodule 旁路，
但窗口真正的装载入口 `__appLoadTarget()` → `__resolveAppEntry()` 把
`__okurl2Get(appId)`（memo）当**①号候选且优先级最高**，这一层没有旁路：
`resolve.v2 {appId:"trim.file-manager", kind:"third-party-root", src:"memo", final:"origin/"}`，
窗口 580ms 就停在 `/` → 探针 URL 判据永不成立 → 必回落宫格。

### 修复
- `__resolveAppEntry(rawUrl, appId, {noMemo})`：deskmodule 整链旁路 memo / app-center / memo-rebind。
- `__appLoadTarget()`：`source==='deskmodule'` 时以 `{noMemo:true}` 解析（本轮关键一行）。
- `__okurl2()` 加载时清洗：9 个模块 id 被学成 `pathname==='/'` 的一律删除落盘（`cache.purge536.okurl-root`）。
- `did-finish-load` 记账：deskmodule 停在桌面根时拒绝写 memo（堵住污染再生）。
- `__desktopModuleDirectUrls()`：**删掉** `/apps/docker/`、`/apps/download/` 两个候选——
  实测它们返回 200 但会 302 回 `origin/` 并渲染**宫格**（v5.3.4 的猜测是错的）；
  唯一正确入口是 `/appview?anchor=<appName>`（urlprobe 实证 9/9 直渲应用本体）。
- 探针新增 `path` 判据 + `module-open.probe-root-grid`：落到 `/` 绝不当成功。
- `/diag action=urlprobe`：token 门控，用当前登录分区批量实测候选地址，回读 finalUrl/HTTP/探针结果。

### 验收（单位机 001@100.73.66.120，v5.3.6 asar 5399456 / sha 6f6fad5d3cb00b3f）
12 个应用（9 模块 + 影视/相册/百度网盘回归）**全部独立窗直达应用本体，达标 12 / 不达标 0**；
路线 B 零触发；创窗→显示 585~2408ms；重启后不带 `--remote-debugging-port`（`9222=CLOSED`）。

## v5.3.4 / v5.3.5（过渡版本，已被 v5.3.6 修正）
- v5.3.4：清理 `entry-cache.json` 里指向 `/` 的 9 条、deskmodule 全链旁路入口改写。
  （方向对但**没打中真正污染源** `ok-url.v2.json`；并错误地把 `/apps/docker/`、`/apps/download/` 加进候选。）
- v5.3.5：新增 `/diag action=urlprobe` 诊断动作（用于取得"哪个 URL 才是应用本体"的地面真相）。

## v5.3.3（9 个飞牛桌面内置模块：快捷方式 = 独立窗口直达模块本身）

### 现象（用户两次纠正）
「我桌面快捷方式启动应用就是为了独立窗打开应用」
「打开一个主页面又在主页面内打开应用，我要的是以独立窗直接打开应用」——
v5.3.1/v5.3.2 把模块应用做成「主窗里点一下」，窗口里先是飞牛桌面宫格再切到模块，用户判定为错。

### 静态实证（NAS SPA bundle，非 HTTP 猜测）
- `assets/appview-Dj9klTDM.js` 的 `O(e,t)`：`e.component` → 直接渲染 React 组件；
  `e.iframe && e.url` → 渲染内嵌任务窗；都不会渲染桌面。
- `assets/index-D1auxRov.js` 的 `f1()` 内置应用清单里，9 个模块全部在列：
  `trim.file-manager` / `trim.setting` / `trim.app-center` / `trim.backup-and-sync` /
  `trim.resource-manager` / `trim.log-center` / `trim.file-manager.trash` → `component`；
  `trim.docker` → `iframe /apps/docker/`、`trim.download-center` → `iframe /apps/download/`
  （两者都是带 `index.html` 的独立 SPA，实测存在于 `/usr/trim/www/apps/`）。
  → 登录态下 `/appview?anchor=<id>` 会直接渲染模块本身，不需要经过桌面宫格。

### 修复（路线 A 优先 + 路线 B 兜底，窗口全程 show:false）
- `__openDesktopModuleByClick` 重写：新建**独立窗口**载 `origin + /appview?anchor=<id>`
  （`source:'deskmodule'`，标题=应用名，appId=模块名，沿用 FPK 图标与窗口几何记忆）。
- **渲染探针**（主进程 `executeJavaScript`）：页面落在 `/appview` 后检查 DOM——
  出现「不存在或未安装 / 未指定应用 / 兼容模式 / 未能完整加载」即判失败；
  出现 `#root` 有子节点（且无 loading）或存在 `iframe` 即判成功 → 打 `module-open.direct-render` 并 show。
  轮询 700ms × 8（约 5.6s）仍无结论 → 判超时。
- **路线 B 兜底**（同一窗口，`module-open.appview-fallback`）：改载桌面根，等落到 `pathname==='/'`
  且加载完成后向**该窗口**发 `open-fpk-app`（`desktopModule:true`）模拟点击同名图标；
  收到 preload 回执 `fnos:module-clicked` 立即 show，或点击后 4s 放宽；
  8s 仍失败才显示窗口并记 `module-open.timeout`。
- `createAppWindowInner` 配合：`source==='deskmodule'` 时**不**自动 `ready-to-show` show、
  不参与 6s 强制 show（显示时机交给上面的控制器），并且跳过 v3.0.32 的 FPK 地址替换与
  v5.2.8 `deskmodule28` 对这批 id 的「appview→站点根」改写（否则路线 A 会被自己改回去）。
- 新增日志：`module-open.new-window` / `module-open.direct-render` / `module-open.appview-fallback` /
  `module-open.click-sent` / `module-open.clicked` / `module-open.shown` / `module-open.timeout` /
  `module-open.no-origin` / `module-open.no-window`。

### 未回退
- v5.2.7 `deskmodule27` / v5.2.8 `deskmodule28` 对**其它**入口（API/内嵌窗）的 URL 改写保持原样；
- 模块链路仍然**绝不**回落 `window.open`（那正是"跳到飞牛主页面"的来源）。

## v5.3.2（Windows 快捷方式：9 个飞牛桌面内置模块不再跳主页面）

### 现象（用户工单）
双击 Docker / 下载 / 回收站 / 备份与同步 / 应用中心 / 文件管理 / 日志 / 系统设置 / 资源管理
这 9 个应用的桌面快捷方式，打开的窗口里是**飞牛桌面首页**，不是应用本身。

### 根因（日志实证，非推测）
`%APPDATA%\fnos-client\logs\fnos-diag.log` 抓到的 `appwin.create` 是
`{"app":"trim.docker","url":"http://<nas>:5666/"}` —— 创窗成功但 URL 是站点根。
链路是三层叠加，全部来自 v5.2.7 / v5.2.8 对「这批应用没有 `/appview?anchor=` 路由」的补救：
1. `__resolveLaunchUrl` 对 9 个模块直接返回 `origin + '/'`（`appwin.deskmodule27`）；
2. `__isNasDesktopUrl` 保险丝把站点根又转成 `appview?anchor=<id>`；
3. `createAppWindow` 的 v5.2.8 改写（`appwin.deskmodule28`）再把它改回 `origin + '/'`。

翻 NAS 上的桌面 SPA bundle（2.9MB，`index-D1auxRov.js`）确认：这 9 项在 FPK 清单里是
`type: inbuilt` / `nativeApp: true`，**服务端根本没有独立 URL**，只能由桌面内部命令总线打开。
所以「给它们一个 URL」这个方向本身就错——任何 URL 都只会落到站点根。

### 修复
改走**用户视角下唯一正确的链路**：显示主窗 → 在首页上模拟点击同名图标 → 飞牛自己弹模块。
- main.js：
  - 新增 `__DESKTOP_MODULES29` / `__isDesktopModuleApp` / `__desktopModuleLabels` /
    `__ensureMainHome29` / `__openDesktopModuleByClick`；
  - 三个入口全部前置拦截：HTTP `/launch`（快捷方式主链路）、`tryOpenPendingApp`（冷启动),
    `__handleSecondInstance`（客户端已运行时的热链路），命中即发一次 `open-fpk-app`（`desktopModule:true`），
    不再 `createAppWindow`，因此不会再产生任何 `origin + '/'` 窗口；
  - 主窗不在 `/` 时先 `loadURL(origin)`，随后**等 `did-finish-load`（6s 兜底）再发 IPC**——
    否则消息落在即将销毁的旧文档里会丢（真机实测踩到）；
  - 冷启动 `launchSubAppFromArgs` 补 `__pendingAppId = launchArgs.appId`：此前只排了 URL，
    而模块解析出的 URL 就是站点根、反查不出 appId → 冷启动双击仍停在桌面首页（截图实证后修掉）；
  - 新增 `/diag` 的 `shot` 动作（loopback + token）——模块窗是桌面 SPA 内部的窗口，
    日志里没有 `appwin.create` 可对，只能靠截图取证。
- preload.js：
  - 新增 `__fnosFindModuleIconNode`：优先 `[data-desktop-item-id]` 桌面项（文本/alt/entryKey 三路），
    再扫底部 140px 程序坞的 `title`/`aria-label`；**评分选优**（文本全等 4 / alt 全等 3.5 /
    entryKey 3 / 前缀 2 / 包含 1，且弱匹配要求文本不比关键词长超过 1 字），
    防止「日志」误点「日志推送」；
  - 命中打 `module-icon-match`（含 `how/score/meta`），5s 内没找到打 `module-icon-not-found`
    并 dump 现场 40 个桌面项——**模块分支绝不 `window.open` 回落**（那正是旧 bug 的来源）。
- 未回退：v5.2.7 的 `deskmodule27`、v5.2.8 的 `deskmodule28` 改写保持原样（API/内嵌窗场景仍需它们）。

### 验证
单位机（001@100.73.66.120）真机：39 个快捷方式全量跑测，逐条读 `appwin.create` 判 URL，
模块类另看 `module-icon-match` + `/diag shot` 截图确认模块真的在桌面 SPA 内打开了。

## v5.2.0（macOS 桌面端收口：登录 / 快捷方式 / 播放 / 菜单 / 打包）

> 本轮把 macOS 端从「能跑」推到「可日常用」，覆盖登录、桌面快捷方式、MPV 播放、菜单外观、
> 圆角观感与构建打包六大块。全部结论都来自 Mac 真机实测（日志 / `/diag` 探针 / 像素扫描），
> 未做「应该好了」式修改。

### 修复
- **局域网 / FNID / Tailscale 登录**：根因是 App **未签名** → macOS「本地网络」TCC 无法记忆授权
  （`-109 ERR_ACCESS_DENIED`、`ERR_ADDRESS_UNREACHABLE`）。`deploy-mac.sh` 每次换 asar 后自动
  `codesign --force --deep --sign -`（adhoc），权限才能记住。三账号实测全部可登录。
- **桌面快捷方式图标白板**：`PlistBuddy` 的 `Set` **不接受类型关键字**，`Set :CFBundleIconFile string app`
  把 `string app` 整个写成值 → Finder 找不到图标；且 `Set` 对不存在的键静默失败导致
  `CFBundleIdentifier` 从未写入。改为 `pbSetOrAdd()`（先 Set 无关键字，失败再 Add 带类型）。
- **创建快捷方式偶发失败**：`osacompile -o` **不会覆盖已存在输出**，桌面残留同名 `.app` 必然失败，且
  `stdio:'ignore'` 吞掉了 stderr。改为先删目标（删不干净则输出到 `.tmp-<ts>` 再改名）+ 重试 1 次 +
  仍失败则**绕开 osacompile 手搭最小 bundle**；错误对话框直接显示真实 stderr。
- **影视「菜单 → 用 MPV 嵌入播放」起不来**（三层根因逐层剥开）：
  ① 菜单只把事件发给当前窗，`pickMenuGuest()` 返回 null → 改**广播**到全部 webContents；
  ② `executeJavaScript` 派发的是**主世界**事件，`contextIsolation` 下 preload（隔离世界）收不到
  → 补 `mpv:menu-embed` IPC 通道；
  ③ preload 里 `if (darwin && !payload.allowMac) return` 把菜单触发也拦了 → `reason==='menu'` 视为显式意图放行。
- **影视 MPV 起播慢 4.7 秒**：`spawn→IPC 就绪` 仅 203ms，但 mpv 收到 `loadfile` 已 4.949s ——
  「播放前几何自校准」每次额外 spawn 1~2 次去量窗口位置，真机量不到（`calib.nomeasure`）仍轮询 ~2.5s×2。
  改为测量不可用时跳过校准（偏移量改用实测常量）。**实测首帧 5.4s → 0.706s**。
- **菜单右侧一大块纯黑**：菜单窗被 v5.1.11~13「统一改不透明」误伤。只把**菜单窗**改回
  `transparent:true` + `#00000000`（其它 13 处窗口保持不透明，红绿灯/拖动白块不回退）。
  自证：面板外 `alpha>8` 像素 **0 个**、maxAlpha=1；对照组主窗 100% alpha=255。
- **安装皮肤包提示「缺少解压组件 adm-zip」**：`deploy-mac.sh` 的 `CACHE` 指向 `fnos-desktop/.deploy-cache`
  （空目录），真正缓存在 `DS1/.deploy-cache`；命中空目录后跳过 `npm i`（断网也装不上）→ asar 里没有
  `node_modules/adm-zip`。改为兜底复制 + **缺依赖直接报错退出**。打包文件数 70 → 88，asar 5.20MB → 5.35MB。

### 观感
- **标题栏 / 窗口圆角与 macOS 一致**：mac 上窗口外形不再用 `clip-path:inset(round)`（只能画圆弧，比例与
  macOS squircle 不同），交给系统 `roundedCorners`；标题栏加 `corner-shape: superellipse(2.2)`（毛玻璃
  面板同款），使 20px 的曲率比例与 macOS 应用窗口一致（Windows 同款，同一份注入代码）。
- **直播 MPV 覆盖窗贴合**：mac 版 mpv **没有** `window-move`/`window-resize`，运行期 `set_property geometry`
  只在启动瞬间生效。实测标定出 `y_实际 = y_请求 + 30px`（mpv 自带头部），所有下发几何统一在
  `MpvPlayer.setGeometry()` 减 30，spawn 与运行期同坐标系。

### 其它
- 设置页「创建快捷方式」列表：**保持飞牛服务端原始顺序**（用户要求），仅会话内锁定首次见到的顺序，
  避免图标补齐前后跳动；新增 `list-desktop-shortcuts` 扫桌面读 `CFBundleName`，命中即标「✓ 已创建」
  并禁用按钮（读磁盘真实状态，重开仍在）。
- 新增 `/diag` 本地诊断通道若干动作：`state` / `winctl` / `menu` / `menupix` / `mpv` / `shortcut` /
  `macinfo` / `dock` / `netprobe` / `connect` / `accounts`，Mac 端问题可一条命令取证。

### 实测矩阵
- 三账号（内网 `192.168.31.101:5666` / FNID `fnos.net/atp2025` / Tailscale `100.103.38.13:5666`）
  × 两种打开方式（程序内 `window.open` / 桌面快捷方式 `.app`）= **6/6 通过**，应用窗均成功加载
  `/app/trim-files/`。

## [未发布] macOS 标题栏汉堡菜单弹窗改回透明窗（去掉黑色背景板）

### 根因
- 菜单弹窗是独立 `BrowserWindow`（`menu-popup.html`），创建处写成
  `transparent: process.platform !== 'darwin'` + `backgroundColor: darwin ? '#14121b' : '#00000000'`。
  mac 上因此是**不透明窗**：页面只画了左边一块半透明面板（`panelW≈99`），窗口其余部分露出窗口底色
  `#14121b` → 用户看到一大块纯黑「背景板」。
- 这行是 v5.1.11~13 修「mac 红绿灯不可点 / 拖动白块」时把窗口统一改不透明**误伤**的：主窗/应用窗有红绿灯，
  必须不透明；菜单弹窗没有红绿灯、只是贴边浮层，本来不该跟着改。
- 上一版只把窗口尺寸收窄到 101×286 贴住面板，但窗口仍不透明 → 阴影/边缘区依旧是一圈黑。

### 改动（只动菜单弹窗，其它窗口一行未改）
- `main.js` `__createMenuPopupWindow()`：`transparent: true` + `backgroundColor: '#00000000'`
  （`frame:false` / `hasShadow:false` / `roundedCorners:false` 保持原样）。
- `main.js` `showCustomAppMenu()`：删掉 mac「等渲染层量准再 show + 500ms 兜底」分支 —— 那段是专门躲
  「不透明窗先闪一块黑底」的，黑底没了之后首次打开也直接 show。
- `menu-popup.js`：`PAD` 由 `__isMac ? 1 : 18` 改为两平台统一 `18`（阴影/描边余量，这 36px 现在是
  alpha=0 的透明像素，与 Windows 版一致）；mac 的「可见面板并集」动态扩/缩窗逻辑保持不变。
- 页面侧无需改动：`html`/`body` 本来就是 `background: transparent`，无 `backdrop-filter`，且 `menu-popup`
  用自己的 `menu-popup-preload.js`（不 `require('./titlebar-inject')`），标题栏/壳色注入不会进这个页面。
- `/diag`：`state` 与 `menu` 动作新增 `menuPopup.bg / transparent / hugDiffW|H / outerDiffW|H`，
  `menu` 另加 `alphaPixels`（把窗口自己的 `capturePage()` 按像素统计 alpha，PNG 落 `/tmp/fnos-menu-popup-capture.png`）。

### 自证（真机 macOS 27.2 / Electron 44.4.3 部署后实测）
- `/diag state`：`createdTransparent=true`、`createdBg='#00000000'`、`bounds=135×320`、`panelW=99`、`pad=18`
  → `hugDiffW/H=0`（窗口 = 面板 + 2×18 阴影余量）、`outerDiffW/H=36`（这 36px 全是透明像素）。
- `/diag menupix`（窗口自身合成面 alpha）：面板外 >60px 的远区 227,126 像素 **alpha=0 占 99.89%、
  alpha>8 的像素 0 个、maxAlpha=1**；面板外 0~18px 阴影环 maxAlpha=136、alpha=255 像素 0 个
  → 窗口表面在面板之外什么都没画。对照组（不透明主窗）772,364 像素 **100% alpha=255** → 方法有效。
  `verdict = transparent:no-window-background(control-ok)`。
- `/diag winsurfaces`：主窗 / 应用窗 `bg=#14121B`、`alphaFullPct=100`（仍不透明）；菜单窗
  `opaque=false`、`alphaFullPct=0.88`（只有文字/图形像素不透明）。
- CDP 截 menu-popup 页面（`tools/cdp-menu-alpha.mjs`）：html/body `backgroundColor=rgba(0,0,0,0)`、
  `backdropFilterUsers=[]`、`documentElement.className=''`（没有 titlebar-inject 注入）；
  截「视口外」475×660 的 PNG，视口外 270,300 像素 **alpha 全 0**，距面板 >60px 的 249,426 像素 **alpha 全 0**。
- 点击透明边距 (3,3) 能关掉菜单（`menuPopup.visible=false`），dismiss 逻辑未受影响。
- 说明：本机未授予 macOS 录屏权限，`desktopCapturer` 报 `Failed to get sources.`（frost 抓屏同样失败），
  所以窗口级证据改用「窗口自身合成面 alpha + 不透明窗对照组」。
- 遗留取舍：mac 的 `PAD` 由 1 改回 18 —— `hasShadow:false` 时阴影只能靠 CSS `box-shadow`，
  窗口不留余量就会被裁掉；这一点与 Windows 完全一致。若坚持「bounds−panelW ≤2px」，
  把 `menu-popup.js` 里的 `var PAD = 18` 改成 `1` 即可（代价：mac 上面板边缘没有阴影）。


## [未发布] macOS 直播 MPV 覆盖窗贴合播放区（嵌入覆盖，非独立窗口）

### 现象
- 直播页点「🎬 MPV 打开」后，mpv 窗口**上方露一条灰带、下方压住控制条**，整体比播放区低一段。
- 现场几何（用户实测 /diag）：直播主窗 bounds=cbounds=(252,118,1280,819)；
  mpv 收到 geometry=980x729+552+152（= 内容区 x=300,y=34 的播放区，尺寸本身正确）。

### 根因（按证据排序）
1. **mac 的 mpv --geometry 的 y 是左下原点**（cocoa/AppKit 语义），Electron getContentBounds 是左上原点。
   期望屏幕矩形 (552,152,980,729)；1080p 屏上左下原点换算后窗口落在 top=1080-152-729=199，
   **下移 47px** —— 顶部 47px 灰带 + 底部 47px 压住控制条，与用户观感逐像素吻合。
2. **启动时机**：页面布局尚未稳定就按当时的 rect 起 mpv；mac 运行期改不了窗口位置 → 错位永久化。
3. **rect 取错元素**：取的是 `#video`（object-fit:contain 的内联元素），不是「灰色播放区」`#videoArea`。
4. 34px 标题栏下压逻辑在 mac 上多余：titlebar-inject 已把 body 整体下移 34px，再压一次就是灰带。

### 修法（保持嵌入覆盖）
- `mpv-surface.js`：
  - 新增 `_macMpvGeometry()`：Electron 顶左坐标 → mpv/cocoa 左下原点（`y = 屏高 - (y+h)`）；
  - 首次起播前**自校准**（loadfile 之前，最多两次额外 spawn）：用 CGWindowList（不需要辅助功能/录屏权限）
    量 mpv 窗口真实矩形；默认左下原点不匹配就试左上原点，仍不匹配则用两次采样求斜率解出精确 geometry；
    结果持久化到 `userData/mpv-mac-geom.json`，后续启动一次命中；
  - 播放区矩形**显著变化**（>16px 或宽/高 >2%）时，带去抖（650ms 静默）**带新 --geometry 重启 mpv**
    （仅直播；点播不打断），重启后按原 URL/headers 重放；拖动/缩放期间合并为一次；
  - mac 上不再做 34px 标题栏下压，严格按上报的播放区矩形；
  - `first-frame` / 重启后各量一次真实窗口，落 `macdiag.mpv.geom.verify {want,spawn,got,delta}`。
- `live.html`：几何来源改为 `#videoArea`；连续两次读数（≥120ms）一致才起 mpv；跟随从 1s 无条件发
  改为 400ms「变化才发」+ 5s 心跳。
- `mpv-player.js`：运行期 AppleScript 通道按 pid 精确移窗、一次调用设位置+尺寸、按值去重、
  成败落日志（成功置 `_asOk`，此时 surface 不再重启；adhoc 重签导致授权失效时自动退回重启贴合）。
- `main.js`：`/diag mpv` 增加 `geomAtSpawn/spawnGeo/macMode/asOk/actualRect/lastVerify`，真机可直接核对差值。

### 验证
- 静态：`node --check main.js / mpv-surface.js / mpv-player.js` 通过。
- 真机：本轮执行环境无网络（`CODEX_SANDBOX_NETWORK_DISABLED=1`，socket() EPERM），无法 SSH 到 Mac 部署，
  未取得部署后的 want/got 数字；`/diag mpv` 已具备一次取齐所有数字的能力。

### 仍未解决
- macOS 是否真为左下原点，需真机 `macdiag.mpv.calib.sample` 三行采样确认（代码已自校准，不依赖先验）。
- 无辅助功能授权时，纯**移动**窗口（尺寸不变）仍只能靠 650ms 后重启 mpv 贴合，会有约 1s 重连黑场。

## v5.1.17（macOS 拖动窗口出现白块 · 根修）

### mac 上页面不再留 alpha=0 空洞：html/body 一律实色 #14121b

- **现象**：mac 主窗不拖动时正常，一拖动/缩放，标题栏预留区（顶部 34px）+ 圆角外四角露白。
- **根因**：窗口本身不透明（`transparent:false` + `backgroundColor:#14121b`，真机 asar 已核实），
  但页面里仍留着两处 alpha=0：①`html` 的 Windows 透明 GIF 守卫 + `body` 下移 34px → 顶部条带整条无绘制；
  ②`html:root` 的 `clip-path: inset(0 round …)` → 圆角外沿无绘制。
  静止时由窗口底色兜底看不出来；拖动/缩放重绘时空洞里没有页面像素，系统补默认底色 → 白块。
- **修法**：mac 上 `html`/`body`/壳色全部实色 `#14121b`（不再有 alpha=0），`html.fnos-ui-transparent` 的
  半透明壳色规则在 mac 不注入（否则又留 alpha 通道）；Windows 一行未动，仍透明 + 磨砂。
- **实测**（CDP `Page.captureScreenshot` 取 RGBA，不受窗口遮挡影响）：
  修复前 alpha=0 占 **5.11%**（顶部条带与四角全为 `(0,0,0,0)`）；注入同一规则的修复后 **0.00%**（全部 `(20,19,25,255)`）；
  撤销后回到 5.11%（可复现/可回退）。对原本不透明的 85,540 个采样像素逐点比对，仅 24 个有差异、最大通道差 17（clip 边缘抗锯齿）→ 外观无回归。
- **副作用**：mac 上「半透明界面」滑块固定为实色；mac 窗口四角始终由系统 `roundedCorners` 提供。
- **未复现说明**：程序化 `setBounds` 拖动（连拍 16/37 帧）白色像素 0.00%，说明白块只在原生拖动/活动缩放重绘路径出现；
  该路径复测需要授予辅助功能权限（会弹系统 TCC 授权框），故未强行验证，待热部署后实机验收。
  排查记录：`/tmp/claude-white-block.md`。

## v5.1.9（macOS 播放方案 A 落地）

### mac 改用 HTML5 播放，并自动绕开私网地址限制

- **背景**：macOS 的 mpv 构建没有运行时窗口定位能力（无 window-* 属性/命令，geometry 仅启动时生效），
  覆盖窗无法跟随主窗；用户拍板改用 HTML5。
- **改造**：影视页不再自动嵌入 MPV（`embed.skip.mac-html5`）；`mpv:embed` 在 darwin 直接返回；
  直播窗隐藏「🎬 MPV 打开」按钮。
- **关键坑**：Chromium 渲染进程对私有网络地址有 PNA 限制 —— `file://` 页面 fetch `http://192.168.x.x`
  直接 Failed to fetch（主进程 curl 却 200），导致 hls.js 报 `manifestLoadError` 黑屏。
- **修复**：`play()` 前用页面自身能力向 FRP / IPv6 线路要播放列表，按频道名找到同频道真实地址并实测，
  命中即用（换线路必须换主机，只换 `line=` 参数无效）。
- **实测**：点 CCTV1 后 `video.readyState=4 / paused=false / currentTime=12`，日志出现 first-frame、playing，
  地址自动切到 `…10301/play/…m3u8?line=frp`。另清理了直播窗 webSecurity 的重复键。

## v5.1.3

### macOS：移除 mpv 不支持的窗口定位命令

- 实测 mac 上 mpv 日志每帧刷 `Command 'window-move'/'window-resize' not found`（macOS 构建没有这两个命令），
  定位完全无效且污染日志；
- 修法：删除 darwin 分支里的这两条命令，定位统一走 `set_property geometry`（WxH+X+Y）+ `window-*` 属性；
- 实测：直播 MPV 播放正常（980x730 窗口、960x540 画面渲染），日志不再刷命令错误。

## v5.1.2

### macOS：只发 dmg（不发 zip）+ mpv 目录名兼容

- 打包目标去掉 zip，只保留 dmg（arm64 / x64）；CI 校验、artifact、Release 上传同步改为只认 dmg；
- `findMpvExe()` 兼容 CI 实际产出的目录名（`mpv/arm64/…`）与历史命名（`mpv/mac-arm64/…`）；
- 实测：mac 上点「🎬 MPV 打开」用内置 mpv 播放直播，日志显示 980x730 窗口、960x540 画面正常渲染。

## v5.1.1

### macOS：内置 mpv 运行时（CI 打包）

- 背景：macOS 27 属 Homebrew Tier 3，`brew install mpv` 无 bottle、源码依赖下载失败 → 本机装不了；
- 方案：CI 的 mac job（macOS 15 runner）`brew install mpv` 后，用 `build/mac-bundle-mpv.sh` 把它打成
  最小 `mpv.app`（启动脚本 + 真实二进制 + 递归收集的 dylib），经 `build.mac.extraResources`
  随包分发到 `Contents/Resources/mpv/<arch>/mpv.app`；
- 客户端 `findMpvExe()` 已按该路径探测（阶段一就写好了），探测不到再回退系统 mpv / 自定义路径；
- 跨架构 job（x64 跑在 arm64 runner）自动跳过打包，避免打进错误架构的二进制。

## [未发布] macOS 移植 · 阶段一（构建 + 启动 + 标题栏与红绿灯并存）

> 本轮不改 `package.json.version`（仍 5.0.16）、不部署、不推 GitHub；只做 Linux 环境可自检的部分。
> 详细的「已做 / 未做 / 风险」见 `/tmp/mac-gap.md`。

### 构建链路

- `package.json` 新增 `build.mac`：dmg + zip，`arm64` / `x64` 双架构，`category=public.app-category.utilities`，
  `icon=build/icons/icon.icns`，`artifactName=FNOS-${version}-mac-${arch}.${ext}`，
  `extendInfo.LSMinimumSystemVersion=11.0`；`hardenedRuntime=false`（本轮不签名/不公证）。
- 新增脚本 `dist:mac` / `build:mac`（各自带 `pre*` 钩子）与 `icons:mac`；**Windows 脚本一行未动**。
- 新增 `build/make-icns.sh`：用 macOS `sips` + `iconutil` 从 `icon.png`（1024）生成 10 档标准 iconset → `.icns`；
  已有且比源图新则跳过；非 macOS 环境明确报错退出（不产出坏图标）。`.gitignore` 忽略生成的 `.icns`。
- CI `.github/workflows/build.yml` 新增 `build-macos` job（`macos-14`、matrix arm64/x64）：语法自检 → 生成 icns →
  `electron-builder --mac` → 校验 dmg/zip 存在且 >40MB → 上传 artifact → 追加到同一个 tag Release（并发幂等）。
  `build-windows` job 未修改。

### 平台审计与降级（macOS 不崩、功能优雅降级）

- 新增平台常量 `IS_MAC` / `IS_WIN` / `__ROUNDED_CORNERS`；`roundedCorners` 在 mac 取 `true`（原生圆角），
  Windows 仍为 `false`（去 DWM 灰边）；菜单弹窗这种无边框浮层两平台都保持直角。
- 单实例握手超时提示：Windows 保持 PowerShell MessageBox；mac 改 `osascript display dialog`；
  结束卡死进程：Windows `taskkill /T`，mac `process.kill(SIGKILL)`。
- 注册表读取（`AppsUseLightTheme`、`ProxyOverride`）只在 `win32` 分支执行；mac 走 `nativeTheme`。
- `__wicToPng`（WIC/PresentationCore 图片解码）为 Windows 专有，非 win32 直接返回 `null`，调用方走既有兜底。
- `settings:vlc-runtime` / `mpv:status` 支持 darwin：mac 上探测系统 mpv（Homebrew / MacPorts / `/Applications/mpv.app`），
  找不到时给出「brew install mpv 或指定路径」的提示；`settings:pick-mpv-exe` 在 mac 不再按 `.exe` 过滤。
- 托盘图标在 mac 缩到 18px（菜单栏尺寸）；`download:get-default-path` 在 mac 用 `app.getPath('downloads')`。
- 卸载器（Windows `FNOS-Uninstaller.exe`）在 mac 不再尝试启动，改为「拖到废纸篓」指引，菜单文案同步。
- 菜单在 mac 补 App / 编辑 / 窗口三个标准菜单（否则 Cmd+C/V/A/Z 全失效），并把 `Ctrl+X`→`Cmd+X`、
  `F5`→`Cmd+R`、`Alt+Left/Right`→`Cmd+[/]`；「关于」并入 App 菜单。
- mac 侧新增一组与平台无关的 `app.commandLine` 开关（自动播放、媒体缓存、后台不节流）；
  Windows 的 HEVC / D3D11 / DPI 开关仍在 `win32` 块内，逻辑不变。

### 标题栏

- mac 左侧红绿灯安全区 `82px`/`86px` → **78px**（普通标题栏与内嵌窗标题栏一致）；
  皮肤、牛角、高度、图标配色均未改动；mac 仍不画自绘 `— □ ✕`（交给原生红绿灯）。

### MPV

- mac 不打包 mpv 二进制，改为探测：`/opt/homebrew/bin/mpv`、`/usr/local/bin/mpv`、`/opt/local/bin/mpv`、
  `/Applications/mpv.app/Contents/MacOS/mpv`、`~/Applications/…`、PATH 里的 `mpv`。
- 新增 `rescanMpv()`（清缓存重探，供「装完 mpv 不用重启客户端」）与平台化缺失文案 `mpvMissingReason()`。
- mac 上 `getMpvConfigArgs()` 返回空、`configMode` 默认 `own`：随包 `mpv-config` 里的中文菜单脚本依赖
  Windows `curl.exe` 与本地 helper，mac 上必然失败，故不加载，交给用户 `~/.config/mpv`。

## v5.0.15

### 直播：收紧缓存 + 去掉与 HLS 拉流冲突的重连选项（方案 A）

- 实测 v5.0.14：播放速度正常、硬解 d3d11va、0 丢帧，但 `duration=29.99`（把 3 段窗口当完整媒体），
  pos≈29 时 RESTART → 每 30 秒跳一次；
- 修法（直播专用）：`--demuxer-lavf-o=reconnect=1,reconnect_delay=2,reconnect_delay_max=15`
  （去掉 reconnect_streamed / reconnect_on_network_error），并加
  `--cache-secs=15 --demuxer-max-back=0 --hls-bitrate=max`，让 ffmpeg 持续拉取 playlist。

## v5.0.14

### 直播每 10 秒回到开头：移除 ffmpeg 的 reconnect_at_eof / live_start_index

- IPC 实测（家里机 mpv）：time-pos 9.28 → playback-restart → 0.60 → … → 9.12 → restart，周期≈10s；
  同期客户端 **没有任何 loadfile/end-file 日志** → 不是我们重载，是 ffmpeg 侧自我重开；
- 根因：`--demuxer-lavf-o` 里的 `reconnect_at_eof=1`（分片边界触发重开）与
  `live_start_index=-1`（每次重开都跳到最后一段）组合 → 每 10 秒从新分片头开始；
- 修法：直播只用 `reconnect=1,reconnect_streamed=1,reconnect_on_network_error=1,reconnect_delay…`，
  点播保持原参数不变。

## v5.0.11

### 自定义内核（mpv-lazy）直播仍循环：禁用 watch-later

- 实测 mpv-lazy 的 `portable_config/mpv.conf` 含 `watch-later-options = start,vid,aid,sid`
  → 会把上次播放位置写入 watch-later，重连/下次播放时按 `start` 跳回 → 直播倒退重播；
- 修法：直播播放时追加 `--no-save-position-on-quit --no-resume-playback`。

## v5.0.10

### MPV 无法启动（exit 1）——移除内核不认识的参数

- 现象：点 MPV 播放，内置/自定义内核都起不来；日志 `mpv.player.exit {"code":1}`
- 根因：v5.0.3 加的 `--hls-live-edge`、`--demuxer-lavf-o-add` 在该 mpv 构建里是**未知选项**，
  mpv 解析失败即 exit 1（v5.0.9 的空跑版本已回退）；
- 本版：删除这两个参数；直播起点改为 `--demuxer-lavf-o=…,live_start_index=-1`
  （ffmpeg 侧选项，未知也不致命）。实测待用户点击播放验证。

## v5.0.9

### 回退致命参数：MPV 无法启动（exit 1）

- 现象：点 MPV 播放，内置/自定义内核都起不来；日志 `mpv.player.exit {"code":1}`
- 根因：v5.0.3 引入的 `--hls-live-edge` / `--demuxer-lavf-o-add` 在该 mpv 构建里是**未知选项**，
  mpv 解析失败即 exit 1；
- 修法：删除这两个参数，直播起点改为合进已有的 `--demuxer-lavf-o=…,live_start_index=-1`
  （ffmpeg 侧选项，未知也不致命）。

## v5.0.7

### 直播"十几秒重播"根因修复：isLive 没传给播放器

- 实测（宿舍机捕获 mpv 命令行）：有 `--loop-file=no`，但**没有** `--hls-live-edge` →
  说明 v5.0.3 的直播参数没生效，因为 `payload.isLive` 没传进 MpvSurface 的 settings；
- 根因：`main.js` 的 embed 分支只 `const st = getMpvSettings()`，payload.isLive 仅用于打日志；
- 修法：`st = Object.assign({}, getMpvSettings(), { isLive: payload.isLive || payload.scope === 'live' })`
  → mpv 按直播处理：加 `--hls-live-edge=1`、EOF 走直播重连而不是点播重载。

## v5.0.4

### 应用内点链接：改为客户端新窗口打开

- 用户要求：应用里点链接/点功能，一律在客户端以新窗口打开，不再跳系统浏览器；
- 修法：`setWindowOpenHandler` 里非 NAS 主机的 http(s) 地址由 `shell.openExternal` 改为
  `createAppWindow(url, { source: 'external' })`（失败才回退浏览器）；
- 日志 `nav.external.window`。
