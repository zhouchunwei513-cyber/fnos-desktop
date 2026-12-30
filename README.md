# FNOS Desktop Client

> Windows 桌面客户端 for [fnOS 飞牛私有云](https://fnos.net/) — 独立窗口运行、多服务器登录态保持、内置 MPV 播放内核、系统托盘、启动密码、一键锁定 / 隐藏、玻璃质感界面。

![version](https://img.shields.io/badge/version-5.4.85-blue)
![platform](https://img.shields.io/badge/platform-Windows%2010%20%2F%2011-success)
![license](https://img.shields.io/badge/license-MIT-lightgrey)
![electron](https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white)

---

## ✨ 功能特性

- 🖥️ **独立窗口运行** — 不依赖浏览器，像原生软件一样使用 fnOS
- 🔐 **多服务器登录态独立保持** — 家里、公司、朋友家的 NAS 各自独立分区，一次登录长期有效
- 🚀 **FN ID 直连** — 支持 IP、域名（默认端口 5666）和 FN ID 三种连接方式
- 🪟 **多窗口多任务** — 飞牛主页打开的每个应用独立窗口，互不干扰
- 📥 **内置下载中心** — 进度 / 暂停 / 续传 / 取消，独立下载窗口
- 🎬 **内置 MPV 播放内核** — 随包分发 `mpv.exe`（HEVC 10bit / 4K / HLS / FLV / RTSP 全解码），网页里解不了的片子一键用 MPV 打开，自动带登录 Cookie / UA / Referer
- 📺 **电视直播** — 内置 hls.js 播放器，线路探测、频道收藏、EPG、回看、录制
- 🧩 **应用快捷方式** — 桌面快捷方式直达飞牛应用，程序内启动复用主窗口
- 🎨 **玻璃质感界面** — 登录页、弹窗、锁屏、设置页统一视觉；标题栏支持纯色 / 磨砂 / 透明界面与圆角
- 🖼️ **.fskin 皮肤包** — 背景图 / GIF / MP4、牛角、标题栏高度可换
- 📥 **系统托盘常驻** — 关闭窗口可隐藏到托盘后台运行
- 🔒 **启动密码 + 一键锁定** — scrypt + salt 哈希，锁屏需密码恢复；支持无操作自动锁定
- 👻 **一键隐藏（老板键）** — 连托盘图标一起隐藏，快捷键随时呼出
- ⌨️ **全局快捷键** — 锁定 / 隐藏均可自定义
- 🔄 **检查更新** — 帮助 / 关于页直连 GitHub Releases 比对版本，手动下载安装包
- 🧯 **GPU 兼容模式** — 绿屏 / 花屏机器可一键切软件渲染

> v4.0.0 起本项目仅发布 Windows 版本，macOS 源码与工作流已从仓库移除。

---

## 📦 下载

最新版本 **v5.4.85**（[发布页](https://github.com/zhouchunwei513-cyber/fnos-desktop/releases/latest)）：

- **安装版**（推荐）：`FNOS-5.4.85-setup.exe`（约 140 MB，Win10 1809+ / Win11 x64，含内置 MPV）

> 安装到当前用户目录，**无需管理员权限**，默认创建桌面和开始菜单快捷方式。

---

## 🚀 快速开始

### 连接 fnOS

1. 双击桌面 **FNOS** 图标启动。
2. 在登录页输入以下任意一种：

| 地址类型 | 示例 |
|---|---|
| 局域网 IP | `192.168.1.100` |
| 自定义端口 IP | `192.168.1.100:8000` |
| 域名 | `nas.example.com` |
| 完整 URL | `https://nas.example.com` |
| FN ID | `abc123` / `fn-abc123` |
| FN ID 链接 | `fnos.net/abc123` |

3. 点击登录，跳转到 fnOS 账号登录页完成登录。
4. 登录信息会通过 Windows DPAPI（Electron `safeStorage`）加密保存，下次启动自动连接。

---

## ⌨️ 快捷键

| 功能 | 默认快捷键 | 可自定义 |
|---|---|---|
| 一键锁定 | `Ctrl + Alt + L` | ✅ |
| 一键隐藏 / 呼出 | `Ctrl + Alt + H` | ✅ |
| 返回 FNOS 主页 | `Alt + H` | — |
| 切换服务器 | `Ctrl + Shift + L` | — |
| 返回上一页 / 前进 | `Alt + ←` / `Alt + →` | — |
| 刷新 / 强制刷新 | `F5` / `Ctrl + F5` | — |
| 全屏切换 | `F11`（`Esc` 退出） | — |

自定义方式：菜单 **文件 → 隐私设置…** → 快捷键区域，按下组合键录制并保存。

---

## 🔒 安全说明

- 历史记录与登录信息使用 Electron `safeStorage`（Windows DPAPI）加密，绑定当前 Windows 用户账户。
- 启动密码使用 **scrypt + 随机 salt + `timingSafeEqual`** 哈希校验，明文永不落盘。
- 每个服务器使用独立的 `persist:` session 分区，登录态相互隔离。
- 检查更新只请求 GitHub Releases API，不携带任何身份凭据，不自动下载安装包。

**忘记启动密码**：退出 FNOS，删除 `%APPDATA%\FNOS\settings.json`，重新启动后重新设置（历史列表会清空，但 Cookie 登录态保留）。

---

## 🛠️ 构建

安装包由 GitHub Actions 在云端 Windows runner 构建，**推送 `v*` tag 即自动构建并发布到 Releases**。

### 云端构建（推荐）

```bash
git tag vX.Y.Z
git push origin vX.Y.Z
```

`.github/workflows/build.yml` 流程：`npm ci` → JS 语法自检 → 下载 `mpv-runtime` 运行时 → `electron-builder` 打 NSIS →
校验 `mpv.exe` 已打包 + 安装包体积 → `gh release upload`（4 次重试 + 回读自证）。

也可在 Actions 页面手动 `Run workflow`（可填自定义 mpv 直链）。

### 本地构建

环境要求：Node.js 20+、Windows 10 / 11。

```bash
# 1. 安装依赖
npm ci

# 2. 准备 MPV 运行时（CI 会自动下载，本地需手工放到 mpv/）
#    mpv/mpv.exe + mpv/d3dcompiler_43.dll

# 3. 开发模式运行
npm start

# 4. 打包（NSIS 安装包）
npm run dist
```

产物位于 `dist/FNOS-<version>-setup.exe`。

> `compression` 保持 `normal`：`maximum` 压缩大体积 MPV 时会导致 NSIS 7z 归档失败。

---

## 📁 项目结构

```
.
├── main.js                  # 主进程：窗口 / 托盘 / IPC / 加密存储 / 全局快捷键 / 更新检查
├── preload.js               # 主窗口 preload（window.fnos）
├── titlebar-inject.js       # 飞牛页面内标题栏注入（磨砂 / 拖拽 / 菜单）
├── titlebar-frost.js        # 磨砂采样（事件驱动 + debounce）
├── menu-popup.html/.js      # 玻璃风格标题栏菜单（窗口常驻复用）
├── login.html/.css/.js      # 服务器登录页
├── lock.* / dialog.* / settings.* / download.* / live.*   # 锁屏 / 弹窗 / 设置 / 下载 / 直播
├── about.html / help.html / update-progress.html          # 关于 / 帮助 / 更新进度
├── mpv-player.js / mpv-surface.js / mpv-helper.js         # MPV 内核集成
├── shell.* / subapp-preload.js                            # 应用外壳页与子应用 preload
├── logger.js                # 日志
├── assets/ extensions/ vendor/ mpv-config/                # 静态资源 / 扩展 / hls.js / MPV 配置
├── build/                   # 图标与 NSIS 脚本
├── docs/forum/              # 历史版本发布公告
└── .github/workflows/       # Windows 构建与发布
```

---

## 🧱 技术栈

- [Electron 44](https://www.electronjs.org/) + [electron-builder 26](https://www.electron.build/)
- 原生 HTML / CSS / JavaScript（无框架、无构建步骤）
- Chromium `persist:` partition 多服务器登录态
- 内置 MPV（`child_process.spawn`，`--http-header-fields` 注入登录态）
- hls.js（内置直播播放器）
- `crypto.scrypt` 密码哈希 + Electron `safeStorage` 凭据加密

---

## 📝 更新日志

见 [CHANGELOG.md](./CHANGELOG.md)。完整历史见 [Releases](../../releases)。

### v5.4.85（当前）

- 修「微信程序内能打开、快捷方式打不开」：入口缓存归位不再把 https 降级成 http（`http://…:6081`）；失败过的 URL / http 打 6081 不再写进 ok-url / entry-cache 记忆；复用旧窗停在错误页时会按目标地址重走。

### v5.4.84

- 微信应用托盘图标在新消息时闪烁并显示红色角标（与电脑版微信类似）；微信任务栏图标同时闪烁（红点角标沿用）。切到微信窗口未读清零即停。
- 主托盘右键移除「打开微信助手面板」（5.4.83）；移除「已隐藏的应用 / 关闭全部隐藏的应用」（5.4.82）。

### v5.4.83

- 主程序托盘右键菜单删除「打开微信助手面板」条目（微信助手悬浮球改为常驻）。

### v5.4.82

- 主程序托盘右键菜单移除「已隐藏的应用 / 关闭全部隐藏的应用」（应用隐藏后由各自托盘图标呼出），固定 显示主界面 / 退出程序。

### v5.4.81

- 电视直播应用（原生直播窗）也有独立托盘图标了；关闭窗遵循「关闭应用后隐藏到托盘」，真正退出走托盘右键（与谷歌 Mac 远程 CRD 窗同一套逻辑）。

### v5.4.80

- 谷歌 Mac 远程（CRD）窗口关闭（点 X）遵循「关闭应用后隐藏到托盘」设置；真正退出走它的托盘图标右键「关闭应用（真正退出）」。

### v5.4.79

- 谷歌 Mac 远程（CRD 专用窗）也有独立托盘图标了（快捷方式启动；与其它快捷方式启动应用同一套交互）。

### v5.4.78

- **托盘菜单调整（v5.4.77 / v5.4.78）**：快捷方式启动的应用在托盘显示独立图标（应用自己的图标、左键显示/聚焦、右键 显示窗口/隐藏到托盘/关闭应用；偏好设置「界面」可关）。微信相关的托盘设置（打开微信助手面板 / 新消息提示 / 提示音 / 显示内容 / 音量 / 勿扰时段）从主程序托盘右键挪到 **微信应用自己托盘图标的右键菜单**。

### v5.4.77

- 快捷方式启动的应用独立托盘图标（见上）。

### v5.4.71

- **修页面每次加载必报 `Uncaught SyntaxError: missing ) after argument list`**（`@https://<nas>:6081/:1:49`）：`main.js`「页面加载 12s 后仍有骨架屏 spinner」探测脚本的 selector 写成 `[class*="loading" i]`（外层单引号字符串），到页面执行时变成嵌套双引号 → 语法错误。改 `[class*='loading' i]` 等单引号写法。CDP `Debugger.scriptFailedToParse` 抓到 294 字失败脚本原文 = 该行。

### v5.4.70

- **运行日志采证加强**：导出运行日志 `[5] 侧车服务日志` 400 → 800 行；配合 wechat-lx v5.12.12 的 js-err 采证（`jd` 附列号/堆栈/脚本清单）与 sidecar.log `js-err` 全量行

### v5.4.69

- **同 appId 应用窗去重**：`createAppWindow()` 已有同应用非主窗 → 复用聚焦（`appwin.dedupe-focus`）不再新建——修网络抖动后同应用双窗
- 采证：配合 wechat-lx v5.12.11 的 winlock 重试（Xvfb 未就绪时不再退出）

### v5.4.68

- **「未指定应用」修复**（徐涛机应用短暂离线 ~15s 后一直停在未指定应用）：`appview?anchor=ext:` 回退页不再写入成功地址 memo、候选直接丢弃（老机器污染 memo 自愈）、坏页判定加「未指定应用」、`ext:` 应用不再回退 appview 改为带「重新加载」的错误页
- **运行日志新增 `[9]` NAS 端微信应用日志**：`watch.log` / `info.log` / `sidecar.out`（侧车 v5.12.10 `/api/nas/log`，只读白名单）

### v5.4.67

- **拖拽发文件体验**：气泡 size（如 `142.4M`）正确解析、缓存判定近似大小、并发下载去重；首次拖出未缓存不再假装成功，提示「已下到本机，再拖一次就秒出」；拖出触发改为指针出客户端窗口
- **修复同一微信窗口挂两个 WeChatBridge**（`startFor` 并发竞态）：点「发送文件」弹两个选择框、同一文件传两次等问题

### v5.4.66

- 修 `startFor()` 并发竞态：`starting` 表共享同一在途 Promise（did-finish-load 与 IPC 并发时不再建两个桥）

### v5.4.65

- **运行日志更全**：导出运行日志新增 `[7]` 微信窗口盾（winlock）日志与 `[8]` 主进程 `wechat:*` IPC 调用时间线（环形 400 条，含耗时/参数摘要）

### v5.4.64

- **发送文件不再误报超时**：`/api/send` 超时 60s → 180s，配合侧车 v5.11.1 的发送串行排队

### v5.4.63

- **导出运行日志**：微信助手「操作日志」页新增「⬇ 导出运行日志」按钮，一个 txt 含显示环境 / 页面日志 / 桥状态 / 侧车日志 / 客户端日志尾部

### v5.4.62

- **谷歌 Mac 远程（CRD）画面四角**：设置「窗口四角」后，远程桌面画面（顶部菜单栏 / 底部 Dock）四角也按档位裁成圆角（大圆角 20px），不再只有窗口外轮廓变圆

### v5.4.61

- **谷歌 Mac 远程（CRD）窗口四角修复**：窗口轮廓改用「窗口四角」语义（上沿不再取标题栏四角）；改「窗口四角」预览/保存后立即 `win.setShape` 重套，无需重开窗口

### v5.4.60

- **谷歌 Mac 远程（CRD）集成**：点击 FPK 应用先探测 `GET /api/launch`，`launch_mode=electron_crd` → 打开 CRD 专用窗口（复用自绘标题栏 + 独立持久分区、单例、权限白名单）；其余回退原逻辑
- **微信助手发送失败提示**：`classifyFailure` 502 分支提前到 too-big 之前，1G 超限不再误报成「超过 20MB」等；补 1G 专属提示

### v5.4.59

- **微信助手（飞牛版）发送失败提示更准确**：`/api/send` 失败时优先展示侧车回传的真实原因；`classifyFailure` 新增「微信没有完成发送：<原因>」分支，不再把 502 一律误报成「微信容器未运行或未就绪」

### v5.4.58

- 微信助手交叉审核第 2 轮整改：pick 兜底恢复（桥未建时 2.5s 后出卡片）、reveal-file 归因、apiGet 超时、pickTick in-flight 保护

### v5.4.57

- 微信助手第 1 轮审核整改：pollPickFile 改走真 `/api/pick`、open-file 失败可见、pick 卡片四态、拖出失败显示 err/hint、ensureBridge await、面板自动刷新

### v5.4.56

- **微信（飞牛版）文件收发与进度**：发送文件改流式上传（字节级进度）；下行文件保存/打开失败给出可读原因 + 下一步建议；新增 `bridgeStatus()`；拖放失败不再静默（系统通知）

### v5.4.55

- **主窗口比例**：下拉加入「默认 · 记住上次」（默认项，不强制比例、沿用上次窗口大小）；选项：默认 · 记住上次 / 宽屏 16:9 / 黄金 16:10 / 经典 4:3 / 超宽 21:9 / 自由 · 不锁定

### v5.4.54

- **窗口比例**：主程序窗口比例下拉去掉「默认 900:553」，只保留 16:9 / 16:10 / 4:3 / 21:9 / 自由（不锁定）；旧配置中的 default 自动迁移为自由

### v5.4.53

- **新增「窗口比例」设置（偏好设置 → 界面）**：主程序窗口可选 默认(900:553) / 16:9 / 16:10 / 4:3 / 21:9 / 自由；应用窗口可选 跟随默认 / 跟随主窗口 / 16:9 / 16:10 / 4:3 / 21:9 / 自由，并可勾选「拖动边框时锁定应用窗口比例」；主窗口保存后立即生效，应用窗口下次打开生效

### v5.4.52

用户反馈「程序内打开应用会出现」：单击页内应用窗标题栏（v5.4.50 的实现会在此刻永久摘掉夹取钉住）后，再开/切另一个应用触发飞牛重渲染，窗口被按内部旧几何写回越界坐标（top 132，可用高 756）→ 又跳 16px 再夹回。

- 钉住改为「真开始拖动才临时放开」：`pointerdown` 不再 `__clampRelease`；越过 2px 才开始拖动时 `__clampBeginDrag`（视觉位置写回内联 style + `data-fnos-iw-drag="1"`），clamp 规则加 `:not([data-fnos-iw-drag="1"])`；
- 松手 `__clampEndDrag` 按最终位置重新钉住（`__clampPos` + `__clampSticky`），拖动起点改读 `getComputedStyle`；
- 单击标题栏置前（v5.4.51）不受影响，重渲染后坐标为钉住值、不再跳回。

### v5.4.51

- **修复单击窗口标题栏后窗口不切到最前面**：自绘标题栏 `pointerdown` 里 `preventDefault` 抑制了兼容 `mousedown`，而飞牛把「激活窗口」挂在窗口根 div 的原生 `mousedown` 上 → 点标题栏空白处（含图标/标题）永远不触发置前。现在 `pointerdown` 里把 `mousedown` 补发给窗口根元素（等同点到原 header），点一次即置前；镜像按钮/原生按钮路径不变

### v5.4.50

- **修复打开「系统设置」应用后窗口上下抖动**：夹取后的窗口位置改用 CSS 变量 + `!important` 钉住（fnOS 重渲染写回旧坐标也盖不过），挂栏时同步夹一次（首帧前），用户拖动标题栏时放开夹取
  - 根因：fnOS 按自己存的旧几何（top=132）摆窗 → 超出被标题栏缩短的画布 16px → 我方 `__clampInView` 夹到 116；而 `__forceReflow` 派发的 resize 又让 fnOS 重渲染把 inline style 写回 132 → 1.2 秒内 132↔116 来回 3 次

### v5.4.49

- **修复飞牛音乐设置页右上角「关闭(X)」按钮不见**：标题栏注入的「假窗控清理器」把音乐 App 自己那个 44×44 浮动关闭按钮误判成「假窗口控制组」并 `display:none`（根因：计数把 0×0 的液态玻璃 filter `<svg>` 也算进去 → 单按钮 cnt=2）。现改为只数可见后代 + 带 aria-label/title 的单个 button 豁免

### v5.4.48

- **修复飞牛音乐底部控制栏播放进度条拖不动**：撤回 v4.0.83 的 `.music-player-glass{transform:scale(.8)}`，播放条恢复默认比例与大小（576×72，宽窗 100% 宽 ×72）
  - 根因：缩放后播放条根容器 `getBoundingClientRect().height` 变成 57.6，而音乐前端「鼠标移到条底部才展开进度条」的判定是 `localY ∈ [59,72]`（展开后 `[40,72]`）→ 永远够不到 59 → `isProgressHovered` 恒为 false → 进度 `input` 恒 `pointer-events:none`，既不能悬停展开、更不能拖动

### v5.4.47

> 5.4.44（内嵌窗居中/记住最大化/还原居中）、5.4.45（内嵌窗抖动根因）、5.4.46（音乐全屏播放页顶部被标题栏压住）、5.4.47（隐藏到托盘开关保存不生效）等逐版变更见 [CHANGELOG.md](./CHANGELOG.md)（每条都记录了判断依据 / 根因 / 修复 / 日志增强）。

### v4.0.4

- **修复最上排图标点不动、按住却拖走窗口**：标题栏不再注册系统级 `-webkit-app-region: drag`
  （系统拖动区会吞掉 mousedown，DOM 收不到事件），拖动只走自定义通道，系统拖动区仅保留顶部 6px 热区
- 新增命中诊断日志 `tb.hit`（顶部 150px 内按下记录命中链与标题栏几何）、
  `ctl.minimize/maximize/close`、`drag.legacy`

### v4.0.3

- **拖动严格限制在标题栏内**：修复 v4.0.2 回归 —— 内容区点击会变成拖动、应用图标点不动
  - `mouseup` 不再享受宽限，按下状态不会被残留到下一次点击
  - 只有标题栏来源的按下才会发起拖动；标题栏外按下会立即清掉残留状态
  - 主进程自愈启动必须以标题栏 `arm` 为前提
- 保留 v4.0.2 的「第一次就能拖」

### v4.0.2

- **修复第一次拖动失败**：点标题栏拖动时首帧 `buttons=0` 噪声把整次拖动作废，现已加按下宽限 + 主进程自愈启动
- 新增拖动链路日志（`drag.arm` / `drag.start.heal` / `drag.start.dup`），便于定位

### v4.0.1

- **修复菜单错乱**：点 ☰ 后面板被压成 150×260、菜单项文字溢出、桌面图标透过面板
  - 面板宽度改由内容决定（`width: max-content`），测量不再读会被视口夹住的 `offsetWidth`
  - 布局与字体稳定后补量一次，主进程对可疑尺寸回退到上次正确尺寸并要求重测
  - 菜单背景不透明度下限锁 0.9，不再跟随「透明界面」滑块降到 0.38
- 新增菜单测量自证日志（`menu.custom.measure` / `menu.custom.size.suspect`）

### v4.0.0

- 版本号全线统一到 `4.0.0`（主进程 / package.json / lock）
- 仓库大扫除：移除 100+ 个本地临时脚本与调试文本，历史公告归档到 `docs/forum/`
- CI 加固：构建前 `node --check` 语法自检，构建后校验 `mpv.exe` 与安装包体积，拒绝空包发布
- 仓库定位收敛为 Windows 单平台，运行时行为与 3.0.82 一致（除版本号）

### 3.0.x

- 磨砂标题栏拖动跟手性优化（按下即武装拖动、拖动期挂起采样、最大化还原校验）
- 标题栏菜单窗口常驻复用，减少反复创建
- 菜单背景透明度跟随「透明界面」滑块
- 更早历史见 [Releases](../../releases)

---

## 📄 License

[MIT](./LICENSE)

---

## ⚠️ 免责声明

本项目为社区爱好者开发的第三方客户端，**与飞牛 fnOS 官方无关**。
fnOS 相关商标、Logo 版权归原权利人所有。使用本软件产生的任何数据
损失或风险由使用者自行承担。
